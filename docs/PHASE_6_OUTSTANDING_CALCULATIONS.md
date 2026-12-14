# Phase 6 Outstanding Calculations

- SQL Views (`v_party_receivable_canonical`, `v_parent_consolidated_receivables`) and TypeScript engine `computeHierarchicalOutstanding()` compute net receivables purely from canonical source documents:
  `Net Receivable = Signed Opening + Posted Debits (Invoices/Debit Notes) - Posted Credits (Credit Notes/Receipts)`.
- Stored `parties.outstanding_balance` summary values are never summed on top of transactional totals.
- Identity verified in automated tests: `parentStandaloneReceivable + childrenTotalReceivable === consolidatedNetReceivable`.
