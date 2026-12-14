# Phase 5 Database Schema (`2026121503_phase5_customer_hierarchy.sql`)

## Migration Summary (Prepared Locally — Not Deployed Remotely)

- Extended `public.parties` with `parent_party_id TEXT REFERENCES public.parties(id) ON DELETE RESTRICT`, `legal_name`, `display_name`, `party_kind` (`standalone | parent_group | child_entity`), `registration_type`, `pan`, `status` (`active | inactive`), and `dual_role`.
- Created normalized tables with strict `business_id` tenancy, triggers, and `ROW LEVEL SECURITY`:
  - `public.customer_groups` (`uq_customer_group_biz_name`)
  - `public.customer_group_members` (`uq_customer_group_member`, `trg_guard_cgm_biz`)
  - `public.customer_branches` (`uq_branch_party_code`, `trg_guard_branch_biz`)
  - `public.party_gst_registrations` (`uq_party_gst_biz_gstin`, `chk_gstin_state_prefix`, `trg_guard_gst_reg_biz`)
  - `public.party_contacts` (`trg_guard_contact_biz`)
- Added `guard_party_hierarchy()` trigger preventing self-parenting, cross-business parents, >1 parent level, and circular parentage.
- Added idempotent legacy backfill populating `legal_name`/`display_name`, extracting primary GST registrations, and creating primary contacts without fabricating parent links or converting shipping addresses into branches.
