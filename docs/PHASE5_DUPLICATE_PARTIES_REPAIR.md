# Phase 5: Duplicate Parties & Name-Linked Records Repair Proposal

> **Data Safety Guarantee:** Bazaar-Guru never automatically merges parties or rewrites historical `party_id` links without explicit operator approval. Both `GET /api/customers/duplicates-report` and `GET /api/customers/migration-preview` operate strictly in **read-only diagnostic mode** (`autoMergedCount: 0`).

---

## 1. What Phase 5 Detects Automatically

`CustomerHierarchyService.getDuplicateAndNameLinkedReport(businessId)` scans each business independently and reports:

1. **Duplicate Party Records (`duplicatePartyGroups`)**
   - Matches normalized **GSTIN**, **PAN**, 10-digit **Phone**, or normalized **Commercial Name** within the same `business_id`.
   - Identifies **cross-role duplicates** (same counterparty created once with `type='customer'` and again with `type='supplier'`) and proposes consolidating them into the canonical oldest `party.id` with `dualRole: true` (`requiresUserApproval: true`).
2. **Name-Linked or Unlinked Financial Records (`nameLinkedOrUnlinkedRecords`)**
   - Scans `invoices`, `payment_vouchers`, and `cheque_records` for:
     - `missing_or_placeholder_party_id` (empty `partyId` or placeholder strings such as `walkin`, `walk-in`, `cash_party`, `cash`, `unknown`)
     - `dangling_party_id` (`partyId` does not exist in `public.parties` for that business)
     - `party_name_mismatch` (`partyName` stored on legacy/migrated voucher differs from `parties[partyId].name` / `legalName`)
   - Suggests `suggestedPartyId` only when there is an unambiguous exact match in the same business, flagged `requiresUserApproval: true`.

---

## 2. Explicit Approval & Repair Workflow (Before Running Any Data Merge)

1. Owner or Admin fetches `GET /api/customers/duplicates-report` for a target business and reviews every proposed mapping (`suggestedCanonicalPartyId`, `suggestedDualRole`, and `suggestedPartyId` per document).
2. Operator verifies GSTIN, PAN, opening balance, and financial statements for both records before signing off.
3. Only after explicit approval in a reviewed repair script or migration transaction:
   - Re-point approved `invoices.party_id`, `payment_vouchers.party_id`, `cheque_records.party_id`, `journal_entries.party_id`, `journal_lines.party_id`, `customer_branches.party_id`, `party_gst_registrations.party_id`, `party_contacts.party_id`, and `customer_group_members.party_id` to `suggestedCanonicalPartyId` inside a single SQL transaction.
   - Set `dual_role = TRUE` on the surviving canonical party if merged across customer & supplier roles.
   - Archive duplicate superseded party row (`status = 'inactive'`) rather than hard-deleting audit history.
   - Log an immutable `audit_logs` entry recording before/after counts and approving user ID.
