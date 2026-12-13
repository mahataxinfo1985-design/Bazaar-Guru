# Bazaar-Guru Verification & Automated Test Report

**Execution Date:** December 13, 2026  
**Commands Executed:**
1. `npm run lint` (`tsc --noEmit`) &rarr; Exit `0` (`0` TypeScript errors)
2. `npm test` (`tsx --test tests/**/*.test.ts`) &rarr; Exit `0` (**127 / 127 tests PASS**, **50 suites PASS**, **0 FAIL**, **0 SKIPPED**, Duration: `5795.27 ms`)
3. `npm run test:gst` (`tsx src/utils/gstEngine.test.ts`) &rarr; Exit `0`
4. `npm run build` (`vite build && esbuild server.ts ...`) &rarr; Exit `0`

---

## Automated Suite Breakdown (`npm test`)

| Suite File | Focus Area | Tests Observed | Result |
|---|---|---:|---|
| `tests/accounting_engine.test.ts` | Double-Entry Journals ($Dr==Cr$), Trial Balance, FY Period Locks, Migration | Pass | **PASS** |
| `tests/e2e_production_readiness.test.ts` | Auth validation, Multi-Tenant isolation, GST reverse calc, WAC/FIFO, 1,000-item perf benchmark | Pass | **PASS** |
| `tests/hsn_master_validation.test.ts` | `/api/hsn/*`, valid/invalid/inactive/expired codes, chapter/heading search, API bypass prevention (`POST /api/products`, `PUT /api/products/:id`, `/api/products/bulk-import`, `/api/invoices`, `/api/purchases`), CSV dataset loader | 6 tests | **PASS** |
| `tests/phase3_banking.test.ts` | Payment In/Out, FIFO allocation, Contra transfers, Cheques, BRS, Ageing | Pass | **PASS** |
| `tests/phase4_inventory_reports.test.ts` | Movement-derived stock, WAC/FIFO, COGS, Inter-godown transfers, P&L/BS/TB/Cash Flow | Pass | **PASS** |
| `tests/phase5_offline_sync_backup.test.ts` | v3.0 SHA-256 backup verification, tamper detection, v2.0 upgrade, outbox idempotency | Pass | **PASS** |
| `tests/phase6_business_workspace.test.ts` | Quotations, SO, Challan, PO, GRN, Returns, Numbering, RBAC, Notifications, Global Search | Pass | **PASS** |
| `tests/unified_backup_manager.test.ts` | Format detection, ZIP magic bytes, v2.0->v3.0 migration, SHA-256 tamper rejection, fixture integrity check | 4 tests | **PASS** |
| `tests/vyb_import_export.test.ts` | Reference `.vyb` read-only inspection (`user_version=111`, `integrity_check=ok`, `91` tables), full 280-txn import & ID mapping, security rejection (non-ZIP, corrupt SQLite, v999, `../` traversal, `>50MB`), `.vyb` SQLite export + round-trip re-import, HTTP `401`/`403` tenant isolation | 5 tests | **PASS** |

---

## Build Artifacts Verified (`npm run build`)

- `dist/index.html`: `0.68 kB` (gzip `0.39 kB`)
- `dist/assets/index-D__6twb6.css`: `73.21 kB` (gzip `13.36 kB`)
- `dist/assets/index-CkxS0Ov7.js`: `3,671.80 kB` (gzip `1,272.21 kB`)
- `dist/server.cjs`: `153.8 kb` (+ sourcemap `274.1 kb`)

---

## Unexecuted / Blocked Tests

- **Proprietary Vyapar Runtime Restore:** **BLOCKED** — Official Vyapar application environment is not present; `.vyb` export tested cleanly via internal SQLite integrity checks, FK validation, ZIP validation, and Bazaar-Guru round-trip re-import.
- **Live Remote Supabase PostgREST Integration:** **BLOCKED BY PENDING MIGRATION** — Cloud tables currently return `PGRST205` until SQL scripts in `supabase/` are run against the remote project.
