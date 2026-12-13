# Bazaar-Guru Verification & Automated Test Report

**Execution Date:** December 13, 2026  
**Commands Executed:**
1. `npm run lint` (`tsc --noEmit`) &rarr; Exit `0` (`0` TypeScript errors)
2. `npm run test:gst` (`tsx src/utils/gstEngine.test.ts`) &rarr; Exit `0`
3. `npx tsx --test tests/*.test.ts` &rarr; Exit `0` (**136 / 136 tests PASS**, **52 suites PASS**, **0 FAIL**, **0 SKIPPED**, Duration: `5846.69 ms`)
4. `npx tsx scripts/import_hsn_dataset.ts` &rarr; Exit `2` (Honest schema check against remote Supabase: detected missing `public.hsn_master` / `public.sac_master` tables with `migrationRequired: true`, parsed counts verified as `21,935` HSN + `681` SAC = `22,616` total)
5. `npm run build` (`vite build && esbuild server.ts ...`) &rarr; Exit `0`

---

## Automated Suite Breakdown (`npx tsx --test tests/*.test.ts`)

| Suite File | Focus Area | Result |
|---|---|---|
| `tests/accounting_engine.test.ts` | Double-Entry Journals ($Dr==Cr$), Trial Balance, FY Period Locks, Migration | **PASS** |
| `tests/e2e_production_readiness.test.ts` | Auth validation, Multi-Tenant isolation, GST reverse calc, WAC/FIFO, Perf benchmark | **PASS** |
| `tests/hsn_master_validation.test.ts` | `/api/hsn/*` & `/api/sac/*`, strict separation, active/expired bounds, search, bypass prevention | **PASS** |
| `tests/hsn_sac_workbook_and_workflows.test.ts` | `HSN_SAC.xlsx` parsing (`21,935` + `681`), leading zeros, duplicates, empty codes, formula warning, goods/services separation, historical snapshots, pagination limits, admin-only import, secret key scan | **PASS** |
| `tests/pdf_and_qr.test.ts` | Conditional bank details, UPI URI, offline PNG QR generation, bank account UPI fallback resolution, 6-theme PDF export | **PASS** |
| `tests/phase3_banking.test.ts` | Payment In/Out, FIFO allocation, Contra transfers, Cheques, BRS, Ageing | **PASS** |
| `tests/phase4_inventory_reports.test.ts` | Movement-derived stock, WAC/FIFO, COGS, Transfers, P&L/BS/TB/Cash Flow | **PASS** |
| `tests/phase5_offline_sync_backup.test.ts` | v3.0 SHA-256 backup verification, tamper detection, v2.0 upgrade, outbox idempotency | **PASS** |
| `tests/phase6_business_workspace.test.ts` | Quotations, SO, Challan, PO, GRN, Returns, Numbering, RBAC, Notifications, Search, zero hardcoded frontend HSN arrays | **PASS** |
| `tests/unified_backup_manager.test.ts` | Format detection, ZIP magic bytes, v2.0->v3.0 migration, SHA-256 verification | **PASS** |
| `tests/vyb_import_export.test.ts` | Reference `.vyb` inspection, 280-txn import, ZIP bomb/path traversal rejection, SQLite export round-trip, tenant isolation | **PASS** |

---

## Build Artifacts Verified (`npm run build`)

- `dist/index.html`: `0.68 kB` (gzip `0.38 kB`)
- `dist/assets/index-BxyGB35c.css`: `73.78 kB` (gzip `13.45 kB`)
- `dist/assets/index-CvbpCJwe.js`: `3,740.94 kB` (gzip `1,290.51 kB`)
- `dist/server.cjs`: `164.5 kb` (+ sourcemap `313.0 kb`)

---

## Blocked / Pending External Verification

- **Live Remote Supabase Import & PostgreSQL RLS Verification:** **BLOCKED BY PENDING MIGRATION** — `.env` contains REST/Auth credentials (`SUPABASE_URL`, `SUPABASE_SECRET_KEY`), not a direct Postgres `DATABASE_URL` or Supabase Management API token; PostgREST reports `PGRST205` until `supabase/all_migrations.sql` and `supabase/migrations/20261214_hsn_sac_master_tables.sql` are executed in the Supabase SQL Editor, after which running `npx tsx scripts/import_hsn_dataset.ts` will populate and verify all `22,616` rows in Supabase.
- **Proprietary Vyapar Runtime Restore:** **BLOCKED** — Official Vyapar application environment unavailable.
