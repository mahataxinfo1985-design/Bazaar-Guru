-- ============================================================================
-- BAZAAR-GURU MIGRATION: FULL MOBILE-DESKTOP FEATURE PARITY SUPPORT
-- Migration: 2026121701_mobile_full_parity_support.sql
-- Covers:
--   1. Multi-Godown, Stock Transfers, Batch & Expiry Tracking extensions
--   2. Cheque Lifecycle & Bounce, Statement CSV Import, Matching, Reconciliation, Fund Transfers
--   3. Manual Journal Vouchers & Financial Period Locks + Audit History
--   4. Backup & Restore Audit History + Checksums
--   5. RLS & Privileges on bank_statement_lines & parity tables
-- ============================================================================

-- 1. Warehouses / Godowns & Batches & Stock Transfers
ALTER TABLE public.warehouses
  ADD COLUMN IF NOT EXISTS contact_number TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now());

ALTER TABLE public.product_batches
  ADD COLUMN IF NOT EXISTS warehouse_id TEXT,
  ADD COLUMN IF NOT EXISTS manufacturing_date DATE,
  ADD COLUMN IF NOT EXISTS purchase_reference TEXT,
  ADD COLUMN IF NOT EXISTS quantity_received NUMERIC(15, 3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS remaining_quantity NUMERIC(15, 3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS unit_cost NUMERIC(15, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS mrp NUMERIC(15, 2),
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now());

ALTER TABLE public.stock_transfers
  ADD COLUMN IF NOT EXISTS transfer_number TEXT,
  ADD COLUMN IF NOT EXISTS source_warehouse_name TEXT,
  ADD COLUMN IF NOT EXISTS destination_warehouse_name TEXT,
  ADD COLUMN IF NOT EXISTS lines JSONB DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS created_by UUID,
  ADD COLUMN IF NOT EXISTS cancelled_reason TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now());

ALTER TABLE public.stock_movements
  ADD COLUMN IF NOT EXISTS date DATE DEFAULT CURRENT_DATE,
  ADD COLUMN IF NOT EXISTS batch_id TEXT,
  ADD COLUMN IF NOT EXISTS product_name TEXT,
  ADD COLUMN IF NOT EXISTS sku TEXT,
  ADD COLUMN IF NOT EXISTS warehouse_name TEXT,
  ADD COLUMN IF NOT EXISTS running_balance NUMERIC(15, 3),
  ADD COLUMN IF NOT EXISTS batch_number TEXT,
  ADD COLUMN IF NOT EXISTS reference_number TEXT,
  ADD COLUMN IF NOT EXISTS created_by UUID;

ALTER TABLE public.cash_accounts
  ADD COLUMN IF NOT EXISTS account_name TEXT,
  ADD COLUMN IF NOT EXISTS linked_account_id TEXT;

ALTER TABLE public.journal_lines
  ADD COLUMN IF NOT EXISTS account_code TEXT,
  ADD COLUMN IF NOT EXISTS account_name TEXT,
  ADD COLUMN IF NOT EXISTS party_name TEXT;

CREATE INDEX IF NOT EXISTS idx_product_batches_biz_exp
  ON public.product_batches (business_id, expiry_date);

CREATE INDEX IF NOT EXISTS idx_stock_transfers_biz_date
  ON public.stock_transfers (business_id, date DESC);

-- 2. Advanced Banking: Cheques, Statement Import, Matching, Reconciliation, Fund Transfers
ALTER TABLE public.cheque_records
  ADD COLUMN IF NOT EXISTS cheque_type TEXT,
  ADD COLUMN IF NOT EXISTS party_id TEXT,
  ADD COLUMN IF NOT EXISTS party_name TEXT,
  ADD COLUMN IF NOT EXISTS bank_account_id TEXT,
  ADD COLUMN IF NOT EXISTS voucher_id TEXT,
  ADD COLUMN IF NOT EXISTS clearing_date DATE,
  ADD COLUMN IF NOT EXISTS bounce_date DATE,
  ADD COLUMN IF NOT EXISTS bounce_reason TEXT,
  ADD COLUMN IF NOT EXISTS bounce_charges NUMERIC(15, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS bounce_journal_id TEXT,
  ADD COLUMN IF NOT EXISTS notes TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now());

ALTER TABLE public.fund_transfers
  ADD COLUMN IF NOT EXISTS source_account_name TEXT,
  ADD COLUMN IF NOT EXISTS destination_account_name TEXT,
  ADD COLUMN IF NOT EXISTS transfer_mode TEXT DEFAULT 'internal_transfer',
  ADD COLUMN IF NOT EXISTS journal_entry_id TEXT,
  ADD COLUMN IF NOT EXISTS cancelled_reason TEXT,
  ADD COLUMN IF NOT EXISTS created_by UUID;

ALTER TABLE public.bank_statements
  ADD COLUMN IF NOT EXISTS bank_account_name TEXT,
  ADD COLUMN IF NOT EXISTS file_name TEXT,
  ADD COLUMN IF NOT EXISTS file_type TEXT DEFAULT 'csv',
  ADD COLUMN IF NOT EXISTS import_date TIMESTAMPTZ DEFAULT timezone('utc'::text, now()),
  ADD COLUMN IF NOT EXISTS total_rows INT DEFAULT 0,
  ADD COLUMN IF NOT EXISTS imported_rows_count INT DEFAULT 0,
  ADD COLUMN IF NOT EXISTS duplicate_rows_count INT DEFAULT 0,
  ADD COLUMN IF NOT EXISTS opening_balance NUMERIC(15, 2),
  ADD COLUMN IF NOT EXISTS closing_balance NUMERIC(15, 2),
  ADD COLUMN IF NOT EXISTS checksum TEXT,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'imported';

ALTER TABLE public.bank_statement_lines
  ADD COLUMN IF NOT EXISTS business_id UUID REFERENCES public.businesses(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS bank_account_id TEXT,
  ADD COLUMN IF NOT EXISTS reference_number TEXT,
  ADD COLUMN IF NOT EXISTS matched_status TEXT NOT NULL DEFAULT 'unmatched',
  ADD COLUMN IF NOT EXISTS matched_type TEXT,
  ADD COLUMN IF NOT EXISTS matched_transaction_id TEXT,
  ADD COLUMN IF NOT EXISTS matched_journal_line_id TEXT,
  ADD COLUMN IF NOT EXISTS row_checksum TEXT;

-- Backfill business_id on bank_statement_lines where null
UPDATE public.bank_statement_lines l
SET business_id = s.business_id,
    bank_account_id = COALESCE(l.bank_account_id, s.bank_account_id)
FROM public.bank_statements s
WHERE l.statement_id = s.id
  AND l.business_id IS NULL;

ALTER TABLE public.bank_reconciliations
  ADD COLUMN IF NOT EXISTS statement_id TEXT,
  ADD COLUMN IF NOT EXISTS book_closing_balance NUMERIC(15, 2),
  ADD COLUMN IF NOT EXISTS statement_closing_balance NUMERIC(15, 2),
  ADD COLUMN IF NOT EXISTS difference NUMERIC(15, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS is_balanced BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS matched_count INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS notes TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now());

-- 3. Accounting Operations: Periods & Manual Journals
ALTER TABLE public.accounting_periods
  ADD COLUMN IF NOT EXISTS period_type TEXT NOT NULL DEFAULT 'monthly',
  ADD COLUMN IF NOT EXISTS closed_by UUID,
  ADD COLUMN IF NOT EXISTS reopened_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reopened_by UUID,
  ADD COLUMN IF NOT EXISTS reopen_reason TEXT,
  ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS locked_by UUID,
  ADD COLUMN IF NOT EXISTS lock_history JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now());

ALTER TABLE public.journal_entries
  ADD COLUMN IF NOT EXISTS reversal_of TEXT,
  ADD COLUMN IF NOT EXISTS reversal_entry_id TEXT,
  ADD COLUMN IF NOT EXISTS period_id TEXT,
  ADD COLUMN IF NOT EXISTS created_by UUID;

CREATE INDEX IF NOT EXISTS idx_accounting_periods_biz_dates
  ON public.accounting_periods (business_id, start_date, end_date);

-- 4. Backup & Restore Audit Extensions
ALTER TABLE public.backup_history
  ADD COLUMN IF NOT EXISTS file_name TEXT,
  ADD COLUMN IF NOT EXISTS file_size_bytes BIGINT,
  ADD COLUMN IF NOT EXISTS restore_mode TEXT,
  ADD COLUMN IF NOT EXISTS warnings JSONB DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS restored_at TIMESTAMPTZ;

-- 5. RLS & Permissions for bank_statement_lines & parity tables
ALTER TABLE public.bank_statement_lines ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS bsl_member_select ON public.bank_statement_lines;
CREATE POLICY bsl_member_select ON public.bank_statement_lines
  FOR SELECT TO authenticated
  USING (
    business_id IS NOT NULL AND public.is_business_member(business_id)
  );

DROP POLICY IF EXISTS bsl_member_write ON public.bank_statement_lines;
CREATE POLICY bsl_member_write ON public.bank_statement_lines
  FOR ALL TO authenticated
  USING (
    business_id IS NOT NULL AND public.is_business_member(business_id)
  )
  WITH CHECK (
    business_id IS NOT NULL AND public.is_business_member(business_id)
  );

-- Ensure explicit privileges for authenticated & service_role
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'warehouses', 'product_batches', 'stock_transfers', 'stock_adjustments',
    'stock_movements', 'bank_accounts', 'cash_accounts', 'fund_transfers',
    'cheque_records', 'bank_statements', 'bank_statement_lines', 'bank_reconciliations',
    'accounting_periods', 'accounts', 'journal_entries', 'journal_lines', 'backup_history'
  ]
  LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = tbl
    ) THEN
      EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', tbl);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO authenticated', tbl);
    END IF;
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
