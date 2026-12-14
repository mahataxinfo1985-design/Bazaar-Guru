# Phase 6 Branch Ledger Design

- Physical branches (`customer_branches`) can receive direct invoice and payment voucher attributions via `branch_id`.
- `buildHierarchicalLedger({ filter: { scope: 'branch', partyId, branchId } })` isolates all active non-proforma invoices, credit/debit notes, and completed payment vouchers attributed to `branchId`.
- Entity-level unallocated transactions are reported explicitly inside `computeHierarchicalOutstanding().unallocatedToBranchNet` so sums across branches plus unallocated equal the customer entity total cleanly.
- Master opening balances remain at the legal entity level (`scope !== 'branch'`) rather than being arbitrarily split across branches.
