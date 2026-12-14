# Phase 6 Financial Invariants

1. **Zero Double-Counting**: Canonical transaction ID sets guarantee a branch invoice is counted once at branch scope, once at child scope, and once at parent consolidated scope.
2. **Proforma / Draft Exclusion**: Proforma invoices, delivery challans, purchase orders, and cancelled invoices never affect receivable balances or ageing totals.
3. **Immutable Invoice Tax Snapshots**: `billed_gstin_snapshot`, `billed_address_snapshot`, and `billed_state_snapshot` remain frozen after invoice creation.
4. **Concurrency Safety**: `check_hierarchical_credit_with_lock` serializes credit exposure checks per customer/branch family under `FOR UPDATE`.
5. **Indian FY Fidelity**: Financial years follow April 1 to March 31 consistently across SQL triggers and TypeScript engines.
