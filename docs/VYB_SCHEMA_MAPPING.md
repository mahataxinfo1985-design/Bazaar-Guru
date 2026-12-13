# Vyapar `.vyb` (Schema v111) to Bazaar-Guru Schema Mapping

This document specifies the exact relational mapping between Vyapar SQLite `.vyp` tables (`user_version = 111`) and Bazaar-Guru destination models (`BusinessBackupV3` & PostgreSQL/Supabase schema).

---

## 1. Identity & Relationship Preservation Strategy

Every imported Vyapar integer primary key is translated deterministically into a collision-safe Bazaar-Guru text identifier and recorded in `vyb_id_mappings`:

`source_system ("vyapar_vyb") + source_schema_version (111) + source_table + source_record_id → destination_table + destination_record_id`

Dependency-ordered ingestion order:
1. `kb_firms` & `kb_settings` &rarr; `businesses` / `BusinessProfile` & `CompleteBusinessSettings`
2. `kb_item_units`, `kb_item_categories`, `kb_tax_code` &rarr; in-memory lookup dictionaries
3. `kb_paymentTypes`, `kb_bank_accounts` &rarr; `bank_accounts`, `cash_accounts`
4. `other_accounts`, `chart_of_accounts_mapping` &rarr; `accounts`
5. `kb_names`, `kb_address` &rarr; `parties`
6. `kb_items` &rarr; `items` + opening `stock_movements`
7. `kb_transactions`, `kb_lineitems`, `txn_payment_mapping` &rarr; `invoices`, `invoice_items`, `payment_vouchers`, `expenses`
8. `journal_entry`, `journal_entry_line_items` &rarr; `journal_entries`, `journal_lines`
9. `kb_cheque_status` &rarr; `cheque_records`

---

## 2. Detailed Table-by-Table Mapping

### 2.1 `kb_firms` & `kb_settings` &rarr; `BusinessProfile` / `public.businesses`

| Source Table & Columns | PK / FK | Destination Fields | Transformation / Defaults | Unsupported / Notes |
|---|---|---|---|---|
| `kb_firms.firm_id` | PK | `profile.id` / mapping ID | Mapped via `vyb_biz_<firm_id>` | Multi-firm support imports primary firm (`firms[0]`) cleanly |
| `kb_firms.firm_name` | — | `profile.name` | Direct string | — |
| `kb_firms.firm_gstin_number` | — | `profile.gstin` | Direct string; PAN derived chars 3..12 if valid | — |
| `kb_firms.firm_address` / `VYAPAR.USERADDRESS` | — | `profile.address` | Prefers `firm_address`, falls back to `kb_settings` | — |
| `kb_firms.firm_state` | — | `profile.state` | Defaults to `'Maharashtra'` if blank | — |
| `kb_firms.firm_phone` / `firm_phone_secondary` | — | `profile.phone` | Primary phone preferred | Secondary phone omitted if primary present |
| `kb_firms.firm_email` | — | `profile.email` | Direct string | — |
| `kb_firms.firm_bank_name`, `firm_bank_account_number`, `firm_bank_ifsc_code`, `firm_upi_bank_account_number` | — | `profile.bankName`, `bankAccount`, `bankIFSC`, `upiId` | Direct mapping | `firm_logo` / `firm_signature` integer BLOB FKs skipped if binary images absent |
| `kb_settings` (`VYAPAR.GSTENABLED`, `VYAPAR.TERMSANDCONDITIONS`, `VYAPAR.HSNSACENABLED`, etc.) | PK `setting_id` | `CompleteBusinessSettings.taxGst`, `termsTemplate` | Boolean `'1'/'0'` parsed cleanly | Print column ratio settings not mirrored to UI |

### 2.2 `kb_names` + `kb_address` &rarr; `Party` / `public.parties`

| Source Columns | PK / FK | Destination Fields | Transformation / Rules | Loss / Notes |
|---|---|---|---|---|
| `kb_names.name_id` | PK | `party.id` (`vyb_party_<id>`) | If `name_type === 2`, routes to expense categories lookup instead of `parties` | Prevents Vyapar expense categories polluting Customer/Supplier directory |
| `kb_names.full_name` | — | `party.name` | Required string | — |
| `kb_names.phone_number`, `email`, `name_gstin_number` | — | `party.phone`, `email`, `gstin` | Preserved verbatim | — |
| `kb_names.address`, `kb_address(address_type=1)` | FK `name_id` | `party.billingAddress` | Falls back to `profile.state` if blank | — |
| `kb_names.name_shipping_address`, `kb_address(address_type=2)` | FK `name_id` | `party.shippingAddress` | Preserved when present | — |
| `kb_names.name_state` | — | `party.state` | Falls back to shipping address state or business state | — |
| `kb_names.amount` | — | `party.outstandingBalance`, `openingBalance` | Numeric balance preserved | `name_customer_type` + transaction directions determine `'customer'` vs `'supplier'` |

### 2.3 `kb_items` + `kb_item_units` + `kb_item_categories` &rarr; `Item` / `public.products`

| Source Columns | PK / FK | Destination Fields | Transformation / Rules | Notes |
|---|---|---|---|---|
| `kb_items.item_id` | PK | `item.id` (`vyb_item_<id>`) | Mapped ID | — |
| `kb_items.item_name`, `item_code`, `item_description` | — | `name`, `sku`, `description` | `item_type=2` -> `'service'`, else `'goods'` | — |
| `kb_items.base_unit_id` | FK `kb_item_units` | `item.unit` | Resolved to `unit_short_name` uppercase (default `'PCS'`) | Secondary unit conversions (`kb_item_units_mapping`) noted in warnings |
| `kb_items.item_hsn_sac_code` | — | `item.hsnCode` | **Preserved verbatim;** audited against `HsnRepository` without failing historical import | Unknown/missing codes flagged in `hsnAudit` |
| `kb_items.item_sale_unit_price`, `item_purchase_unit_price`, `item_mrp`, `item_wholesale_price` | — | `unitPrice`, `purchasePrice`, `mrp`, `wholesalePrice` | Numeric | — |
| `kb_items.item_tax_id` | FK `kb_tax_code` | `item.gstRate` | Tax rate resolved from `kb_tax_code.tax_rate` | — |
| `kb_items.item_stock_quantity`, `item_min_stock_quantity` | — | `stockQty`, `openingStock`, `minStockLevel` | Creates opening `StockMovement` if physical goods `qty > 0` | `item_catalogue_*` storefront fields reported in `unmappedFields` |

### 2.4 `kb_transactions` + `kb_lineitems` &rarr; `Invoice`, `InvoiceItem`, `PaymentVoucher`, `Expense`

| Source Column | PK / FK | Destination Field | Transformation Rules | Notes |
|---|---|---|---|---|
| `kb_transactions.txn_id` | PK | `invoice.id` / `voucher.id` / `expense.id` | Routed by `txn_type` (`1` Sale, `2` Purchase, `3` Payment-In, `4` Payment-Out, `5` Expense, `6/23` Credit Note, `7/24` Debit Note, `27` Proforma, `28` Challan, `29` PO) | — |
| `txn_invoice_prefix` + `txn_prefix_id` + `txn_ref_number_char` | FK `kb_prefix` | `invoice.invoiceNumber` | Prefix resolved from `kb_prefix` or `txn_invoice_prefix` concatenated with ref char | Preserves historical invoice numbering verbatim |
| `txn_date`, `txn_due_date` | — | `invoice.date`, `invoice.dueDate` | Normalized to `YYYY-MM-DD` | — |
| `txn_name_id` | FK `kb_names` | `invoice.partyId` | Translated via `partyIdLookup` | — |
| `txn_cash_amount`, `txn_balance_amount` | — | `amountReceived`, `balanceDue`, `grandTotal = cash + balance` | Historical snapshot totals preserved without GST recalculation | — |
| `txn_status` | — | `invoice.status` | `4` -> `'Cancelled'`, otherwise `'Active'` | `balanceDue = 0` when Cancelled |
| `kb_lineitems.lineitem_id`, `item_id` | PK / FK | `invoiceItem.id`, `itemId`, `name`, `hsnCode` | Linked via `itemIdLookup` | Line HSN audited without mutating snapshot |
| `kb_lineitems.lineitem_tax_amount`, `lineitem_tax_id` | FK `kb_tax_code` | `cgst`, `sgst`, `igst`, `gstRate`, `taxableValue = total_amount - lineitem_tax_amount` | `tax_rate_type === 3` (IGST) or interstate place-of-supply allocates full tax to `igst`; intrastate splits `cgst` & `sgst` 50/50 cleanly | Exact historical tax values retained |
| `kb_lineitems.lineitem_batch_number`, `lineitem_expiry_date`, `lineitem_manufacturing_date` | — | `batchNumber`, `expiryDate`, `manufacturingDate` | Direct date normalization | — |

### 2.5 Payment Accounts, Banking & Accounting

| Source Table | Destination | Notes |
|---|---|---|
| `kb_paymentTypes` (`BANK`), `kb_bank_accounts` | `bankAccounts` | Maps account number, IFSC, UPI ID, opening balance |
| `kb_paymentTypes` (`CASH`) | `cashAccounts` | Maps Cash register opening balance |
| `kb_cheque_status` | `chequeRecords` | Status `1` -> `'cleared'`, else `'received'` |
| `other_accounts`, `chart_of_accounts_mapping` | ID mappings + default COA | Bazaar-Guru COA seeded cleanly; Vyapar accounts tracked in `idMappings` |
| `journal_entry`, `journal_entry_line_items` | `journalEntries` | `amount_type=1` -> `debit`, `amount_type=2` -> `credit` |

---

## 3. Explicitly Unmapped Tables & Fields (Reported on Every Import)

Non-empty tables not imported directly into business ledgers are reported in `VybImportResult.unmappedTables`:
- `audit_trails` (Vyapar internal revision diffs)
- `recycle_bin` (soft-deleted transaction JSON blobs)
- `kb_txn_message_config` (SMS/WhatsApp notification templates)
- `urp_users`, `urp_activity` (Vyapar legacy local device roles & activity feed)
- `ops_logs` (sync telemetry)
- `kb_custom_fields`, `kb_extra_charges`, `tds_tax_rates`, `kb_payment_terms`, `terms_and_conditions` (reported as unmapped lookup tables unless needed for future phases)
- Government portal fields (`txn_irn_number`, `txn_einvoice_qr`, `txn_eway_bill_number`) are intentionally excluded in Phase 1.
