# Team Collaboration & Customer Hierarchy Test Audit (Phase 0)

**Project:** Bazaar-Guru (`invoicepro`)  
**Audit Date:** 2026-12-14  
**Command Executed (Read-Only):** `npx tsx --test tests/*.test.ts`

---

## 1. Existing Test Execution Summary

All existing automated tests ran cleanly without modifying source code:
- **Total Suites:** `52`
- **Total Tests:** `136`
- **Passed:** `136`
- **Failed:** `0`
- **Skipped / Cancelled:** `0`
- **Duration:** `5837.44 ms`
- **E2E Browser Tests (Playwright / Cypress):** **0** (not configured in `package.json`)
- **Live Supabase Auth / RLS Policy Integration Tests:** **0** (live Supabase Postgres REST probe showed migrations are unapplied on remote project `lftbzabnaxvnhbamyhot`)

---

## 2. Coverage Audit: Team Collaboration

| Test File | What Exists | Real vs Simulated | Critical Missing Coverage |
|---|---|---|---|
| `tests/phase6_business_workspace.test.ts` (Suite 8: RBAC, lines 760–782) | Tests `hasPermission()` and `assertPermission()` in `rbacService.ts` for `owner`, `sales_staff`, `cashier`. | **Unit test of static TS map only** | Does NOT test Express API middleware (`authMiddleware.ts`), does NOT test UI role gating, does NOT test Postgres `business_members` role `CHECK` mismatch (`salesperson` vs `sales_staff`). |
| `tests/phase6_business_workspace.test.ts` (Suite 12: Audit Trail) | Tests `logAuditEvent` and `getAuditTrail` via IndexedDB memory mock (`idbPut`/`idbGetAll`). | **In-memory IDB mock only** | Does NOT test server-side Postgres `audit_events`, immutability (no update/delete), or authenticated server `user_id` capture. |
| `tests/phase6_business_workspace.test.ts` (Suite 7: Document Numbering) | Tests `formatDocumentNumber`, FY calculation, sequential increment in local IDB store. | **Single-process IDB mock** | Does NOT test concurrent multi-user invoice creation or Postgres `UNIQUE(business_id, invoice_number)` conflict handling. |
| `tests/e2e_production_readiness.test.ts` (Suites 1–3, 8) | Checks `idbGetAll` clearing, email regex, 6-char password length check, an **in-memory JS array filter** pretending to simulate RLS (`records.filter(r => r.businessId === tenantA.businessId)`), and Vite env key absence. | **Simulated JS logic (NOT real Supabase / HTTP)** | Does NOT test real Supabase RLS (`members_insert` self-join hole, `businesses_update` hole), JWT expiration, `requireAuth` `user.id` fallback, or cross-user workspace snapshot isolation. |
| `tests/vyb_import_export.test.ts` (Test 5) | Tests Express `createApp()` HTTP auth & tenant header check on `/api/backup/vyb/*` using injected `tokenVerifier`. | **Real Express Supertest/HTTP** | Only covers backup endpoints with mock verifier; does NOT test RBAC roles (`viewer` vs `owner`) on `/api/*`. |

### Missing Team Collaboration Tests
- Zero tests for invitations (create, email/phone dispatch, expiry, accept, revoke).
- Zero tests for multi-user `workspace-snapshots` sharing (`workspaceRoutes.ts` currently isolates snapshots by `userId`).
- Zero tests for `handle_new_user()` invite acceptance vs new business provisioning.
- Zero tests verifying Supabase RLS rejects cross-tenant inserts on `business_members` and blocks `viewer` writes.

---

## 3. Coverage Audit: Customer Hierarchy

| Test File | What Exists | Coverage Scope | Critical Missing Coverage |
|---|---|---|---|
| `tests/phase6_business_workspace.test.ts` (Suite 3: Party Management) | Tests flat `validateGSTIN`, `validatePinCode`, `checkPartyDuplicates`, `verifyCreditLimit` on flat IndexedDB `Party` objects. | **Flat party unit tests only** | Zero tests for parent-child relationships, cycle detection, customer groups, branches, multi-GSTIN, or multiple contacts. |
| `tests/accounting_engine.test.ts` & `tests/phase3_banking.test.ts` | Tests double-entry ledger, FIFO voucher allocation, and ageing buckets for flat single `partyId`. | **Flat `partyId` accounting only** | Zero tests for branch-level vs consolidated parent ledger statements without double-counting, or parent credit-limit rollup across branches. |
| `tests/vyb_import_export.test.ts` | Verifies Vyapar `.vyb` `kb_names` -> flat `parties` import. | **Flat party import only** | Zero tests verifying `kb_party_groups` preservation (currently silently ignored). |

---

## 4. Test Infrastructure Assessment

- **Strengths:** Fast (`~5.8s`) Node test runner (`tsx --test`) with genuine Express `createApp()` testing capability in `vyb_import_export.test.ts` and `hsn_master_validation.test.ts`.
- **Gaps:** No Supabase local/staging test harness running actual Postgres RLS assertions via JWT-scoped anon clients (`pgTAP` or Supabase client SDK per-user integration tests), and no Playwright browser E2E suite for multi-user login/switch/invite/UI gating flows.
