-- ============================================================================
-- BAZAAR-GURU MIGRATION: VYAPAR (.VYB) BACKUP METADATA & AUDIT HISTORY
-- Migration: 20261213_hsn_master_and_vyb.sql
-- Note: HSN & SAC Master tables are defined separately in
--       20261214_hsn_sac_master_tables.sql (`hsn_master` and `sac_master`).
-- ============================================================================

-- 1. Source-to-Destination Identity Mapping Table (for .vyb / external backup imports)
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
