# Phased Implementation Roadmap: Team Collaboration & Customer Hierarchy

**Project:** Bazaar-Guru (`invoicepro`)  
**Prepared After:** Phase 0 Read-Only Audit (2026-12-14)  
**Target Stack (Preserved):** React + TypeScript + Vite, Express + TypeScript, Supabase PostgreSQL + Auth + Storage

---

## Key Reuse & Refactor Principles

### Existing Assets to Reuse
- **DB Tables (`supabase/all_migrations.sql`):** `profiles`, `businesses`, `business_members` (with schema & RLS fixes), `parties` (extended), `invoices`, `payment_vouchers`, `journal_entries`, `audit_events`.
- **Services & Utils (`src/` & `server/`):** `rbacService.ts` (`ROLE_PERMISSIONS` matrix & types), `AuthScreen.tsx`, `partyService.ts` (GSTIN/PAN/PIN validators), `partyLedger.ts`, `ageingService.ts`, `gstEngine.ts`, `authMiddleware.ts`, `createEntityRouter` (`entityRoutes.ts`).

### Critical Prerequisites Before New Feature Rollout
1. **Deploy clean schema to live Supabase (`lftbzabnaxvnhbamyhot`)** — currently live REST shows zero app tables exist.
2. **Fix catastrophic `members_insert`, `businesses_update`, and `FOR ALL` RLS holes** before allowing a second user onto any business.
3. **Move team operations off `workspace-snapshots/${userId}` and off client IndexedDB counters (`numberingService.ts`, `auditTrailService.ts`)** to shared Supabase Postgres tables & atomic RPCs.

---

## Phased Delivery Plan

### Phase 0: Complete Audit & Roadmap *(Current Phase — Complete upon Approval)*
- **Deliverables:** 7 audit & roadmap docs under `docs/`.
- **Completion Criteria:** Explicit user approval of this roadmap before writing code or migrations.

### Phase 1: Foundation, Database Schema Deployment & RLS Security Hardening *(Essential — Immediate Next Phase)*
- **Goal:** Eliminate all Supabase privilege escalation holes, unify role enums, add actor tracking columns, and apply clean migrations to staging/production Postgres.
- **Database Changes:**
  - Align `business_members.role` constraint with `rbacService.ts` roles (`owner`, `admin`, `accountant`, `sales_manager`, `sales_staff`, `purchase_manager`, `inventory_manager`, `cashier`, `viewer`; migrate any legacy `'salesperson'` -> `'sales_staff'`).
  - Fix `business_members` RLS: remove `user_id = auth.uid()` self-join hole; restrict `INSERT`, `UPDATE`, `DELETE` on `business_members` to active `owner` / `admin` (plus secure invite acceptance RPC); protect `businesses` updates (`owner`/`admin` only).
  - Replace all `FOR ALL` tenant RLS policies with role-aware `SELECT`/`INSERT`/`UPDATE`/`DELETE` helper functions (`has_business_permission(business_id, action, resource)`), and remove the unsafe `OR business_id = auth.uid()` bypass.
  - Lock down `audit_events` to append-only (`SELECT` + `INSERT` only; revoke `UPDATE`/`DELETE`).
  - Add `created_by UUID` / `updated_by UUID` columns across `parties`, `items`, `invoices`, `payment_vouchers`, `expenses`, `bank_accounts`, `warehouses`.
  - Apply storage bucket RLS policies on `business-logos`, `business-documents`, `invoice-attachments`, `expense-receipts` scoped by active `business_members`.
- **Backend API Changes:**
  - Harden `server/auth/authMiddleware.ts`: require valid active `business_members` membership (`role`, `is_active`), remove unverified `req.businessId = user.id` bypass, implement `requirePermission(action, resource)` middleware across `entityRoutes.ts`, `backupRoutes.ts`, and `workspaceRoutes.ts`.
  - Fix `workspaceRoutes.ts` snapshot key from `workspace-snapshots/${userId}/${bizId}.json` to business-shared paths (or deprecate snapshots in favor of Postgres tables).
- **Security Checks / Tests:** Postgres RLS verification test harness asserting cross-tenant rejection, self-join rejection, `viewer` write rejection, and `admin` vs `owner` bounds.

### Phase 2: Organisations, Business Ownership, Switching & Ownership Transfer *(Essential for Multi-Business / CA)*
- **Goal:** Support users belonging to multiple businesses and optional CA/parent organisations managing client businesses cleanly.
- **Database Changes:**
  - Create `organizations` (`id`, `name`, `type`: `'business_group' | 'ca_firm'`, `owner_id`) and `organization_members` (`organization_id`, `user_id`, `role`, `is_active`).
  - Add optional `organization_id` FK to `businesses`.
  - Add atomic SQL RPC `transfer_business_ownership(business_id, new_owner_user_id)`.
- **Backend / Frontend Changes:**
  - Endpoints: `GET /api/businesses` (all accessible businesses + active org context), `POST /api/businesses` (create business), `POST /api/businesses/switch`, `POST /api/businesses/:id/transfer-ownership`.
  - Topbar / Settings Business Switcher in `App.tsx` resetting in-memory state cleanly on business switch.
- **Completion Criteria:** Single authenticated user creates 2+ businesses, switches cleanly without cross-business data bleed, and safely transfers ownership.

### Phase 3: Team Invitations (Email + Phone OTP), Onboarding & Access Revocation *(Essential)*
- **Goal:** Replace Settings UI-only `settings.team` JSON mock with real multi-user email & phone invitation and acceptance.
- **Database Changes:**
  - Create `business_invitations` (`id`, `business_id`, `organization_id`, `invited_email`, `invited_phone`, `role`, `assigned_warehouse_id`, `token_hash`, `status`: `'pending' | 'accepted' | 'expired' | 'revoked'`, `invited_by`, `expires_at`, `accepted_by`, `accepted_at`).
  - Update `handle_new_user()` trigger: skip creating an orphan empty business when signing up to accept a valid pending invitation.
- **Backend / Frontend Changes:**
  - Optional Phone OTP login/verification in `AuthScreen.tsx` (via Supabase Phone Auth if SMS provider configured; email invite always supported).
  - Express APIs: `POST /api/team/invitations`, `GET /api/team/members`, `PATCH /api/team/members/:userId`, `DELETE /api/team/members/:userId` (revoke), `POST /api/team/invitations/accept`.
  - Rewrite `SettingsView.tsx` Tab 7 (`Team & RBAC`) to consume live team APIs instead of mutating `settings.team`; align Change Password modal minimum length to 8 chars (`SettingsView.tsx:2737`).
- **Completion Criteria:** User A invites User B (`accountant`), User B registers/accepts invite, accesses shared business data, and loses access immediately upon revocation.

### Phase 4: RBAC Frontend Gating, Concurrent Operations & Immutable Audit Trail *(Essential)*
- **Goal:** Make concurrent multi-user collaboration safe (no duplicate numbers, no stock races, enforced UI permissions, real server audit history).
- **Database / Backend Changes:**
  - Atomic Postgres RPCs: `next_document_number(business_id, doc_type, date)` (row-locked sequence table) and `create_invoice_atomic` (invoice + lines + stock deduction + journal + balance update).
  - Express `POST /api/audit-events` & `GET /api/audit-events` backed by `public.audit_events` + server-populated actor `user_id` & JSON diffs.
- **Frontend Changes:**
  - Add `PermissionContext` exposing `hasPermission(action, resource)` across navigation, create/edit/delete/cancel buttons, reports, and Settings tabs.
  - Refactor `numberingService.ts` and `auditTrailService.ts` to call backend/Postgres rather than browser IndexedDB.
- **Completion Criteria:** Two concurrent browser sessions generate unique sequential invoice numbers; `sales_staff` cannot open Accounting/Settings; Settings -> Security & Audit displays live Postgres team audit feed.

### Phase 5: Customer Hierarchy Data Model (Parents, Groups, Branches, Multi-GSTIN, Contacts) *(Essential)*
- **Goal:** Upgrade flat `parties` into hierarchical customers supporting parent-child links, customer groups, multiple branches/GSTINs, and multiple contact persons.
- **Database Changes:**
  - Create `customer_groups` (`id`, `business_id`, `name`, `description`).
  - Extend `public.parties`: add `parent_party_id TEXT REFERENCES public.parties(id) ON DELETE RESTRICT`, `customer_group_id TEXT REFERENCES public.customer_groups(id)`, `party_kind TEXT` (`'standalone' | 'parent_group' | 'branch_entity'`), `hierarchy_depth INT`, cycle-prevention trigger (`BEFORE INSERT OR UPDATE` checking ancestor chain).
  - Create `customer_branches` (`id`, `business_id`, `party_id`, `branch_code`, `branch_name`, `address`, `city`, `state`, `pin_code`, `gstin`, `registration_type`, `phone`, `email`, `is_default`, `is_active`).
  - Create `customer_contacts` (`id`, `business_id`, `party_id`, `branch_id`, `name`, `designation`, `email`, `phone`, `is_primary`, `is_billing`, `is_accounts`, `is_delivery`).
  - RLS policies inheriting active `business_members` & role permissions.
- **Importer Upgrade:** Update `server/vyb/adapters/vyaparV111Adapter.ts` to map `kb_party_groups` -> `customer_groups`.
- **Backend API Changes:** Full CRUD endpoints under `/api/customers`, `/api/customer-groups`, `/api/customers/:id/branches`, `/api/customers/:id/contacts`.

### Phase 6: Hierarchical Transaction Attribution, Anti-Double-Counting Ledgers & Credit Rollups *(Essential)*
- **Goal:** Ensure invoices, payments, ledgers, statements, and ageing work cleanly per branch OR consolidated at the parent customer level without double-counting.
- **Database Changes:**
  - Extend `invoices` and `payment_vouchers`: add nullable `branch_id`, `contact_id`, `party_gstin`, and immutable snapshot fields while preserving historical documents untouched.
- **Engine Refactoring (`src/` & SQL Views):**
  - Update `partyLedger.ts` (`buildConsolidatedPartyLedger`) to accept `{scope: 'single' | 'consolidated', branchIds?: string[]}`, aggregating distinct transactions across `{parent + all direct/child branches}` once each.
  - Update `ageingService.ts` and `partyService.ts` (`verifyCreditLimit`) to evaluate consolidated credit exposure when parent-level credit limits are configured, plus branch-level sub-ledgers (`ABC Mumbai: ₹50,000` + `ABC Pune: ₹30,000` + `ABC Ahmedabad: ₹20,000` = `ABC Group: ₹1,00,000`).
  - Update `gstEngine.ts` / invoice builder to derive Place of Supply from selected `branch_id` GSTIN/State when applicable.

### Phase 7: Customer Hierarchy & Branch UI Upgrade *(Essential)*
- **Goal:** Expose hierarchical management inside Bazaar-Guru's existing warm-cream/blue/orange UI without breaking flat workflows.
- **Frontend Changes:**
  - Upgrade `PartyModal.tsx` (now create + edit): add Parent Customer selector, Customer Group selector, Branches & Multi-GSTIN tab, and Contacts tab.
  - Upgrade `PartiesView.tsx`: expandable parent customer groups showing child branch balances cleanly alongside consolidated parent total.
  - Upgrade Invoice / Payment forms: Branch selector & Contact selector auto-populating GSTIN and shipping/billing address.
  - Upgrade `PartyLedgerModal.tsx`: toggle between Branch View and Consolidated Parent Statement + Branch Breakdown.

### Phase 8: End-to-End Multi-User & Hierarchy Automated Verification + Production Readiness *(Essential)*
- **Testing & Security Gate:**
  - Live Supabase/staging RLS integration test suite (`tenant_isolation`, `self_join_blocked`, `role_escalation_blocked`, `audit_immutable`).
  - Express API integration tests for invitations, RBAC matrix across all endpoints, concurrency invoice numbering, and hierarchy CRUD.
  - Consolidated ledger & ageing unit tests proving zero double-counting across parent + multi-branch scenarios.
  - Playwright E2E multi-user browser tests covering invite -> accept -> restricted UI -> concurrent invoice -> consolidated customer statement.

---

## Essential vs Optional Scope Breakdown

| Scope Category | Items |
|---|---|
| **Essential for Production Team Collaboration** | Phase 1 (Deploy DB, Fix RLS Holes, Backend RBAC Middleware), Phase 3 (Email Invites & Real `business_members` UI), Phase 4 (Frontend Gating, Atomic Invoice Numbering/Posting, Server Audit Log), Phase 2 Business Switcher |
| **Essential for Customer Hierarchy** | Phase 5 (`parent_party_id`, `customer_branches`, `customer_contacts`, cycle guard), Phase 6 (Branch attribution, Consolidated non-double-counted Ledger & Ageing), Phase 7 (Customer Edit/Branch/Contact UI & Consolidated Statement) |
| **Optional / Deferrable Post-MVP** | Phase 2 External CA Organisation Portal (`ca_firm` multi-client dashboard), Phone OTP SMS Gateway (can launch with Email + Google Auth first if DLT/SMS provider isn't provisioned yet), `customer_groups` marketing segmentation, custom granular per-user permission overrides beyond the 9 standard roles |

---

## Dependency Order

`Phase 0 (Audit — Current)` -> **`Phase 1 (Schema + RLS Security + Auth Middleware)`** *(Exact Recommended First Phase)* -> `Phase 2 (Multi-Business & Orgs)` & `Phase 3 (Invitations & Real Team UI)` -> `Phase 4 (Frontend RBAC + Atomic Concurrency + Audit Log)` -> `Phase 5 (Hierarchy Schema & APIs)` -> `Phase 6 (Transaction Attribution & Rollup Engines)` -> `Phase 7 (Hierarchy & Branch UI)` -> `Phase 8 (E2E, RLS & Concurrency Verification)`.
