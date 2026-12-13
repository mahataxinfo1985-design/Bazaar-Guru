-- ============================================================================
-- BAZAAR-GURU MIGRATION: HSN MASTER DATABASE & VYAPAR (.VYB) BACKUP METADATA
-- Migration: 20261213_hsn_master_and_vyb.sql
-- ============================================================================

-- 1. Authoritative HSN / SAC Master Table
CREATE TABLE IF NOT EXISTS public.hsn_master (
  code TEXT PRIMARY KEY,
  code_type TEXT NOT NULL CHECK (code_type IN ('HSN', 'SAC')),
  chapter TEXT NOT NULL,
  heading TEXT,
  subheading TEXT,
  tariff_item TEXT,
  description TEXT NOT NULL,
  parent_code TEXT,
  effective_from DATE NOT NULL DEFAULT '2017-07-01',
  effective_to DATE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  source TEXT NOT NULL DEFAULT 'CBIC_GST_TARIFF_SCHEDULE',
  dataset_version TEXT NOT NULL DEFAULT 'CBIC-GST-2026.1',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_hsn_master_chapter ON public.hsn_master(chapter);
CREATE INDEX IF NOT EXISTS idx_hsn_master_heading ON public.hsn_master(heading);
CREATE INDEX IF NOT EXISTS idx_hsn_master_active ON public.hsn_master(is_active);
CREATE INDEX IF NOT EXISTS idx_hsn_master_desc ON public.hsn_master USING gin (to_tsvector('english', description));

ALTER TABLE public.hsn_master ENABLE ROW LEVEL SECURITY;

-- Anyone authenticated (and public read if needed for catalog lookup) can read active HSN definitions;
-- Only service_role / backend admin can modify master tariff definitions.
CREATE POLICY "hsn_master_read_all"
  ON public.hsn_master FOR SELECT
  TO authenticated, anon
  USING (true);

-- 2. Source-to-Destination Identity Mapping Table (for .vyb / external backup imports)
CREATE TABLE IF NOT EXISTS public.vyb_id_mappings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  source_system TEXT NOT NULL DEFAULT 'vyapar_vyb',
  source_schema_version INTEGER NOT NULL,
  source_table TEXT NOT NULL,
  source_record_id TEXT NOT NULL,
  destination_table TEXT NOT NULL,
  destination_record_id TEXT NOT NULL,
  import_batch_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_vyb_source_mapping UNIQUE (business_id, source_system, source_table, source_record_id)
);

CREATE INDEX IF NOT EXISTS idx_vyb_mappings_business ON public.vyb_id_mappings(business_id);
CREATE INDEX IF NOT EXISTS idx_vyb_mappings_batch ON public.vyb_id_mappings(import_batch_id);

ALTER TABLE public.vyb_id_mappings ENABLE ROW LEVEL SECURITY;

CREATE POLICY "vyb_mappings_tenant_isolation"
  ON public.vyb_id_mappings FOR ALL
  TO authenticated
  USING (public.is_business_member(business_id) OR business_id = auth.uid());

-- 3. Backup & Restore Audit History (covers .invbak, .json, .vyb)
CREATE TABLE IF NOT EXISTS public.backup_history (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  format TEXT NOT NULL CHECK (format IN ('invbak', 'json', 'vyb')),
  direction TEXT NOT NULL CHECK (direction IN ('export', 'import', 'pre_restore_snapshot')),
  schema_version TEXT,
  checksum TEXT,
  record_counts JSONB DEFAULT '{}'::jsonb,
  unmapped_summary JSONB DEFAULT '{}'::jsonb,
  hsn_audit_summary JSONB DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'completed',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_backup_history_business ON public.backup_history(business_id);

ALTER TABLE public.backup_history ENABLE ROW LEVEL SECURITY;

CREATE POLICY "backup_history_tenant_isolation"
  ON public.backup_history FOR ALL
  TO authenticated
  USING (public.is_business_member(business_id) OR business_id = auth.uid());
