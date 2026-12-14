# Phase 6 Hierarchical Ageing Reports

- Implemented in `computeHierarchicalAgeingReport()` and exposed via `GET /api/accounting/hierarchy/ageing` plus the `Customer Hierarchy & Ageing` tab in `ReportsView`.
- Supports `groupBy` modes: `party`, `parent_consolidated`, `branch`, and `customer_group`, with `asOfDate` (`YYYY-MM-DD`) and Indian Financial Year (`YYYY-YY`) filtering (`Apr 1 – Mar 31`).
- Buckets match `ageingService`: `Current (0)`, `1-30 Days`, `31-60 Days`, `61-90 Days`, and `90+ Days`, deduplicated by canonical invoice ID.
