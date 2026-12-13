-- ============================================================================
-- BAZAAR-GURU MIGRATION: SEPARATE HSN & SAC MASTER TABLES + AUDIT METADATA
-- Migration: 20261214_hsn_sac_master_tables.sql
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Upgrade legacy single-table draft if previously created with `code` instead of `hsn_code`
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'hsn_master'
      AND column_name = 'code'
  ) AND NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'hsn_master'
      AND column_name = 'hsn_code'
  ) THEN
    DROP TABLE public.hsn_master CASCADE;
  END IF;
END $$;

-- 1. Authoritative HSN Master Table (Goods only, TEXT preserving leading zeros)
CREATE TABLE IF NOT EXISTS public.hsn_master (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  hsn_code TEXT NOT NULL UNIQUE,
  description TEXT,
  code_length INTEGER NOT NULL CHECK (code_length > 0),
  source_sheet TEXT NOT NULL DEFAULT 'HSN_MSTR',
  source_version TEXT NOT NULL DEFAULT 'HSN_SAC.xlsx',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_hsn_master_code_prefix ON public.hsn_master (hsn_code text_pattern_ops);
CREATE INDEX IF NOT EXISTS idx_hsn_master_length ON public.hsn_master (code_length);
CREATE INDEX IF NOT EXISTS idx_hsn_master_active ON public.hsn_master (is_active);
CREATE INDEX IF NOT EXISTS idx_hsn_master_desc_trgm ON public.hsn_master USING gin (LOWER(COALESCE(description, '')) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_hsn_master_desc_fts ON public.hsn_master USING gin (to_tsvector('english', COALESCE(description, '')));

-- 2. Authoritative SAC Master Table (Services only, TEXT preserving exact string codes)
CREATE TABLE IF NOT EXISTS public.sac_master (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sac_code TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL,
  code_length INTEGER NOT NULL CHECK (code_length > 0),
  source_sheet TEXT NOT NULL DEFAULT 'SAC_MSTR',
  source_version TEXT NOT NULL DEFAULT 'HSN_SAC.xlsx',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_sac_master_code_prefix ON public.sac_master (sac_code text_pattern_ops);
CREATE INDEX IF NOT EXISTS idx_sac_master_length ON public.sac_master (code_length);
CREATE INDEX IF NOT EXISTS idx_sac_master_active ON public.sac_master (is_active);
CREATE INDEX IF NOT EXISTS idx_sac_master_desc_trgm ON public.sac_master USING gin (LOWER(description) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_sac_master_desc_fts ON public.sac_master USING gin (to_tsvector('english', description));

-- 3. Master Dataset Versioning & Import Audit Log
CREATE TABLE IF NOT EXISTS public.hsn_sac_import_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_filename TEXT NOT NULL,
  source_sheet TEXT NOT NULL CHECK (source_sheet IN ('HSN_MSTR', 'SAC_MSTR')),
  import_timestamp TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  dataset_version TEXT NOT NULL,
  file_checksum TEXT NOT NULL,
  total_rows INTEGER NOT NULL DEFAULT 0,
  accepted_rows INTEGER NOT NULL DEFAULT 0,
  rejected_rows INTEGER NOT NULL DEFAULT 0,
  duplicate_rows INTEGER NOT NULL DEFAULT 0,
  warning_rows INTEGER NOT NULL DEFAULT 0,
  warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'completed',
  CONSTRAINT uq_hsn_sac_import_checksum_sheet UNIQUE (file_checksum, source_sheet)
);

-- 4. Strict Row-Level Security & Privilege Hardening on Master Data
ALTER TABLE public.hsn_master ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sac_master ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hsn_sac_import_batches ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "hsn_master_read_all" ON public.hsn_master;
CREATE POLICY "hsn_master_read_all"
  ON public.hsn_master FOR SELECT
  TO authenticated, anon
  USING (true);

DROP POLICY IF EXISTS "sac_master_read_all" ON public.sac_master;
CREATE POLICY "sac_master_read_all"
  ON public.sac_master FOR SELECT
  TO authenticated, anon
  USING (true);

DROP POLICY IF EXISTS "hsn_sac_import_batches_read_auth" ON public.hsn_sac_import_batches;
CREATE POLICY "hsn_sac_import_batches_read_auth"
  ON public.hsn_sac_import_batches FOR SELECT
  TO authenticated
  USING (true);

-- Explicitly deny client mutations (only backend service_role may write master tables)
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.hsn_master FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.sac_master FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.hsn_sac_import_batches FROM anon, authenticated;

-- 5. Product / Service Classification Columns & Snapshot Support on items & invoice_items
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'items'
  ) THEN
    ALTER TABLE public.items
      ADD COLUMN IF NOT EXISTS item_type TEXT NOT NULL DEFAULT 'goods',
      ADD COLUMN IF NOT EXISTS sac_code TEXT,
      ADD COLUMN IF NOT EXISTS classification_description TEXT;

    UPDATE public.items SET hsn_code = NULL WHERE hsn_code IS NOT NULL AND BTRIM(hsn_code) = '';
    UPDATE public.items SET sac_code = NULL WHERE sac_code IS NOT NULL AND BTRIM(sac_code) = '';

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_items_type_classification') THEN
      ALTER TABLE public.items
        ADD CONSTRAINT chk_items_type_classification
        CHECK (
          item_type IN ('goods', 'service')
          AND NOT (hsn_code IS NOT NULL AND BTRIM(hsn_code) <> '' AND sac_code IS NOT NULL AND BTRIM(sac_code) <> '')
          AND (
            (item_type = 'goods' AND (sac_code IS NULL OR BTRIM(sac_code) = ''))
            OR
            (item_type = 'service' AND (hsn_code IS NULL OR BTRIM(hsn_code) = ''))
          )
        ) NOT VALID;
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'invoice_items'
  ) THEN
    ALTER TABLE public.invoice_items
      ADD COLUMN IF NOT EXISTS item_type TEXT NOT NULL DEFAULT 'goods',
      ADD COLUMN IF NOT EXISTS sac_code TEXT,
      ADD COLUMN IF NOT EXISTS classification_description TEXT;
  END IF;
END $$;
