# Vyapar `.vyb` Reference File Structural Analysis

**Reference Fixture:** Supplied read-only `.vyb` backup file (`dkindiarubberworks1696772582090_13-12-2026_17.04.41.vyb`, treated strictly read-only; no private business records exposed).

---

## 1. Outer Container Specification

- **Container Type:** PKZIP compressed archive (`PK\x03\x04` signature).
- **Archive Size:** `160,529` bytes compressed.
- **Entries Observed (2):**
  1. `Html/` — Directory entry (`0` bytes, `isDirectory: true`).
  2. `<company_slug><epoch_ms>.vyp` — Compressed SQLite 3 database (`160,241` bytes compressed, `974,848` bytes uncompressed, compression ratio ~`6.08:1`).
- **Security Checks Validated:**
  - Zero path traversal sequences (`..`, leading `/` or `\`).
  - Central Directory entry count matches `2` (well below max 100 cap).

---

## 2. Internal `.vyp` SQLite Database Metadata

| Property | Observed Value |
|---|---|
| Format Header | `SQLite format 3\0` |
| `PRAGMA user_version` | `111` |
| `PRAGMA schema_version` | `206` |
| `PRAGMA page_size` | `4096` bytes |
| `PRAGMA encoding` | `UTF-8` |
| `PRAGMA integrity_check` | `ok` |
| `PRAGMA foreign_key_check` | `0` constraint violations |
| `ops_logs` Runtime Metadata | `platform=1`, `app_version="33.0.0"`, `db_version="111"`, `operation=4` |
| `android_metadata` | `locale="en_US"` |

---

## 3. SQLite Object Inventory (`129` Total Objects)

- **Tables:** `91` (including internal SQLite objects `sqlite_sequence`, `sqlite_stat1`, and FTS3 virtual table shadow tables `kb_fts_vtable*`).
- **Views:** `1` (`app_txn_reconciliation_view` — `UNION ALL` across `kb_transactions`, `kb_bank_adjustments`, `kb_paymentTypes`, `item_mfg_assembly_additional_costs`, `kb_cheque_status`, `loan_transactions`, `journal_entry`).
- **Indexes:** `37` (including `index_transaction_txn_type` on `kb_transactions(txn_type)` and autoindexes).
- **Triggers:** `0`.

---

## 4. Non-Empty Tables Observed (`36` Tables)

| Table Name | Row Count | Domain |
|---|---:|---|
| `kb_firms` | 1 | Business profile, GSTIN, prefixes, primary bank details |
| `kb_settings` | 289 | Application preferences (`VYAPAR.*` configuration flags) |
| `kb_prefix` | 41 | Invoice number prefix series (`prefix_txn_type`, `prefix_value`) |
| `kb_names` | 29 | Parties (customers, suppliers, expense categories via `name_type`) |
| `kb_address` | 22 | Structured addresses linked via `name_id` (`address_type=2`) |
| `kb_party_groups` | 1 | Party group lookup |
| `kb_items` | 1 | Item master including `item_hsn_sac_code`, prices, tax ID, base unit |
| `kb_item_units` | 29 | Standard UOM dictionary (`BAGS`, `BOX`, `KGS`, `NOS`, `PCS`, etc.) |
| `kb_item_units_mapping` | 8 | Secondary UOM conversion factors (`Kg<->Gm`, `Ltr<->Ml`, `Dzn<->Pcs`, etc.) |
| `kb_tax_code` | 33 | GST slabs (`GST@0%`..`GST@40%`, `CGST`, `SGST`, `IGST`, `Exempted`) |
| `kb_tax_mapping` | 16 | Maps composite `GST@X%` group IDs (`tax_code_type=1`) to CGST + SGST IDs |
| `kb_extra_charges` | 3 | Extra charges configuration (shipping/packing charges, SAC & tax refs) |
| `tds_tax_rates` | 5 | Standard TDS tax rate definitions |
| `kb_paymentTypes` | 2 | `CASH` (`id=1`), `CHEQUE` (`id=2`) payment instruments |
| `kb_payment_terms` | 5 | Default credit days templates |
| `terms_and_conditions` | 7 | Saved invoice T&C clauses |
| `tnc_txn_type_mapping` | 7 | Links T&C clauses to transaction types |
| `kb_transactions` | 280 | Operational vouchers (`txn_type=1`, `txn_sub_type=1`, `txn_status=1`, `txn_tax_inclusive=2`) |
| `kb_lineitems` | 280 | Transaction line items with historical tax amounts (`tax_id` IDs `20`, `21`, `24`) |
| `txn_payment_mapping` | 280 | Payment settlement bridge (`payment_id`, `txn_id`, `amount`) |
| `other_accounts` | 42 | Standard Vyapar Chart of Accounts categories |
| `chart_of_accounts_mapping` | 42 | Hierarchical COA tree (`parent_id -> foreign_account_id`) |
| `kb_custom_fields` | 6 | Custom transaction field slots |
| `kb_txn_message_config` | 189 | SMS/WhatsApp message templates per `txn_type` (`-405`, `1..83`) |
| `audit_trails` | 253 | Transaction edit changelog history |
| `recycle_bin` | 4 | Soft-deleted transaction JSON snapshots |
| `urp_users` | 7 | User permissions / local user roles |
| `urp_activity` | 286 | User resource audit activity log |
| `ops_logs` | 1 | App/DB version & sync telemetry (`user_version = 111`) |
| `android_metadata` | 1 | SQLite locale setting |
| `kb_fts_vtable*` (4) | 575 | Full-text search shadow index over parties & transactions |
| `sqlite_sequence` / `sqlite_stat1` | 65 | Internal SQLite engine metadata |

---

## 5. Arithmetic & Tax Snapshot Semantics Observed

- In `kb_transactions` (`txn_tax_inclusive = 2`, exclusive pricing):
  - `lineitem.total_amount ≈ quantity * priceperunit + lineitem_tax_amount - lineitem_discount_amount`.
  - Invoice grand total equals `txn_cash_amount + txn_balance_amount` (accounting for `txn_round_off_amount`, e.g., `+0.40` rounding `10997.60` up to `10998.00`).
- `lineitem_tax_id` determines tax treatment:
  - `tax_code_type = 1` (`GST@12%` [`id=20`], `GST@18%` [`id=24`]) &rarr; intrastate **CGST + SGST** (mapped 50/50 via `kb_tax_mapping`).
  - `tax_code_type = 0, tax_rate_type = 3` (`IGST@18%` [`id=21`]) &rarr; interstate **IGST**.
- `txn_tax_id` on header rows is `NULL` across all 280 sample transactions because GST is computed and stored per-line in `kb_lineitems`.

---

## 6. Version & Evolution Warning

- Schema `user_version = 111` reflects one observed Vyapar release (`app_version = 33.0.0`). Older or newer `.vyb` backups may differ in `user_version`, column additions, or `txn_type` mappings. The Bazaar-Guru `.vyb` adapter registry validates `user_version === 111` and rejects unknown versions cleanly rather than guessing undocumented layouts.
