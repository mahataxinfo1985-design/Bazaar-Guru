# Bazaar-Guru: HSN & SAC Master Data Architecture

## 1. Authoritative Data Model

Bazaar-Guru separates **Goods classifications (HSN)** and **Services classifications (SAC)** into independent PostgreSQL master tables defined in `supabase/migrations/20261214_hsn_sac_master_tables.sql` (and mirrored in `supabase/all_migrations.sql`):

1. **`public.hsn_master`**
   - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
   - `hsn_code TEXT NOT NULL UNIQUE` — Stored strictly as `TEXT` (preserves 1,774 leading-zero codes such as `01`, `0101`, `03061910`, and exact source formatting such as internal spaces in `2307 00` and `2514 00`)
   - `description TEXT` — Nullable because row 10762 (`52083110`) in `HSN_MSTR` contains an Excel formula error `#NAME?`
   - `code_length INTEGER NOT NULL CHECK (code_length > 0)` — Observed lengths in `HSN_SAC.xlsx`: 2, 4, 5, 6, 7, 8
   - `source_sheet TEXT NOT NULL DEFAULT 'HSN_MSTR'`
   - `source_version TEXT NOT NULL`
   - `is_active BOOLEAN NOT NULL DEFAULT TRUE`
   - `created_at`, `updated_at TIMESTAMPTZ`
   - **Indexes:** B-tree (`text_pattern_ops`) prefix index on `hsn_code`, B-tree on `code_length` & `is_active`, GIN trigram (`gin_trgm_ops`) on `LOWER(COALESCE(description, ''))`, and GIN full-text index (`to_tsvector`).

2. **`public.sac_master`**
   - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
   - `sac_code TEXT NOT NULL UNIQUE` — Stored strictly as `TEXT`
   - `description TEXT NOT NULL`
   - `code_length INTEGER NOT NULL CHECK (code_length > 0)` — Observed lengths in `HSN_SAC.xlsx`: 2, 4, 6
   - `source_sheet TEXT NOT NULL DEFAULT 'SAC_MSTR'`
   - `source_version TEXT NOT NULL`
   - `is_active BOOLEAN NOT NULL DEFAULT TRUE`
   - `created_at`, `updated_at TIMESTAMPTZ`
   - **Indexes:** B-tree (`text_pattern_ops`) on `sac_code`, `code_length`, `is_active`, GIN trigram (`gin_trgm_ops`) on `LOWER(description)`, and GIN full-text index (`to_tsvector`).

3. **`public.hsn_sac_import_batches`**
   - Records provenance for every controlled workbook import: `source_filename`, `source_sheet`, `import_timestamp`, `dataset_version`, `file_checksum` (SHA-256), `total_rows`, `accepted_rows`, `rejected_rows`, `duplicate_rows`, `warning_rows`, `warnings` JSONB, and unique constraint `(file_checksum, source_sheet)` preventing duplicate imports of identical source files.

4. **Product & Invoice Snapshot Separation (`public.items` & `public.invoice_items`)**
   - Added `item_type` (`'goods' | 'service'`), `sac_code TEXT`, and `classification_description TEXT`.
   - Constraint `chk_items_type_classification` prevents simultaneous population of `hsn_code` and `sac_code` and enforces goods-to-HSN vs service-to-SAC discipline.
   - Invoice line items (`public.invoice_items`) store the item's `hsn_code` / `sac_code` and `classification_description` as an immutable historical snapshot at transaction time so future master updates do not alter already issued invoices.

## 2. Security & Row-Level Security (RLS)

- RLS is enabled on `hsn_master`, `sac_master`, and `hsn_sac_import_batches`.
- Read (`SELECT`) is permitted via policy (`hsn_master_read_all`, `sac_master_read_all`, `hsn_sac_import_batches_read_auth`).
- Write privileges (`INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`) are explicitly revoked from `anon` and `authenticated` roles; only backend `service_role` operations (`server/lib/supabaseAdmin.ts`) can mutate master records.
- Service-role credentials remain strictly server-side (`server/`) and are never bundled into frontend `src/`.

## 3. GST Rate Independence

- Neither `hsn_master` nor `sac_master` assigns, infers, or overwrites GST tax rates. GST rate selection remains governed exclusively by the tax engine (`src/utils/gstEngine.ts`) and item/product tax configuration.
- Previously hardcoded frontend fallback arrays (`HSN_SAC_REGISTRY` in `src/services/catalog/productCatalogService.ts` and keyword guessers in `ItemModal.tsx`) were removed.
- The local SQLite database file (`data/hsn_master.db`) was removed; the backend operates directly against Supabase PostgreSQL (when migrated) and parses the immutable read-only `server/data/HSN_SAC.xlsx` source workbook directly into memory without maintaining a second local persistent SQLite store.
