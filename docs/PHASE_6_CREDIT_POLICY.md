# Phase 6 Configurable Credit Policy

- `parties.credit_policy` supports `'parent_consolidated' | 'child_independent' | 'branch_level' | 'both'`.
- `verifyHierarchicalCreditLimit()` and Postgres RPC `check_hierarchical_credit_with_lock()` block:
  1. Transactions to `inactive` customers (`inactive_party`).
  2. Transactions to archived/inactive branches (`inactive_branch`).
  3. Over-limit branch bills under `'branch_level'` or `'both'`.
  4. Over-limit child bills under `'child_independent'` or `'both'`.
  5. Over-limit family consolidated exposure under `'parent_consolidated'` or `'both'`.
- Postgres RPC uses `SELECT ... FOR UPDATE` row locks on the child, parent, and branch records so concurrent invoice submissions cannot race past credit limits.
