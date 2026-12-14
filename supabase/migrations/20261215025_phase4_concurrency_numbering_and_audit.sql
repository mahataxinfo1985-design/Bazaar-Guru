-- ============================================================================
-- BAZAAR-GURU MIGRATION: PHASE 4 CONCURRENT OPERATIONS, ATOMIC SEQUENCES,
-- OPTIMISTIC LOCKING, IDEMPOTENCY & AUTOMATIC AUDIT TRIGGERS
-- Migration: 20261215025_phase4_concurrency_numbering_and_audit.sql
-- Purpose:
--   1. Atomic server-side `document_number_sequences` + `next_document_number()`
--      using SELECT ... FOR UPDATE row locks per (business_id, doc_type, fy).
--   2. Optimistic concurrency `version` columns & triggers on core entities.
--   3. Idempotency keys table preventing duplicate invoice/payment writes.
--   4. Atomic `create_invoice_atomic()` & `transfer_business_ownership()` RPCs.
--   5. Automatic membership audit trigger logging into `audit_events`.
-- Rollback Guidance:
--   - Drop RPCs, triggers, `idempotency_keys`, and `document_number_sequences`
--     only in non-production staging.
-- ============================================================================

-- 1. Atomic Document Number Sequences (Per Business, Doc Type & Indian FY)
CREATE TABLE IF NOT EXISTS public.document_number_sequences (
  id TEXT PRIMARY KEY DEFAULT ('seq_' || gen_random_uuid()::text),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  doc_type TEXT NOT NULL CHECK (
    doc_type IN ('INV', 'QUO', 'SO', 'DC', 'PO', 'GRN', 'PB', 'CN', 'DN', 'REC', 'PAY', 'EXP', 'JRN')
  ),
  financial_year TEXT NOT NULL,
  prefix TEXT NOT NULL,
  suffix TEXT DEFAULT '',
  separator TEXT NOT NULL DEFAULT '-',
  padding INTEGER NOT NULL CHECK (padding BETWEEN 1 AND 10) DEFAULT 4,
  current_number BIGINT NOT NULL CHECK (current_number >= 0) DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_doc_seq_biz_type_fy UNIQUE (business_id, doc_type, financial_year)
);

CREATE INDEX IF NOT EXISTS idx_doc_seq_biz ON public.document_number_sequences (business_id, doc_type);

ALTER TABLE public.document_number_sequences ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS doc_seq_select_policy ON public.document_number_sequences;
CREATE POLICY doc_seq_select_policy ON public.document_number_sequences
  FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));

DROP POLICY IF EXISTS doc_seq_manage_policy ON public.document_number_sequences;
CREATE POLICY doc_seq_manage_policy ON public.document_number_sequences
  FOR ALL TO authenticated
  USING (public.is_business_admin_or_owner(business_id))
  WITH CHECK (public.is_business_admin_or_owner(business_id));

-- Row-locked monotonic document number generator
CREATE OR REPLACE FUNCTION public.next_document_number(
  p_business_id UUID,
  p_doc_type TEXT,
  p_date DATE DEFAULT CURRENT_DATE
)
RETURNS TABLE(
  formatted_number TEXT,
  sequence_number BIGINT,
  financial_year TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_yr INTEGER := EXTRACT(YEAR FROM COALESCE(p_date, CURRENT_DATE));
  v_mo INTEGER := EXTRACT(MONTH FROM COALESCE(p_date, CURRENT_DATE));
  v_fy TEXT;
  v_seq public.document_number_sequences%ROWTYPE;
  v_next BIGINT;
  v_formatted TEXT;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_business_member(p_business_id) THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Active business membership required.';
  END IF;

  IF v_mo >= 4 THEN
    v_fy := v_yr::TEXT || '-' || RIGHT((v_yr + 1)::TEXT, 2);
  ELSE
    v_fy := (v_yr - 1)::TEXT || '-' || RIGHT(v_yr::TEXT, 2);
  END IF;

  INSERT INTO public.document_number_sequences (
    business_id, doc_type, financial_year, prefix, separator, padding, current_number
  )
  VALUES (
    p_business_id, UPPER(TRIM(p_doc_type)), v_fy, UPPER(TRIM(p_doc_type)), '-', 4, 0
  )
  ON CONFLICT (business_id, doc_type, financial_year) DO NOTHING;

  SELECT * INTO v_seq
  FROM public.document_number_sequences
  WHERE business_id = p_business_id
    AND doc_type = UPPER(TRIM(p_doc_type))
    AND financial_year = v_fy
  FOR UPDATE;

  v_next := v_seq.current_number + 1;

  UPDATE public.document_number_sequences
  SET current_number = v_next,
      updated_at = timezone('utc'::text, now())
  WHERE id = v_seq.id;

  v_formatted :=
    v_seq.prefix ||
    v_seq.separator ||
    LPAD(v_next::TEXT, v_seq.padding, '0') ||
    v_seq.separator ||
    v_fy ||
    CASE WHEN COALESCE(v_seq.suffix, '') <> '' THEN v_seq.separator || v_seq.suffix ELSE '' END;

  RETURN QUERY SELECT v_formatted, v_next, v_fy;
END;
$$;

REVOKE ALL ON FUNCTION public.next_document_number(UUID, TEXT, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.next_document_number(UUID, TEXT, DATE) TO authenticated, service_role;

-- 2. Optimistic Concurrency Version Columns & Triggers
ALTER TABLE public.invoices ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE public.parties ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE public.items ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE public.payment_vouchers ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;

CREATE OR REPLACE FUNCTION public.bump_record_version()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.version := COALESCE(OLD.version, 1) + 1;
  NEW.updated_at := timezone('utc'::text, now());
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_bump_version_invoices ON public.invoices;
CREATE TRIGGER trg_bump_version_invoices BEFORE UPDATE ON public.invoices FOR EACH ROW EXECUTE FUNCTION public.bump_record_version();
DROP TRIGGER IF EXISTS trg_bump_version_parties ON public.parties;
CREATE TRIGGER trg_bump_version_parties BEFORE UPDATE ON public.parties FOR EACH ROW EXECUTE FUNCTION public.bump_record_version();
DROP TRIGGER IF EXISTS trg_bump_version_items ON public.items;
CREATE TRIGGER trg_bump_version_items BEFORE UPDATE ON public.items FOR EACH ROW EXECUTE FUNCTION public.bump_record_version();
DROP TRIGGER IF EXISTS trg_bump_version_expenses ON public.expenses;
CREATE TRIGGER trg_bump_version_expenses BEFORE UPDATE ON public.expenses FOR EACH ROW EXECUTE FUNCTION public.bump_record_version();
DROP TRIGGER IF EXISTS trg_bump_version_vouchers ON public.payment_vouchers;
CREATE TRIGGER trg_bump_version_vouchers BEFORE UPDATE ON public.payment_vouchers FOR EACH ROW EXECUTE FUNCTION public.bump_record_version();

-- 3. Server-Side Idempotency Registry
CREATE TABLE IF NOT EXISTS public.idempotency_keys (
  id TEXT PRIMARY KEY DEFAULT ('idem_' || gen_random_uuid()::text),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  operation TEXT NOT NULL,
  response_status INTEGER NOT NULL,
  response_body JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_idempotency_biz_key UNIQUE (business_id, idempotency_key)
);

ALTER TABLE public.idempotency_keys ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS idem_select_own ON public.idempotency_keys;
CREATE POLICY idem_select_own ON public.idempotency_keys
  FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));

DROP POLICY IF EXISTS idem_insert_own ON public.idempotency_keys;
CREATE POLICY idem_insert_own ON public.idempotency_keys
  FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() AND public.is_business_member(business_id));

-- 4. Atomic Invoice Creation RPC (Locked Sequence + Item Stock Lock + Audit Log)
CREATE OR REPLACE FUNCTION public.create_invoice_atomic(
  p_business_id UUID,
  p_invoice_json JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_inv_id TEXT := COALESCE(NULLIF(p_invoice_json->>'id', ''), 'inv_' || gen_random_uuid()::text);
  v_inv_num TEXT := NULLIF(TRIM(p_invoice_json->>'invoiceNumber'), '');
  v_doc_date DATE := COALESCE((p_invoice_json->>'date')::DATE, CURRENT_DATE);
  v_type TEXT := COALESCE(p_invoice_json->>'type', 'Tax Invoice');
  v_doc_code TEXT;
  v_item JSONB;
  v_item_id TEXT;
  v_qty NUMERIC;
  v_cur_stock NUMERIC;
  v_inv_status TEXT := COALESCE(p_invoice_json->>'status', 'Active');
BEGIN
  IF v_uid IS NULL OR NOT public.has_business_permission(p_business_id, 'create', 'sales') THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: User lacks sales invoice creation authority.';
  END IF;

  v_doc_code := CASE
    WHEN v_type = 'Credit Note' THEN 'CN'
    WHEN v_type = 'Debit Note' THEN 'DN'
    WHEN v_type = 'Delivery Challan' THEN 'DC'
    WHEN v_type = 'Proforma Invoice' THEN 'QUO'
    ELSE 'INV'
  END;

  IF v_inv_num IS NULL THEN
    SELECT formatted_number INTO v_inv_num
    FROM public.next_document_number(p_business_id, v_doc_code, v_doc_date);
  END IF;

  -- Lock & deduct stock atomically when posting Active sales invoice
  IF v_inv_status = 'Active' AND v_type IN ('Tax Invoice', 'Non-GST Invoice', 'Bill of Supply', 'Delivery Challan') THEN
    FOR v_item IN SELECT * FROM jsonb_array_elements(COALESCE(p_invoice_json->'items', '[]'::jsonb))
    LOOP
      v_item_id := v_item->>'itemId';
      v_qty := COALESCE((v_item->>'qty')::NUMERIC, 0);
      IF v_item_id IS NOT NULL AND v_qty > 0 THEN
        SELECT stock_qty INTO v_cur_stock
        FROM public.items
        WHERE id = v_item_id AND business_id = p_business_id
        FOR UPDATE;

        IF FOUND THEN
          UPDATE public.items
          SET stock_qty = GREATEST(0, COALESCE(stock_qty, 0) - v_qty)
          WHERE id = v_item_id AND business_id = p_business_id;
        END IF;
      END IF;
    END LOOP;
  END IF;

  INSERT INTO public.invoices (
    id, business_id, invoice_number, type, date, due_date, party_id, party_type,
    items, subtotal, discount, taxable_amount, cgst, sgst, igst, cess, round_off,
    grand_total, amount_received, balance_due, payment_mode, payment_status, status, created_by
  )
  VALUES (
    v_inv_id,
    p_business_id,
    v_inv_num,
    v_type,
    v_doc_date,
    COALESCE((p_invoice_json->>'dueDate')::DATE, v_doc_date),
    p_invoice_json->>'partyId',
    COALESCE(p_invoice_json->>'partyType', 'customer'),
    COALESCE(p_invoice_json->'items', '[]'::jsonb),
    COALESCE((p_invoice_json->>'subtotal')::NUMERIC, 0),
    COALESCE((p_invoice_json->>'discount')::NUMERIC, 0),
    COALESCE((p_invoice_json->>'taxableAmount')::NUMERIC, 0),
    COALESCE((p_invoice_json->>'cgst')::NUMERIC, 0),
    COALESCE((p_invoice_json->>'sgst')::NUMERIC, 0),
    COALESCE((p_invoice_json->>'igst')::NUMERIC, 0),
    COALESCE((p_invoice_json->>'cess')::NUMERIC, 0),
    COALESCE((p_invoice_json->>'roundOff')::NUMERIC, 0),
    COALESCE((p_invoice_json->>'grandTotal')::NUMERIC, 0),
    COALESCE((p_invoice_json->>'amountReceived')::NUMERIC, 0),
    COALESCE((p_invoice_json->>'balanceDue')::NUMERIC, 0),
    COALESCE(p_invoice_json->>'paymentMode', 'Cash'),
    COALESCE(p_invoice_json->>'paymentStatus', 'Unpaid'),
    v_inv_status,
    v_uid
  );

  INSERT INTO public.audit_events (id, business_id, user_id, action, entity_type, entity_id, details)
  VALUES (
    'audit_' || gen_random_uuid()::text,
    p_business_id,
    v_uid,
    'create',
    'invoice',
    v_inv_id,
    jsonb_build_object('invoiceNumber', v_inv_num, 'grandTotal', COALESCE((p_invoice_json->>'grandTotal')::NUMERIC, 0))
  );

  RETURN jsonb_build_object('id', v_inv_id, 'invoiceNumber', v_inv_num, 'status', v_inv_status);
END;
$$;

REVOKE ALL ON FUNCTION public.create_invoice_atomic(UUID, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_invoice_atomic(UUID, JSONB) TO authenticated, service_role;

-- 5. Business Ownership Transfer RPC (completes Phase 2 roadmap requirement cleanly)
CREATE OR REPLACE FUNCTION public.transfer_business_ownership(
  p_business_id UUID,
  p_new_owner_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_biz public.businesses%ROWTYPE;
  v_target_member public.business_members%ROWTYPE;
BEGIN
  SELECT * INTO v_biz FROM public.businesses WHERE id = p_business_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'BUSINESS_NOT_FOUND';
  END IF;

  IF v_uid IS NOT NULL AND v_biz.owner_id <> v_uid THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Only the current business owner can transfer ownership.';
  END IF;

  SELECT * INTO v_target_member
  FROM public.business_members
  WHERE business_id = p_business_id AND user_id = p_new_owner_user_id AND is_active = TRUE AND revoked_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'TARGET_NOT_ACTIVE_MEMBER: New owner must already be an active member of this business.';
  END IF;

  UPDATE public.businesses SET owner_id = p_new_owner_user_id, updated_at = timezone('utc'::text, now()) WHERE id = p_business_id;
  UPDATE public.business_members SET role = 'admin', updated_at = timezone('utc'::text, now()) WHERE business_id = p_business_id AND user_id = v_biz.owner_id;
  UPDATE public.business_members SET role = 'owner', updated_at = timezone('utc'::text, now()) WHERE business_id = p_business_id AND user_id = p_new_owner_user_id;

  IF v_uid IS NOT NULL THEN
    INSERT INTO public.audit_events (id, business_id, user_id, action, entity_type, entity_id, details)
    VALUES (
      'audit_' || gen_random_uuid()::text,
      p_business_id,
      v_uid,
      'transfer_ownership',
      'business',
      p_business_id::TEXT,
      jsonb_build_object('previousOwnerId', v_biz.owner_id, 'newOwnerId', p_new_owner_user_id)
    );
  END IF;

  RETURN jsonb_build_object('success', true, 'businessId', p_business_id, 'newOwnerUserId', p_new_owner_user_id);
END;
$$;

REVOKE ALL ON FUNCTION public.transfer_business_ownership(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.transfer_business_ownership(UUID, UUID) TO authenticated, service_role;

-- 6. Automatic DB Audit Trigger on Team Membership Mutations
CREATE OR REPLACE FUNCTION public.audit_business_membership_changes()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.audit_events (id, business_id, user_id, action, entity_type, entity_id, details)
    VALUES (
      'audit_' || gen_random_uuid()::text,
      NEW.business_id,
      COALESCE(auth.uid(), NEW.user_id),
      'member_added',
      'business_member',
      NEW.id::TEXT,
      jsonb_build_object('targetUserId', NEW.user_id, 'role', NEW.role)
    );
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' AND (OLD.role IS DISTINCT FROM NEW.role OR OLD.is_active IS DISTINCT FROM NEW.is_active) THEN
    INSERT INTO public.audit_events (id, business_id, user_id, action, entity_type, entity_id, details)
    VALUES (
      'audit_' || gen_random_uuid()::text,
      NEW.business_id,
      COALESCE(auth.uid(), NEW.user_id),
      CASE WHEN NEW.is_active = FALSE THEN 'member_revoked' ELSE 'member_role_changed' END,
      'business_member',
      NEW.id::TEXT,
      jsonb_build_object('targetUserId', NEW.user_id, 'oldRole', OLD.role, 'newRole', NEW.role, 'isActive', NEW.is_active)
    );
    RETURN NEW;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_membership_changes ON public.business_members;
CREATE TRIGGER trg_audit_membership_changes
  AFTER INSERT OR UPDATE ON public.business_members
  FOR EACH ROW EXECUTE FUNCTION public.audit_business_membership_changes();
