# Bazaar-Guru Backup & Restore Coverage Matrix (`docs/BACKUP_COVERAGE.md`)

> **Specification Boundary Notice:** `Section 7B` referenced in `docs/MASTER_SPEC.md` is not present in `docs/MASTER_SPEC.md` or elsewhere under `docs/`. This matrix covers **all 70 tables** defined across `supabase/migrations/*.sql` plus **3 extra tables** defined only in root `supabase_*.sql` files (**73 SQL tables total**), alongside client attachment metadata.
>
> **Important Format Caveats Observed in Code:**
> - **Desktop `.invbak` (`src/services/storage/backupRestore.ts` + `src/services/backup/BackupRestorer.ts` + `invbakServerClient.ts`):** Server-managed `.invbak` v2 (`BGBAK`) exports ONE binary file sealed with AES-256-GCM + random per-backup DEK wrapped by server master key (`server/services/backupKeyProvider.ts`), restored via `/api/backup/full/preview` + `/restore`. Legacy v1 `.invbak` fallback decrypts via `packages/backup-crypto/index.ts` (passphrase/keyfile) -> IDB + pushes **only 11 tables** to Supabase via `bulkRestoreToCloud`.
> - **Server `.invbak` / `.json` (`server/routes/backupRoutes.ts` + `server/services/backupRestoreServerService.ts` + `supabase/migrations/2026121703` & `2026122002`):** `SupabaseBackupAdapter.collectData` queries `businesses` + 20 collections (`inventoryLayers` and `attachmentsManifest` hardcoded `[]`), encrypted client-side on Mobile via `packages/backup-crypto/index.ts`. Atomic server RPC (`restore_business_backup_atomic_v2`) covers **21 tables** in `2026121703` + **6 subcollections** in `2026122002`, yet `2026121703` deletes `payment_allocations` and `bank_statement_lines` without any matching `INSERT`.
> - **`.csv` (`src/services/backup/csvBackupCodec.ts:79-97`):** Exports/imports **18 collection keys** only.
> - **`.vyb` (`server/vyb/adapters/vyaparV111Adapter.ts`):** Imports Vyapar SQLite `userVersion === 111` into `BusinessBackupV3` core collections; exports via `POST /api/backup/vyb/export` from caller-supplied payload. Emits global unscoped IDs (`wh_default_01`, `vyb_*`) and `vyb_oa_*` / `acc_4010` journal references lacking corresponding `accounts[]` rows.

---

## Coverage Legend

- **Yes** = Exported/imported by the format's existing adapter.
- **Partial** = Partial columns, Desktop IDB-only (omitted from Supabase cloud push), or deleted in RPC `replace_business` without re-insert.
- **No** = Omitted by export and/or restore path.

---

## 1. Core Tenant, Organizations & Security Metadata (7 Migration Tables)

| Table | Source Migration | `.invbak` (Desktop / Cloud) | `.invbak` / `.json` (Server RPC) | `.csv` | `.vyb` (Import / Export) | FK Dependency Order | ID Mapping / Gaps |
|---|---|---|---|---|---|---|---|
| `profiles` | `20261212` (+ `username` in `2026122101`) | No | No | No | No | 1 (Root Auth ref) | Global auth user profile & optional `username`; excluded by design |
| `organizations` | `2026121501` | No | No | No | No | 2 | Multi-business org hierarchy lost on restore |
| `organization_members` | `2026121501` | No | No | No | No | 3 (`organizations`) | Org membership roles not backed up |
| `businesses` | `20261212` | Partial (`profile` in IDB only; `bulkRestoreToCloud` omits `businesses`) | Partial (Sanitized `profile` exported; `restore_business_backup_atomic` does not update `businesses` row) | Partial (`profile` row) | Partial (`profile` sanitized) | 2 | Keys/tokens excluded intentionally; extended fields omitted on restore |
| `business_members` | `20261212` | No | No | No | No | 3 (`businesses`) | Team RBAC roles excluded by design / live recovery risk |
| `business_invitations` | `2026121502` | No | No | No | No | 4 (`businesses`) | Pending invites excluded |
| `business_documents` | `20261212` | Partial (`sync_attachments` IDB manifest only) | No (`attachmentsManifest: []`) | No | No | 4 (`businesses`) | Binary files & metadata rows not backed up/restored |

---

## 2. Parties & Customer Hierarchy (6 Migration Tables)

| Table | Source Migration | `.invbak` (Desktop / Cloud) | `.invbak` / `.json` (Server RPC) | `.csv` | `.vyb` (Import / Export) | FK Dependency Order | ID Mapping / Gaps |
|---|---|---|---|---|---|---|---|
| `parties` | `20261212` (+ `dual_role`/hierarchy in `2026121503` & `2026121504`; workspace indexes in `2026122105`) | Yes (`db.ts` preserves hierarchy, `dualRole`, credit & tax fields) | Partial (Base cols in `2026121703`; omits parity hierarchy/credit cols) | Yes | Yes (`vyb_party_*`) | 4 (`businesses`) | Global `TEXT PK` (`vyb_party_*`) collides across tenants |
| `customer_groups` | `2026121503` | No | No | No | No | 4 (`businesses`) | Customer groups lost on export & restore |
| `customer_group_members` | `2026121503` | No | No | No | No | 5 (`customer_groups`, `parties`) | Group-to-party links omitted |
| `customer_branches` | `2026121503` | No | No | No | No | 5 (`parties`) | Branch hierarchy omitted |
| `party_gst_registrations` | `2026121503` | No | No | No | No | 5 (`parties`) | Multi-GSTIN party registrations omitted |
| `party_contacts` | `2026121503` | No | No | No | No | 5 (`parties`) | Party contacts omitted |

---

## 3. Inventory, Products & Warehouses (7 Migration + 1 Root-Only Table)

| Table | Source Migration | `.invbak` (Desktop / Cloud) | `.invbak` / `.json` (Server RPC) | `.csv` | `.vyb` (Import / Export) | FK Dependency Order | ID Mapping / Gaps |
|---|---|---|---|---|---|---|---|
| `warehouses` | `20261212` | Yes | Yes | Yes | Yes (`wh_default_01`) | 4 (`businesses`) | Hardcoded `wh_default_01` collides across tenants |
| `products` | `20261212` | No (legacy alias table; app reads `items`) | No | No | No | 4 (`businesses`) | Unused duplicate catalog table in base schema |
| `items` | `20261212` | Yes | Yes (`2026121703` base cols) | Yes | Yes (`vyb_item_*`) | 4 (`businesses`, optional `warehouses`) | Global `TEXT PK` (`vyb_item_*`) collides across tenants |
| `product_batches` | `20261212` | Partial (IDB only; omitted in `bulkRestoreToCloud`) | Yes (`2026122002` subcollection) | Yes | No | 5 (`items`, `warehouses`) | Cloud push skips `product_batches` |
| `stock_movements` | `20261212` | Partial (IDB only; omitted in `bulkRestoreToCloud`) | Yes (`2026122002` subcollection) | Yes | Partial | 6 (`items`, `warehouses`, `product_batches`) | Cloud push skips `stock_movements` |
| `stock_transfers` | `20261212` | Partial (IDB only; omitted in `bulkRestoreToCloud`) | Yes (`2026122002` subcollection) | Yes | No | 6 (`warehouses`, `items`) | Cloud push skips `stock_transfers` |
| `stock_adjustments` | `20261212` | Partial (IDB only; omitted in `bulkRestoreToCloud`) | Yes (`2026122002` subcollection) | Yes | No | 6 (`warehouses`, `items`) | Cloud push skips `stock_adjustments` |
| `inventory_valuation_layers` | `supabase_inventory_schema.sql:131` + `2026122103` | Partial (IDB `inventory_layers` only) | No (`inventoryLayers: []` in server backup yet) | No | No | 6 (`items`, `warehouses`) | Added table + membership RLS in `2026122103`; backup export/restore sync still pending |

---

## 4. Sales, Purchases, Expenses & Document Sequences (4 Migration Tables)

| Table | Source Migration | `.invbak` (Desktop / Cloud) | `.invbak` / `.json` (Server RPC) | `.csv` | `.vyb` (Import / Export) | FK Dependency Order | ID Mapping / Gaps |
|---|---|---|---|---|---|---|---|
| `invoices` | `20261212` (+ `invoice_mode`, `warehouse_id`, `warehouse_name` in `2026122103`) | Yes (`db.ts` includes `invoice_mode`, `warehouse_id`, `warehouse_name`) | Yes (`restore_business_backup_atomic_v2` preserves `invoice_mode`, `warehouse_id`, `warehouse_name`; base cols in `2026121703`) | Yes | Yes (`vyb_inv_*`) | 5 (`parties`) | Global `TEXT PK` (`vyb_inv_*`) collides across tenants |
| `invoice_items` | `20261212` (+ `warehouse_id` in `2026122103`, `entry_mode`, `entered_line_total` in `2026122104`) | Yes (`db.ts` includes `warehouse_id`, `entry_mode`, `entered_line_total`) | Partial (`2026121703` base cols; omits extended tax cols) | Yes (nested in `invoices`) | Yes | 6 (`invoices`, `items`) | Non-atomic delete+insert in Desktop `src/lib/db.ts` |
| `expenses` | `20261212` | Yes | Yes (`2026121703` + GST update in `2026122002`) | Yes | Yes | 5 (`parties`) | GST columns backfilled by `2026122002` UPDATE pass |
| `document_number_sequences` | `20261215025` | No | No | No | No | 4 (`businesses`) | Counter resets to 0 after restore if not persisted, risking number reuse! |

---

## 5. Accounting, Period Locks & Payments (6 Migration Tables)

| Table | Source Migration | `.invbak` (Desktop / Cloud) | `.invbak` / `.json` (Server RPC) | `.csv` | `.vyb` (Import / Export) | FK Dependency Order | ID Mapping / Gaps |
|---|---|---|---|---|---|---|---|
| `accounting_periods` | `20261212` | Partial (IDB only; omitted in `bulkRestoreToCloud`) | Yes (`2026121703`) | Yes | No | 4 (`businesses`) | Period lock status dropped on Desktop cloud push |
| `accounts` | `20261212` | Yes | Yes (`2026121703`) | Yes | Partial (Missing `vyb_oa_*` & `'acc_4010'`) | 4 (`businesses`, self `parent_id`) | `.vyb` adapter omits mapped other accounts from `accounts[]` |
| `journal_entries` | `20261212` | Yes | Partial (Omits `reversal_of`/`period_id`/`created_by` in `2026121703`) | Yes | Yes | 5 (`accounting_periods`) | Missing reversal metadata in server restore RPC |
| `journal_lines` | `20261212` | Yes (Drops lines with unknown `accountId` in `db.ts:1729`) | Yes (Fails FK on unknown `.vyb` `account_id`) | Yes (nested) | Broken FK (`vyb_oa_*`, `'acc_4010'`) | 6 (`journal_entries`, `accounts`) | **P0 `.vyb` failure / silent journal drop** |
| `payment_vouchers` | `20261212` | Yes | Partial (Omits `journal_entry_id` link or partial cols check) | Yes | Partial | 5 (`parties`, `accounts`) | Server `replace_business` strips allocations below |
| `payment_allocations` | `20261212` | Partial (`bulkRestoreToCloud` omits table; kept only inside IDB voucher object) | **No — Deleted in `2026121703:48`, NEVER re-inserted!** | Yes (nested) | No | 6 (`payment_vouchers`, `invoices`) | **P0 Silent data loss on server `replace_business` restore** |

---

## 6. Banking & Reconciliation (7 Migration Tables)

| Table | Source Migration | `.invbak` (Desktop / Cloud) | `.invbak` / `.json` (Server RPC) | `.csv` | `.vyb` (Import / Export) | FK Dependency Order | ID Mapping / Gaps |
|---|---|---|---|---|---|---|---|
| `bank_accounts` | `20261212` | Yes | Yes (`2026121703`) | Yes | Partial | 4 (`businesses`, `accounts`) | Supported |
| `cash_accounts` | `20261212` | Partial (IDB only; omitted in `bulkRestoreToCloud`) | Yes (`2026121703`) | Yes | No | 4 (`businesses`, `accounts`) | Desktop cloud restore drops cash accounts |
| `fund_transfers` | `20261212` | Partial (IDB only; omitted in `bulkRestoreToCloud`) | Yes (`2026121703`) | Yes | No | 5 (`bank_accounts`, `cash_accounts`) | Desktop cloud restore drops contra transfers |
| `cheque_records` | `20261212` | Partial (IDB only; omitted in `bulkRestoreToCloud`) | Yes (`2026121703`) | Yes | No | 5 (`parties`, `bank_accounts`) | Desktop cloud restore drops cheque tracking |
| `bank_statements` | `20261212` | Partial (IDB only; omitted in `bulkRestoreToCloud`) | Yes (`2026122002`) | No | No | 5 (`bank_accounts`) | Missing from CSV & Desktop cloud push |
| `bank_statement_lines` | `20261212` | Partial (IDB only; omitted in `bulkRestoreToCloud`) | **No — Deleted in `2026121703:44`, NEVER re-inserted!** | No | No | 6 (`bank_statements`) | **P0 Silent data loss on server `replace_business` restore** |
| `bank_reconciliations` | `20261212` | Partial (IDB only; omitted in `bulkRestoreToCloud`) | Yes (`2026122002`) | No | No | 6 (`bank_accounts`, `bank_statements`) | Missing from CSV & Desktop cloud push |

---

## 7. GST Compliance Workbench & Master Tables (17 Migration Tables)

| Table | Source Migration | `.invbak` (Desktop / Cloud) | `.invbak` / `.json` (Server RPC) | `.csv` | `.vyb` (Import / Export) | FK Dependency Order | ID Mapping / Gaps |
|---|---|---|---|---|---|---|---|
| `hsn_master` | `20261214` | No (Global Seed) | No | No | Used for audit lookup only | Global Master | System catalog; not tenant data |
| `sac_master` | `20261214` | No (Global Seed) | No | No | No | Global Master | System catalog; not tenant data |
| `hsn_sac_import_batches` | `20261214` | No | No | No | No | Global / Admin Audit | Master import metadata |
| `gst_state_codes` | `2026121801` | No (Global Seed) | No | No | No | Global Master | Static statutory codes |
| `gst_supply_categories` | `2026121801` | No (Global Seed) | No | No | No | Global Master | Static statutory categories |
| `gst_rate_master` | `2026121801` | No (Hybrid Global/Tenant) | No | No | No | 4 (`businesses` nullable) | Business custom GST overrides omitted from backup |
| `gst_rate_history` | `2026121801` | No | No | No | No | 5 (`gst_rate_master`) | Business custom rate history omitted from backup |
| `business_gst_registrations` | `2026122001` | No | No | No | No | 4 (`businesses`) | Multi-state GSTINs omitted from backup/restore |
| `business_lut_records` | `2026121801` | No | No | No | No | 4 (`businesses`) | Export LUT filings omitted from backup/restore |
| `gst_return_periods` | `2026121801` | No | No | No | No | 4 (`businesses`) | Return period locks/status omitted |
| `gst_return_drafts` | `2026121801` | No | No | No | No | 5 (`gst_return_periods`) | Saved GSTR-1/3B/4/9 snapshots omitted |
| `gstr2b_import_batches` | `2026121801` | No | No | No | No | 4 (`businesses`) | Imported GSTR-2B batch metadata omitted |
| `gstr2b_lines` | `2026121801` | No | No | No | No | 5 (`gstr2b_import_batches`) | GSTR-2B line items omitted |
| `gstr2b_reconciliation_matches` | `2026121801` | No | No | No | No | 6 (`gstr2b_lines`, `invoices`, `expenses`) | ITC reconciliation decisions omitted |
| `gst_challans` | `2026121801` | No | No | No | No | 4 (`businesses`) | PMT-06 challan records omitted |
| `eway_bill_preparations` | `2026121801` | No | No | No | No | 5 (`invoices`) | Prepared E-Way Bill metadata omitted |
| `gst_document_files` | `2026121801` | No | No | No | No | 4 (`businesses`) | Exported GST JSON/XLSX log omitted |

---

## 8. Client Portal Collaboration (7 Migration Tables)

| Table | Source Migration | `.invbak` (Desktop / Cloud) | `.invbak` / `.json` (Server RPC) | `.csv` | `.vyb` (Import / Export) | FK Dependency Order | ID Mapping / Gaps |
|---|---|---|---|---|---|---|---|
| `client_business_access` | `2026121505` | No | No | No | No | 4 (`businesses`) | External client permissions omitted |
| `staff_client_assignments` | `2026121505` | No | No | No | No | 4 (`businesses`) | Staff assignments omitted |
| `document_requests` | `2026121505` | No | No | No | No | 4 (`businesses`) | CA/client doc requests omitted |
| `client_documents` | `2026121505` | No | No | No | No | 5 (`document_requests`) | Client uploaded doc metadata omitted |
| `portal_tasks` | `2026121505` | No | No | No | No | 4 (`businesses`) | Compliance tasks omitted |
| `portal_comments` | `2026121505` | No | No | No | No | 5 (`portal_tasks`, `client_documents`) | Portal discussion threads omitted |
| `portal_notifications` | `2026121505` | No | No | No | No | 4 (`businesses`) | Portal notification state omitted |

---

## 9. Sync, Auth OTP, Audit & Backup Operational Tables (9 Migration + 2 Root-Only Tables)

| Table | Source Migration | `.invbak` (Desktop / Cloud) | `.invbak` / `.json` (Server RPC) | `.csv` | `.vyb` (Import / Export) | FK Dependency Order | ID Mapping / Gaps |
|---|---|---|---|---|---|---|---|
| `audit_events` | `20261212` | No | No | No | No | 4 (`businesses`) | Immutable audit trail (excluded by design or append-only) |
| `backup_history` | `20261213` | Partial (IDB `backup_history` safety snapshots) | Logged into on export/restore (not snapshot payload) | No | No | 4 (`businesses`) | Operational metadata |
| `vyb_id_mappings` | `20261213` | No | No (`parseAndImportVybArchive` returns mappings in JSON only) | No | Transient in response only | 4 (`businesses`) | Not persisted during restore RPC |
| `idempotency_keys` | `20261215025` | No | No | No | No | 4 (`businesses`) | Transient request dedup keys |
| `phone_otp_challenges` | `2026121502` | No | No | No | No | Auth transient | Security OTP state — must exclude |
| `password_reset_otps` | `2026121702` | No | No | No | No | Auth transient | Security OTP state — must exclude |
| `device_push_tokens` | `2026121603` | No | No | No | No | Auth / Device | Device-bound push tokens — must exclude |
| `sync_devices` | `20261212` | No | No | No | No | 4 (`businesses`) | Sync device registrations |
| `sync_outbox_log` | `20261212` | No | No | No | No | 4 (`businesses`) | Transient outbox queue |
| `sync_conflicts` | Root `supabase_sync_schema.sql:70` (**No migration**) | No | No | No | No | 4 (`businesses`) | **Missing from `supabase/migrations/`** |
| `sync_checkpoints` | Root `supabase_sync_schema.sql:105` (**No migration**) | No | No | No | No | 4 (`businesses`) | **Missing from `supabase/migrations/`** |
