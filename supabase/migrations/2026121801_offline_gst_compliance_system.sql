-- ============================================================================
-- BAZAAR-GURU MIGRATION: COMPLETE OFFLINE-FIRST GST DOCUMENTATION & COMPLIANCE
-- Migration: 2026121801_offline_gst_compliance_system.sql
-- Purpose:
--   1. Master data tables: gst_state_codes, gst_supply_categories,
--      gst_rate_master, gst_rate_history; safe extensions to hsn_master & sac_master.
--   2. Business GST profile extensions & business_lut_records.
--   3. Transaction historical snapshot & supply classification columns on
--      items, products, invoices, invoice_items, expenses.
--   4. Compliance & preparation tables: gst_return_periods, gst_return_drafts,
--      gstr2b_import_batches, gstr2b_lines, gstr2b_reconciliation_matches,
--      gst_challans, eway_bill_preparations, gst_document_files.
--   5. Strict RLS, tenant ownership checks, and master-table write locks.
-- ============================================================================

-- 1. Canonical Indian GST State & Union Territory Code Master
CREATE TABLE IF NOT EXISTS public.gst_state_codes (
  code TEXT PRIMARY KEY CHECK (code ~ '^[0-9]{2}$'),
  name TEXT NOT NULL UNIQUE,
  is_union_territory BOOLEAN NOT NULL DEFAULT FALSE,
  is_utgst_territory BOOLEAN NOT NULL DEFAULT FALSE,
  is_other_territory BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

INSERT INTO public.gst_state_codes (code, name, is_union_territory, is_utgst_territory, is_other_territory)
VALUES
  ('01', 'Jammu and Kashmir', TRUE, FALSE, FALSE),
  ('02', 'Himachal Pradesh', FALSE, FALSE, FALSE),
  ('03', 'Punjab', FALSE, FALSE, FALSE),
  ('04', 'Chandigarh', TRUE, TRUE, FALSE),
  ('05', 'Uttarakhand', FALSE, FALSE, FALSE),
  ('06', 'Haryana', FALSE, FALSE, FALSE),
  ('07', 'Delhi', TRUE, FALSE, FALSE),
  ('08', 'Rajasthan', FALSE, FALSE, FALSE),
  ('09', 'Uttar Pradesh', FALSE, FALSE, FALSE),
  ('10', 'Bihar', FALSE, FALSE, FALSE),
  ('11', 'Sikkim', FALSE, FALSE, FALSE),
  ('12', 'Arunachal Pradesh', FALSE, FALSE, FALSE),
  ('13', 'Nagaland', FALSE, FALSE, FALSE),
  ('14', 'Manipur', FALSE, FALSE, FALSE),
  ('15', 'Mizoram', FALSE, FALSE, FALSE),
  ('16', 'Tripura', FALSE, FALSE, FALSE),
  ('17', 'Meghalaya', FALSE, FALSE, FALSE),
  ('18', 'Assam', FALSE, FALSE, FALSE),
  ('19', 'West Bengal', FALSE, FALSE, FALSE),
  ('20', 'Jharkhand', FALSE, FALSE, FALSE),
  ('21', 'Odisha', FALSE, FALSE, FALSE),
  ('22', 'Chhattisgarh', FALSE, FALSE, FALSE),
  ('23', 'Madhya Pradesh', FALSE, FALSE, FALSE),
  ('24', 'Gujarat', FALSE, FALSE, FALSE),
  ('26', 'Dadra and Nagar Haveli and Daman and Diu', TRUE, TRUE, FALSE),
  ('27', 'Maharashtra', FALSE, FALSE, FALSE),
  ('29', 'Karnataka', FALSE, FALSE, FALSE),
  ('30', 'Goa', FALSE, FALSE, FALSE),
  ('31', 'Lakshadweep', TRUE, TRUE, FALSE),
  ('32', 'Kerala', FALSE, FALSE, FALSE),
  ('33', 'Tamil Nadu', FALSE, FALSE, FALSE),
  ('34', 'Puducherry', TRUE, FALSE, FALSE),
  ('35', 'Andaman and Nicobar Islands', TRUE, TRUE, FALSE),
  ('36', 'Telangana', FALSE, FALSE, FALSE),
  ('37', 'Andhra Pradesh', FALSE, FALSE, FALSE),
  ('38', 'Ladakh', TRUE, TRUE, FALSE),
  ('97', 'Other Territory', FALSE, FALSE, TRUE)
ON CONFLICT (code) DO UPDATE SET
  name = EXCLUDED.name,
  is_union_territory = EXCLUDED.is_union_territory,
  is_utgst_territory = EXCLUDED.is_utgst_territory,
  is_other_territory = EXCLUDED.is_other_territory;

ALTER TABLE public.gst_state_codes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "gst_state_codes_read" ON public.gst_state_codes;
CREATE POLICY "gst_state_codes_read" ON public.gst_state_codes
  FOR SELECT TO authenticated, anon USING (true);
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.gst_state_codes FROM anon, authenticated;
GRANT SELECT ON public.gst_state_codes TO anon, authenticated;

-- 2. Canonical GST Supply Categories
CREATE TABLE IF NOT EXISTS public.gst_supply_categories (
  code TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  description TEXT NOT NULL,
  is_taxable BOOLEAN NOT NULL DEFAULT TRUE,
  is_zero_rated BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

INSERT INTO public.gst_supply_categories (code, label, description, is_taxable, is_zero_rated)
VALUES
  ('taxable', 'Taxable Supply', 'Standard GST taxable goods or services attracting applicable GST & Cess rates.', TRUE, FALSE),
  ('nil_rated', 'Nil-Rated Supply', 'Supplies listed at 0% tariff rate under GST schedules.', FALSE, FALSE),
  ('exempt', 'Exempt Supply', 'Supplies wholly exempt from GST via notification under Sec 11 CGST / Sec 6 IGST.', FALSE, FALSE),
  ('non_gst', 'Non-GST Supply', 'Supplies outside GST ambit (e.g., petroleum, alcoholic liquor for human consumption).', FALSE, FALSE),
  ('zero_rated_export', 'Zero-Rated Export', 'Export of goods or services outside India (with IGST payment or under LUT).', TRUE, TRUE),
  ('sez_supply', 'SEZ Supply', 'Supply to Special Economic Zone unit or developer (with IGST or under LUT).', TRUE, TRUE)
ON CONFLICT (code) DO UPDATE SET
  label = EXCLUDED.label,
  description = EXCLUDED.description,
  is_taxable = EXCLUDED.is_taxable,
  is_zero_rated = EXCLUDED.is_zero_rated;

ALTER TABLE public.gst_supply_categories ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "gst_supply_categories_read" ON public.gst_supply_categories;
CREATE POLICY "gst_supply_categories_read" ON public.gst_supply_categories
  FOR SELECT TO authenticated, anon USING (true);
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.gst_supply_categories FROM anon, authenticated;
GRANT SELECT ON public.gst_supply_categories TO anon, authenticated;

-- 3. Extend HSN & SAC Master Tables Safely for Effective Dates & Default Rates
DO $$
BEGIN
  IF to_regclass('public.hsn_master') IS NOT NULL THEN
    ALTER TABLE public.hsn_master
      ADD COLUMN IF NOT EXISTS effective_from DATE NOT NULL DEFAULT DATE '2017-07-01',
      ADD COLUMN IF NOT EXISTS effective_to DATE,
      ADD COLUMN IF NOT EXISTS default_gst_rate NUMERIC(5,2),
      ADD COLUMN IF NOT EXISTS default_cess_rate NUMERIC(6,2) DEFAULT 0,
      ADD COLUMN IF NOT EXISTS uqc TEXT DEFAULT 'PCS';
  END IF;
  IF to_regclass('public.sac_master') IS NOT NULL THEN
    ALTER TABLE public.sac_master
      ADD COLUMN IF NOT EXISTS effective_from DATE NOT NULL DEFAULT DATE '2017-07-01',
      ADD COLUMN IF NOT EXISTS effective_to DATE,
      ADD COLUMN IF NOT EXISTS default_gst_rate NUMERIC(5,2),
      ADD COLUMN IF NOT EXISTS default_cess_rate NUMERIC(6,2) DEFAULT 0,
      ADD COLUMN IF NOT EXISTS uqc TEXT DEFAULT 'OTH';
  END IF;
END $$;

-- 4. Centralized Effective-Dated GST Rate Master & History
CREATE TABLE IF NOT EXISTS public.gst_rate_master (
  id TEXT PRIMARY KEY,
  business_id UUID REFERENCES public.businesses(id) ON DELETE CASCADE,
  rate_code TEXT NOT NULL,
  rate_name TEXT NOT NULL,
  gst_rate NUMERIC(5,2) NOT NULL CHECK (gst_rate IN (0, 0.10, 0.25, 1, 1.50, 3, 5, 6, 12, 18, 28)),
  cgst_rate NUMERIC(5,2) NOT NULL DEFAULT 0,
  sgst_rate NUMERIC(5,2) NOT NULL DEFAULT 0,
  utgst_rate NUMERIC(5,2) NOT NULL DEFAULT 0,
  igst_rate NUMERIC(5,2) NOT NULL DEFAULT 0,
  cess_rate NUMERIC(6,2) NOT NULL DEFAULT 0,
  cess_fixed_per_unit NUMERIC(12,2) NOT NULL DEFAULT 0,
  supply_category TEXT NOT NULL DEFAULT 'taxable' REFERENCES public.gst_supply_categories(code),
  applicable_code_type TEXT CHECK (applicable_code_type IN ('HSN', 'SAC', 'BOTH')) DEFAULT 'BOTH',
  applicable_hsn_sac TEXT,
  effective_from DATE NOT NULL DEFAULT DATE '2017-07-01',
  effective_to DATE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  notes TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_gst_rate_master_biz ON public.gst_rate_master (business_id, is_active, effective_from);
CREATE INDEX IF NOT EXISTS idx_gst_rate_master_hsn ON public.gst_rate_master (applicable_hsn_sac) WHERE applicable_hsn_sac IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.gst_rate_history (
  id TEXT PRIMARY KEY DEFAULT ('grh_' || gen_random_uuid()::text),
  rate_master_id TEXT NOT NULL REFERENCES public.gst_rate_master(id) ON DELETE CASCADE,
  business_id UUID REFERENCES public.businesses(id) ON DELETE CASCADE,
  gst_rate NUMERIC(5,2) NOT NULL,
  cess_rate NUMERIC(6,2) NOT NULL DEFAULT 0,
  cess_fixed_per_unit NUMERIC(12,2) NOT NULL DEFAULT 0,
  supply_category TEXT NOT NULL,
  effective_from DATE NOT NULL,
  effective_to DATE,
  changed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  change_reason TEXT,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

INSERT INTO public.gst_rate_master (
  id, business_id, rate_code, rate_name, gst_rate, cgst_rate, sgst_rate, utgst_rate, igst_rate,
  cess_rate, supply_category, applicable_code_type, effective_from, is_active, is_system, notes
)
VALUES
  ('gst_sys_0',   NULL, 'GST_0',   '0% Nil / Exempt / Zero', 0.00,  0.000, 0.000, 0.000, 0.00, 0, 'taxable', 'BOTH', DATE '2017-07-01', TRUE, TRUE, 'Zero-rate / Exempt / Nil / Export LUT schedule'),
  ('gst_sys_01',  NULL, 'GST_0_1', '0.1% Merchant Export',   0.10,  0.050, 0.050, 0.050, 0.10, 0, 'taxable', 'HSN',  DATE '2017-10-23', TRUE, TRUE, 'Concessional 0.1% supply to merchant exporters (Notification 40/2017 & 41/2017)'),
  ('gst_sys_025', NULL, 'GST_025', '0.25% Rough Diamonds',   0.25,  0.125, 0.125, 0.125, 0.25, 0, 'taxable', 'HSN',  DATE '2017-07-01', TRUE, TRUE, 'Precious / semi-precious rough stones'),
  ('gst_sys_1',   NULL, 'GST_1',   '1% Composition / Special',1.00, 0.500, 0.500, 0.500, 1.00, 0, 'taxable', 'BOTH', DATE '2017-07-01', TRUE, TRUE, 'Composition traders/manufacturers or notified affordable housing'),
  ('gst_sys_15',  NULL, 'GST_1_5', '1.5% Cut Diamonds',      1.50,  0.750, 0.750, 0.750, 1.50, 0, 'taxable', 'HSN',  DATE '2022-07-18', TRUE, TRUE, 'Cut and polished diamonds'),
  ('gst_sys_3',   NULL, 'GST_3',   '3% Gold / Bullion',      3.00,  1.500, 1.500, 1.500, 3.00, 0, 'taxable', 'HSN',  DATE '2017-07-01', TRUE, TRUE, 'Precious metals, gold, silver, and jewellery'),
  ('gst_sys_5',   NULL, 'GST_5',   '5% Essential Goods/Svc', 5.00,  2.500, 2.500, 2.500, 5.00, 0, 'taxable', 'BOTH', DATE '2017-07-01', TRUE, TRUE, 'Essential commodities, transport, and notified services'),
  ('gst_sys_6',   NULL, 'GST_6',   '6% Notified Schedule',   6.00,  3.000, 3.000, 3.000, 6.00, 0, 'taxable', 'BOTH', DATE '2022-04-01', TRUE, TRUE, 'Special notified schedule (bricks/composition restaurants etc.)'),
  ('gst_sys_12',  NULL, 'GST_12',  '12% Standard Low',       12.00, 6.000, 6.000, 6.000, 12.00,0, 'taxable', 'BOTH', DATE '2017-07-01', TRUE, TRUE, 'Processed food, business class air travel, notified apparel/IT'),
  ('gst_sys_18',  NULL, 'GST_18',  '18% Standard General',   18.00, 9.000, 9.000, 9.000, 18.00,0, 'taxable', 'BOTH', DATE '2017-07-01', TRUE, TRUE, 'General industrial goods & B2B/B2C services'),
  ('gst_sys_28',  NULL, 'GST_28',  '28% Luxury / De-merit',  28.00, 14.000,14.000,14.000,28.00,0, 'taxable', 'BOTH', DATE '2017-07-01', TRUE, TRUE, 'Automobiles, white goods, aerated beverages, luxury items')
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.gst_rate_master ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gst_rate_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "gst_rate_master_select" ON public.gst_rate_master;
CREATE POLICY "gst_rate_master_select" ON public.gst_rate_master
  FOR SELECT TO authenticated
  USING (business_id IS NULL OR public.is_business_member(business_id));

DROP POLICY IF EXISTS "gst_rate_master_tenant_write" ON public.gst_rate_master;
CREATE POLICY "gst_rate_master_tenant_write" ON public.gst_rate_master
  FOR ALL TO authenticated
  USING (business_id IS NOT NULL AND public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']))
  WITH CHECK (business_id IS NOT NULL AND is_system = FALSE AND public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']));

DROP POLICY IF EXISTS "gst_rate_history_select" ON public.gst_rate_history;
CREATE POLICY "gst_rate_history_select" ON public.gst_rate_history
  FOR SELECT TO authenticated
  USING (business_id IS NULL OR public.is_business_member(business_id));

DROP POLICY IF EXISTS "gst_rate_history_insert" ON public.gst_rate_history;
CREATE POLICY "gst_rate_history_insert" ON public.gst_rate_history
  FOR INSERT TO authenticated
  WITH CHECK (business_id IS NOT NULL AND public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']));

-- 5. Business GST Configuration & LUT Records
ALTER TABLE public.businesses
  ADD COLUMN IF NOT EXISTS gst_regime TEXT NOT NULL DEFAULT 'regular'
    CHECK (gst_regime IN ('regular', 'composition', 'sez_unit', 'sez_developer', 'unregistered')),
  ADD COLUMN IF NOT EXISTS composition_category TEXT
    CHECK (composition_category IS NULL OR composition_category IN ('trader_1pct', 'manufacturer_1pct', 'restaurant_5pct', 'service_6pct')),
  ADD COLUMN IF NOT EXISTS composition_rate NUMERIC(5,2) NOT NULL DEFAULT 1.00,
  ADD COLUMN IF NOT EXISTS default_place_of_supply TEXT,
  ADD COLUMN IF NOT EXISTS gst_config JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS public.business_lut_records (
  id TEXT PRIMARY KEY DEFAULT ('lut_' || gen_random_uuid()::text),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  lut_number TEXT NOT NULL,
  financial_year TEXT NOT NULL,
  valid_from DATE NOT NULL,
  valid_to DATE NOT NULL,
  filing_date DATE,
  arn_reference TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  notes TEXT,
  document_file_id TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_business_lut_fy_num UNIQUE (business_id, financial_year, lut_number)
);

ALTER TABLE public.business_lut_records ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "lut_select" ON public.business_lut_records;
CREATE POLICY "lut_select" ON public.business_lut_records
  FOR SELECT TO authenticated USING (public.is_business_member(business_id));
DROP POLICY IF EXISTS "lut_write" ON public.business_lut_records;
CREATE POLICY "lut_write" ON public.business_lut_records
  FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']));

-- 6. Extend Items, Products, Invoices, Invoice Items, and Expenses with GST Compliance Columns
ALTER TABLE public.items
  ADD COLUMN IF NOT EXISTS supply_category TEXT NOT NULL DEFAULT 'taxable',
  ADD COLUMN IF NOT EXISTS cess_rate NUMERIC(6,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cess_type TEXT NOT NULL DEFAULT 'percentage',
  ADD COLUMN IF NOT EXISTS cess_fixed_per_unit NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS uqc TEXT NOT NULL DEFAULT 'PCS',
  ADD COLUMN IF NOT EXISTS tax_inclusive BOOLEAN NOT NULL DEFAULT FALSE;

DO $$
BEGIN
  IF to_regclass('public.products') IS NOT NULL THEN
    ALTER TABLE public.products
      ADD COLUMN IF NOT EXISTS supply_category TEXT NOT NULL DEFAULT 'taxable',
      ADD COLUMN IF NOT EXISTS cess_rate NUMERIC(6,2) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS cess_type TEXT NOT NULL DEFAULT 'percentage',
      ADD COLUMN IF NOT EXISTS cess_fixed_per_unit NUMERIC(12,2) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS uqc TEXT NOT NULL DEFAULT 'PCS';
  END IF;
END $$;

ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS seller_gstin_snapshot TEXT,
  ADD COLUMN IF NOT EXISTS seller_state_code_snapshot TEXT,
  ADD COLUMN IF NOT EXISTS place_of_supply_code TEXT,
  ADD COLUMN IF NOT EXISTS place_of_supply_state TEXT,
  ADD COLUMN IF NOT EXISTS supply_category TEXT NOT NULL DEFAULT 'taxable',
  ADD COLUMN IF NOT EXISTS is_reverse_charge BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS is_composition BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS utgst NUMERIC(15,2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS tax_inclusive_snapshot BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS export_type TEXT,
  ADD COLUMN IF NOT EXISTS shipping_bill_no TEXT,
  ADD COLUMN IF NOT EXISTS shipping_bill_date DATE,
  ADD COLUMN IF NOT EXISTS port_code TEXT,
  ADD COLUMN IF NOT EXISTS destination_country TEXT,
  ADD COLUMN IF NOT EXISTS currency_code TEXT DEFAULT 'INR',
  ADD COLUMN IF NOT EXISTS fx_rate NUMERIC(12,4) DEFAULT 1.0000,
  ADD COLUMN IF NOT EXISTS lut_id TEXT REFERENCES public.business_lut_records(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS lut_number TEXT,
  ADD COLUMN IF NOT EXISTS itc_eligibility TEXT DEFAULT 'eligible',
  ADD COLUMN IF NOT EXISTS rcm_payment_voucher_id TEXT,
  ADD COLUMN IF NOT EXISTS rcm_self_invoice_number TEXT,
  ADD COLUMN IF NOT EXISTS calculation_metadata JSONB DEFAULT '{}'::jsonb;

ALTER TABLE public.invoice_items
  ADD COLUMN IF NOT EXISTS supply_category TEXT NOT NULL DEFAULT 'taxable',
  ADD COLUMN IF NOT EXISTS tax_inclusive BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS utgst NUMERIC(15,2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS cess_rate NUMERIC(6,2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS cess_amount NUMERIC(15,2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS uqc TEXT DEFAULT 'PCS';

ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS hsn_sac_code TEXT,
  ADD COLUMN IF NOT EXISTS gst_rate NUMERIC(5,2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS cgst NUMERIC(15,2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS sgst NUMERIC(15,2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS utgst NUMERIC(15,2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS igst NUMERIC(15,2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS cess NUMERIC(15,2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS place_of_supply_code TEXT,
  ADD COLUMN IF NOT EXISTS itc_eligibility TEXT NOT NULL DEFAULT 'eligible'
    CHECK (itc_eligibility IN ('eligible', 'ineligible', 'partial')),
  ADD COLUMN IF NOT EXISTS reverse_charge_applicable BOOLEAN NOT NULL DEFAULT FALSE;

-- Expand allowed doc_type codes in document_number_sequences safely
DO $$
BEGIN
  IF to_regclass('public.document_number_sequences') IS NOT NULL THEN
    ALTER TABLE public.document_number_sequences DROP CONSTRAINT IF EXISTS document_number_sequences_doc_type_check;
    ALTER TABLE public.document_number_sequences
      ADD CONSTRAINT document_number_sequences_doc_type_check
      CHECK (doc_type IN ('INV', 'QUO', 'SO', 'DC', 'PO', 'GRN', 'PB', 'CN', 'DN', 'REC', 'PAY', 'EXP', 'JRN', 'BOS', 'EXP_INV', 'RCM'));
  END IF;
END $$;

-- 7. GST Return Periods & Return Drafts (GSTR-1, GSTR-3B, GSTR-4, GSTR-9, GSTR-9C)
CREATE TABLE IF NOT EXISTS public.gst_return_periods (
  id TEXT PRIMARY KEY DEFAULT ('grp_' || gen_random_uuid()::text),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  return_type TEXT NOT NULL CHECK (return_type IN ('GSTR1', 'GSTR3B', 'GSTR4', 'GSTR9', 'GSTR9C')),
  financial_year TEXT NOT NULL,
  period_key TEXT NOT NULL, -- e.g. '2026-12' or 'FY2025-26' or '2026-Q3'
  date_from DATE NOT NULL,
  date_to DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'reviewed', 'locked')),
  reviewed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  locked_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  locked_at TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_gst_return_period UNIQUE (business_id, return_type, period_key)
);

CREATE TABLE IF NOT EXISTS public.gst_return_drafts (
  id TEXT PRIMARY KEY DEFAULT ('grd_' || gen_random_uuid()::text),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  period_id TEXT NOT NULL REFERENCES public.gst_return_periods(id) ON DELETE CASCADE,
  return_type TEXT NOT NULL CHECK (return_type IN ('GSTR1', 'GSTR3B', 'GSTR4', 'GSTR9', 'GSTR9C')),
  schema_version TEXT NOT NULL DEFAULT '1.0',
  summary_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  manual_adjustments JSONB NOT NULL DEFAULT '{}'::jsonb,
  validation_warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
  prepared_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_gst_return_draft_period UNIQUE (period_id)
);

ALTER TABLE public.gst_return_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gst_return_drafts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "gst_return_periods_select" ON public.gst_return_periods;
CREATE POLICY "gst_return_periods_select" ON public.gst_return_periods
  FOR SELECT TO authenticated USING (public.is_business_member(business_id));
DROP POLICY IF EXISTS "gst_return_periods_write" ON public.gst_return_periods;
CREATE POLICY "gst_return_periods_write" ON public.gst_return_periods
  FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']));

DROP POLICY IF EXISTS "gst_return_drafts_select" ON public.gst_return_drafts;
CREATE POLICY "gst_return_drafts_select" ON public.gst_return_drafts
  FOR SELECT TO authenticated USING (public.is_business_member(business_id));
DROP POLICY IF EXISTS "gst_return_drafts_write" ON public.gst_return_drafts;
CREATE POLICY "gst_return_drafts_write" ON public.gst_return_drafts
  FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']));

-- 8. GSTR-2B Offline Import Batches, Lines & Reconciliation Matches
CREATE TABLE IF NOT EXISTS public.gstr2b_import_batches (
  id TEXT PRIMARY KEY DEFAULT ('g2b_' || gen_random_uuid()::text),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  period_key TEXT NOT NULL,
  financial_year TEXT NOT NULL,
  file_name TEXT NOT NULL,
  file_format TEXT NOT NULL CHECK (file_format IN ('json', 'xlsx', 'csv')),
  file_checksum TEXT NOT NULL,
  recipient_gstin TEXT,
  total_rows INTEGER NOT NULL DEFAULT 0,
  valid_rows INTEGER NOT NULL DEFAULT 0,
  duplicate_rows INTEGER NOT NULL DEFAULT 0,
  error_rows INTEGER NOT NULL DEFAULT 0,
  parse_errors JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'imported' CHECK (status IN ('imported', 'reconciled', 'archived')),
  imported_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_gstr2b_batch_checksum UNIQUE (business_id, file_checksum)
);

CREATE TABLE IF NOT EXISTS public.gstr2b_lines (
  id TEXT PRIMARY KEY DEFAULT ('g2bl_' || gen_random_uuid()::text),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  batch_id TEXT NOT NULL REFERENCES public.gstr2b_import_batches(id) ON DELETE CASCADE,
  supplier_gstin TEXT NOT NULL,
  supplier_name TEXT,
  invoice_number TEXT NOT NULL,
  invoice_date DATE NOT NULL,
  invoice_type TEXT DEFAULT 'R',
  place_of_supply_code TEXT,
  reverse_charge BOOLEAN NOT NULL DEFAULT FALSE,
  taxable_value NUMERIC(15,2) NOT NULL DEFAULT 0,
  igst NUMERIC(15,2) NOT NULL DEFAULT 0,
  cgst NUMERIC(15,2) NOT NULL DEFAULT 0,
  sgst NUMERIC(15,2) NOT NULL DEFAULT 0,
  cess NUMERIC(15,2) NOT NULL DEFAULT 0,
  invoice_value NUMERIC(15,2) NOT NULL DEFAULT 0,
  itc_available TEXT NOT NULL DEFAULT 'Y',
  raw_payload JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.gstr2b_reconciliation_matches (
  id TEXT PRIMARY KEY DEFAULT ('g2bm_' || gen_random_uuid()::text),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  batch_id TEXT NOT NULL REFERENCES public.gstr2b_import_batches(id) ON DELETE CASCADE,
  gstr2b_line_id TEXT REFERENCES public.gstr2b_lines(id) ON DELETE CASCADE,
  book_invoice_id TEXT REFERENCES public.invoices(id) ON DELETE SET NULL,
  book_expense_id TEXT REFERENCES public.expenses(id) ON DELETE SET NULL,
  match_status TEXT NOT NULL CHECK (
    match_status IN (
      'matched',
      'partially_matched',
      'mismatched',
      'missing_in_books',
      'missing_in_2b',
      'duplicate'
    )
  ),
  itc_decision TEXT NOT NULL DEFAULT 'review_required' CHECK (
    itc_decision IN ('eligible', 'ineligible', 'review_required')
  ),
  variance_taxable NUMERIC(15,2) NOT NULL DEFAULT 0,
  variance_tax NUMERIC(15,2) NOT NULL DEFAULT 0,
  mismatch_reasons JSONB NOT NULL DEFAULT '[]'::jsonb,
  manual_override BOOLEAN NOT NULL DEFAULT FALSE,
  resolved_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  resolved_at TIMESTAMPTZ,
  notes TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_gstr2b_lines_batch ON public.gstr2b_lines (business_id, batch_id);
CREATE INDEX IF NOT EXISTS idx_gstr2b_matches_batch ON public.gstr2b_reconciliation_matches (business_id, batch_id, match_status);

ALTER TABLE public.gstr2b_import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gstr2b_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gstr2b_reconciliation_matches ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "g2b_batch_select" ON public.gstr2b_import_batches;
CREATE POLICY "g2b_batch_select" ON public.gstr2b_import_batches FOR SELECT TO authenticated USING (public.is_business_member(business_id));
DROP POLICY IF EXISTS "g2b_batch_write" ON public.gstr2b_import_batches;
CREATE POLICY "g2b_batch_write" ON public.gstr2b_import_batches FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'purchase_manager']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'purchase_manager']));

DROP POLICY IF EXISTS "g2b_lines_select" ON public.gstr2b_lines;
CREATE POLICY "g2b_lines_select" ON public.gstr2b_lines FOR SELECT TO authenticated USING (public.is_business_member(business_id));
DROP POLICY IF EXISTS "g2b_lines_write" ON public.gstr2b_lines;
CREATE POLICY "g2b_lines_write" ON public.gstr2b_lines FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'purchase_manager']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'purchase_manager']));

DROP POLICY IF EXISTS "g2b_match_select" ON public.gstr2b_reconciliation_matches;
CREATE POLICY "g2b_match_select" ON public.gstr2b_reconciliation_matches FOR SELECT TO authenticated USING (public.is_business_member(business_id));
DROP POLICY IF EXISTS "g2b_match_write" ON public.gstr2b_reconciliation_matches;
CREATE POLICY "g2b_match_write" ON public.gstr2b_reconciliation_matches FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']));

-- 9. Internal GST Challan & Payment Records (User-Entered Reference Only — Zero Portal API)
CREATE TABLE IF NOT EXISTS public.gst_challans (
  id TEXT PRIMARY KEY DEFAULT ('chl_' || gen_random_uuid()::text),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  challan_reference TEXT NOT NULL,
  challan_date DATE NOT NULL,
  financial_year TEXT NOT NULL,
  tax_period TEXT NOT NULL,
  major_head TEXT NOT NULL DEFAULT 'GST',
  cgst NUMERIC(15,2) NOT NULL DEFAULT 0,
  sgst NUMERIC(15,2) NOT NULL DEFAULT 0,
  utgst NUMERIC(15,2) NOT NULL DEFAULT 0,
  igst NUMERIC(15,2) NOT NULL DEFAULT 0,
  cess NUMERIC(15,2) NOT NULL DEFAULT 0,
  interest NUMERIC(15,2) NOT NULL DEFAULT 0,
  penalty NUMERIC(15,2) NOT NULL DEFAULT 0,
  late_fee NUMERIC(15,2) NOT NULL DEFAULT 0,
  total_paid NUMERIC(15,2) NOT NULL DEFAULT 0,
  payment_mode TEXT NOT NULL DEFAULT 'NEFT',
  bank_reference TEXT,
  receipt_file_id TEXT,
  status TEXT NOT NULL DEFAULT 'recorded' CHECK (status IN ('draft', 'recorded', 'verified', 'archived')),
  notes TEXT,
  journal_entry_id TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

ALTER TABLE public.gst_challans ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "gst_challans_select" ON public.gst_challans;
CREATE POLICY "gst_challans_select" ON public.gst_challans FOR SELECT TO authenticated USING (public.is_business_member(business_id));
DROP POLICY IF EXISTS "gst_challans_write" ON public.gst_challans;
CREATE POLICY "gst_challans_write" ON public.gst_challans FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']));

-- 10. Offline E-Way Bill Document Preparation (No Official EWB Generation / Zero NIC API)
CREATE TABLE IF NOT EXISTS public.eway_bill_preparations (
  id TEXT PRIMARY KEY DEFAULT ('ewb_' || gen_random_uuid()::text),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  invoice_id TEXT REFERENCES public.invoices(id) ON DELETE SET NULL,
  doc_type TEXT NOT NULL DEFAULT 'INV',
  doc_number TEXT NOT NULL,
  doc_date DATE NOT NULL,
  supply_type TEXT NOT NULL CHECK (supply_type IN ('O', 'I')), -- Outward / Inward
  sub_supply_type TEXT NOT NULL DEFAULT '1', -- Supply, Export, Job Work, etc.
  supplier_gstin TEXT,
  supplier_state_code TEXT NOT NULL,
  recipient_gstin TEXT,
  recipient_state_code TEXT NOT NULL,
  dispatch_from_address TEXT,
  dispatch_pincode TEXT,
  delivery_to_address TEXT,
  delivery_pincode TEXT,
  trans_mode TEXT NOT NULL CHECK (trans_mode IN ('1', '2', '3', '4')), -- Road, Rail, Air, Ship
  trans_distance_km INTEGER NOT NULL CHECK (trans_distance_km >= 0),
  transporter_id TEXT,
  transporter_name TEXT,
  vehicle_number TEXT,
  vehicle_type TEXT DEFAULT 'R', -- Regular / ODC
  trans_doc_no TEXT,
  trans_doc_date DATE,
  total_taxable_value NUMERIC(15,2) NOT NULL DEFAULT 0,
  cgst_value NUMERIC(15,2) NOT NULL DEFAULT 0,
  sgst_value NUMERIC(15,2) NOT NULL DEFAULT 0,
  igst_value NUMERIC(15,2) NOT NULL DEFAULT 0,
  cess_value NUMERIC(15,2) NOT NULL DEFAULT 0,
  total_invoice_value NUMERIC(15,2) NOT NULL DEFAULT 0,
  item_list JSONB NOT NULL DEFAULT '[]'::jsonb,
  external_ewb_number TEXT, -- Optional user-entered after manual upload on EWB portal
  external_ewb_date TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'prepared' CHECK (status IN ('draft', 'prepared', 'exported_for_portal', 'cancelled')),
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

ALTER TABLE public.eway_bill_preparations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "ewb_select" ON public.eway_bill_preparations;
CREATE POLICY "ewb_select" ON public.eway_bill_preparations FOR SELECT TO authenticated USING (public.is_business_member(business_id));
DROP POLICY IF EXISTS "ewb_write" ON public.eway_bill_preparations;
CREATE POLICY "ewb_write" ON public.eway_bill_preparations FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'sales_manager', 'purchase_manager']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'sales_manager', 'purchase_manager']));

-- 11. GST Document Files & Preparation History
CREATE TABLE IF NOT EXISTS public.gst_document_files (
  id TEXT PRIMARY KEY DEFAULT ('gdf_' || gen_random_uuid()::text),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK (category IN ('gstr1_export', 'gstr3b_export', 'gstr2b_import', 'challan_receipt', 'lut_certificate', 'eway_export', 'gstr9_export', 'other')),
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size_bytes BIGINT NOT NULL DEFAULT 0,
  storage_path TEXT,
  period_key TEXT,
  checksum_sha256 TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  uploaded_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

ALTER TABLE public.gst_document_files ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "gdf_select" ON public.gst_document_files;
CREATE POLICY "gdf_select" ON public.gst_document_files FOR SELECT TO authenticated USING (public.is_business_member(business_id));
DROP POLICY IF EXISTS "gdf_write" ON public.gst_document_files;
CREATE POLICY "gdf_write" ON public.gst_document_files FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'sales_manager', 'purchase_manager']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'sales_manager', 'purchase_manager']));

-- Grants to service_role and authenticated (RLS governs tenant isolation)
GRANT SELECT, INSERT, UPDATE, DELETE ON public.gst_rate_master, public.gst_rate_history,
  public.business_lut_records, public.gst_return_periods, public.gst_return_drafts,
  public.gstr2b_import_batches, public.gstr2b_lines, public.gstr2b_reconciliation_matches,
  public.gst_challans, public.eway_bill_preparations, public.gst_document_files
  TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
