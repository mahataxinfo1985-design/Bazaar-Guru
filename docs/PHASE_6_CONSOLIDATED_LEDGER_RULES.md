# Phase 6 Consolidated Ledger Rules

- Calling `buildHierarchicalLedger` with `scope: 'parent_consolidated'` resolves the exact family set `{rootParent} U {directChildren}` (guaranteed max depth 1 by Phase 5).
- Transactions are deduplicated strictly by canonical ID (`inv:<id>`, `pv:<id>`, `jrn:<entryId>:<lineId>`) before balance accumulation.
- Non-accounting memos (`Proforma Invoice`, `Delivery Challan`, `Purchase Order`) and cancelled/deleted documents are excluded.
- Direct parent invoices/payments are tracked under the parent entity without masking or inflating child entity transactions.
