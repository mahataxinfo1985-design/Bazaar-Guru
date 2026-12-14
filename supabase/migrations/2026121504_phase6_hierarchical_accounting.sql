-- ============================================================================
-- BAZAAR-GURU MIGRATION: PHASE 6 HIERARCHICAL ACCOUNTING, BRANCH LEDGERS,
-- CONSOLIDATED PARENT RECEIVABLES, CREDIT POLICY & IMMUTABLE SNAPSHOTS
-- Migration: 2026121504_phase6_hierarchical_accounting.sql
-- Purpose:
--   1. Add branch/GST/parent attribution & immutable billing snapshots to
--      `invoices`, `payment_vouchers`, `journal_entries`, and `journal_lines`.
--   2. Add credit limits & configurable `credit_policy` on `parties` and
--      `customer_branches`.
--   3. Guard same-business and same-party branch/GST attribution on transaction writes.
--   4. Provide zero-double-counting canonical receivable views & atomic RPCs
--      with SELECT ... FOR UPDATE row locking for concurrent credit checks.
-- Rollback Guidance:
--   - Drop views/RPCs/triggers and snapshot columns in staging only; do NOT
--     alter historical `invoices.billed_gstin_snapshot` values in production.
-- ============================================================================

-- 1. Credit policy & credit limit columns on parties and branches
ALTER TABLE public.parties
  ADD COLUMN IF NOT EXISTS credit_limit NUMERIC(14, 2),
  ADD COLUMN IF NOT EXISTS credit_period_days INTEGER DEFAULT 30,
  ADD COLUMN IF NOT EXISTS credit_policy TEXT NOT NULL DEFAULT 'child_independent';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_parties_credit_policy') THEN
    ALTER TABLE public.parties
      ADD CONSTRAINT chk_parties_credit_policy
      CHECK (credit_policy IN ('parent_consolidated', 'child_independent', 'branch_level', 'both'));
  END IF;
END $$;

ALTER TABLE public.customer_branches
  ADD COLUMN IF NOT EXISTS credit_limit NUMERIC(14, 2);

-- 2. Immutable transaction attribution & snapshot columns
ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS parent_party_id_snapshot TEXT REFERENCES public.parties(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS branch_id TEXT REFERENCES public.customer_branches(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS gst_registration_id TEXT REFERENCES public.party_gst_registrations(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS billed_gstin_snapshot TEXT,
  ADD COLUMN IF NOT EXISTS billed_address_snapshot TEXT,
  ADD COLUMN IF NOT EXISTS billed_state_snapshot TEXT,
  ADD COLUMN IF NOT EXISTS financial_year TEXT;

ALTER TABLE public.payment_vouchers
  ADD COLUMN IF NOT EXISTS parent_party_id_snapshot TEXT REFERENCES public.parties(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS branch_id TEXT REFERENCES public.customer_branches(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS gst_registration_id TEXT REFERENCES public.party_gst_registrations(id) ON DELETE RESTRICT;

ALTER TABLE public.journal_entries
  ADD COLUMN IF NOT EXISTS parent_party_id_snapshot TEXT REFERENCES public.parties(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS branch_id TEXT REFERENCES public.customer_branches(id) ON DELETE RESTRICT;

ALTER TABLE public.journal_lines
  ADD COLUMN IF NOT EXISTS branch_id TEXT REFERENCES public.customer_branches(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_invoices_biz_party_branch_fy
  ON public.invoices (business_id, party_id, branch_id, financial_year);
CREATE INDEX IF NOT EXISTS idx_vouchers_biz_party_branch
  ON public.payment_vouchers (business_id, party_id, branch_id);

-- 3. Trigger enforcing valid branch & GST registration attribution on invoices
CREATE OR REPLACE FUNCTION public.guard_invoice_hierarchy_attribution()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_party public.parties%ROWTYPE;
  v_branch public.customer_branches%ROWTYPE;
  v_gst public.party_gst_registrations%ROWTYPE;
  v_inv_month INTEGER;
  v_inv_year INTEGER;
BEGIN
  IF NEW.party_id IS NOT NULL THEN
    SELECT * INTO v_party
    FROM public.parties
    WHERE id = NEW.party_id AND business_id = NEW.business_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'INVOICE_PARTY_INVALID: Party % does not belong to business %.', NEW.party_id, NEW.business_id;
    END IF;

    IF NEW.parent_party_id_snapshot IS NULL AND v_party.parent_party_id IS NOT NULL THEN
      NEW.parent_party_id_snapshot := v_party.parent_party_id;
    END IF;
  END IF;

  IF NEW.branch_id IS NOT NULL THEN
    SELECT * INTO v_branch
    FROM public.customer_branches
    WHERE id = NEW.branch_id;

    IF NOT FOUND OR v_branch.business_id <> NEW.business_id OR v_branch.party_id <> NEW.party_id THEN
      RAISE EXCEPTION 'INVOICE_BRANCH_MISMATCH: Branch % does not belong to party % in business %.', NEW.branch_id, NEW.party_id, NEW.business_id;
    END IF;
  END IF;

  IF NEW.gst_registration_id IS NOT NULL THEN
    SELECT * INTO v_gst
    FROM public.party_gst_registrations
    WHERE id = NEW.gst_registration_id;

    IF NOT FOUND OR v_gst.business_id <> NEW.business_id OR v_gst.party_id <> NEW.party_id THEN
      RAISE EXCEPTION 'INVOICE_GST_MISMATCH: GST registration % does not belong to party %.', NEW.gst_registration_id, NEW.party_id;
    END IF;

    IF NEW.billed_gstin_snapshot IS NULL THEN
      NEW.billed_gstin_snapshot := v_gst.gstin;
    END IF;
  END IF;

  -- Compute Indian FY string (Apr-Mar) if missing
  IF NEW.financial_year IS NULL AND NEW.date IS NOT NULL THEN
    v_inv_year := EXTRACT(YEAR FROM NEW.date::DATE);
    v_inv_month := EXTRACT(MONTH FROM NEW.date::DATE);
    IF v_inv_month >= 4 THEN
      NEW.financial_year := v_inv_year::TEXT || '-' || RIGHT((v_inv_year + 1)::TEXT, 2);
    ELSE
      NEW.financial_year := (v_inv_year - 1)::TEXT || '-' || RIGHT(v_inv_year::TEXT, 2);
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_invoice_hierarchy ON public.invoices;
CREATE TRIGGER trg_guard_invoice_hierarchy
  BEFORE INSERT OR UPDATE OF party_id, branch_id, gst_registration_id ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.guard_invoice_hierarchy_attribution();

-- 4. Canonical Zero-Double-Counting Receivable Views
DROP VIEW IF EXISTS public.v_parent_consolidated_receivables CASCADE;
DROP VIEW IF EXISTS public.v_party_receivable_canonical CASCADE;

CREATE OR REPLACE VIEW public.v_party_receivable_canonical
WITH (security_invoker = true) AS
SELECT
  p.business_id,
  p.id AS party_id,
  p.name AS party_name,
  p.parent_party_id,
  COALESCE(p.opening_balance, 0) * (CASE WHEN COALESCE(p.opening_balance_type, 'debit') = 'credit' THEN -1 ELSE 1 END) AS opening_net_debit,
  COALESCE((
    SELECT SUM(
      CASE
        WHEN i.type IN ('Credit Note', 'Purchase Return') THEN -COALESCE(i.grand_total, 0)
        WHEN i.type IN ('Tax Invoice', 'Non-GST Invoice', 'Bill of Supply', 'Debit Note') THEN COALESCE(i.grand_total, 0)
        ELSE 0
      END
    )
    FROM public.invoices i
    WHERE i.business_id = p.business_id
      AND i.party_id = p.id
      AND COALESCE(i.status, 'Active') <> 'Cancelled'
      AND COALESCE(i.deleted, FALSE) = FALSE
  ), 0) AS invoice_net_debit,
  COALESCE((
    SELECT SUM(
      CASE
        WHEN v.type = 'payment_in' THEN COALESCE(v.amount, 0)
        WHEN v.type = 'payment_out' THEN -COALESCE(v.amount, 0)
        ELSE 0
      END
    )
    FROM public.payment_vouchers v
    WHERE v.business_id = p.business_id
      AND v.party_id = p.id
      AND COALESCE(v.status, 'posted') <> 'cancelled'
  ), 0) AS payment_net_credit
FROM public.parties p;

CREATE OR REPLACE VIEW public.v_parent_consolidated_receivables
WITH (security_invoker = true) AS
WITH family_root AS (
  SELECT
    c.business_id,
    COALESCE(c.parent_party_id, c.party_id) AS root_party_id,
    c.party_id AS member_party_id,
    c.opening_net_debit,
    c.invoice_net_debit,
    c.payment_net_credit
  FROM public.v_party_receivable_canonical c
)
SELECT
  fr.business_id,
  fr.root_party_id,
  COUNT(DISTINCT fr.member_party_id) AS entity_count,
  SUM(fr.opening_net_debit + fr.invoice_net_debit - fr.payment_net_credit) AS consolidated_net_receivable
FROM family_root fr
GROUP BY fr.business_id, fr.root_party_id;

-- 5. Atomic Credit-Checked Sales Posting Lock RPC
CREATE OR REPLACE FUNCTION public.check_hierarchical_credit_with_lock(
  p_business_id UUID,
  p_party_id TEXT,
  p_branch_id TEXT,
  p_invoice_amount NUMERIC
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_party public.parties%ROWTYPE;
  v_parent public.parties%ROWTYPE;
  v_branch public.customer_branches%ROWTYPE;
  v_root_id TEXT;
  v_child_outstanding NUMERIC := 0;
  v_consolidated_outstanding NUMERIC := 0;
  v_branch_outstanding NUMERIC := 0;
BEGIN
  IF NOT public.is_business_member(p_business_id) THEN
    RAISE EXCEPTION 'PERMISSION_DENIED';
  END IF;

  SELECT * INTO v_party
  FROM public.parties
  WHERE id = p_party_id AND business_id = p_business_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PARTY_NOT_FOUND';
  END IF;

  IF COALESCE(v_party.status, 'active') <> 'active' THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'Customer is inactive and cannot receive new transactions.');
  END IF;

  v_root_id := COALESCE(v_party.parent_party_id, v_party.id);
  IF v_party.parent_party_id IS NOT NULL THEN
    SELECT * INTO v_parent
    FROM public.parties
    WHERE id = v_party.parent_party_id AND business_id = p_business_id
    FOR UPDATE;
  END IF;

  SELECT COALESCE(opening_net_debit + invoice_net_debit - payment_net_credit, 0)
  INTO v_child_outstanding
  FROM public.v_party_receivable_canonical
  WHERE business_id = p_business_id AND party_id = v_party.id;

  SELECT COALESCE(consolidated_net_receivable, 0)
  INTO v_consolidated_outstanding
  FROM public.v_parent_consolidated_receivables
  WHERE business_id = p_business_id AND root_party_id = v_root_id;

  IF p_branch_id IS NOT NULL THEN
    SELECT * INTO v_branch
    FROM public.customer_branches
    WHERE id = p_branch_id AND business_id = p_business_id AND party_id = v_party.id
    FOR UPDATE;
    IF NOT FOUND OR v_branch.is_active = FALSE THEN
      RETURN jsonb_build_object('allowed', false, 'reason', 'Selected customer branch is inactive or invalid.');
    END IF;

    SELECT COALESCE(SUM(
      CASE
        WHEN i.type IN ('Credit Note', 'Purchase Return') THEN -COALESCE(i.grand_total, 0)
        ELSE COALESCE(i.grand_total, 0)
      END
    ), 0) - COALESCE((
      SELECT SUM(CASE WHEN v.type = 'payment_in' THEN COALESCE(v.amount, 0) ELSE 0 END)
      FROM public.payment_vouchers v
      WHERE v.business_id = p_business_id AND v.branch_id = p_branch_id AND COALESCE(v.status, 'posted') <> 'cancelled'
    ), 0)
    INTO v_branch_outstanding
    FROM public.invoices i
    WHERE i.business_id = p_business_id
      AND i.branch_id = p_branch_id
      AND COALESCE(i.status, 'Active') <> 'Cancelled'
      AND COALESCE(i.deleted, FALSE) = FALSE;

    IF v_branch.credit_limit IS NOT NULL AND (v_branch_outstanding + p_invoice_amount) > v_branch.credit_limit THEN
      RETURN jsonb_build_object(
        'allowed', false,
        'scope', 'branch_level',
        'limit', v_branch.credit_limit,
        'projected', v_branch_outstanding + p_invoice_amount,
        'reason', 'Branch credit limit exceeded.'
      );
    END IF;
  END IF;

  IF v_party.credit_limit IS NOT NULL AND v_party.credit_policy IN ('child_independent', 'both')
     AND (v_child_outstanding + p_invoice_amount) > v_party.credit_limit THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'scope', 'child_independent',
      'limit', v_party.credit_limit,
      'projected', v_child_outstanding + p_invoice_amount,
      'reason', 'Customer credit limit exceeded.'
    );
  END IF;

  IF COALESCE(v_parent.credit_limit, CASE WHEN v_party.parent_party_id IS NULL THEN v_party.credit_limit ELSE NULL END) IS NOT NULL
     AND COALESCE(v_parent.credit_policy, v_party.credit_policy) IN ('parent_consolidated', 'both') THEN
    IF (v_consolidated_outstanding + p_invoice_amount) > COALESCE(v_parent.credit_limit, v_party.credit_limit) THEN
      RETURN jsonb_build_object(
        'allowed', false,
        'scope', 'parent_consolidated',
        'limit', COALESCE(v_parent.credit_limit, v_party.credit_limit),
        'projected', v_consolidated_outstanding + p_invoice_amount,
        'reason', 'Parent consolidated credit limit exceeded.'
      );
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'allowed', true,
    'childOutstanding', v_child_outstanding,
    'consolidatedOutstanding', v_consolidated_outstanding,
    'branchOutstanding', v_branch_outstanding
  );
END;
$$;
