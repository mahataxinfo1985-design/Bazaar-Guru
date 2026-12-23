# Bazaar-Guru Master Spec Phases 0–13 Final Report (`docs/FINAL_REPORT.md`)

> **Release Readiness Verdict:** **Code & automated regression ready for staging deployment and manual QA; NOT ready for unverified production cutover.**
> No deployment was performed. All code changes, migrations, and documentation remain on branch `shubh` awaiting staging migration execution, live Supabase/Auth verification, CA GST sample-period sign-off, and user-provided `.vyb` + physical device checks.

---

## 1. Automated Verification Summary (2026-12-24)

| Check | Command | Result |
|---|---|---|
| Web & Server TypeScript | `npm run lint` (`tsc --noEmit`) | **PASS** — exit `0`, 0 errors |
| Mobile TypeScript | `npm --prefix apps/mobile run lint` (`tsc --noEmit`) | **PASS** — exit `0`, 0 errors |
| Shared GST Engine Suite | `npm run test:gst` | **PASS** — exit `0`, **13/13 PASS** |
| Full Regression Suite | `npm run test` (`tsx --test tests/**/*.test.ts`) | **PASS** — exit `0`, **313/313 pass**, 100 suites, 0 fail, 0 skipped, 41.16s |
| Production Web + Server Build | `npm run build` (`vite build && esbuild server.ts`) | **PASS** — exit `0` (`dist/index.html 3.86 kB`, `dist/assets/index-Y0evK8BK.js 4,553.65 kB`, `dist/server.cjs 1.2mb`) |

---

## 2. Phase-by-Phase Status Matrix

| Phase | Area | Status | Evidence & Notes |
|---|---|---|---|
| **0** | Audit & Backup Coverage Mapping | **Fixed** | `docs/AUDIT.md`, `docs/BACKUP_COVERAGE.md` (73 SQL tables mapped). Hosted Supabase runtime inspection remains **Not tested** (`.env` absent). |
| **1** | Registration, Login & Username Mapping | **Fixed** *(code)* / **Not tested** *(live Auth)* | `tests/phase1_registration_and_login.test.ts` passes. Migration `2026122101` not applied to staging yet. `docs/PHASE1_BROKEN_ACCOUNTS_REPAIR.md` unexecuted awaiting approval. |
| **2** | Permissions & Business Isolation | **Fixed** *(code)* / **Not tested** *(live Postgres RLS)* | `tests/phase2_permissions_and_isolation.test.ts` passes (8/8). Migration `2026122102` not applied to staging yet. |
| **3** | Two Invoice Modes (`non_inventory` / `inventory_linked`) | **Fixed** *(code)* / **Blocked** *(backfill approval)* | `tests/phase3_two_invoice_modes.test.ts` passes. Migration `2026122103` additive only; historical backfill proposed in `docs/PHASE3_EXISTING_INVOICES_MODE_MIGRATION.md` not executed. |
| **4** | Rate, Line Total & GST Engine | **Fixed** | `src/utils/gstEngine.test.ts` (13/13) and `tests/phase4_rate_total_gst.test.ts` pass. Migration `2026122104` not applied to staging yet. |
| **5** | Customer Workspace & Isolation | **Fixed** *(code)* / **Blocked** *(merge approval)* | `tests/phase5_customer_workspace.test.ts` passes. Migration `2026122105` not applied to staging yet. Duplicate consolidation in `docs/PHASE5_DUPLICATE_PARTIES_REPAIR.md` remains `autoMergedCount: 0`. |
| **6** | Simple Single-File Encrypted `.invbak` v2 | **Fixed** *(code)* / **Blocked** *(prod keyring env)* | `tests/phase6_simple_encrypted_invbak.test.ts` passes (4/4). Deployed servers must configure `BACKUP_MASTER_KEY_CURRENT_ID` & `BACKUP_MASTER_KEYS` (fails closed `503`). |
| **7** | Complete Restore & Vyapar `.vyb` Import | **Partially fixed** | `tests/phase7_complete_restore_and_vyb.test.ts` passes (4/4). Fixed FK waves, old-to-new ID mapping, `.vyb` walk-in/dualRole/`other_accounts`/cheques/`skippedRecords`, and SQL column mismatches in `2026122106`. **Remaining:** live Postgres execution of `2026122106`, `invoices.branch_id` update inside `_restore_business_backup_subcollections`, user-provided external `.vyb` file test, and cross-business Storage binary copy. |
| **8** | Registers & Returns | **Fixed** | `tests/phase8_registers_and_returns.test.ts` (3/3) and `tests/phase6_business_workspace.test.ts` (29/29) pass. Exact 7-column Sales & Purchase Registers, compact GST split, separate Accept/Post vs Return, backend over-return block (`400 OVER_RETURN_BLOCKED`), `shouldAffectInventoryForDocument` gating, and mobile Draft/Post/Return parity. |
| **9** | Payments & Banking | **Partially fixed** | `tests/phase9_payments_and_banking.test.ts`, `phase2_permissions_and_isolation.test.ts`, and `phase3_banking.test.ts` pass (29/29). Multi-invoice `allocations[]`, negative/excess/duplicate/wrong-direction/cross-business guards, `POST /api/mobile/payments/:id/reverse`, cheque bounce, fund transfers, CSV dedupe, and multi-bank ledger isolation fixed. **Remaining:** dedicated Postgres RPC wrapping payment + allocations + journal writes in one DB transaction (currently compensating rollback in service layer). |
| **10** | Financial & Sales Reports | **Fixed** | `tests/phase10_financial_reports.test.ts` (2/2), `tests/phase4_accounting_gate.test.ts`, and `tests/accounting_engine.test.ts` pass. Drawings sign bug fixed, zero dropped ledger accounts (`usedAccountIds`), GL drill-down IDs + clickable UI rows, and `unbalancedSources` diagnostics with zero forced balancing figure. |
| **11** | GST Reports (`GSTR-1`, `2B`, `3B`) | **Fixed** *(code)* / **Not tested** *(CA Gate)* | `docs/GST_NOTES.md` cites CBIC Notification No. 12/2024 – Central Tax (`₹1,00,000` B2CL effective `2024-08-01`, `₹2,50,000` historical), GSTN Table 12 HSN Phase-III (`hsn_b2b` / `hsn_b2c`), IMS/GSTR-2B, and Rule 88A. Server no longer auto-grants ITC (`itc_decision = 'review_required'`). `tests/phase11_gst_reports.test.ts` + 3 GST suites pass (25/25). **Requires CA sign-off on a sample period.** |
| **12** | Mobile Parity & UI | **Fixed** *(code)* / **Not tested** *(physical device)* | Removed duplicate tax math from `apps/mobile/app/screens/expenses.tsx` (uses shared `calculateGstDocument`), fixed inclusive export double-GST bug, filtered `openPartyInvoices` by payment direction in `payments-expenses.tsx`. `tests/phase12_mobile_parity_and_ui.test.ts` + `mobile_full_parity.test.ts` + `phase7_mobile_ux_gate.test.ts` pass (20/20). |
| **13** | Final Regression & Report | **Fixed** | Full 313/313 suite, GST 13/13, Web/Server lint, Mobile lint, and Production build all exit `0`. No deployment performed. |

---

## 3. Pending Migrations (Not Yet Applied to Hosted Supabase)

All 6 additive migrations created across Phases 1–7 remain unapplied because `.env` / staging database credentials are absent locally. Apply and verify them **on staging first**, in order:
1. `supabase/migrations/2026122101_phase1_registration_login_and_username.sql`
2. `supabase/migrations/2026122102_phase2_permissions_and_rls_hardening.sql`
3. `supabase/migrations/2026122103_phase3_invoice_modes.sql`
4. `supabase/migrations/2026122104_phase4_rate_total_gst.sql`
5. `supabase/migrations/2026122105_phase5_customer_workspace.sql`
6. `supabase/migrations/2026122106_phase7_complete_atomic_restore.sql`

---

## 4. Open Items & Manual Checks Required Before Release

- **Not tested:** Live Supabase Auth (email confirmation ON/OFF, Google OAuth), live PostgreSQL RLS enforcement with multi-tenant JWTs, live execution of all 6 pending migrations, real user-provided `.vyb` sample file import, physical Android device + Expo Web manual click-through, and desktop browser visual QA.
- **Blocked pending user/CA sign-off:**
  - `docs/PHASE1_BROKEN_ACCOUNTS_REPAIR.md` (optional broken-account repair SQL)
  - `docs/PHASE3_EXISTING_INVOICES_MODE_MIGRATION.md` (optional historical `invoice_mode` backfill)
  - `docs/PHASE5_DUPLICATE_PARTIES_REPAIR.md` (optional duplicate party merge plan)
  - `docs/GST_NOTES.md` (CA verification of a sample GSTR-1/2B/3B period)
  - Production server `BACKUP_MASTER_KEY_CURRENT_ID` and `BACKUP_MASTER_KEYS` provisioning (or KMS adapter).
- **Known technical debt (low risk, documented):**
  - `restore_business_backup_atomic` RPC omits `invoices.branch_id` / `invoices.gst_registration_id` (handled via sequential `db.ts` cloud push).
  - Cross-business Storage attachment binaries are reported as metadata in `attachmentsReport` (re-upload required).
  - `MobileSyncService.recordPayment` uses service-layer compensating rollback rather than a single Postgres RPC transaction.
  - Existing Vite bundle size warning (`index-*.js` ~4.55 MB) and `eval` warning in `src/utils/pdfGenerator.ts` (pre-existing).
