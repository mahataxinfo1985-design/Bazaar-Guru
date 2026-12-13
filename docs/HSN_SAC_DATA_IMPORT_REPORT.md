# Bazaar-Guru: HSN_SAC.xlsx Data Import Report

## 1. Source Workbook Provenance

- **Source File:** `HSN_SAC.xlsx` (stored read-only at `server/data/HSN_SAC.xlsx`; original upload untouched)
- **File Size:** `668,474` bytes
- **SHA-256 Checksum:** `051108e31063f1ef0d6dfb005a622bcc848878fa2d94fae51a73e67f8916871e`
- **Worksheets Detected:**
  1. `HSN_MSTR` (Columns: `HSN_CD`, `HSN_Description`)
  2. `SAC_MSTR` (Columns: `SAC_CD`, `SAC_Description`)
- **Provenance & Legal Currency Notice:** This workbook serves as the supplied source dataset. Bazaar-Guru stores its filename, sheet name, SHA-256 checksum, and dataset version metadata. Legal currency and current-period CBIC GST tariff notifications require independent statutory verification before production tax reliance.

## 2. Workbook Parsing & Verification Counts

| Worksheet | Target Table | Expected Rows | Parsed Total Data Rows | Accepted Rows | Rejected Rows | Duplicate Rows | Warnings |
|---|---|---:|---:|---:|---:|---:|---:|
| `HSN_MSTR` | `public.hsn_master` | 21,935 | 21,935 | **21,935** | 0 | 0 | 21 |
| `SAC_MSTR` | `public.sac_master` | 681 | 681 | **681** | 0 | 0 | 0 |
| **Total** | — | **22,616** | **22,616** | **22,616** | **0** | **0** | **21** |

## 3. Code Length & Formatting Statistics

- **Leading-Zero Codes Preserved (`HSN_MSTR`):** `1,774` records beginning with `0` (e.g., `01`, `0101`, `03061910`).
- **HSN Code Lengths Observed:**
  - 2 digits: `98`
  - 4 digits: `1,348`
  - 5 digits: `3`
  - 6 digits: `5,773`
  - 7 digits: `4` (includes `2307 00` and `2514 00` which contain an internal space preserved verbatim)
  - 8 digits: `14,709`
- **SAC Code Lengths Observed:**
  - 2 digits: `1` (`99` - All Services)
  - 4 digits: `31`
  - 6 digits: `649`

## 4. Import Mechanism & Idempotency

- **Parser:** `server/hsn/hsnSacWorkbookParser.ts` (`parseHsnSacWorkbook`) reads cells using formatted text strings (`raw: false`, reading cell `.w` / `.v`) so Excel numeric coercion never strips leading zeros.
- **Controlled CLI Importer:** `scripts/import_hsn_dataset.ts` / `server/hsn/supabaseHsnImporter.ts` checks `hsn_sac_import_batches` for matching `(file_checksum, source_sheet)` prior to upserting in batches of 1,000 rows (`onConflict: 'hsn_code'` and `'sac_code'`), and verifies post-import counts via Supabase `count: 'exact'`.
- **Supabase Deployment Prerequisite:** Executing `scripts/import_hsn_dataset.ts` against the configured project detects `PGRST205` (SQL DDL migrations in `supabase/migrations/20261214_hsn_sac_master_tables.sql` have not yet been executed in the remote project SQL editor, because REST API credentials alone cannot run `CREATE TABLE` DDL). See `docs/KNOWN_ISSUES.md`.
