# Supabase & Access Control Audit (Phase 0)

**Project:** Bazaar-Guru (`invoicepro`)  
**Audit Date:** 2026-12-14  
**Mode:** Strict Read-Only Database, Policy & Auth Middleware Audit

---

## 1. Live Remote Supabase Inspection

- **Verified via Read-Only REST Probe (`GET https://lftbzabnaxvnhbamyhot.supabase.co/rest/v1/`):**
  - Exposed REST paths returned by PostgREST: `['/', '/rpc/rls_auto_enable']`.
  - **Finding:** **None** of the tables defined in `supabase/all_migrations.sql` (`profiles`, `businesses`, `business_members`, `parties`, `items`, `invoices`, `hsn_master`, `audit_events`, etc.) exist in the live remote Postgres schema cache at the time of inspection. The frontend currently works around this via `isMissingTableError()` (`PGRST205` / `42P01`) in `src/lib/db.ts` and falls back to browser IndexedDB + Storage snapshots (`workspace-snapshots`).
  - Existing live Storage buckets verified previously: `business-logos`, `business-documents`, `invoice-attachments`, `expense-receipts`.

---

## 2. Database Schema Inventory (`supabase/all_migrations.sql`)

| Table | PK | Tenant / Ownership Columns | Created/Updated Actor Columns | Hierarchy / Team Relevance |
|---|---|---|---|---|
| `public.profiles` | `id UUID` (-> `auth.users`) | `active_business_id UUID` | None (`updated_at`) | Links user to last active business; no org/phone verification metadata. |
| `public.businesses` | `id UUID` | `owner_id UUID NOT NULL` (-> `auth.users`) | None beyond `owner_id` | No `organization_id`; holds single business profile + single bank/UPI fields. |
| `public.business_members` | `id UUID` | `business_id UUID`, `user_id UUID`, `UNIQUE(business_id, user_id)` | None (`joined_at`) | `role CHECK` only allows `owner, admin, accountant, salesperson, viewer` (conflicts with TS `ROLE_PERMISSIONS`). No `invited_by`, `permissions_override`, or status history. |
| `public.parties` | `id TEXT` | `business_id UUID` | **Missing `created_by` / `updated_by`** | Flat single entity; no `parent_party_id`, `group_id`, branches, or contacts. |
| `public.warehouses` | `id TEXT` | `business_id UUID` | Missing actor columns | Inventory locations for the business itself (not customers). |
| `public.items` / `products` | `id TEXT` | `business_id UUID` | Missing actor columns | Product/service master; HSN/SAC columns added at lines 808–811. |
| `public.invoices` | `id TEXT` | `business_id UUID` | Missing actor columns (`audit_trail JSONB` only) | `UNIQUE(business_id, invoice_number)`; stores `party_id TEXT`, `party_type TEXT`. No `branch_id` / `parent_party_id` / `created_by`. |
| `public.invoice_items` | `id TEXT` | Indirect (`invoice_id`) — no `business_id` | None | Relies on `invoices` join for RLS (`invoice_id IN (SELECT id FROM invoices)`). |
| `public.payment_vouchers` | `id TEXT` | `business_id UUID` | Missing `created_by` | Stores `party_id TEXT` (flat). |
| `public.payment_allocations` | `id TEXT` | `business_id UUID` | None | Maps voucher -> invoice; cannot span branches unless parent-aware query is built. |
| `public.journal_entries` | `id TEXT` | `business_id UUID` | `created_by UUID` | Double-entry header (`party_id TEXT` nullable). |
| `public.journal_lines` | `id TEXT` | `business_id UUID` | None | Sub-ledger `party_id TEXT` nullable. |
| `public.bank_accounts`, `cash_accounts`, `cheque_records`, `bank_statements`, `bank_reconciliations`, `expenses`, `business_documents`, `accounting_periods`, `accounts`, `stock_*`, `product_batches` | `id TEXT` | `business_id UUID` (except `bank_statement_lines` via `statement_id`) | Only `fund_transfers` has `created_by`; others lack `created_by` | All scoped flatly to `business_id`. |
| `public.audit_events` | `id TEXT` | `business_id UUID` | `user_id UUID` | **Writable (`FOR ALL`)** under current RLS; not populated by frontend `auditTrailService.ts`. |
| `public.hsn_master`, `sac_master`, `hsn_sac_import_batches` | `id UUID` | Global shared master | N/A | Read-only to `anon`/`authenticated`; `REVOKE INSERT, UPDATE, DELETE, TRUNCATE` applied. Good reference pattern! |

---

## 3. Critical RLS Vulnerabilities (`supabase/all_migrations.sql:615-670`)

### Vulnerability 1 (CRITICAL — Arbitrary Business Takeover / Self-Join): `members_insert`
File: `supabase/all_migrations.sql:634`
```sql
CREATE POLICY "members_insert" ON public.business_members FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() OR public.is_business_member(business_id));
```
- **Exploit A (Cross-Tenant Self-Join):** Any authenticated attacker in the system who obtains or guesses any `business_id` UUID can execute `supabase.from('business_members').insert({ business_id, user_id: attackerUid, role: 'owner' })` because `user_id = auth.uid()` evaluates to `TRUE`! Once inserted, `is_business_member(business_id)` returns `TRUE` for **every table in that business**.
- **Exploit B (Horizontal/Vertical Privilege Escalation):** Any existing low-privilege member (e.g., `viewer`) satisfies `is_business_member(business_id)` and can insert a second account or team member with `role = 'owner'`.

### Vulnerability 2 (CRITICAL — Missing Member Revocation/Update Policies)
- `public.business_members` has `members_select` and `members_insert`, and **zero `UPDATE` or `DELETE` RLS policies**. An owner cannot revoke a member, deactivate `is_active = false`, or change roles via standard authenticated Supabase client queries.

### Vulnerability 3 (HIGH — Viewer Can Modify Business & Banking Identity): `businesses_update`
File: `supabase/all_migrations.sql:628`
```sql
CREATE POLICY "businesses_update" ON public.businesses FOR UPDATE TO authenticated
  USING (owner_id = auth.uid() OR public.is_business_member(id));
```
- **Exploit:** Because `is_business_member(id)` does not check role, a `viewer` or `salesperson` can overwrite `businesses.owner_id`, `bank_account`, `bank_ifsc`, `upi_id`, or `gstin`.

### Vulnerability 4 (HIGH — Role-Blind `FOR ALL` Policies on Every Financial Table)
File: `supabase/all_migrations.sql:639-668`
- Every financial table (`parties`, `items`, `invoices`, `accounts`, `journal_entries`, `payment_vouchers`, `bank_accounts`, `expenses`, `audit_events`) uses:
  ```sql
  FOR ALL TO authenticated USING (public.is_business_member(business_id) OR business_id = auth.uid())
  ```
- **Risk:**
  1. `viewer` can `DELETE` all invoices, customers, and bank accounts.
  2. `audit_events` uses `FOR ALL`, allowing members to erase or tamper with audit history.
  3. `OR business_id = auth.uid()` legacy fallback blurs user UUIDs and business UUIDs; if a `user_id` is ever passed as `business_id`, ownership bypasses `business_members.is_active` checks.

### Vulnerability 5 (HIGH — Storage Bucket Policy Mismatch)
- `supabase_schema.sql:325-342` creates folder-level storage policies on bucket `'business-assets'` keyed by `(storage.foldername(name))[1] = auth.uid()::text`.
- Meanwhile `supabase/all_migrations.sql:715-721` creates buckets `'business-logos'`, `'business-documents'`, `'invoice-attachments'`, and `'expense-receipts'` **with zero RLS policies declared on `storage.objects` in `all_migrations.sql`**, while `workspaceRoutes.ts` writes snapshots under `workspace-snapshots/${userId}/${businessId}.json` inside `business-documents` using the service role key (and per-user paths instead of shared `business_id` paths).

---

## 4. Backend Auth Middleware Audit (`server/auth/authMiddleware.ts`)

1. **Verifies JWT (`admin.auth.getUser(token)`):** Yes, authenticates the user cleanly.
2. **Checks Tenant Membership (`lines 56-85`):** Queries `business_members` (`is_active = true`) **only when `requestedBusinessId !== user.id`**.
   - **Risk A:** Does **not** select `role` from `business_members` and never attaches `req.businessRole` or permissions to `AuthenticatedRequest`.
   - **Risk B:** If client omits `x-business-id` or passes `user.id`, `req.businessId` defaults to `user.id` without verifying membership or business existence — incompatible with multi-user team collaboration where all users share the business's UUID.
   - **Risk C:** Express mounts **no RBAC middleware** on `/api/products`, `/api/invoices`, `/api/purchases`, `/api/backup/*`, or `/api/workspace/*`. Any active member (even a `viewer`) can write/overwrite backups or validate/create products and invoices through Express.
