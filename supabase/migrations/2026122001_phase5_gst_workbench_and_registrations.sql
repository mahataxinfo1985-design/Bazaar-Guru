-- ============================================================================
-- PHASE 5: GST WORKBENCH REGISTRATIONS, SCHEMA ALIGNMENT & EXPORT CATEGORIES
-- Backward-compatible additive migration (preserves all existing records)
-- ============================================================================

-- 1. Business GST Settings Columns on public.businesses (align frontend SettingsView + db.ts)
ALTER TABLE public.businesses
  ADD COLUMN IF NOT EXISTS gst_registration_type TEXT DEFAULT 'Regular',
  ADD COLUMN IF NOT EXISTS is_composition BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS default_gst_rate NUMERIC(5,2) NOT NULL DEFAULT 18.00,
  ADD COLUMN IF NOT EXISTS tax_inclusive_default BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS gst_round_off_mode TEXT NOT NULL DEFAULT 'normal',
  ADD COLUMN IF NOT EXISTS eway_bill_threshold NUMERIC(15,2) NOT NULL DEFAULT 50000.00,
  ADD COLUMN IF NOT EXISTS qrmp_opted BOOLEAN NOT NULL DEFAULT FALSE;

-- 2. Business Multi-GSTIN Registrations Table
CREATE TABLE IF NOT EXISTS public.business_gst_registrations (
  id TEXT PRIMARY KEY DEFAULT ('bgr_' || gen_random_uuid()::text),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  gstin TEXT NOT NULL,
  legal_name TEXT NOT NULL DEFAULT '',
  trade_name TEXT,
  state_code TEXT NOT NULL,
  state_name TEXT NOT NULL,
  registration_type TEXT NOT NULL DEFAULT 'regular'
    CHECK (registration_type IN ('regular', 'composition', 'sez_unit', 'sez_developer', 'isd', 'casual')),
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  effective_from DATE,
  effective_to DATE,
  notes TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_business_gst_reg_gstin UNIQUE (business_id, gstin)
);

CREATE INDEX IF NOT EXISTS idx_biz_gst_regs_biz
  ON public.business_gst_registrations (business_id, is_active);

ALTER TABLE public.business_gst_registrations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "biz_gst_regs_select" ON public.business_gst_registrations;
CREATE POLICY "biz_gst_regs_select" ON public.business_gst_registrations
  FOR SELECT TO authenticated USING (public.is_business_member(business_id));

DROP POLICY IF EXISTS "biz_gst_regs_write" ON public.business_gst_registrations;
CREATE POLICY "biz_gst_regs_write" ON public.business_gst_registrations
  FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']));

-- 3. Optional registration_gstin filter tags on return periods, challans, LUTs & 2B batches
ALTER TABLE public.business_lut_records
  ADD COLUMN IF NOT EXISTS registration_gstin TEXT;

ALTER TABLE public.gst_return_periods
  ADD COLUMN IF NOT EXISTS registration_gstin TEXT;

ALTER TABLE public.gst_challans
  ADD COLUMN IF NOT EXISTS registration_gstin TEXT;

ALTER TABLE public.gstr2b_import_batches
  ADD COLUMN IF NOT EXISTS registration_gstin TEXT;

-- 4. Expand gst_document_files allowed export categories safely
DO $$
BEGIN
  IF to_regclass('public.gst_document_files') IS NOT NULL THEN
    ALTER TABLE public.gst_document_files DROP CONSTRAINT IF EXISTS gst_document_files_category_check;
    ALTER TABLE public.gst_document_files
      ADD CONSTRAINT gst_document_files_category_check
      CHECK (category IN (
        'gstr1_export',
        'gstr3b_export',
        'gstr4_export',
        'gstr9_export',
        'gstr9c_export',
        'gstr2b_import',
        'gstr2b_recon_export',
        'gst_register_export',
        'challan_receipt',
        'challan_export',
        'lut_certificate',
        'lut_export',
        'eway_export',
        'other'
      ));
  END IF;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.business_gst_registrations TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
