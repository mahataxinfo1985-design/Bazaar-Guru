-- ============================================================================
-- BAZAAR-GURU MIGRATION: PHASE 5 CUSTOMER WORKSPACE INDEXES & VOUCHER ISOLATION
-- Migration: 2026122105_phase5_customer_workspace.sql
-- Purpose:
--   1. Add additive composite indexes to accelerate strict ID-based Customer
--      Workspace queries (`business_id`, `party_id`, `branch_id`, `gst_registration_id`).
--   2. Enforce database-level guard on `payment_vouchers` so a voucher's
--      `branch_id` and `gst_registration_id` can never reference a different
--      customer or business.
-- Data Safety:
--   - Additive and backward-compatible. Preserves all existing parties,
--     invoices, payment vouchers, and balances.
--   - Never automatically merges duplicate parties or mutates name-linked rows.
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_parties_biz_dual_role_status
  ON public.parties (business_id, dual_role, status);

CREATE INDEX IF NOT EXISTS idx_invoices_biz_party_gst_reg
  ON public.invoices (business_id, party_id, gst_registration_id)
  WHERE gst_registration_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_vouchers_biz_party_gst_reg
  ON public.payment_vouchers (business_id, party_id, gst_registration_id)
  WHERE gst_registration_id IS NOT NULL;

-- Enforce same-business and same-party branch/GST registration attribution on payment_vouchers
CREATE OR REPLACE FUNCTION public.guard_payment_voucher_hierarchy_attribution()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_party public.parties%ROWTYPE;
  v_branch public.customer_branches%ROWTYPE;
  v_gst public.party_gst_registrations%ROWTYPE;
BEGIN
  IF NEW.party_id IS NOT NULL THEN
    SELECT * INTO v_party
    FROM public.parties
    WHERE id = NEW.party_id AND business_id = NEW.business_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'VOUCHER_PARTY_INVALID: Party % does not belong to business %.', NEW.party_id, NEW.business_id;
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
      RAISE EXCEPTION 'VOUCHER_BRANCH_MISMATCH: Branch % does not belong to party % in business %.', NEW.branch_id, NEW.party_id, NEW.business_id;
    END IF;
  END IF;

  IF NEW.gst_registration_id IS NOT NULL THEN
    SELECT * INTO v_gst
    FROM public.party_gst_registrations
    WHERE id = NEW.gst_registration_id;

    IF NOT FOUND OR v_gst.business_id <> NEW.business_id OR v_gst.party_id <> NEW.party_id THEN
      RAISE EXCEPTION 'VOUCHER_GST_MISMATCH: GST registration % does not belong to party % in business %.', NEW.gst_registration_id, NEW.party_id, NEW.business_id;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_payment_voucher_hierarchy ON public.payment_vouchers;
CREATE TRIGGER trg_guard_payment_voucher_hierarchy
  BEFORE INSERT OR UPDATE OF party_id, branch_id, gst_registration_id ON public.payment_vouchers
  FOR EACH ROW EXECUTE FUNCTION public.guard_payment_voucher_hierarchy_attribution();
