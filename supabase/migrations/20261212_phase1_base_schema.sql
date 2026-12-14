-- ============================================================================
-- BAZAAR-GURU MIGRATION: BASE CORE SCHEMA (IDEMPOTENT BOOTSTRAP)
-- Migration: 20261212_phase1_base_schema.sql
-- Purpose: Ensures core tables exist before 20261213/20261214/2026121401+
--          run on fresh staging/production databases. Never drops existing data.
-- Rollback Guidance: Destructive table drops omitted to protect live records;
--          only drop newly created empty tables in non-production staging.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT 'User',
  email TEXT,
  phone TEXT,
  avatar_url TEXT,
  active_business_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.businesses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  trade_name TEXT,
  gstin TEXT,
  address TEXT,
  state TEXT,
  phone TEXT,
  email TEXT,
  logo_url TEXT,
  signature_url TEXT,
  bank_name TEXT,
  bank_account TEXT,
  bank_ifsc TEXT,
  bank_branch TEXT,
  terms_template TEXT,
  upi_id TEXT,
  currency TEXT NOT NULL DEFAULT 'INR',
  financial_year_start DATE DEFAULT '2025-04-01',
  inventory_config JSONB DEFAULT '{"defaultValuationMethod": "weighted_average", "allowNegativeStock": false, "lowStockAlertThreshold": 5}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.business_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'owner',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT unique_business_user UNIQUE (business_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.parties (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  gstin TEXT,
  billing_address TEXT,
  shipping_address TEXT,
  state TEXT,
  type TEXT NOT NULL CHECK (type IN ('customer', 'supplier')) DEFAULT 'customer',
  credit_limit NUMERIC(15, 2),
  credit_period_days INT DEFAULT 30,
  opening_balance NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  opening_balance_type TEXT CHECK (opening_balance_type IN ('debit', 'credit')) DEFAULT 'debit',
  outstanding_balance NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.warehouses (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  address TEXT,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT unique_biz_wh_code UNIQUE (business_id, code)
);

CREATE TABLE IF NOT EXISTS public.products (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  sku TEXT,
  barcode TEXT,
  description TEXT,
  category TEXT DEFAULT 'General',
  brand TEXT,
  item_type TEXT NOT NULL CHECK (item_type IN ('goods', 'service', 'raw_material', 'finished_good')) DEFAULT 'goods',
  hsn_code TEXT,
  unit TEXT NOT NULL DEFAULT 'PCS',
  unit_price NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  purchase_price NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  cost_price NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  mrp NUMERIC(15, 2),
  wholesale_price NUMERIC(15, 2),
  gst_rate NUMERIC(5, 2) NOT NULL DEFAULT 18.00,
  tax_inclusive BOOLEAN NOT NULL DEFAULT FALSE,
  track_stock BOOLEAN NOT NULL DEFAULT TRUE,
  stock_qty NUMERIC(15, 3) NOT NULL DEFAULT 0.000,
  reorder_level NUMERIC(15, 3) DEFAULT 5.000,
  default_warehouse_id TEXT REFERENCES public.warehouses(id) ON DELETE SET NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.items (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  hsn_code TEXT,
  unit TEXT NOT NULL DEFAULT 'PCS',
  unit_price NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  purchase_price NUMERIC(15, 2) DEFAULT 0.00,
  cost_price NUMERIC(15, 2) DEFAULT 0.00,
  mrp NUMERIC(15, 2),
  gst_rate NUMERIC(5, 2) NOT NULL DEFAULT 18.00,
  stock_qty NUMERIC(15, 3) NOT NULL DEFAULT 0.000,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.stock_movements (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  sku TEXT,
  warehouse_id TEXT NOT NULL REFERENCES public.warehouses(id) ON DELETE CASCADE,
  warehouse_name TEXT,
  movement_type TEXT NOT NULL,
  quantity_in NUMERIC(15, 3) NOT NULL DEFAULT 0.000,
  quantity_out NUMERIC(15, 3) NOT NULL DEFAULT 0.000,
  quantity_change NUMERIC(15, 3) NOT NULL DEFAULT 0.000,
  running_balance NUMERIC(15, 3),
  unit_cost NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  total_cost NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  reference_type TEXT NOT NULL,
  reference_id TEXT NOT NULL,
  reference_number TEXT,
  batch_number TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.product_batches (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL,
  batch_number TEXT NOT NULL,
  manufacturing_date DATE,
  expiry_date DATE NOT NULL,
  quantity NUMERIC(15, 3) NOT NULL DEFAULT 0.000,
  mrp NUMERIC(15, 2),
  unit_cost NUMERIC(15, 2),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.stock_transfers (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  transfer_number TEXT NOT NULL,
  date DATE NOT NULL,
  source_warehouse_id TEXT NOT NULL REFERENCES public.warehouses(id),
  destination_warehouse_id TEXT NOT NULL REFERENCES public.warehouses(id),
  status TEXT NOT NULL DEFAULT 'completed',
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.stock_adjustments (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  adjustment_number TEXT NOT NULL,
  date DATE NOT NULL,
  warehouse_id TEXT NOT NULL REFERENCES public.warehouses(id),
  reason TEXT NOT NULL,
  total_loss_value NUMERIC(15, 2) DEFAULT 0.00,
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.invoices (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  invoice_number TEXT NOT NULL,
  reference_number TEXT,
  po_number TEXT,
  type TEXT NOT NULL,
  date DATE NOT NULL,
  due_date DATE NOT NULL,
  party_id TEXT NOT NULL,
  party_type TEXT NOT NULL,
  subtotal NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  discount NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  taxable_amount NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  cgst NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  sgst NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  igst NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  cess NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  round_off NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  grand_total NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  amount_in_words TEXT,
  payment_mode TEXT,
  amount_received NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  balance_due NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  payment_status TEXT NOT NULL CHECK (payment_status IN ('Paid', 'Unpaid', 'Partial')),
  notes TEXT,
  terms TEXT,
  status TEXT NOT NULL DEFAULT 'Active',
  cancel_reason TEXT,
  deleted BOOLEAN NOT NULL DEFAULT FALSE,
  audit_trail JSONB DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT unique_business_inv_num UNIQUE (business_id, invoice_number)
);

CREATE TABLE IF NOT EXISTS public.invoice_items (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES public.invoices(id) ON DELETE CASCADE,
  item_id TEXT,
  name TEXT NOT NULL,
  hsn_code TEXT NOT NULL,
  qty NUMERIC(15, 3) NOT NULL,
  unit TEXT NOT NULL DEFAULT 'PCS',
  unit_price NUMERIC(15, 2) NOT NULL,
  mrp NUMERIC(15, 2),
  discount NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  discount_type TEXT NOT NULL DEFAULT 'percentage',
  taxable_value NUMERIC(15, 2) NOT NULL,
  gst_rate NUMERIC(5, 2) NOT NULL,
  cgst NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  sgst NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  igst NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  total NUMERIC(15, 2) NOT NULL,
  batch_number TEXT,
  expiry_date DATE,
  manufacturing_date DATE
);

CREATE TABLE IF NOT EXISTS public.bank_accounts (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  account_name TEXT NOT NULL,
  bank_name TEXT NOT NULL,
  account_holder_name TEXT,
  account_number TEXT NOT NULL,
  ifsc_code TEXT,
  branch_name TEXT,
  account_type TEXT NOT NULL CHECK (account_type IN ('savings', 'current', 'overdraft', 'cash_credit')),
  opening_balance NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  opening_balance_date DATE NOT NULL DEFAULT CURRENT_DATE,
  current_balance NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  overdraft_limit NUMERIC(15, 2) DEFAULT 0.00,
  upi_id TEXT,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.cash_accounts (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  account_type TEXT NOT NULL CHECK (account_type IN ('main_cash', 'petty_cash')),
  opening_balance NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  opening_balance_date DATE NOT NULL DEFAULT CURRENT_DATE,
  current_balance NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.fund_transfers (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  transfer_number TEXT NOT NULL,
  date DATE NOT NULL,
  source_account_id TEXT NOT NULL,
  source_account_type TEXT NOT NULL CHECK (source_account_type IN ('bank', 'cash')),
  destination_account_id TEXT NOT NULL,
  destination_account_type TEXT NOT NULL CHECK (destination_account_type IN ('bank', 'cash')),
  amount NUMERIC(15, 2) NOT NULL CHECK (amount > 0),
  transfer_mode TEXT NOT NULL,
  reference_number TEXT,
  narration TEXT,
  status TEXT NOT NULL DEFAULT 'completed',
  created_by UUID REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.cheque_records (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  cheque_number TEXT NOT NULL,
  cheque_date DATE NOT NULL,
  amount NUMERIC(15, 2) NOT NULL,
  party_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('received', 'issued')),
  bank_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('received', 'deposited', 'pending_clearance', 'cleared', 'bounced', 'cancelled')),
  deposit_date DATE,
  clearing_date DATE,
  bounce_reason TEXT,
  bounce_charges NUMERIC(15, 2) DEFAULT 0.00,
  voucher_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.bank_statements (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  bank_account_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  statement_from DATE,
  statement_to DATE,
  opening_balance NUMERIC(15, 2),
  closing_balance NUMERIC(15, 2),
  total_lines INT DEFAULT 0,
  reconciled_lines INT DEFAULT 0
);

CREATE TABLE IF NOT EXISTS public.bank_statement_lines (
  id TEXT PRIMARY KEY,
  statement_id TEXT NOT NULL REFERENCES public.bank_statements(id) ON DELETE CASCADE,
  bank_account_id TEXT NOT NULL,
  date DATE NOT NULL,
  description TEXT NOT NULL,
  reference_number TEXT,
  debit NUMERIC(15, 2) DEFAULT 0.00,
  credit NUMERIC(15, 2) DEFAULT 0.00,
  balance NUMERIC(15, 2),
  status TEXT NOT NULL DEFAULT 'unmatched' CHECK (status IN ('unmatched', 'matched', 'reconciled')),
  matched_voucher_id TEXT,
  reconciled_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS public.bank_reconciliations (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  bank_account_id TEXT NOT NULL,
  reconciliation_date DATE NOT NULL,
  book_balance NUMERIC(15, 2) NOT NULL,
  bank_statement_balance NUMERIC(15, 2) NOT NULL,
  unpresented_cheques_total NUMERIC(15, 2) DEFAULT 0.00,
  uncredited_deposits_total NUMERIC(15, 2) DEFAULT 0.00,
  difference NUMERIC(15, 2) DEFAULT 0.00,
  status TEXT NOT NULL DEFAULT 'balanced' CHECK (status IN ('balanced', 'discrepancy')),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.accounting_periods (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'locked', 'closed')) DEFAULT 'open',
  closed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT unique_biz_period UNIQUE (business_id, name)
);

CREATE TABLE IF NOT EXISTS public.accounts (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('asset', 'liability', 'equity', 'income', 'expense')),
  subtype TEXT NOT NULL,
  parent_id TEXT REFERENCES public.accounts(id) ON DELETE SET NULL,
  opening_balance NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  opening_balance_type TEXT CHECK (opening_balance_type IN ('debit', 'credit')) DEFAULT 'debit',
  current_balance NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT unique_biz_account_code UNIQUE (business_id, code)
);

CREATE TABLE IF NOT EXISTS public.journal_entries (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  entry_number TEXT NOT NULL,
  date DATE NOT NULL,
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  party_id TEXT,
  narration TEXT,
  total_debit NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  total_credit NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  status TEXT NOT NULL DEFAULT 'posted',
  created_by UUID REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.journal_lines (
  id TEXT PRIMARY KEY,
  entry_id TEXT NOT NULL REFERENCES public.journal_entries(id) ON DELETE CASCADE,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES public.accounts(id),
  party_id TEXT,
  description TEXT,
  debit NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  credit NUMERIC(15, 2) NOT NULL DEFAULT 0.00
);

CREATE TABLE IF NOT EXISTS public.payment_vouchers (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  voucher_number TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('payment_in', 'payment_out')),
  party_id TEXT NOT NULL,
  date DATE NOT NULL,
  payment_mode TEXT NOT NULL,
  account_id TEXT NOT NULL,
  amount NUMERIC(15, 2) NOT NULL CHECK (amount > 0),
  reference_number TEXT,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'posted',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.payment_allocations (
  id TEXT PRIMARY KEY,
  voucher_id TEXT NOT NULL REFERENCES public.payment_vouchers(id) ON DELETE CASCADE,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  invoice_id TEXT NOT NULL,
  amount NUMERIC(15, 2) NOT NULL CHECK (amount > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.expenses (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  date DATE NOT NULL,
  category TEXT NOT NULL,
  amount NUMERIC(15, 2) NOT NULL CHECK (amount > 0),
  payment_mode TEXT NOT NULL,
  vendor_name TEXT NOT NULL,
  description TEXT,
  receipt_url TEXT,
  gst_amount NUMERIC(15, 2) DEFAULT 0.00,
  vendor_gstin TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.business_documents (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  document_type TEXT NOT NULL,
  file_url TEXT NOT NULL,
  file_size INT,
  mime_type TEXT,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.audit_events (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  user_id UUID REFERENCES auth.users(id),
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  details JSONB,
  timestamp TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.sync_devices (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  user_id UUID REFERENCES auth.users(id),
  device_name TEXT NOT NULL,
  device_type TEXT NOT NULL DEFAULT 'desktop',
  client_version TEXT NOT NULL DEFAULT '6.0.0',
  status TEXT NOT NULL DEFAULT 'active',
  registered_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.sync_outbox_log (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  operation_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'synced',
  device_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  synced_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

INSERT INTO storage.buckets (id, name, public)
VALUES
  ('business-logos', 'business-logos', true),
  ('business-documents', 'business-documents', false),
  ('invoice-attachments', 'invoice-attachments', false),
  ('expense-receipts', 'expense-receipts', false)
ON CONFLICT (id) DO NOTHING;
