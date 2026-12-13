# Vyapar `.vyb` Import & Export Architecture

---

## 1. End-to-End Architecture

```mermaid
flowchart LR
    U[Settings -> Data & Backup UI] -->|Upload .vyb Binary| Vyc[VybImportAdapter]
    Vyc -->|POST /api/backup/vyb/import + JWT| Auth[authMiddleware]
    Auth -->|Tenant Check| Parser[vybArchiveParser]
    Parser -->|Central Directory ZIP-Bomb & Path Traversal Check| Unzip[fflate unzipSync]
    Unzip -->|Verify SQLite Magic + Temp Dir| SQLite[Node SQLite ReadOnly]
    SQLite -->|PRAGMA integrity_check + user_version| Reg[AdapterRegistry]
    Reg -->|user_version === 111| V111[VyaparV111Adapter]
    V111 -->|Validate Historical HSN| HSN[HsnRepository]
    V111 -->|Return BusinessBackupV3 + ID Mappings + HSN Audit + Unmapped Report| Restorer[BackupRestorer]
```

---

## 2. Archive Security & Parser Controls (`server/vyb/vybArchiveParser.ts`)

1. **Pre-Flight ZIP Central Directory Verification (`preflightInspectZipDirectory`):**
   - Rejects files > `50 MB` (`ARCHIVE_TOO_LARGE`, HTTP 413).
   - Verifies PKZIP header bytes (`0x50 0x4B`).
   - Parses Central Directory (`0x02014b50`) **before** decompression so malicious ZIP bombs claiming > `200 MB` uncompressed or compression ratios > `50:1` (`> 1MB` uncompressed threshold) are aborted with zero memory allocation amplification.
   - Caps archive entries at `100`.
   - Rejects path traversal (`..`, leading `/`, Windows drive letters, null bytes).
2. **Database Verification & Read-Only Isolation:**
   - Locates `.vyp` entry and verifies presence of `Html/` directory.
   - Verifies `"SQLite format 3\0"` 16-byte header BEFORE writing to disk.
   - Extracts `.vyp` into an isolated server-side temporary directory (`fs.mkdtempSync`).
   - Opens with Node v24 `new DatabaseSync(tmpVypPath, { readOnly: true })` and runs `PRAGMA query_only = ON;`.
   - Executes `PRAGMA integrity_check` (`ok` required) and `PRAGMA foreign_key_check`.
   - Guarantees cleanup (`fs.rmSync(..., { recursive: true, force: true })`) in `finally` regardless of success or failure.
   - Never executes embedded SQL scripts or interpolates untrusted values into SQL statements.

---

## 3. Version-Aware Adapter Registry (`server/vyb/adapters/adapterRegistry.ts`)

- Inspects `PRAGMA user_version` and validates existence of core tables (`kb_firms`, `kb_names`, `kb_items`, `kb_transactions`, `kb_lineitems`).
- Currently supports **`VyaparV111Adapter` (`user_version === 111`)**.
- Any unknown `user_version` is rejected with `UNSUPPORTED_VYB_SCHEMA_VERSION` rather than risking corrupt field interpretation.

---

## 4. Genuine SQLite `.vyb` Export (`server/vyb/vybExporter.ts`)

1. Creates an isolated temporary SQLite file via `DatabaseSync`.
2. Enables `PRAGMA foreign_keys = ON; PRAGMA user_version = 111;`.
3. Builds compatible Vyapar schema tables (`kb_firms`, `kb_names`, `kb_address`, `kb_items`, `kb_item_units`, `kb_tax_code`, `kb_tax_mapping`, `kb_transactions`, `kb_lineitems`, `kb_paymentTypes`, `kb_bank_accounts`, `txn_payment_mapping`, `other_accounts`, `chart_of_accounts_mapping`, `journal_entry`, `journal_entry_line_items`, `ops_logs`, `android_metadata`).
4. Inserts **only** the authenticated user's own business records (plus standard UOM/tax/COA lookups).
5. Runs `PRAGMA foreign_key_check` (requires 0 violations) and `PRAGMA integrity_check` (requires `'ok'`).
6. Closes SQLite cleanly, computes SHA-256 of `.vyp` bytes, packages `'Html/'` directory + `<business_slug><timestamp>.vyp` into a valid compressed ZIP via `fflate.zipSync`, and cleans temporary files.
