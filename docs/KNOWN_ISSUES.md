# Bazaar-Guru: Known Issues & Launch Blockers

**Last Updated:** December 13, 2026

---

## 1. Deployment Prerequisites / Open Items

### Issue 1: Remote Supabase Schema Migrations Pending Execution (`PGRST205`)
- **Severity:** High (Deployment Blocker until applied)
- **Observation:** Live PostgREST checks against the configured `SUPABASE_URL` return `PGRST205 ("Could not find the table 'public.profiles' in the schema cache")` on core business tables (`profiles`, `businesses`, `parties`, `items`, `products`, `invoices`, `accounts`, `bank_accounts`, `expenses`, `hsn_master`).
- **Impact:** Cloud multi-device persistence will fail silently/fallback to client IndexedDB until `supabase/all_migrations.sql` and `supabase/migrations/20261213_hsn_master_and_vyb.sql` are executed in the live Supabase SQL Editor.

### Issue 2: Full Official 8-Digit CBIC HSN CSV Not Bundled by Default
- **Severity:** Medium
- **Observation:** `server/hsn/hsnDataset.ts` ships `222` verified official WCO/CBIC records (all 98 chapters, Chapter 99 SAC, and curated core GST tariff headings). Arbitrary or unseeded 6/8-digit tariff items are rejected as expected by backend validation until imported.
- **Remediation:** Obtain the official CBIC GST Tariff CSV/JSON export and load it via `npx tsx scripts/import_hsn_dataset.ts --file <cbic.csv>` or `POST /api/hsn/import`.

### Issue 3: Live Proprietary Vyapar `.vyb` Export Verification Blocked
- **Severity:** Low / Compatibility Disclosure
- **Observation:** Generated `.vyb` archives use genuine SQLite (`user_version = 111`, `Html/` + `<name>.vyp`), pass `PRAGMA integrity_check = ok`, `PRAGMA foreign_key_check` (`0` errors), and round-trip cleanly into Bazaar-Guru's `.vyb` importer. Restoration inside an official desktop/mobile Vyapar app runtime has **not** been tested because no Vyapar executable exists in this environment.
- **Status:** Explicitly labeled `best_effort_v111_compatible` in UI and API responses.

---

## 2. Non-Critical Observations

### Issue 4: Client Bundle Size (> 500 kB Vite Chunk Warning)
- **Severity:** Low
- **Cause:** Large PDF (`jspdf`, `html2canvas-pro`) and spreadsheet (`xlsx`) libraries are bundled in the primary chunk. Dynamic `import()` code-splitting is recommended post-launch.

### Issue 5: SPA Token Storage vs HttpOnly Cookies
- **Severity:** Medium (Security Hardening Recommendation)
- **Observation:** Client Supabase Auth currently stores tokens in browser `localStorage` (`src/lib/supabase.ts`), while backend API routes verify `Authorization: Bearer <jwt>` (`server/auth/authMiddleware.ts`). Migrating to a server-managed `HttpOnly`, `SameSite=Lax` cookie session proxy is recommended before enterprise multi-seat rollout.

### Issue 6: Government GSTN/GSP/IRP/E-Way Bill APIs Deferred
- **Severity:** Informational
- **Status:** Intentionally excluded in Phase 1 per specification. GSTR-1 and GSTR-3B summaries export to Excel/CSV/JSON for manual portal upload.
