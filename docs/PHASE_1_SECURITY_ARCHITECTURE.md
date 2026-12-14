# Phase 1: Multi-Tenant Security & Authorization Architecture

**Project:** Bazaar-Guru (`invoicepro`)  
**Phase:** Phase 1 (Security & Database Foundation)  
**Date:** 2026-12-14

---

## 1. Security Vulnerabilities Identified & Repaired

| Vulnerability | Legacy Behavior | Phase 1 Repair |
|---|---|---|
| **Membership Self-Join Privilege Escalation (`members_insert`)** | `WITH CHECK (user_id = auth.uid() OR public.is_business_member(business_id))` allowed any authenticated user to self-insert as `owner` into any `business_id` UUID, or allowed a `viewer` to add an `owner`. | Removed `user_id = auth.uid()` self-join bypass; added `bm_insert`/`bm_update`/`bm_delete` policies + `trg_guard_business_member_mutation` restricting member management to `owner` (non-owner targets) and `admin` (operational roles below `owner`/`admin`), blocking self-promotion. |
| **Viewer / Staff Business Record Tampering (`businesses_update`)** | `USING (owner_id = auth.uid() OR public.is_business_member(id))` let any role edit business identity, GSTIN, banking details, and `owner_id`. | Restricted `businesses_update` to `owner_id = auth.uid()` or active `admin`; added `trg_guard_businesses_owner` blocking direct `owner_id` modifications via standard updates. |
| **Silent `userId` Fallback & Accidental Business Creation** | `server/auth/authMiddleware.ts` skipped `business_members` lookup when `requestedBusinessId === user.id`; `src/lib/db.ts` fell back to `userId` and auto-created businesses on schema errors. | Removed `userId`-as-`businessId` fallback in both backend (`authMiddleware.ts`) and frontend (`db.ts`); `resolveActiveBusinessContext` throws typed `BusinessResolutionError` (`SCHEMA_NOT_READY`, `NO_ACTIVE_MEMBERSHIP`, `INVALID_ACTIVE_BUSINESS`, `MEMBERSHIP_REVOKED`); intentional creation requires `createIntentionalBusiness()`. |
| **Zero Express Route RBAC Enforcement** | `requireAuth` ignored roles; `viewer` could create products/invoices, trigger `.vyb` imports, or wipe snapshots. | Added `requirePermission(action, resource)` & `requireNonReadOnlyMember()` across `/api/products*`, `/api/invoices`, `/api/purchases`, `/api/quotations`, `/api/returns`, `/api/credit-notes`, `/api/debit-notes`, `/api/backup/vyb/*`, `/api/workspace/snapshot`, and `/api/audit-events`. |
| **Broad `FOR ALL` Tenant Policies & `OR business_id = auth.uid()` Bypass** | All 20+ business tables allowed any active member (`viewer` included) to `DELETE`/`UPDATE` records. | Replaced `FOR ALL` policies with role-aware `SELECT`, `INSERT`, `UPDATE`, `DELETE` policies (`has_business_role`) and eliminated `OR business_id = auth.uid()`. |
| **Mutable Audit Log (`audit_events_all`) & Unvalidated Actor IDs** | Ordinary members could update or delete `audit_events` rows; `auditTrailService.ts` wrote to IndexedDB only. | Replaced `audit_events_all` with `audit_events_select` (`owner`, `admin`, `accountant`) and `audit_events_insert` (`user_id = auth.uid()`); revoked `UPDATE`, `DELETE`, `TRUNCATE` from `anon`/`authenticated`; added `/api/audit-events` where backend overwrites `user_id` & `business_id` from verified JWT/tenant context and returns `405 AUDIT_IMMUTABLE` on `PUT`/`DELETE`. |
| **Unverified `profiles.active_business_id` Switching** | Client could write arbitrary UUID into `profiles.active_business_id` or read it without checking active membership. | Added DB trigger `trg_validate_profile_active_business` rejecting `active_business_id` values without active unrevoked `business_members` rows, plus strict membership verification inside `resolveActiveBusinessContext()` and `authMiddleware.ts`. |

---

## 2. Backend Authorization Flow

Every protected business request executes a deterministic 4-stage pipeline (`server/auth/authMiddleware.ts`):
1. **`requireAuthentication`**: Extracts Bearer JWT -> verifies signature & session via Supabase Admin `auth.getUser(token)` -> returns `401` on missing/expired/invalid tokens.
2. **`requireBusinessContext` / `requireBusinessMembership`**:
   - Reads `x-business-id` header or `body.businessId` (rejecting conflicts between header and body with `400 BUSINESS_CONTEXT_CONFLICT`).
   - If omitted, looks up `profiles.active_business_id` only (never defaults to `req.userId`).
   - Queries `business_members` (`is_active = TRUE` and `revoked_at IS NULL`) and normalizes `role` via `normalizeBusinessRole`.
   - Returns `403` (`BUSINESS_CONTEXT_REQUIRED`, `TENANT_FORBIDDEN`, `MEMBERSHIP_REVOKED`, or `TENANT_AUTHORIZATION_FAILED`) if lookup fails.
3. **`requirePermission(action, resource)`**: Checks `req.businessRole` against `ROLE_PERMISSIONS` (`src/services/auth/rbacService.ts`), returning `403 PERMISSION_DENIED` on failure. Never trusts roles or user IDs supplied in request payloads.
4. **Route Handler Execution**: Executes using strictly verified `req.userId`, `req.businessId`, and `req.businessRole`.

---

## 3. PostgreSQL `SECURITY DEFINER` Helper Hardening

Functions defined in `2026121402_phase1_security_definer_helpers_and_membership_rls.sql`:
- `public.is_business_member(b_id UUID)`
- `public.get_business_role(b_id UUID)`
- `public.is_business_owner(b_id UUID)`
- `public.has_business_role(b_id UUID, allowed_roles TEXT[])`
- `public.create_business_with_owner(p_name TEXT)`

Safety controls on every `SECURITY DEFINER` function:
- Explicit `SET search_path = public, auth` to prevent search-path shadowing attacks.
- Fully qualified table names (`public.business_members`, `public.businesses`, `public.profiles`).
- `REVOKE ALL ON FUNCTION ... FROM PUBLIC` and `GRANT EXECUTE ... TO authenticated, service_role`.
- No dynamic SQL execution inside authorization helpers.

---

## 4. Known Boundaries & Future Phase Scope (Intentionally Deferred)

1. **Audit Trail Privileged Boundary:** Ordinary authenticated users and `anon` cannot `UPDATE` or `DELETE` `public.audit_events` (`REVOKE UPDATE, DELETE, TRUNCATE` + no RLS update/delete policies + Express `405`). However, PostgreSQL superusers and holders of the Supabase `service_role` key bypass RLS at the DB engine level.
2. **Remote Schema Deployment Status:** As verified in [PHASE_1_DATABASE_RECONCILIATION.md](file:///c:/Users/Ashutosh%20Mishra/OneDrive/Desktop/invoicepro/docs/PHASE_1_DATABASE_RECONCILIATION.md), remote tables have not been migrated yet; operator execution of the ordered `supabase/migrations/` files in Supabase is required before production relational queries and RLS take effect remotely.
3. **Workspace Snapshot Storage Key (`server/routes/workspaceRoutes.ts`):** `buildSnapshotPath` retains per-user compatibility (`workspace-snapshots/${safeUser}/${safeBiz}.json`) because migrating shared workspace storage off snapshots is explicitly deferred out of Phase 1 scope (Section 13). Read-only roles (`viewer`) are blocked from `PUT /snapshot` (`requireNonReadOnlyMember()`), and `DELETE /snapshot` requires `owner`/`admin`.
4. **Deferred to Phases 2–8:** Team invitations, Phone OTP, Organisations / CA portal, Customer Hierarchy, and atomic Postgres sequence/invoice RPCs.
