# Phase 1A: Database Schema Reconciliation Report

**Project:** Bazaar-Guru (`invoicepro`)  
**Reconciliation Date:** 2026-12-14  
**Scope:** Local SQL Definitions vs. Verified Live Remote Supabase Project (`https://lftbzabnaxvnhbamyhot.supabase.co`)  
**Policy:** Strict read-only inspection; **zero migrations executed against remote production**.

---

## 1. Executive Verification Summary

| Verification Target | Method Used | Verified Status | Findings |
|---|---|---|---|
| **Remote `public.*` Tables (`35` checked)** | Read-only Supabase Admin REST API (`getSupabaseAdmin().from(t).select('*', { count: 'exact' }).limit(1)`) | **Verified Missing Remotely (`PGRST205`)** | Every inspected application table returns `PGRST205: Could not find the table 'public.<name>' in the schema cache`. |
| **Remote PostgREST OpenAPI Spec** | Read-only HTTP `GET /rest/v1/` | **Verified Empty App Schema** | Only `['/', '/rpc/rls_auto_enable']` appear in exposed paths. |
| **Remote Storage Buckets** | Read-only `admin.storage.listBuckets()` | **Verified Existing (4 buckets)** | `business-logos` (public), `business-documents` (private), `invoice-attachments` (private), `expense-receipts` (private). |
| **Remote Supabase Auth Users** | Read-only `admin.auth.admin.listUsers()` | **Verified Active Users (`3`)** | `3` accounts currently exist in `auth.users` — data loss guard requires non-destructive migrations (`CREATE TABLE IF NOT EXISTS`, no resets). |
| **Postgres Catalog (`information_schema`, `pg_policies`, `pg_constraint`, `pg_trigger`, `pg_proc`, `supabase_migrations.schema_migrations`)** | `.env` inspected (variable names only) | **Unverified / Unavailable** | `.env` contains `SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `SUPABASE_SECRET_KEY`, but no `DATABASE_URL` or Supabase CLI access token; Postgres system catalogs are not exposed over PostgREST REST API. |

---

## 2. Local SQL Files Inventory

### Root Legacy Files (Pre-Multi-Business Monolith Drafts — Deprecated)
- `supabase_schema.sql`: Single-user `profiles` (`id = user_id`), `parties` (`business_id -> auth.users`), `items`, `invoices`, `expenses`, `business-assets` storage bucket.
- `supabase_accounting_schema.sql`, `supabase_banking_schema.sql`, `supabase_inventory_schema.sql`, `supabase_sync_schema.sql`: Standalone domain drafts superseded by `supabase/all_migrations.sql`.

### Unified Schema & Ordered Migration Directory (`supabase/`)
- `supabase/all_migrations.sql`: Master relational schema (`profiles`, `businesses`, `business_members`, `is_business_member()`, `parties`, `warehouses`, `products`, `items`, `stock_*`, `invoices`, `invoice_items`, `bank_*`, `cash_accounts`, `fund_transfers`, `cheque_records`, `accounting_periods`, `accounts`, `journal_*`, `payment_*`, `expenses`, `business_documents`, `audit_events`, `sync_*`, `hsn_master`, `sac_master`, `hsn_sac_import_batches`, storage buckets, `handle_new_user()`).
- `supabase/migrations/20261213_hsn_master_and_vyb.sql`: Adds `vyb_id_mappings` and `backup_history`.
- `supabase/migrations/20261214_hsn_sac_master_tables.sql`: Creates `hsn_master`, `sac_master`, `hsn_sac_import_batches`, read-only RLS, revokes client DML on HSN/SAC masters, alters `items` and `invoice_items`.

---

## 3. Local vs. Remote Table Reconciliation Matrix

| Table Group / Object | Defined Locally In | Remote Status (Verified via REST) | Critical Security / Schema Discrepancies Found Locally |
|---|---|---|---|
| `public.profiles` | `all_migrations.sql` | Not deployed (`PGRST205`) | Missing server check preventing arbitrary `active_business_id` pointing to unowned businesses. |
| `public.businesses` | `all_migrations.sql` | Not deployed (`PGRST205`) | `businesses_update` allows ANY member (`viewer` included) to modify `owner_id`, banking, and identity fields. |
| `public.business_members` | `all_migrations.sql` | Not deployed (`PGRST205`) | **CRITICAL:** `members_insert` allows `WITH CHECK (user_id = auth.uid() OR is_business_member(business_id))` (self-join / privilege escalation); role `CHECK` has `'salesperson'` instead of canonical TS roles; lacks `UPDATE`/`DELETE` policies; lacks `invited_by`, `revoked_at`, `revoked_by`. |
| `public.is_business_member(UUID)` | `all_migrations.sql` | Unverified in `pg_proc` | Missing explicit `SET search_path = public, auth`, `REVOKE ALL FROM PUBLIC`, and `revoked_at IS NULL` check. |
| `public.handle_new_user()` | `all_migrations.sql` | Unverified in `pg_trigger` | Unconditionally provisions a new business for every signup without metadata opt-out for future invite flows; lacks `SET search_path`. |
| Financial / Master Tenant Tables (`parties`, `items`, `invoices`, `invoice_items`, `accounts`, `journal_*`, `payment_*`, `bank_*`, `cash_accounts`, `fund_transfers`, `cheque_records`, `expenses`, `warehouses`, `stock_*`, `business_documents`, `sync_*`) | `all_migrations.sql` | Not deployed (`PGRST205`) | All use broad `FOR ALL USING (is_business_member(business_id) OR business_id = auth.uid())`: no role restrictions (viewers can delete invoices), unsafe `business_id = auth.uid()` fallback, missing `created_by`/`updated_by` on most tables. |
| `public.audit_events` | `all_migrations.sql` | Not deployed (`PGRST205`) | Broad `FOR ALL` policy lets ordinary members update/delete audit records; no `SELECT` restriction. |
| `public.vyb_id_mappings`, `public.backup_history` | `20261213_*.sql` | Not deployed (`PGRST205`) | Both contain `OR business_id = auth.uid()` fallback and broad `FOR ALL` policy without role bounds. |
| `public.hsn_master`, `public.sac_master`, `public.hsn_sac_import_batches` | `20261214_*.sql` | Not deployed (`PGRST205`) | Master read-only RLS + DML revocations are properly hardened locally, awaiting remote execution. |
| Storage Objects (`business-logos`, `business-documents`, `invoice-attachments`, `expense-receipts`) | `all_migrations.sql` (buckets only) | Buckets exist remotely | `all_migrations.sql` defines **zero** `storage.objects` RLS policies for these 4 buckets. |

---

## 4. Pre-Deployment Conclusion

Because `35/35` public tables are absent remotely while `3` real users and existing `business-documents` storage snapshots (`workspace-snapshots/*`) exist in production:
1. Phase 1 prepares an ordered, idempotent migration chain (`20261212_base_core_schema.sql` through `2026121404_phase1_tenant_and_audit_rls.sql`) that safely bootstraps base tables `IF NOT EXISTS` and upgrades existing tables/policies without `DROP TABLE` or truncation.
2. Application code hardening (canonical RBAC, strict `authMiddleware`, explicit `resolveActiveBusinessContext`, audit actor validation) is implemented cleanly and verified via automated tests locally, while remote SQL execution awaits explicit operator review and deployment in Supabase SQL Editor or linked Supabase CLI (`supabase db push`).
