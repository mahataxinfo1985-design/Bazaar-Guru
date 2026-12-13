# Bazaar-Guru: Known Issues & Launch Blockers

**Last Updated:** December 13, 2026

---

## 1. Deployment Prerequisites / Open Items

### Issue 1: Remote Supabase Schema Migrations Pending Execution (`PGRST205`)
- **Severity:** High (Deployment Blocker until applied)
- **Observation:** Live PostgREST checks against the configured `SUPABASE_URL` (`https://lftbzabnaxvnhbamyhot.supabase.co`) return `PGRST205` (`Could not find the table 'public.hsn_master' / 'public.businesses' in the schema cache`). `.env` contains Supabase REST/Service-Role keys but not a direct PostgreSQL `DATABASE_URL` or Supabase Management API token to run DDL statements from this environment.
- **Impact & Remediation:**
  1. Execute `supabase/all_migrations.sql` and `supabase/migrations/20261214_hsn_sac_master_tables.sql` in the Supabase SQL Editor.
  2. Immediately run `npx tsx scripts/import_hsn_dataset.ts` to populate `public.hsn_master` (`21,935` rows) and `public.sac_master` (`681` rows) in Supabase and record checksum batch logs in `public.hsn_sac_import_batches`.

### Issue 2: Live Proprietary Vyapar `.vyb` Export Verification Blocked
- **Severity:** Low / Compatibility Disclosure
- **Observation:** Generated `.vyb` archives use SQLite (`user_version = 111`, `Html/` + `<name>.vyp`), pass `PRAGMA integrity_check = ok`, `PRAGMA foreign_key_check` (`0` errors), and round-trip cleanly into Bazaar-Guru's `.vyb` importer. Testing inside an official Vyapar desktop/mobile app runtime is not available here.

### Issue 3: HSN_SAC.xlsx Source Data Anomalies (21 Rows in `HSN_MSTR`)
- **Severity:** Informational
- **Observation:** Row `10762` (`52083110`) contains a broken Excel formula (`#NAME?`) stored cleanly as `NULL` description, `20` entries use `"-"` verbatim descriptions, and `2` codes (`2307 00`, `2514 00`) include internal whitespace. Statutory GST applicability and latest CBIC notifications should be verified independently.

---

## 2. Non-Critical Observations

### Issue 4: Client Bundle Size (> 500 kB Vite Chunk Warning)
- **Severity:** Low
- **Cause:** PDF (`jspdf`, `html2canvas-pro`) and spreadsheet (`xlsx`) packages inflate the main bundle (`3,740.94 kB` / `1,290.51 kB` gzip). Dynamic `import()` code-splitting is recommended post-launch.

### Issue 5: SPA Token Storage vs HttpOnly Cookies
- **Severity:** Medium (Security Hardening Recommendation)
- **Observation:** Client Supabase Auth stores tokens in browser storage while backend APIs verify Bearer JWTs. Migrating to a server-managed `HttpOnly` cookie session proxy is recommended before multi-seat enterprise rollout.
