# Phase 5 Customer Hierarchy Rules & Invariants

## Structural Rules Enforced in SQL Triggers & `CustomerHierarchyService`

1. **Maximum 1 Parent Level**: A child customer cannot be assigned as a parent of another customer (`HIERARCHY_MAX_DEPTH`), and an existing parent that already owns children cannot be attached under another parent (`HIERARCHY_CYCLE_OR_DEPTH`).
2. **No Self-Parenting or Cycles**: Enforced via SQL `CHECK (parent_party_id <> id)`, `guard_party_hierarchy()`, and service pre-validation.
3. **Same-Business Isolation**: Cross-business parent links, group memberships, branch associations, and contact links are rejected in both SQL triggers and Express middleware.
4. **Delete Protection**: Deleting a parent with children throws `409 PARENT_HAS_CHILDREN`. Deleting a party or branch with historical invoices is blocked in favor of `inactive` status / branch archival (`archiveBranch`), preserving historical invoice attribution.
5. **Vyapar `.vyb` Mapping**: `vyaparV111Adapter.ts` imports `kb_party_groups` exclusively into independent `customerGroups` / `customerGroupMembers` without fabricating parent-child relationships.
