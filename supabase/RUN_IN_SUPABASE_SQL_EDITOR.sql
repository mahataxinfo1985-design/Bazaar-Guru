-- ============================================================================
-- BAZAAR-GURU: ONE-CLICK CONSOLIDATED REPAIR & REMAINING MIGRATIONS SCRIPT
-- Paste this ENTIRE file into Supabase Dashboard -> SQL Editor and click Run.
-- Safe & idempotent: installs all RBAC SQL helper functions, missing Phase 4-7
-- tables, grants Supabase table/sequence privileges (fixing 42501 permission
-- denied), backfills all existing auth.users, and reloads PostgREST schema.
-- ============================================================================
-- Ensure lifecycle & actor columns exist before security-definer helpers reference them
ALTER TABLE public.business_members
  ADD COLUMN IF NOT EXISTS legacy_role_before_phase1 TEXT,
  ADD COLUMN IF NOT EXISTS invited_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS revoked_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now());

ALTER TABLE public.parties ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL, ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.items ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL, ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.invoices ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL, ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.payment_vouchers ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL, ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL, ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.bank_accounts ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL, ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.warehouses ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL, ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;
-- >>> BEGIN SECURITY DEFINER HELPERS (from 2026121402)
-- 1. Non-recursive SECURITY DEFINER membership helpers
CREATE OR REPLACE FUNCTION public.is_business_member(b_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, auth
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.business_members bm
    WHERE bm.business_id = b_id
      AND bm.user_id = auth.uid()
      AND bm.is_active = TRUE
      AND bm.revoked_at IS NULL
  );
$$;

CREATE OR REPLACE FUNCTION public.get_business_role(b_id UUID)
RETURNS TEXT
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, auth
AS $$
  SELECT bm.role
  FROM public.business_members bm
  WHERE bm.business_id = b_id
    AND bm.user_id = auth.uid()
    AND bm.is_active = TRUE
    AND bm.revoked_at IS NULL
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_business_owner(b_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, auth
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.businesses b
    WHERE b.id = b_id
      AND b.owner_id = auth.uid()
  );
$$;

CREATE OR REPLACE FUNCTION public.has_business_role(b_id UUID, allowed_roles TEXT[])
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, auth
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.business_members bm
    WHERE bm.business_id = b_id
      AND bm.user_id = auth.uid()
      AND bm.is_active = TRUE
      AND bm.revoked_at IS NULL
      AND bm.role = ANY(allowed_roles)
  );
$$;

REVOKE ALL ON FUNCTION public.is_business_member(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_business_role(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_business_owner(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.has_business_role(UUID, TEXT[]) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.is_business_member(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_business_role(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_business_owner(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.has_business_role(UUID, TEXT[]) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.is_business_admin_or_owner(b_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, auth
AS $$
  SELECT public.is_business_owner(b_id)
      OR public.has_business_role(b_id, ARRAY['owner', 'admin']);
$$;

CREATE OR REPLACE FUNCTION public.has_business_permission(
  b_id UUID,
  p_action TEXT,
  p_resource TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public, auth
AS $$
DECLARE
  v_role TEXT;
BEGIN
  IF public.is_business_owner(b_id) THEN
    RETURN p_action IN ('view', 'create', 'edit', 'delete_draft', 'approve', 'post', 'cancel', 'export', 'manage_settings', 'manage_users');
  END IF;

  v_role := public.get_business_role(b_id);
  IF v_role IS NULL THEN
    RETURN FALSE;
  END IF;

  RETURN CASE v_role
    WHEN 'owner' THEN p_action IN ('view', 'create', 'edit', 'delete_draft', 'approve', 'post', 'cancel', 'export', 'manage_settings', 'manage_users')
    WHEN 'admin' THEN
      (p_resource <> 'audit' AND p_action IN ('view', 'create', 'edit', 'delete_draft', 'approve', 'post', 'cancel', 'export', 'manage_settings', 'manage_users'))
      OR (p_resource = 'audit' AND p_action IN ('view', 'create'))
    WHEN 'accountant' THEN
      (p_resource IN ('sales', 'purchases') AND p_action IN ('view', 'post', 'export'))
      OR (p_resource = 'inventory' AND p_action IN ('view', 'export'))
      OR (p_resource IN ('banking', 'accounting', 'expenses') AND p_action IN ('view', 'create', 'edit', 'post', 'export'))
      OR (p_resource IN ('parties', 'customers', 'suppliers') AND p_action IN ('view', 'edit', 'export'))
      OR (p_resource = 'reports' AND p_action IN ('view', 'export'))
      OR (p_resource = 'documents' AND p_action IN ('view', 'create', 'export'))
      OR (p_resource = 'audit' AND p_action IN ('view', 'create'))
    WHEN 'sales_manager' THEN
      (p_resource = 'sales' AND p_action IN ('view', 'create', 'edit', 'delete_draft', 'approve', 'post', 'export'))
      OR (p_resource IN ('parties', 'customers') AND p_action IN ('view', 'create', 'edit', 'export'))
      OR (p_resource = 'inventory' AND p_action = 'view')
      OR (p_resource IN ('reports', 'documents') AND p_action IN ('view', 'export', 'create'))
      OR (p_resource = 'audit' AND p_action = 'create')
    WHEN 'sales_staff' THEN
      (p_resource IN ('sales', 'parties', 'customers') AND p_action IN ('view', 'create'))
      OR (p_resource = 'inventory' AND p_action = 'view')
      OR (p_resource = 'audit' AND p_action = 'create')
    WHEN 'purchase_manager' THEN
      (p_resource = 'purchases' AND p_action IN ('view', 'create', 'edit', 'delete_draft', 'approve', 'post', 'export'))
      OR (p_resource IN ('parties', 'suppliers') AND p_action IN ('view', 'create', 'edit', 'export'))
      OR (p_resource IN ('inventory', 'expenses') AND p_action IN ('view', 'create', 'edit'))
      OR (p_resource = 'reports' AND p_action IN ('view', 'export'))
      OR (p_resource = 'documents' AND p_action IN ('view', 'create'))
      OR (p_resource = 'audit' AND p_action = 'create')
    WHEN 'inventory_manager' THEN
      (p_resource = 'inventory' AND p_action IN ('view', 'create', 'edit', 'post', 'export'))
      OR (p_resource IN ('purchases', 'sales', 'suppliers') AND p_action = 'view')
      OR (p_resource = 'reports' AND p_action IN ('view', 'export'))
      OR (p_resource = 'audit' AND p_action = 'create')
    WHEN 'cashier' THEN
      (p_resource IN ('sales', 'banking', 'expenses') AND p_action IN ('view', 'create'))
      OR (p_resource IN ('parties', 'customers') AND p_action = 'view')
      OR (p_resource = 'audit' AND p_action = 'create')
    WHEN 'viewer' THEN
      (p_resource IN ('sales', 'purchases', 'inventory', 'banking', 'accounting', 'parties', 'customers', 'suppliers', 'expenses', 'reports', 'documents') AND p_action = 'view')
    ELSE FALSE
  END;
END;
$$;

REVOKE ALL ON FUNCTION public.is_business_admin_or_owner(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.has_business_permission(UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_business_admin_or_owner(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.has_business_permission(UUID, TEXT, TEXT) TO authenticated, service_role;
-- <<< END SECURITY DEFINER HELPERS

-- >>> BEGIN supabase\migrations\20261215025_phase4_concurrency_numbering_and_audit.sql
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

-- <<< END supabase\migrations\20261215025_phase4_concurrency_numbering_and_audit.sql

-- >>> BEGIN supabase\migrations\2026121504_phase6_hierarchical_accounting.sql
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

-- <<< END supabase\migrations\2026121504_phase6_hierarchical_accounting.sql

-- >>> BEGIN supabase\migrations\2026121505_phase7_client_portal.sql
-- ============================================================================
-- BAZAAR-GURU MIGRATION: PHASE 7 CLIENT COLLABORATION & SECURE CLIENT PORTAL
-- Migration: 2026121505_phase7_client_portal.sql
-- Purpose:
--   1. Establish STRICT separation between internal staff (`business_members`)
--      and external clients (`client_business_access`).
--   2. Add `staff_client_assignments` so firm staff can be explicitly scoped
--      to assigned client businesses.
--   3. Create `document_requests`, `client_documents` (metadata only; binaries
--      stay in private storage bucket `'client-portal-documents'`),
--      `portal_tasks`, `portal_comments` (with `visibility`), and
--      deduplicated `portal_notifications`.
--   4. Enforce zero internal-note leakage & private storage isolation via RLS.
-- Rollback Guidance:
--   - Drop portal RLS policies, helper functions, and tables only in staging;
--     empty private bucket objects before dropping bucket in test resets.
-- ============================================================================

-- 1. External Client Business Access (NEVER mixes into business_members!)
CREATE TABLE IF NOT EXISTS public.client_business_access (
  id TEXT PRIMARY KEY DEFAULT ('cba_' || gen_random_uuid()::text),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  party_id TEXT REFERENCES public.parties(id) ON DELETE SET NULL,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  client_email TEXT NOT NULL,
  client_name TEXT NOT NULL,
  access_role TEXT NOT NULL CHECK (access_role IN ('client_viewer', 'client_uploader', 'client_approver')) DEFAULT 'client_uploader',
  access_status TEXT NOT NULL CHECK (access_status IN ('active', 'revoked', 'pending')) DEFAULT 'active',
  granted_by UUID NOT NULL REFERENCES auth.users(id),
  revoked_by UUID REFERENCES auth.users(id),
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_client_biz_user UNIQUE (business_id, user_id)
);

-- 2. Internal Staff-to-Client-Business Assignments
CREATE TABLE IF NOT EXISTS public.staff_client_assignments (
  id TEXT PRIMARY KEY DEFAULT ('sca_' || gen_random_uuid()::text),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  assignment_role TEXT NOT NULL CHECK (assignment_role IN ('lead_ca', 'reviewer', 'preparer')) DEFAULT 'preparer',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  assigned_by UUID NOT NULL REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_staff_client_assignment UNIQUE (business_id, user_id)
);

-- 3. Document Requests
CREATE TABLE IF NOT EXISTS public.document_requests (
  id TEXT PRIMARY KEY DEFAULT ('dreq_' || gen_random_uuid()::text),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  requested_by UUID NOT NULL REFERENCES auth.users(id),
  title TEXT NOT NULL,
  description TEXT,
  category TEXT NOT NULL DEFAULT 'General Compliance',
  period_label TEXT,
  due_date DATE,
  status TEXT NOT NULL CHECK (status IN ('requested', 'uploaded', 'under_review', 'approved', 'rejected', 'resubmitted')) DEFAULT 'requested',
  review_notes TEXT,
  reviewed_by UUID REFERENCES auth.users(id),
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 4. Client Documents Metadata (Actual binaries live strictly in private Storage bucket)
CREATE TABLE IF NOT EXISTS public.client_documents (
  id TEXT PRIMARY KEY DEFAULT ('cdoc_' || gen_random_uuid()::text),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  request_id TEXT REFERENCES public.document_requests(id) ON DELETE SET NULL,
  uploaded_by UUID NOT NULL REFERENCES auth.users(id),
  uploader_role TEXT NOT NULL CHECK (uploader_role IN ('staff', 'client')),
  bucket_id TEXT NOT NULL DEFAULT 'client-portal-documents' CHECK (bucket_id = 'client-portal-documents'),
  storage_path TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes > 0 AND file_size_bytes <= 26214400),
  sha256_checksum TEXT NOT NULL,
  version_number INTEGER NOT NULL DEFAULT 1,
  parent_document_id TEXT REFERENCES public.client_documents(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN ('uploaded', 'approved', 'rejected', 'superseded')) DEFAULT 'uploaded',
  virus_scan_status TEXT NOT NULL CHECK (virus_scan_status IN ('not_configured', 'clean', 'quarantined')) DEFAULT 'not_configured',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT chk_storage_path_biz_prefix CHECK (storage_path LIKE (business_id::text || '/%'))
);

-- 5. Portal Collaboration Tasks
CREATE TABLE IF NOT EXISTS public.portal_tasks (
  id TEXT PRIMARY KEY DEFAULT ('ptsk_' || gen_random_uuid()::text),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL CHECK (status IN ('open', 'waiting_on_client', 'in_review', 'completed', 'cancelled')) DEFAULT 'open',
  due_date DATE,
  assigned_to_user_id UUID REFERENCES auth.users(id),
  created_by UUID NOT NULL REFERENCES auth.users(id),
  is_internal_only BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 6. Threaded Portal Comments with Explicit Visibility Isolation
CREATE TABLE IF NOT EXISTS public.portal_comments (
  id TEXT PRIMARY KEY DEFAULT ('pcmt_' || gen_random_uuid()::text),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('request', 'document', 'task')),
  entity_id TEXT NOT NULL,
  author_user_id UUID NOT NULL REFERENCES auth.users(id),
  author_type TEXT NOT NULL CHECK (author_type IN ('staff', 'client')),
  visibility TEXT NOT NULL CHECK (visibility IN ('client_visible', 'internal_only')) DEFAULT 'client_visible',
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT chk_client_cannot_post_internal CHECK (
    author_type = 'staff' OR visibility = 'client_visible'
  )
);

-- 7. Deduplicated Portal Notifications
CREATE TABLE IF NOT EXISTS public.portal_notifications (
  id TEXT PRIMARY KEY DEFAULT ('pnot_' || gen_random_uuid()::text),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  recipient_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  email_delivery_status TEXT NOT NULL CHECK (email_delivery_status IN ('not_requested', 'sent', 'skipped_unconfigured', 'failed')) DEFAULT 'not_requested',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_portal_notif_dedupe UNIQUE (recipient_user_id, dedupe_key)
);

-- Helper Security-Definer Boundary Functions
CREATE OR REPLACE FUNCTION public.is_active_client_for_business(
  p_business_id UUID,
  p_required_roles TEXT[] DEFAULT ARRAY['client_viewer', 'client_uploader', 'client_approver']
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.client_business_access cba
    WHERE cba.business_id = p_business_id
      AND cba.user_id = auth.uid()
      AND cba.access_status = 'active'
      AND cba.access_role = ANY(p_required_roles)
  );
$$;

CREATE OR REPLACE FUNCTION public.is_portal_authorized_staff(p_business_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.business_members bm
    WHERE bm.business_id = p_business_id
      AND bm.user_id = auth.uid()
      AND bm.is_active = TRUE
      AND bm.revoked_at IS NULL
      AND (
        bm.role IN ('owner', 'admin')
        OR NOT EXISTS (
          SELECT 1 FROM public.staff_client_assignments sca
          WHERE sca.business_id = p_business_id AND sca.is_active = TRUE
        )
        OR EXISTS (
          SELECT 1 FROM public.staff_client_assignments sca
          WHERE sca.business_id = p_business_id
            AND sca.user_id = auth.uid()
            AND sca.is_active = TRUE
        )
      )
  );
$$;

-- Enable Row Level Security on all Phase 7 tables
ALTER TABLE public.client_business_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_client_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.portal_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.portal_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.portal_notifications ENABLE ROW LEVEL SECURITY;

-- Policies: client_business_access
DROP POLICY IF EXISTS cba_select_policy ON public.client_business_access;
CREATE POLICY cba_select_policy ON public.client_business_access
  FOR SELECT USING (
    user_id = auth.uid() OR public.is_business_admin_or_owner(business_id)
  );
DROP POLICY IF EXISTS cba_manage_policy ON public.client_business_access;
CREATE POLICY cba_manage_policy ON public.client_business_access
  FOR ALL USING (public.is_business_admin_or_owner(business_id))
  WITH CHECK (public.is_business_admin_or_owner(business_id));

-- Policies: staff_client_assignments
DROP POLICY IF EXISTS sca_select_policy ON public.staff_client_assignments;
CREATE POLICY sca_select_policy ON public.staff_client_assignments
  FOR SELECT USING (user_id = auth.uid() OR public.is_business_admin_or_owner(business_id));
DROP POLICY IF EXISTS sca_manage_policy ON public.staff_client_assignments;
CREATE POLICY sca_manage_policy ON public.staff_client_assignments
  FOR ALL USING (public.is_business_admin_or_owner(business_id))
  WITH CHECK (public.is_business_admin_or_owner(business_id));

-- Policies: document_requests
DROP POLICY IF EXISTS dreq_select_policy ON public.document_requests;
CREATE POLICY dreq_select_policy ON public.document_requests
  FOR SELECT USING (
    public.is_portal_authorized_staff(business_id)
    OR public.is_active_client_for_business(business_id)
  );
DROP POLICY IF EXISTS dreq_staff_write_policy ON public.document_requests;
CREATE POLICY dreq_staff_write_policy ON public.document_requests
  FOR ALL USING (public.is_portal_authorized_staff(business_id))
  WITH CHECK (public.is_portal_authorized_staff(business_id));

-- Policies: client_documents (Staff + Active Clients for reads; Uploaders/Approvers + Staff for inserts)
DROP POLICY IF EXISTS cdoc_select_policy ON public.client_documents;
CREATE POLICY cdoc_select_policy ON public.client_documents
  FOR SELECT USING (
    public.is_portal_authorized_staff(business_id)
    OR public.is_active_client_for_business(business_id)
  );
DROP POLICY IF EXISTS cdoc_insert_policy ON public.client_documents;
CREATE POLICY cdoc_insert_policy ON public.client_documents
  FOR INSERT WITH CHECK (
    uploaded_by = auth.uid()
    AND (
      (uploader_role = 'staff' AND public.is_portal_authorized_staff(business_id))
      OR (uploader_role = 'client' AND public.is_active_client_for_business(business_id, ARRAY['client_uploader', 'client_approver']))
    )
  );

-- Policies: portal_tasks (Clients CANNOT read is_internal_only = true!)
DROP POLICY IF EXISTS ptsk_select_policy ON public.portal_tasks;
CREATE POLICY ptsk_select_policy ON public.portal_tasks
  FOR SELECT USING (
    public.is_portal_authorized_staff(business_id)
    OR (is_internal_only = FALSE AND public.is_active_client_for_business(business_id))
  );
DROP POLICY IF EXISTS ptsk_staff_write_policy ON public.portal_tasks;
CREATE POLICY ptsk_staff_write_policy ON public.portal_tasks
  FOR ALL USING (public.is_portal_authorized_staff(business_id))
  WITH CHECK (public.is_portal_authorized_staff(business_id));

-- Policies: portal_comments (Clients NEVER see visibility = 'internal_only'!)
DROP POLICY IF EXISTS pcmt_select_policy ON public.portal_comments;
CREATE POLICY pcmt_select_policy ON public.portal_comments
  FOR SELECT USING (
    public.is_portal_authorized_staff(business_id)
    OR (visibility = 'client_visible' AND public.is_active_client_for_business(business_id))
  );
DROP POLICY IF EXISTS pcmt_insert_policy ON public.portal_comments;
CREATE POLICY pcmt_insert_policy ON public.portal_comments
  FOR INSERT WITH CHECK (
    author_user_id = auth.uid()
    AND (
      (author_type = 'staff' AND public.is_portal_authorized_staff(business_id))
      OR (author_type = 'client' AND visibility = 'client_visible' AND public.is_active_client_for_business(business_id))
    )
  );

-- Policies: portal_notifications (Users only see/mark their own notifications)
DROP POLICY IF EXISTS pnot_select_update_policy ON public.portal_notifications;
CREATE POLICY pnot_select_update_policy ON public.portal_notifications
  FOR SELECT USING (recipient_user_id = auth.uid());
DROP POLICY IF EXISTS pnot_update_own_policy ON public.portal_notifications;
CREATE POLICY pnot_update_own_policy ON public.portal_notifications
  FOR UPDATE USING (recipient_user_id = auth.uid())
  WITH CHECK (recipient_user_id = auth.uid());

-- Private Storage Bucket provisioning (`client-portal-documents`)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'client-portal-documents',
  'client-portal-documents',
  FALSE,
  26214400,
  ARRAY[
    'application/pdf',
    'image/png',
    'image/jpeg',
    'text/csv',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'text/plain'
  ]
)
ON CONFLICT (id) DO NOTHING;

-- Storage RLS Policies: strict first-segment `business_id` check; NO anon public access!
DROP POLICY IF EXISTS portal_storage_read_policy ON storage.objects;
CREATE POLICY portal_storage_read_policy ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'client-portal-documents'
    AND (
      public.is_portal_authorized_staff(((storage.foldername(name))[1])::uuid)
      OR public.is_active_client_for_business(((storage.foldername(name))[1])::uuid)
    )
  );

DROP POLICY IF EXISTS portal_storage_upload_policy ON storage.objects;
CREATE POLICY portal_storage_upload_policy ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'client-portal-documents'
    AND (
      public.is_portal_authorized_staff(((storage.foldername(name))[1])::uuid)
      OR public.is_active_client_for_business(((storage.foldername(name))[1])::uuid, ARRAY['client_uploader', 'client_approver'])
    )
  );

-- <<< END supabase\migrations\2026121505_phase7_client_portal.sql

-- >>> BEGIN supabase\migrations\2026121601_team_members_email_only_and_backfill.sql
-- ============================================================================
-- BAZAAR-GURU MIGRATION: EMAIL-ONLY TEAM INVITATIONS SUPPORT, CLIENT EMAIL BINDING
-- & IDEMPOTENT BACKFILL FOR PRE-EXISTING USERS
-- Migration: 2026121601_team_members_email_only_and_backfill.sql
-- Purpose:
--   1. Backfill valid `businesses`, `'owner'` `business_members`, and `profiles`
--      rows for any existing `auth.users` created before triggers were deployed.
--      (Idempotent & non-destructive; never modifies existing memberships.)
--   2. Allow external client portal access grants to be created by Client Email
--      without requiring a manual Supabase Auth User UUID (`user_id` nullable until
--      the client registers/signs in with matching email).
-- Rollback Guidance:
--   - Do NOT drop backfilled businesses or memberships; only restore constraint
--     on `client_business_access.user_id` in staging if needed.
-- ============================================================================

-- 1. Support email-first external client portal grants without requiring technical UUIDs
ALTER TABLE public.client_business_access
  ALTER COLUMN user_id DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_client_biz_email') THEN
    ALTER TABLE public.client_business_access
      ADD CONSTRAINT uq_client_biz_email UNIQUE (business_id, client_email);
  END IF;
END $$;

-- Link pending email-bound client access or invited employee signups smoothly
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_biz_id UUID;
  v_biz_name TEXT;
  v_skip_default_biz BOOLEAN;
  v_has_pending_client BOOLEAN;
BEGIN
  -- Auto-bind any pre-existing external client portal grants matching this verified email
  UPDATE public.client_business_access
  SET user_id = new.id,
      updated_at = timezone('utc'::text, now())
  WHERE LOWER(client_email) = LOWER(new.email)
    AND user_id IS NULL
    AND access_status IN ('active', 'pending');

  SELECT EXISTS (
    SELECT 1 FROM public.client_business_access
    WHERE user_id = new.id AND access_status IN ('active', 'pending')
  ) INTO v_has_pending_client;

  v_skip_default_biz :=
    COALESCE((new.raw_app_meta_data->>'skip_default_business')::BOOLEAN, FALSE)
    OR (new.raw_user_meta_data ? 'invite_token')
    OR v_has_pending_client;

  IF v_skip_default_biz THEN
    INSERT INTO public.profiles (id, name, email, active_business_id)
    VALUES (
      new.id,
      COALESCE(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name', 'Workspace User'),
      new.email,
      NULL
    )
    ON CONFLICT (id) DO NOTHING;
    RETURN new;
  END IF;

  v_biz_name := COALESCE(
    NULLIF(BTRIM(new.raw_user_meta_data->>'business_name'), ''),
    NULLIF(BTRIM(new.raw_user_meta_data->>'full_name'), ''),
    SPLIT_PART(COALESCE(new.email, 'My Business'), '@', 1) || '''s Business'
  );

  INSERT INTO public.businesses (owner_id, name, email)
  VALUES (new.id, v_biz_name, new.email)
  RETURNING id INTO v_biz_id;

  INSERT INTO public.business_members (business_id, user_id, role, is_active)
  VALUES (v_biz_id, new.id, 'owner', TRUE);

  INSERT INTO public.profiles (id, name, email, active_business_id)
  VALUES (
    new.id,
    COALESCE(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name', 'Business Owner'),
    new.email,
    v_biz_id
  )
  ON CONFLICT (id) DO UPDATE SET active_business_id = v_biz_id;

  RETURN new;
END;
$$;

-- 2. Idempotent backfill for pre-existing `auth.users` lacking any business membership
DO $$
DECLARE
  u RECORD;
  v_new_biz_id UUID;
  v_label TEXT;
BEGIN
  FOR u IN
    SELECT au.id, au.email, au.raw_user_meta_data
    FROM auth.users au
    WHERE NOT EXISTS (
      SELECT 1 FROM public.business_members bm WHERE bm.user_id = au.id AND bm.is_active = TRUE
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.client_business_access cba WHERE cba.user_id = au.id AND cba.access_status = 'active'
    )
  LOOP
    -- Reuse owned business if one already exists; otherwise create one safely
    SELECT id INTO v_new_biz_id
    FROM public.businesses
    WHERE owner_id = u.id
    ORDER BY created_at ASC
    LIMIT 1;

    IF v_new_biz_id IS NULL THEN
      v_label := COALESCE(
        NULLIF(BTRIM(u.raw_user_meta_data->>'business_name'), ''),
        NULLIF(BTRIM(u.raw_user_meta_data->>'full_name'), ''),
        SPLIT_PART(COALESCE(u.email, 'My Business'), '@', 1)
      );
      INSERT INTO public.businesses (owner_id, name, email)
      VALUES (u.id, v_label, u.email)
      RETURNING id INTO v_new_biz_id;
    END IF;

    INSERT INTO public.business_members (business_id, user_id, role, is_active)
    VALUES (v_new_biz_id, u.id, 'owner', TRUE)
    ON CONFLICT (business_id, user_id) DO NOTHING;

    INSERT INTO public.profiles (id, name, email, active_business_id)
    VALUES (
      u.id,
      COALESCE(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', SPLIT_PART(COALESCE(u.email, 'Owner'), '@', 1)),
      u.email,
      v_new_biz_id
    )
    ON CONFLICT (id) DO UPDATE SET
      active_business_id = COALESCE(public.profiles.active_business_id, EXCLUDED.active_business_id),
      updated_at = timezone('utc'::text, now());
  END LOOP;
END $$;

-- <<< END supabase\migrations\2026121601_team_members_email_only_and_backfill.sql

-- >>> BEGIN supabase\migrations\2026121602_grant_table_privileges_and_verify.sql
-- ============================================================================
-- BAZAAR-GURU MIGRATION: GRANT TABLE & SEQUENCE PRIVILEGES FOR SUPABASE ROLES
-- & REPAIR EXISTING WORKSPACE MEMBERSHIPS
-- Migration: 2026121602_grant_table_privileges_and_verify.sql
-- Purpose:
--   1. Resolve PostgreSQL 42501 ("permission denied for table profiles" /
--      businesses / business_members / etc.) for both `authenticated` JWT
--      sessions and server-side `service_role` admin queries.
--   2. Preserve strict security restrictions (`phone_otp_challenges` revoked
--      from client roles, `audit_events` append-only, HSN/SAC read-only).
--   3. Repair any missing/stale `profiles.active_business_id` and ensure all
--      existing `auth.users` have an active business & owner membership.
--   4. Reload PostgREST schema cache cleanly.
-- ============================================================================

-- 1. Schema & object privileges for Supabase roles (RLS governs tenant rows)
GRANT USAGE ON SCHEMA public TO postgres, anon, authenticated, service_role;

GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT ALL ON ALL ROUTINES IN SCHEMA public TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated;

-- Ensure future tables/sequences created in `public` also carry proper role grants
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT ALL ON SEQUENCES TO service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT ALL ON ROUTINES TO service_role;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO authenticated;

-- Re-assert strict client restrictions on sensitive/audit/master tables
DO $$
BEGIN
  IF to_regclass('public.phone_otp_challenges') IS NOT NULL THEN
    REVOKE ALL ON public.phone_otp_challenges FROM anon, authenticated;
  END IF;

  IF to_regclass('public.audit_events') IS NOT NULL THEN
    REVOKE UPDATE, DELETE, TRUNCATE ON public.audit_events FROM anon, authenticated;
  END IF;

  IF to_regclass('public.hsn_master') IS NOT NULL THEN
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.hsn_master FROM anon, authenticated;
    GRANT SELECT ON public.hsn_master TO anon, authenticated;
  END IF;

  IF to_regclass('public.sac_master') IS NOT NULL THEN
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.sac_master FROM anon, authenticated;
    GRANT SELECT ON public.sac_master TO anon, authenticated;
  END IF;

  IF to_regclass('public.hsn_sac_import_batches') IS NOT NULL THEN
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.hsn_sac_import_batches FROM anon, authenticated;
    GRANT SELECT ON public.hsn_sac_import_batches TO authenticated;
  END IF;
END $$;

-- 2. Activate pending email-matched client portal grants on signup inside handle_new_user()
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_biz_id UUID;
  v_biz_name TEXT;
  v_skip_default_biz BOOLEAN;
  v_has_pending_client BOOLEAN;
BEGIN
  IF to_regclass('public.client_business_access') IS NOT NULL THEN
    UPDATE public.client_business_access
    SET user_id = new.id,
        access_status = CASE WHEN access_status = 'pending' THEN 'active' ELSE access_status END,
        updated_at = timezone('utc'::text, now())
    WHERE LOWER(client_email) = LOWER(new.email)
      AND (user_id IS NULL OR user_id = new.id)
      AND access_status IN ('active', 'pending');

    SELECT EXISTS (
      SELECT 1 FROM public.client_business_access
      WHERE user_id = new.id AND access_status = 'active'
    ) INTO v_has_pending_client;
  ELSE
    v_has_pending_client := FALSE;
  END IF;

  v_skip_default_biz :=
    COALESCE((new.raw_app_meta_data->>'skip_default_business')::BOOLEAN, FALSE)
    OR (new.raw_user_meta_data ? 'invite_token')
    OR v_has_pending_client;

  IF v_skip_default_biz THEN
    INSERT INTO public.profiles (id, name, email, active_business_id)
    VALUES (
      new.id,
      COALESCE(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name', 'Workspace User'),
      new.email,
      NULL
    )
    ON CONFLICT (id) DO NOTHING;
    RETURN new;
  END IF;

  v_biz_name := COALESCE(
    NULLIF(BTRIM(new.raw_user_meta_data->>'business_name'), ''),
    NULLIF(BTRIM(new.raw_user_meta_data->>'full_name'), ''),
    SPLIT_PART(COALESCE(new.email, 'My Business'), '@', 1) || '''s Business'
  );

  INSERT INTO public.businesses (owner_id, name, email)
  VALUES (new.id, v_biz_name, new.email)
  RETURNING id INTO v_biz_id;

  INSERT INTO public.business_members (business_id, user_id, role, is_active)
  VALUES (v_biz_id, new.id, 'owner', TRUE);

  INSERT INTO public.profiles (id, name, email, active_business_id)
  VALUES (
    new.id,
    COALESCE(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name', 'Business Owner'),
    new.email,
    v_biz_id
  )
  ON CONFLICT (id) DO UPDATE SET active_business_id = v_biz_id;

  RETURN new;
END;
$$;

-- 3. Repair existing profiles whose active_business_id is null or no longer valid
DO $$
DECLARE
  p RECORD;
  v_valid_biz UUID;
BEGIN
  FOR p IN
    SELECT au.id, au.email, au.raw_user_meta_data
    FROM auth.users au
  LOOP
    SELECT bm.business_id INTO v_valid_biz
    FROM public.business_members bm
    WHERE bm.user_id = p.id
      AND bm.is_active = TRUE
      AND bm.revoked_at IS NULL
    ORDER BY bm.created_at ASC
    LIMIT 1;

    IF v_valid_biz IS NOT NULL THEN
      INSERT INTO public.profiles (id, name, email, active_business_id)
      VALUES (
        p.id,
        COALESCE(p.raw_user_meta_data->>'full_name', p.raw_user_meta_data->>'name', SPLIT_PART(COALESCE(p.email, 'Owner'), '@', 1)),
        p.email,
        v_valid_biz
      )
      ON CONFLICT (id) DO UPDATE SET
        active_business_id = CASE
          WHEN public.profiles.active_business_id IS NULL OR NOT EXISTS (
            SELECT 1 FROM public.business_members bm2
            WHERE bm2.business_id = public.profiles.active_business_id
              AND bm2.user_id = p.id
              AND bm2.is_active = TRUE
              AND bm2.revoked_at IS NULL
          )
          THEN v_valid_biz
          ELSE public.profiles.active_business_id
        END,
        email = COALESCE(public.profiles.email, p.email),
        updated_at = timezone('utc'::text, now());
    END IF;
  END LOOP;
END $$;

-- 4. Notify PostgREST to reload schema and privilege cache immediately
NOTIFY pgrst, 'reload schema';

-- <<< END supabase\migrations\2026121602_grant_table_privileges_and_verify.sql

-- >>> BEGIN supabase\migrations\2026121603_mobile_push_tokens_and_sync.sql
-- ============================================================================
-- BAZAAR-GURU MIGRATION: MOBILE PUSH TOKENS, BARCODE/SKU COLUMNS & SETTINGS SYNC
-- Migration: 2026121603_mobile_push_tokens_and_sync.sql
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.device_push_tokens (
  id TEXT PRIMARY KEY DEFAULT ('dpt_' || gen_random_uuid()::text),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  business_id UUID REFERENCES public.businesses(id) ON DELETE CASCADE,
  expo_push_token TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('android', 'ios', 'web')),
  device_name TEXT,
  app_version TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_user_expo_push_token UNIQUE (user_id, expo_push_token)
);

CREATE INDEX IF NOT EXISTS idx_device_push_tokens_biz_active
  ON public.device_push_tokens (business_id, is_active)
  WHERE is_active = TRUE;

ALTER TABLE public.device_push_tokens ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS dpt_select_own ON public.device_push_tokens;
CREATE POLICY dpt_select_own ON public.device_push_tokens
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS dpt_insert_own ON public.device_push_tokens;
CREATE POLICY dpt_insert_own ON public.device_push_tokens
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND (business_id IS NULL OR public.is_business_member(business_id))
  );

DROP POLICY IF EXISTS dpt_update_own ON public.device_push_tokens;
CREATE POLICY dpt_update_own ON public.device_push_tokens
  FOR UPDATE TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (
    user_id = auth.uid()
    AND (business_id IS NULL OR public.is_business_member(business_id))
  );

DROP POLICY IF EXISTS dpt_delete_own ON public.device_push_tokens;
CREATE POLICY dpt_delete_own ON public.device_push_tokens
  FOR DELETE TO authenticated
  USING (user_id = auth.uid());

ALTER TABLE public.items
  ADD COLUMN IF NOT EXISTS sku TEXT,
  ADD COLUMN IF NOT EXISTS barcode TEXT,
  ADD COLUMN IF NOT EXISTS category TEXT,
  ADD COLUMN IF NOT EXISTS reorder_level NUMERIC(14, 3) DEFAULT 5,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;

CREATE INDEX IF NOT EXISTS idx_items_biz_barcode
  ON public.items (business_id, barcode)
  WHERE barcode IS NOT NULL;

ALTER TABLE public.businesses
  ADD COLUMN IF NOT EXISTS settings_payload JSONB;

GRANT ALL ON TABLE public.device_push_tokens TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.device_push_tokens TO authenticated;

NOTIFY pgrst, 'reload schema';

-- <<< END supabase\migrations\2026121603_mobile_push_tokens_and_sync.sql

-- >>> BEGIN supabase\migrations\2026121701_mobile_full_parity_support.sql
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

-- <<< END supabase\migrations\2026121701_mobile_full_parity_support.sql
