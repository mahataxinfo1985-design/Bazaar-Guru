# Team Collaboration Audit (Phase 0)

**Project:** Bazaar-Guru (`invoicepro`)  
**Audit Date:** 2026-12-14  
**Mode:** Strict Read-Only Code, Schema & Runtime State Audit  
**Estimated Completion:** **21.9%** (`3.5 / 16` rubric points; `~17%` if schema-only drafts are weighted at `0.25`) — **0% production-ready for multi-user collaboration**

---

## 1. Executive Summary

Bazaar-Guru currently operates as a **single-owner workspace with local-first IndexedDB mirrors and a per-user JSON workspace snapshot**, despite containing initial SQL schema tables (`profiles`, `businesses`, `business_members`, `audit_events`) and a static TypeScript permission dictionary (`src/services/auth/rbacService.ts`).

Key blockers preventing real team collaboration:
1. **Remote Supabase schema not deployed:** Read-only inspection of `https://lftbzabnaxvnhbamyhot.supabase.co/rest/v1/` returned only `['/', '/rpc/rls_auto_enable']`. None of the tables in `supabase/all_migrations.sql` exist in the live REST schema cache yet.
2. **UI-only Team Management:** Adding or removing team members in `SettingsView.tsx` (`handleAddTeamMember`, `handleRemoveTeamMember`) mutates only `settings.team` inside the client `CompleteBusinessSettings` JSON object. It never invites users, creates Supabase Auth accounts, or writes to `public.business_members`.
3. **Zero Runtime RBAC Enforcement:** `hasPermission()` and `assertPermission()` in `src/services/auth/rbacService.ts` have **zero production call sites** across `src/` and `server/` (only imported in unit tests).
4. **Severe Privilege Escalation in SQL RLS (`supabase/all_migrations.sql`):** `members_insert` permits any authenticated user to self-insert into any `business_id` (`WITH CHECK (user_id = auth.uid() OR public.is_business_member(business_id))`), and `businesses_update` permits any member (including `viewer`) to update the `businesses` row.
5. **Per-User Workspace Snapshots (`server/routes/workspaceRoutes.ts`):** Cloud workspace snapshots are saved at `workspace-snapshots/${safeUser}/${safeBiz}.json`, isolating snapshots per user instead of sharing business state across team members.

---

## 2. Authentication & Identity Audit

### What Exists
- **Auth Providers (`src/components/AuthScreen.tsx`, `src/lib/supabase.ts`):**
  - Email + Password sign-in (`supabase.auth.signInWithPassword`) and registration (`supabase.auth.signUp`, enforcing client-side min length `8` characters on `AuthScreen.tsx`, though `SettingsView.tsx:2733-2737` Update Cloud Password modal still enforces `minLength={6}`).
  - Google OAuth (`supabase.auth.signInWithOAuth({ provider: 'google' })`).
  - Email Magic Link (`supabase.auth.signInWithOtp`).
  - Forgot Password (`supabase.auth.resetPasswordForEmail`).
- **Backend Token Verification (`server/auth/authMiddleware.ts`):**
  - `createAuthMiddleware` verifies Bearer JWTs via `getSupabaseAdmin().auth.getUser(token)`.
  - Express serves JSON/REST routes on `/api/*` (`server.ts`).

### Gaps & Risks
| Capability | Observed State | Gap / Risk |
|---|---|---|
| **Session Storage (`src/lib/supabase.ts`)** | `persistSession: true`, `autoRefreshToken: true`, `storage: window.localStorage` | Auth tokens persist in `localStorage` rather than server-managed `HttpOnly` cookies. |
| **Phone OTP Authentication** | Not implemented in `AuthScreen.tsx` or backend | Invited staff cannot sign in or verify via phone number + OTP. |
| **Email/Phone Verification Policy** | Delegated to default Supabase project config; no post-signup verification gate in app | Unverified emails/phones cannot safely auto-join an existing business without identity-hijack checks. |
| **Signup Auto-Provisioning Trigger (`supabase/all_migrations.sql:674-709`)** | `handle_new_user()` trigger runs on every `auth.users` insert and unconditionally creates a brand-new `businesses` row (`owner_id = NEW.id`) and `business_members (role = 'owner')` | An invited employee signing up with an invite email still gets a redundant solo business auto-created unless invitation-aware logic bypasses or switches `active_business_id`. |

---

## 3. Organisation, Business Ownership & Multi-Business Model

### Observed Schema (`supabase/all_migrations.sql`)
- `public.profiles` (`id UUID PK -> auth.users`, `active_business_id UUID -> businesses(id)`, `full_name`, `avatar_url`).
- `public.businesses` (`id UUID PK`, `owner_id UUID NOT NULL -> auth.users(id)`, trade/legal/GST/bank/logo fields).
- `public.business_members` (`id UUID PK`, `business_id UUID -> businesses(id)`, `user_id UUID -> auth.users(id)`, `role TEXT`, `is_active BOOLEAN`, `UNIQUE (business_id, user_id)`).
- `src/lib/db.ts` (`resolveActiveBusinessId(userId)`): Checks `profiles.active_business_id`, falls back to first row in `business_members`, then `businesses.owner_id`, then creates a new business, and on schema error returns `userId` (`legacy fallback`).

### Gaps
- **No `organizations` layer:** There is no `organizations` or `organization_members` table to group multiple businesses under a parent holding entity or allow a Chartered Accountant (CA) firm organisation to manage multiple client businesses cleanly.
- **No Business Switcher UI:** Even if a user belongs to multiple `business_members` rows, the frontend has no UI switcher to change `profiles.active_business_id` and reload workspace data safely.
- **Ownership Transfer:** Zero backend endpoint, SQL function, or UI flow exists to transfer `businesses.owner_id` cleanly and demote/retain the previous owner.
- **Snapshot Keying Bug (`server/routes/workspaceRoutes.ts:10`):** Path uses `workspace-snapshots/${safeUser}/${safeBiz}.json`. Two members of the same `businessId` (`userA`, `userB`) will read/write completely different storage objects.

---

## 4. Invitations Audit

### Observed State
- **Database:** Zero `invitations` or `team_invitations` table in `supabase/all_migrations.sql`.
- **Backend:** Zero Express routes under `server/routes/` for creating, sending, validating, accepting, resending, or revoking invitations.
- **Frontend (`src/features/settings/SettingsView.tsx:465-494`, `2020-2135`, `2615-2715`):**
  - Renders a team table backed by `settings.team` (`TeamMemberSetting[]`).
  - `handleAddTeamMember` appends `{ id: 'usr_' + Date.now(), name, email, role, isActive: true, assignedWarehouseId: 'wh_main', createdAt }` to React state (`settings.team`).
  - `handleRemoveTeamMember` filters `settings.team` in React state.
  - **Consequence:** Adding a colleague's email in Settings gives that colleague **zero ability to log in and see the business**.

---

## 5. Roles & Permissions Audit

### Two Disconnected Role Systems
1. **PostgreSQL `CHECK` constraint (`supabase/all_migrations.sql:58`):**
   ```sql
   role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'accountant', 'salesperson', 'viewer')) DEFAULT 'owner'
   ```
2. **TypeScript RBAC (`src/services/auth/rbacService.ts` & `src/types/workspace.ts`):**
   Roles defined in `ROLE_PERMISSIONS`:
   `'owner' | 'admin' | 'accountant' | 'sales_manager' | 'sales_staff' | 'purchase_manager' | 'inventory_manager' | 'cashier' | 'viewer'`
   *Notice that `'salesperson'` exists in SQL but NOT in TypeScript, while `'sales_manager'`, `'sales_staff'`, `'purchase_manager'`, `'inventory_manager'`, and `'cashier'` exist in TypeScript (and `SettingsView.tsx` dropdowns) and would fail the SQL `CHECK` constraint if inserted into `business_members`!*

### Enforcement Check by Layer
| Layer | Enforced? | Evidence |
|---|---|---|
| **UI Visibility / Disable** | **No** | `hasPermission` is never imported in any React component or view. |
| **Frontend Route Guard** | **No** | Tabs in `App.tsx` only gate authenticated vs unauthenticated, never role permissions. |
| **Express API Middleware** | **No** | `server/auth/authMiddleware.ts` only checks `business_members.is_active = true` when `x-business-id !== user.id`; never reads `role` or checks route permissions. |
| **Supabase RLS** | **No** | Policies use `public.is_business_member(business_id)` (boolean membership only), treating `viewer` identically to `owner` for all writes, deletes, and `businesses` updates. |

---

## 6. Concurrency & Shared Business Data Risks

When multiple team members work concurrently on the same business in the current architecture:
1. **Duplicate / Colliding Invoice Numbers (`src/services/settings/numberingService.ts`):** Counters (`numbering_sequences`) are read and incremented inside each browser's IndexedDB (`idbGetAll` / `idbPut`). Two concurrent sales users will generate identical `INV-2025-26-0001` numbers, hitting `UNIQUE (business_id, invoice_number)` in Postgres or causing split-brain numbering.
2. **Stale Cache & Lost Updates (`src/App.tsx`, `src/lib/db.ts`):** Sales/Purchase/Party handlers mutate browser IndexedDB first (`idbPut`) and fire non-awaited `upsertInvoice(...).catch(...)` / `upsertParty(...).catch(...)` background promises, plus write `enqueueMutation(...)` sync outbox items. Concurrent updates across two devices overwrite entire invoice/party records without optimistic concurrency (`version` / `updated_at` check) or server-side atomic transactions (`DELETE invoice_items` + `INSERT invoice_items` in `db.ts:695-710` is non-transactional and can lose line items on partial failure/concurrency).
3. **Stock Race Conditions (`src/App.tsx:725-787`):** Stock availability check (`validateStockAvailability`) and FIFO/WAC deductions occur strictly in client memory against the user's loaded `items` state; two simultaneous checkouts can oversell stock below zero.
4. **Missing Actor Attribution (`created_by` / `updated_by`):** In `supabase/all_migrations.sql`, `created_by` exists only on `fund_transfers`, `journal_entries`, `payment_vouchers`? (Wait — let's verify exact SQL columns: `fund_transfers:358`, `journal_entries:469`, `audit_events:545`, `sync_devices:560` have user columns; `parties`, `items`, `invoices`, `expenses`, `bank_accounts`, `payment_vouchers`, and `warehouses` lack `created_by` / `updated_by` columns!).

---

## 7. Team Activity & Audit Trail Audit

- **Database Schema (`supabase/all_migrations.sql:542-551`):** `public.audit_events` exists (`id`, `business_id`, `user_id`, `action`, `entity_type`, `entity_id`, `details JSONB`, `timestamp`).
- **Actual Service (`src/services/audit/auditTrailService.ts:1-49`):** `logAuditEvent()` and `getAuditTrail()` read and write **only to browser IndexedDB** (`idbPut('audit_events', ...)`, `idbGetAll('audit_events')`). Nothing writes to Postgres `public.audit_events`, and RLS policy `audit_events_all` uses `FOR ALL` (allowing authenticated members to `UPDATE` or `DELETE` audit records instead of append-only immutability).
- **Zero Production Capture:** Most mutations in `App.tsx` do not log structured before/after diffs with authenticated server actor IDs.

---

## 8. Feature-by-Feature Completion Score

| # | Capability | Status | Score |
|---|---|---|---|
| 1 | Email/Password, Google OAuth & Password Reset (`AuthScreen.tsx`) | `COMPLETE` | 1.0 |
| 2 | Phone OTP Authentication & Verified Phone Identity | `MISSING` | 0.0 |
| 3 | User Profile & Active Business Pointer (`profiles`, `resolveActiveBusinessId`) | `PARTIAL` | 0.5 |
| 4 | Organisations & Multi-Business CA/Owner Structure | `MISSING` | 0.0 |
| 5 | Business Membership Data Model (`business_members`, `is_business_member`) | `PARTIAL` / `NEEDS_SECURITY_FIX` | 0.5 |
| 6 | Email & Phone Team Invitation Workflow + Token Verification | `MISSING` | 0.0 |
| 7 | Team Management UI Wired to Real Membership Backend (`SettingsView`) | `UI_ONLY` | 0.0 |
| 8 | Ownership Transfer & Member Revocation | `MISSING` | 0.0 |
| 9 | Role & Permission Definitions (`rbacService.ts`) | `PARTIAL` | 0.5 |
| 10 | Frontend Permission Gating | `MISSING` | 0.0 |
| 11 | Express Backend RBAC Enforcement | `NEEDS_SECURITY_FIX` | 0.0 |
| 12 | Supabase RLS Role & Tenant Security (`members_insert`, `businesses_update`, `FOR ALL`) | `BROKEN` / `NEEDS_SECURITY_FIX` | 0.0 |
| 13 | Shared Cloud Workspace State across Team Members (`workspaceRoutes.ts`) | `BROKEN` | 0.0 |
| 14 | Multi-User Concurrency Control (Atomic Numbering, Stock Locks, Transactions) | `MISSING` | 0.0 |
| 15 | Actor Attribution (`created_by` / `updated_by` across modules) | `PARTIAL` | 0.5 |
| 16 | Server-Persisted Immutable Team Activity & Audit Log | `PARTIAL` | 0.5 |
| **Total** | **Team Collaboration Overall** | **Incomplete / Not Production-Ready** | **3.5 / 16 (21.9%)** |
