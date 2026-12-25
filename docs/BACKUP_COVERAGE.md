# Bazaar-Guru Backup & Restore Coverage Matrix (`docs/BACKUP_COVERAGE.md`)

> **Specification Boundary Notice:** `Section 7B` referenced in `docs/MASTER_SPEC.md` is not present as a separate numbered section in `docs/MASTER_SPEC.md`. This Phase 7 edition updates the complete matrix across **all 70 migration tables + 3 root-only tables (73 SQL tables total)**, adding **separate format-by-format coverage sections** for `.invbak`, `.json`, `.csv`, and `.vyb`, exact **FK dependency order**, **old-to-new ID mapping rules**, and **rollback boundaries**.

---

## Phase 7 Architecture & Fixes Applied

| Component | Fix Implemented | Source File(s) |
|---|---|---|
| **FK Topological Ordering + Scoped ID Mapper** | Normalizes & orders all records parents-before-children (`warehouses`, `accountingPeriods`, `accounts`, root `parties` -> child `parties`, `customerGroups` -> `customerGroupMembers`, `customerBranches`, `partyGstRegistrations`, `partyContacts`, `items` -> `productBatches`, `invoices` -> `invoiceItems`, `expenses`, `paymentVouchers` -> `paymentAllocations`, `journalEntries` -> `journalLines`, `fundTransfers`, `chequeRecords`, `bankStatements` -> `bankStatementLines`, `bankReconciliations`, `stockMovements`, `inventoryLayers`, `stockTransfers`, `stockAdjustments`). Builds `oldToNewIdMap`, rejects orphan children cleanly into `skippedRecords`, and builds `attachmentsReport`. | `src/services/backup/backupRestoreIdMapper.ts` |
| **Atomic PostgreSQL RPC** | Fixes `restore_business_backup_atomic` (removes nonexistent `warehouses.contact_number` & aligns `product_batches` to `quantity`, `customer_branches` without nonexistent `credit_limit`, `inventory_valuation_layers` to real `product_id`/`purchase_date`/`reference_type`/`original_quantity`/`remaining_quantity`/`total_cost` cols, and `payment_allocations` supporting `amount`/`allocatedAmount`; restores `parties` hierarchy/`dual_role`, `invoices`/`invoice_items` parity columns) AND upgrades `_restore_business_backup_subcollections` to restore `customer_groups`, `customer_group_members`, `customer_branches`, `party_gst_registrations`, `party_contacts`, `payment_allocations`, `bank_statement_lines`, and `inventory_valuation_layers` inside one Postgres transaction (`COMMIT`/`ROLLBACK`). | `supabase/migrations/2026122106_phase7_complete_atomic_restore.sql` |
| **Sequential Cloud Push** | Replaces broken `Promise.all` across tables in `bulkRestoreToCloud` with sequential Waves 1-4 via `prepareBackupForRestore`, scopes `warehouse_id`/`branch_id`/`gst_registration_id`, inserts root parties before child parties, and syncs all 22+ business tables cleanly. | `src/lib/db.ts` |
| **Vyapar `.vyb` v111 Completeness** | Fixes `.vyb` adapter: (1) detects `dualRole` when a party has both customer & supplier activity; (2) lazily creates synthetic walk-in customer (`vyb_party_walkin`) for cash sales/payments (never emits `partyId: ''`); (3) materializes `other_accounts` (`vyb_oa_*`) & fallback sales account inside `accounts[]` so `journal_lines` FK never breaks; (4) joins `kb_cheque_status` with `kb_transactions`; (5) rejects unsupported `txn_type` values explicitly into `skippedRecords` instead of coercing to Tax Invoice; (6) emits `skippedRecords`, `unmappedTables`, and `unmappedFields`. | `server/vyb/adapters/vyaparV111Adapter.ts`, `server/vyb/vybTypes.ts` |
| **New Business & Preview/Report** | Adds `mode: 'new_business'` (`createNewBusiness` / `newBusinessName`) + `skippedRecords`, `unmappedTables`, `unmappedFields`, `attachmentsReport`, and `idMappingsCount` across Server, Shared API Client, Desktop (`SettingsView.tsx` + `BackupRestorer.ts` + `invbakServerClient.ts`), and Mobile (`backup-manager.tsx`). | `server/services/backupRestoreServerService.ts`, `server/routes/backupRoutes.ts`, `packages/api-client/index.ts`, `src/features/settings/SettingsView.tsx`, `apps/mobile/app/screens/backup-manager.tsx` |

---

## Separate Format-by-Format Coverage Breakdown

### Format A: `.invbak` (`BGBAK` v2 Encrypted & Legacy v1)

- **Mechanism:** Single-file `BGBAK` v2 container sealed with AES-256-GCM + server-wrapped DEK (`server/services/backupKeyProvider.ts`, `packages/backup-crypto/index.ts`) or legacy passphrase v1 fallback. Preview & restore run through `/api/backup/full/preview` and `/api/backup/full/restore` (plus IDB atomic transaction fallback for offline desktop).
- **Modes Supported:** `skip_duplicates` (`safe_merge`), `overwrite_existing`, `replace_all` (`empty_business`), `new_business` (creates isolated new business + remaps all PKs/FKs).
- **Collections Exported & Restored (27 collections):** `profile`, `warehouses`, `accountingPeriods`, `accounts`, `parties` (parent + child hierarchy), `customerGroups`, `customerGroupMembers`, `customerBranches`, `partyGstRegistrations`, `partyContacts`, `items`, `productBatches`, `bankAccounts`, `cashAccounts`, `invoices` + `invoiceItems`, `expenses`, `paymentVouchers` + `paymentAllocations`, `journalEntries` + `journalLines`, `fundTransfers`, `chequeRecords`, `bankStatements`, `bankStatementLines`, `bankReconciliations`, `stockMovements`, `inventoryLayers`, `stockTransfers`, `stockAdjustments`, plus `attachmentsManifest` (metadata report only — Storage binaries noted in `attachmentsReport`).
- **Rollback Boundary:** Pre-restore server snapshot row + single PostgreSQL transaction in `restore_business_backup_atomic_v2` (and `InMemoryBackupAdapter` rollback in tests) + Desktop IDB multi-store transaction rollback.

### Format B: `.json` (`BusinessBackupV3` & Legacy v2.0)

- **Mechanism:** Unencrypted UTF-8 JSON carrying `metadata` (with mandatory SHA-256 checksum on v3.0) and `data`, normalized via `prepareBackupForRestore` before persistence.
- **Modes Supported:** `skip_duplicates`, `overwrite_existing`, `replace_all`, `new_business`, and `validate_only`.
- **Collections Exported & Restored (27 collections):** Identical 27 business collections + `attachmentsManifest` metadata as `.invbak`. Legacy `v2.0` backups lacking newer arrays (`warehouses`, `customerBranches`, `inventoryLayers`, etc.) normalize safely with empty defaults + warning notice.
- **Rollback Boundary:** Identical atomic SQL transaction / pre-restore snapshot + IDB multi-store abort on failure.

### Format C: `.csv` (Multi-Section Structured CSV Archive)

- **Mechanism:** `serializeBackupToCsv` & `parseCsvToBackupData` (`src/services/backup/csvBackupCodec.ts`) serialize labeled CSV sections into one portable `.csv` file for Excel/audit interoperability and lossless re-import of core business collections.
- **Collections Exported & Restored (18 core collections):** `profile`, `parties`, `items`, `warehouses`, `invoices` (including nested `items[]`), `expenses`, `accounts`, `journalEntries` (including nested `lines[]`), `paymentVouchers` (including nested `allocations[]`), `accountingPeriods`, `bankAccounts`, `cashAccounts`, `fundTransfers`, `chequeRecords`, `stockMovements`, `inventoryLayers`, `productBatches`, `stockTransfers`, `stockAdjustments`.
- **Unsupported in `.csv` (Explicitly Omitted vs `.invbak`/`.json`):** `customerGroups`, `customerGroupMembers`, `customerBranches`, `partyGstRegistrations`, `partyContacts`, `bankStatements`, `bankStatementLines`, `bankReconciliations`, `attachmentsManifest` (flat CSV format focuses on structured tabular registers; nested customer sub-collections use `.invbak`/`.json`).
- **Rollback Boundary:** Passes through the exact same `BackupRestoreServerService` / `BackupRestorer` atomic transaction and pre-restore snapshot pipeline.

### Format D: `.vyb` (Vyapar SQLite v111 Import & Export)

- **Mechanism:** Read-only ZIP parser (`server/vyb/vybArchiveParser.ts` with zip-slip/zip-bomb protection) + immutable SHA-256 verified SQLite v111 reader (`server/vyb/adapters/vyaparV111Adapter.ts`) -> maps Vyapar `kb_*` tables into `BusinessBackupV3['data']` -> remapped unconditionally (`remapIds: true`) into target or brand-new business via `prepareBackupForRestore`.
- **Vyapar Source Tables Mapped:**
  - `kb_firms` -> sanitized `profile`
  - `kb_party_groups` -> `customerGroups` & `customerGroupMembers`
  - `kb_names` (+ `name_group_id`) -> `parties` (`customer` / `supplier` / `dualRole`, hierarchical opening balances) + synthetic `vyb_party_walkin` when documents lack a party ID
  - `kb_items` (+ `kb_item_units`, `kb_item_categories`) -> `items` + `warehouses` (`wh_default_01` scoped via `bizTag`!)
  - `kb_item_stock_tracking` + `kb_transactions` line items -> `productBatches` & `stockMovements` + `inventoryLayers`
  - `kb_transactions` (`txn_type` 1 Sale, 2 Purchase, 3 Payment-In, 4 Payment-Out, 5 Credit Note, 6 Debit Note, 7 Sale Order, 8 Purchase Order, 14 Quotation/Estimate, 20 Delivery Challan, 9/10/11 Expenses/Journal, etc.) -> `invoices` + `invoiceItems`, `expenses`, `paymentVouchers` + `paymentAllocations` (`kb_txn_links`), `journalEntries` + `journalLines`
  - `kb_other_accounts` -> materialized as `accounts[]` rows (`vyb_oa_*`) alongside default Indian COA (`acc_4010`, `acc_1010`, `acc_1200`, etc.)
  - `kb_accounts` / `kb_cash_adjustments` -> `bankAccounts`, `cashAccounts`, `fundTransfers`
  - `kb_cheque_status` (joined with `kb_transactions`) -> `chequeRecords`
- **Explicit Reporting Guarantees (`skippedRecords`, `unmappedTables`, `unmappedFields`):**
  - Unknown Vyapar `kb_*` / `urp_*` / custom plugin tables are NEVER silently dropped — they are enumerated with exact row counts and reasons in `unmappedTables`.
  - Unsupported columns (e.g., proprietary barcode/custom form templates) are listed in `unmappedFields`.
  - Orphan or unsupported source rows (e.g., unreferenced `txn_links` pointing to purged transactions or unknown `txn_type`) are skipped safely and itemized in `skippedRecords`.

---

## Old-to-New ID Mapping & Strict FK Dependency Order

Every cross-business restore, `.vyb` import, and `new_business` restore runs `prepareBackupForRestore({ incoming, targetBusinessId, remapIds: true })` which hashes `(targetBusinessId, idSalt)` into a deterministic tenant tag (`bizTag`) and remaps every Primary Key and Foreign Key in strict 4-Wave order:

1. **Wave 1 (Roots):** `profile` -> `warehouses` -> `accountingPeriods` -> `accounts` -> `bankAccounts` -> `cashAccounts` -> `customerGroups`
2. **Wave 2 (Entities & Inventory Master):** parent `parties` (where `!parentPartyId`) -> child `parties` (`parentPartyId`) -> `customerGroupMembers`, `customerBranches`, `partyGstRegistrations`, `partyContacts` -> `items` -> `productBatches`
3. **Wave 3 (Financial Documents):** `invoices` -> `invoiceItems` -> `expenses` -> `paymentVouchers` -> `paymentAllocations` -> `journalEntries` -> `journalLines`
4. **Wave 4 (Treasury & Stock Movements):** `fundTransfers`, `chequeRecords`, `bankStatements` -> `bankStatementLines` -> `bankReconciliations`, `stockMovements`, `inventoryLayers`, `stockTransfers`, `stockAdjustments`, `attachmentsManifest`

Two different businesses importing the same `.vyb` file get completely disjoint primary keys (no `wh_default_01` or `vyb_party_*` collisions). Any child row pointing to a non-existent parent after synthetic walk-in/COA recovery is skipped and recorded in `skippedRecords` so PostgreSQL FK triggers never abort legitimate records.

---

## Master SQL Table Coverage Matrix (All 73 Tables)

### Legend

- **Yes** = Exported & restored cleanly with FK ordering + rollback.
- **Partial** = Partial metadata or read-only reference; exact scope noted.
- **No** = Excluded by design (auth/OTP/secrets/security metadata, transient queues, or module-specific workflow tables outside full-backup V3).

### 1. Core Tenant, Organizations & Security Metadata (7 Tables)

| Table | Source Migration | `.invbak` | `.json` | `.csv` | `.vyb` | FK Order & Notes |
|---|---|---|---|---|---|---|
| `profiles` | `20261212` (+`2026122101`) | No | No | No | No | Root Auth table; excluded by design |
| `organizations` | `2026121501` | No | No | No | No | Org hierarchy excluded from single-business export |
| `organization_members` | `2026121501` | No | No | No | No | Org roles excluded from single-business export |
| `businesses` | `20261212` | Partial (`profile` sanitized) | Partial | Partial | Partial (`kb_firms`) | Credentials/keys stripped; `new_business` creates fresh `businesses` row |
| `business_members` | `20261212` | No | No | No | No | Security memberships managed via Team/RLS; `new_business` assigns restoring user as `owner` |
| `business_invitations` | `2026121502` | No | No | No | No | Pending tokenised invites excluded |
| `business_documents` | `20261212` | Partial (`attachmentsManifest` metadata + `attachmentsReport`) | Partial | No | Partial | Binary Storage objects require re-upload across businesses; reported transparently |

### 2. Parties & Customer Hierarchy (6 Tables)

| Table | Source Migration | `.invbak` | `.json` | `.csv` | `.vyb` | FK Order & Notes |
|---|---|---|---|---|---|---|
| `parties` | `20261212` (+`2026121503`, `2026121504`, `2026122105`) | Yes | Yes | Yes | Yes (`kb_names` + `dualRole` + walk-in) | Root parties (`!parent_party_id`) restored before child parties |
| `customer_groups` | `2026121503` | Yes | Yes | No | Yes (`kb_party_groups`) | Wave 1 (`2026122106` RPC + `db.ts`) |
| `customer_group_members` | `2026121503` | Yes | Yes | No | Yes (`name_group_id`) | Wave 2 (`2026122106` RPC + `db.ts`) |
| `customer_branches` | `2026121503` | Yes | Yes | No | No | Wave 2 (`2026122106` RPC + `db.ts`) |
| `party_gst_registrations` | `2026121503` | Yes | Yes | No | No | Wave 2 (`2026122106` RPC + `db.ts`) |
| `party_contacts` | `2026121503` | Yes | Yes | No | No | Wave 2 (`2026122106` RPC + `db.ts`) |

### 3. Inventory, Products & Warehouses (8 Tables)

| Table | Source Migration | `.invbak` | `.json` | `.csv` | `.vyb` | FK Order & Notes |
|---|---|---|---|---|---|---|
| `warehouses` | `20261212` | Yes | Yes | Yes | Yes (remapped `wh_default_01`) | Wave 1; `2026122106` removes broken `contact_number` col |
| `products` | `20261212` | No | No | No | No | Legacy unused alias (`items` is canonical) |
| `items` | `20261212` | Yes | Yes | Yes | Yes (`kb_items`) | Wave 2 |
| `product_batches` | `20261212` | Yes | Yes | Yes | Partial (`kb_item_stock_tracking`) | Wave 2; `2026122106` uses real base schema cols (`quantity`, `mrp`, `unit_cost`) |
| `stock_movements` | `20261212` | Yes | Yes | Yes | Yes | Wave 4 |
| `inventory_valuation_layers` | `supabase_inventory_schema.sql` + `2026122103` | Yes | Yes | Yes | Yes | Wave 4; collected & restored in `2026122106` + `db.ts` |
| `stock_transfers` | `20261212` | Yes | Yes | Yes | No | Wave 4 |
| `stock_adjustments` | `20261212` | Yes | Yes | Yes | No | Wave 4 |

### 4. Sales, Purchases, Expenses & Sequences (4 Tables)

| Table | Source Migration | `.invbak` | `.json` | `.csv` | `.vyb` | FK Order & Notes |
|---|---|---|---|---|---|---|
| `invoices` | `20261212` (+`2026122103`) | Yes | Yes | Yes | Yes (`kb_transactions`) | Wave 3; preserves `invoice_mode`, `warehouse_id`, `warehouse_name`, GST cols (`branch_id` restored via sequential `db.ts` cloud push; RPC omits `branch_id` to avoid pre-`customer_branches` trigger mismatch) |
| `invoice_items` | `20261212` (+`2026122103`, `2026122104`) | Yes | Yes | Yes (nested) | Yes (`kb_lineitems`) | Wave 3; preserves `warehouse_id`, `entry_mode`, `entered_line_total` |
| `expenses` | `20261212` (+`2026122002`) | Yes | Yes | Yes | Yes | Wave 3 |
| `document_number_sequences` | `20261215025` | No | No | No | No | Sequences derive/advance from restored `invoices` numbers (`resolveMaxSequence`) |

### 5. Accounting, Periods & Payments (6 Tables)

| Table | Source Migration | `.invbak` | `.json` | `.csv` | `.vyb` | FK Order & Notes |
|---|---|---|---|---|---|---|
| `accounting_periods` | `20261212` | Yes | Yes | Yes | No | Wave 1 (`db.ts` + RPC) |
| `accounts` | `20261212` | Yes | Yes | Yes | Yes (Default COA + `kb_other_accounts`) | Wave 1; `vyb_oa_*` materialized cleanly |
| `journal_entries` | `20261212` | Yes | Yes | Yes | Yes | Wave 3 |
| `journal_lines` | `20261212` | Yes | Yes | Yes (nested) | Yes | Wave 3; zero broken `vyb_oa_*` or `acc_4010` FK refs |
| `payment_vouchers` | `20261212` | Yes | Yes | Yes | Yes (`kb_transactions` Payment In/Out) | Wave 3 |
| `payment_allocations` | `20261212` | Yes | Yes | Yes (nested) | Yes (`kb_txn_links`) | Wave 3; `2026122106` & `db.ts` restore allocations (fixes P0 loss) |

### 6. Banking & Reconciliation (7 Tables)

| Table | Source Migration | `.invbak` | `.json` | `.csv` | `.vyb` | FK Order & Notes |
|---|---|---|---|---|---|---|
| `bank_accounts` | `20261212` | Yes | Yes | Yes | Yes (`kb_accounts`) | Wave 1 |
| `cash_accounts` | `20261212` | Yes | Yes | Yes | Yes | Wave 1 |
| `fund_transfers` | `20261212` | Yes | Yes | Yes | Partial | Wave 4 |
| `cheque_records` | `20261212` | Yes | Yes | Yes | Yes (`kb_cheque_status`) | Wave 4 |
| `bank_statements` | `20261212` | Yes | Yes | No | No | Wave 4 |
| `bank_statement_lines` | `20261212` | Yes | Yes | No | No | Wave 4; `2026122106` & `db.ts` restore lines (fixes P0 loss) |
| `bank_reconciliations` | `20261212` | Yes | Yes | No | No | Wave 4 |

### 7. GST Compliance Workbench & Master Tables (17 Tables)

| Table | Source Migration | `.invbak` | `.json` | `.csv` | `.vyb` | Notes |
|---|---|---|---|---|---|---|
| `hsn_master`, `sac_master`, `hsn_sac_import_batches`, `gst_state_codes`, `gst_supply_categories` | `20261214`, `2026121801` | No (Global statutory seed) | No | No | Audit lookup only (`hsn_master`) | Global statutory reference data; restored invoices recompute GSTR reports cleanly |
| `gst_rate_master`, `gst_rate_history`, `business_gst_registrations`, `business_lut_records`, `gst_return_periods`, `gst_return_drafts`, `gstr2b_import_batches`, `gstr2b_lines`, `gstr2b_reconciliation_matches`, `gst_challans`, `eway_bill_preparations`, `gst_document_files` | `2026121801`, `2026122001` | No (Phase 8+ GST Workbench export scope) | No | No | No | Core taxable invoices/purchases/expenses driving GST returns ARE restored in Wave 3 |

### 8. Client Portal Collaboration (7 Tables)

| Table | Source Migration | `.invbak` | `.json` | `.csv` | `.vyb` | Notes |
|---|---|---|---|---|---|---|
| `client_business_access`, `staff_client_assignments`, `document_requests`, `client_documents`, `portal_tasks`, `portal_comments`, `portal_notifications` | `2026121505` | No | No | No | No | Portal collaboration workflows stay scoped to live tenant access control |

### 9. Sync, Auth OTP, Audit & Operational Tables (11 Tables)

| Table | Source Migration | `.invbak` | `.json` | `.csv` | `.vyb` | Notes |
|---|---|---|---|---|---|---|
| `audit_events`, `backup_history`, `vyb_id_mappings`, `idempotency_keys`, `phone_otp_challenges`, `password_reset_otps`, `device_push_tokens`, `sync_devices`, `sync_outbox_log`, `sync_conflicts`, `sync_checkpoints` | `20261212`-`2026121702`, root `supabase_sync_schema.sql` | No (Excluded by security/operational design; `backup_history` & `audit_events` log new entries per export/restore) | No | No | `idMappingsCount` reported on import | Credentials, OTPs, push tokens & transient sync state are intentionally excluded |
