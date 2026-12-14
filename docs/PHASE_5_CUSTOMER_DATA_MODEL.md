# Phase 5 Customer Data Model

## Distinct Concepts Modeled in Bazaar-Guru

1. **Customer / Party (`public.parties`)**: Primary legal or commercial customer/supplier identity. Preserves existing IDs, financial balances, and opening balances.
2. **Parent Customer (`parent_party_id` = NULL, `party_kind` = `parent_group`)**: A top-level customer entity that groups related child customers. Not automatically treated as a single legal entity.
3. **Child Customer (`parent_party_id` -> `parties.id`, `party_kind` = `child_entity`)**: An independent customer or legal subsidiary/division linked beneath one parent customer. Maximum hierarchy depth is strictly 1 parent level.
4. **Customer Group (`public.customer_groups`, `public.customer_group_members`)**: Commercial segmentation (e.g., Retail, Distributors, OEM). Never alters legal ownership, parent-child links, or accounting ledger attribution.
5. **Customer Branch (`public.customer_branches`)**: Physical or operational site belonging to a single customer (`party_id`). A branch does not automatically imply a separate GST registration.
6. **Party GST Registration (`public.party_gst_registrations`)**: Tax registration record scoped to a business and linked to a customer (`party_id`) and optional branch (`branch_id`). Preserves primary, inactive, cancelled, and historical GSTINs separately from HSN/SAC codes.
7. **Contact Person (`public.party_contacts`)**: Individual stakeholder tied to a customer (`party_id`) and optional branch (`branch_id`).
8. **Dual-Role Parties (`dual_role`)**: Single party identity acting as both customer and supplier without creating duplicate records.
