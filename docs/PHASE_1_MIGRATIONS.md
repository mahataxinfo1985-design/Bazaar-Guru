# Phase 1H: Database Migrations Guide & Rollback Procedures

**Project:** Bazaar-Guru (`invoicepro`)  
**Migration Directory:** `supabase/migrations/`  
**Deployment Status:** **Prepared Locally — NOT Executed Against Production** (manual operator verification required before production push).

---

## 1. Execution Order (`supabase/migrations/`)

Run migrations strictly in lexicographical timestamp order:

1. `20261212_phase1_base_schema.sql` *(Idempotent Bootstrap)*
   - Creates core tables (`profiles`, `businesses`, `business_members`, `parties`, `warehouses`, `products`, `items`, `stock_*`, `invoices`, `invoice_items`, `bank_*`, `cash_accounts`, `fund_transfers`, `cheque_records`, `accounting_periods`, `accounts`, `journal_*`, `payment_*`, `expenses`, `business_documents`, `audit_events`, `sync_*`) using `CREATE TABLE IF NOT EXISTS`, plus storage buckets (`ON CONFLICT DO NOTHING`).
   - Safe on both completely empty remote projects and existing partial schemas.
2. `20261213_hsn_master_and_vyb.sql` *(Existing)*
   - Creates `vyb_id_mappings` and `backup_history`.
3. `20261214_hsn_sac_master_tables.sql` *(Existing)*
   - Creates `hsn_master`, `sac_master`, `hsn_sac_import_batches`, revokes client DML on HSN/SAC masters, adds `item_type`/`sac_code`/`classification_description` to `items` & `invoice_items`.
4. `2026121401_phase1_roles_and_actor_columns.sql`
   - Adds `legacy_role_before_phase1`, `invited_by`, `revoked_at`, `revoked_by`, `updated_at` to `business_members`.
   - Preserves existing non-canonical roles and maps legacy values (`salesperson -> sales_staff`, `administrator -> admin`, etc.) safely before enforcing `chk_business_members_canonical_role` & `chk_business_members_revocation_active`.
   - Adds `created_by` / `updated_by` columns to `parties`, `items`, `products`, `invoices`, `payment_vouchers`, `expenses`, `bank_accounts`, `warehouses` plus authorization indexes.
5. `2026121402_phase1_security_definer_helpers_and_membership_rls.sql`
   - Replaces `is_business_member(UUID)` and adds `get_business_role(UUID)`, `is_business_owner(UUID)`, `has_business_role(UUID, TEXT[])` with `SET search_path = public, auth` and `REVOKE ALL FROM PUBLIC`.
   - Installs `guard_business_member_mutation()` trigger and replaces `members_insert` self-join hole with `bm_select`, `bm_insert`, `bm_update`, `bm_delete`.
6. `2026121403_phase1_business_ownership_and_provisioning.sql`
   - Protects `businesses` via `guard_businesses_owner_change()` trigger + `businesses_select/insert/update/delete` policies.
   - Adds `validate_profile_active_business()` trigger on `profiles`.
   - Updates `handle_new_user()` (preserving first-time business creation while supporting `skip_default_business` / `invite_token` metadata for Phase 3) and adds `create_business_with_owner(p_name)` RPC.
7. `2026121404_phase1_tenant_and_audit_rls.sql`
   - Drops legacy `*_all` and `OR business_id = auth.uid()` policies across all tenant tables and replaces them with role-checked operation policies.
   - Locks `audit_events` to append-only (`SELECT` for `owner/admin/accountant`, `INSERT` where `user_id = auth.uid()`, `REVOKE UPDATE, DELETE, TRUNCATE FROM anon, authenticated`).
   - Secures `storage.objects` policies across `business-logos`, `business-documents`, `invoice-attachments`, `expense-receipts`.

---

## 2. Rollback Procedures

- **Always take a pre-migration snapshot/dump (`pg_dump`) in staging/production before applying.**
- **`2026121404` rollback:** Restore previous `*_all` policies via SQL backup if an emergency client compatibility issue arises (not recommended due to role bypass risk), and `GRANT UPDATE, DELETE ON public.audit_events TO authenticated` only if reversing audit immutability.
- **`2026121403` rollback:** `DROP TRIGGER trg_guard_businesses_owner ON public.businesses; DROP TRIGGER trg_validate_profile_active_business ON public.profiles; DROP FUNCTION public.create_business_with_owner(TEXT);` and restore previous `handle_new_user()`.
- **`2026121402` rollback:** `DROP TRIGGER trg_guard_business_member_mutation ON public.business_members;` and restore prior RLS policies.
- **`2026121401` rollback:**
  ```sql
  ALTER TABLE public.business_members DROP CONSTRAINT IF EXISTS chk_business_members_canonical_role;
  UPDATE public.business_members SET role = legacy_role_before_phase1 WHERE legacy_role_before_phase1 IS NOT NULL;
  ```
- **Schema Master Sync Note:** `supabase/all_migrations.sql` has also been synchronized with these hardened definitions for fresh greenfield manual setups.

---

## 3. Manual Deployment Checklist

1. Run ordered migrations in a **staging** Supabase project first (via Supabase CLI `supabase db push` or SQL Editor in order `20261212` -> `2026121404`).
2. Seed `hsn_master` & `sac_master` from `HSN_SAC.xlsx` using `server/hsn/supabaseHsnImporter.ts`.
3. Provision membership rows (`businesses`, `business_members`, `profiles.active_business_id`) for the 3 existing `auth.users` accounts (`handle_new_user` runs only on *new* signups, so existing pre-migration auth accounts need backfill).
4. Verify live RLS behavior with two separate non-privileged user JWTs (negative self-join, viewer write denial, cross-tenant denial) before enabling production traffic.
