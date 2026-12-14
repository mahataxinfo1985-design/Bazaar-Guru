# Phase 6 Accounting Attribution & Snapshot Design

- Every posted invoice (`invoices`), receipt/payment (`payment_vouchers`), and journal entry (`journal_entries`, `journal_lines`) captures immutable attribution snapshots (`parent_party_id_snapshot`, `branch_id`, `gst_registration_id`, `billed_gstin_snapshot`, `billed_address_snapshot`, `billed_state_snapshot`, `financial_year`) at posting time via `buildImmutableInvoiceAttribution()` and SQL trigger `guard_invoice_hierarchy_attribution()`.
- Editing a customer's branch address, primary GSTIN, or parent relationship in Phase 5 master tables never rewrites historical invoice snapshots.
- Cross-business or cross-party `branch_id` / `gst_registration_id` attributions are blocked by `guard_invoice_hierarchy_attribution()`.
