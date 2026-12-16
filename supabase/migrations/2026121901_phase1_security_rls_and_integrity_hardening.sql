-- ============================================================================
-- BAZAAR-GURU MIGRATION: PHASE 1 SECURITY, RLS & TRANSACTION INTEGRITY HARDENING
-- Migration: 2026121901_phase1_security_rls_and_integrity_hardening.sql
-- Purpose:
--   1. Tighten bank_statement_lines write policy so viewer/cashier/sales_staff
--      cannot mutate bank statement rows (owner/admin/accountant only).
--   2. Remove legacy auth.uid() fallback & open FOR ALL policies on vyb_id_mappings
--      and backup_history; enforce strict business membership + admin/owner write.
--   3. Prevent viewer role from inserting into idempotency_keys.
--   4. Synchronize SQL has_business_permission with canonical TypeScript RBAC
--      (sales_manager cancel on sales, purchase_manager cancel on purchases).
--   5. Fix create_invoice_atomic to authorize purchases vs sales dynamically,
--      map PB/BOS/EXP_INV document codes, and adjust purchase vs sales stock cleanly.
--   6. Add backward-compatible NOT VALID non-negative CHECK constraints on gst_challans.
-- ============================================================================

-- 1. Tighten bank_statement_lines write access
DROP POLICY IF EXISTS bsl_member_write ON public.bank_statement_lines;
CREATE POLICY bsl_member_write ON public.bank_statement_lines
  FOR ALL TO authenticated
  USING (
    business_id IS NOT NULL
    AND public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant'])
  )
  WITH CHECK (
    business_id IS NOT NULL
    AND public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant'])
  );

-- 2. Replace permissive policies on vyb_id_mappings and backup_history
DROP POLICY IF EXISTS "vyb_mappings_tenant_isolation" ON public.vyb_id_mappings;
DROP POLICY IF EXISTS "vyb_mappings_select" ON public.vyb_id_mappings;
DROP POLICY IF EXISTS "vyb_mappings_write" ON public.vyb_id_mappings;
CREATE POLICY "vyb_mappings_select" ON public.vyb_id_mappings
  FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
CREATE POLICY "vyb_mappings_write" ON public.vyb_id_mappings
  FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin']));

DROP POLICY IF EXISTS "backup_history_tenant_isolation" ON public.backup_history;
DROP POLICY IF EXISTS "backup_history_select" ON public.backup_history;
DROP POLICY IF EXISTS "backup_history_write" ON public.backup_history;
CREATE POLICY "backup_history_select" ON public.backup_history
  FOR SELECT TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']));
CREATE POLICY "backup_history_write" ON public.backup_history
  FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin']));

-- 3. Restrict idempotency_keys inserts away from viewer role
DROP POLICY IF EXISTS idem_insert_own ON public.idempotency_keys;
CREATE POLICY idem_insert_own ON public.idempotency_keys
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND public.has_business_role(
      business_id,
      ARRAY['owner', 'admin', 'accountant', 'sales_manager', 'sales_staff', 'purchase_manager', 'inventory_manager', 'cashier']
    )
  );

-- 4. Synchronize has_business_permission with TypeScript ROLE_PERMISSIONS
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
      (p_resource = 'sales' AND p_action IN ('view', 'create', 'edit', 'delete_draft', 'approve', 'post', 'cancel', 'export'))
      OR (p_resource IN ('parties', 'customers') AND p_action IN ('view', 'create', 'edit', 'export'))
      OR (p_resource = 'inventory' AND p_action = 'view')
      OR (p_resource IN ('reports', 'documents') AND p_action IN ('view', 'export', 'create'))
      OR (p_resource = 'audit' AND p_action = 'create')
    WHEN 'sales_staff' THEN
      (p_resource IN ('sales', 'parties', 'customers') AND p_action IN ('view', 'create'))
      OR (p_resource = 'inventory' AND p_action = 'view')
      OR (p_resource = 'audit' AND p_action = 'create')
    WHEN 'purchase_manager' THEN
      (p_resource = 'purchases' AND p_action IN ('view', 'create', 'edit', 'delete_draft', 'approve', 'post', 'cancel', 'export'))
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

-- 5. Fix create_invoice_atomic purchase/sales scope authorization, sequence mapping, & stock direction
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
  v_scope TEXT;
  v_doc_code TEXT;
  v_item JSONB;
  v_item_id TEXT;
  v_qty NUMERIC;
  v_cur_stock NUMERIC;
  v_inv_status TEXT := COALESCE(p_invoice_json->>'status', 'Active');
  v_is_sales_out BOOLEAN;
  v_is_purchase_in BOOLEAN;
BEGIN
  v_scope := CASE
    WHEN v_type IN ('Purchase Invoice', 'Purchase', 'Purchase Order', 'Purchase Return', 'Debit Note', 'Purchase Credit Note') THEN 'purchases'
    ELSE 'sales'
  END;

  IF v_uid IS NULL OR NOT public.has_business_permission(p_business_id, 'create', v_scope) THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: User lacks % creation authority.', v_scope;
  END IF;

  v_doc_code := CASE
    WHEN v_type IN ('Purchase Invoice', 'Purchase') THEN 'PB'
    WHEN v_type = 'Credit Note' THEN 'CN'
    WHEN v_type IN ('Debit Note', 'Sales Debit Note', 'Purchase Credit Note') THEN 'DN'
    WHEN v_type = 'Delivery Challan' THEN 'DC'
    WHEN v_type IN ('Proforma Invoice', 'Quotation') THEN 'QUO'
    WHEN v_type = 'Bill of Supply' THEN 'BOS'
    WHEN v_type IN ('Export Invoice', 'SEZ Invoice') THEN 'EXP_INV'
    ELSE 'INV'
  END;

  IF v_inv_num IS NULL THEN
    SELECT formatted_number INTO v_inv_num
    FROM public.next_document_number(p_business_id, v_doc_code, v_doc_date);
  END IF;

  v_is_sales_out := v_type IN ('Tax Invoice', 'Non-GST Invoice', 'Bill of Supply', 'Export Invoice', 'SEZ Invoice', 'Delivery Challan');
  v_is_purchase_in := v_type IN ('Purchase Invoice', 'Purchase');

  IF v_inv_status = 'Active' AND (v_is_sales_out OR v_is_purchase_in) THEN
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
          SET stock_qty = CASE
            WHEN v_is_purchase_in THEN COALESCE(stock_qty, 0) + v_qty
            ELSE GREATEST(0, COALESCE(stock_qty, 0) - v_qty)
          END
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
    COALESCE(p_invoice_json->>'partyType', CASE WHEN v_scope = 'purchases' THEN 'supplier' ELSE 'customer' END),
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
    COALESCE(p_invoice_json->>'paymentMode', 'Credit'),
    COALESCE(p_invoice_json->>'paymentStatus', 'Unpaid'),
    v_inv_status,
    v_uid
  )
  ON CONFLICT (id) DO UPDATE SET
    items = EXCLUDED.items,
    grand_total = EXCLUDED.grand_total,
    balance_due = EXCLUDED.balance_due,
    status = EXCLUDED.status,
    updated_at = timezone('utc'::text, now()),
    updated_by = v_uid,
    version = COALESCE(public.invoices.version, 1) + 1;

  INSERT INTO public.audit_events (business_id, user_id, action, entity_type, entity_id, entity_number, after_snapshot)
  VALUES (p_business_id, v_uid, 'create_invoice_atomic', 'invoice', v_inv_id, v_inv_num, p_invoice_json);

  RETURN jsonb_build_object(
    'id', v_inv_id,
    'invoiceNumber', v_inv_num,
    'type', v_type,
    'scope', v_scope,
    'status', v_inv_status
  );
END;
$$;

-- 6. Backward-compatible non-negative constraints on gst_challans
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'gst_challans') THEN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_gst_challans_non_negative') THEN
      ALTER TABLE public.gst_challans
        ADD CONSTRAINT chk_gst_challans_non_negative
        CHECK (
          cgst >= 0 AND sgst >= 0 AND utgst >= 0 AND igst >= 0
          AND cess >= 0 AND interest >= 0 AND penalty >= 0 AND late_fee >= 0
          AND total_paid >= 0
        ) NOT VALID;
    END IF;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
