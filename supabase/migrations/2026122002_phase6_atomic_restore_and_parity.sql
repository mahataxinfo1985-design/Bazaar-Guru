-- ============================================================================
-- BAZAAR-GURU MIGRATION: PHASE 6 ATOMIC BACKUP RESTORE V2 & PARITY COLUMNS
-- Migration: 2026122002_phase6_atomic_restore_and_parity.sql
-- Safe additive-only migration; preserves all historical records.
-- ============================================================================

-- 1. Ensure Expenses GST & taxability columns match mobile & desktop parity
ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS taxable_amount NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS place_of_supply TEXT,
  ADD COLUMN IF NOT EXISTS vendor_state TEXT;

-- 2. Sub-collections + extended GST field restorer executed inside the SAME transaction
CREATE OR REPLACE FUNCTION public._restore_business_backup_subcollections(
  p_business_id UUID,
  p_mode TEXT,
  p_payload JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rec JSONB;
  v_inserted INT;
  v_total INT;
  v_applied JSONB := '{}'::jsonb;
  v_skipped JSONB := '{}'::jsonb;
  v_fallback_wh TEXT;
BEGIN
  SELECT id INTO v_fallback_wh
  FROM public.warehouses
  WHERE business_id = p_business_id
  ORDER BY is_default DESC, created_at ASC
  LIMIT 1;

  -- Product Batches
  v_total := COALESCE(jsonb_array_length(p_payload->'productBatches'), 0);
  v_inserted := 0;
  IF v_total > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'productBatches') LOOP
      IF COALESCE(NULLIF(v_rec->>'id', ''), '') = '' OR COALESCE(NULLIF(v_rec->>'productId', ''), '') = '' THEN
        CONTINUE;
      END IF;
      IF p_mode = 'skip_duplicates' THEN
        INSERT INTO public.product_batches (
          id, business_id, product_id, batch_number, manufacturing_date, expiry_date, quantity, mrp, unit_cost
        ) VALUES (
          v_rec->>'id', p_business_id, v_rec->>'productId',
          COALESCE(NULLIF(v_rec->>'batchNumber', ''), 'BATCH-1'),
          NULLIF(v_rec->>'manufacturingDate', '')::date,
          COALESCE(NULLIF(v_rec->>'expiryDate', '')::date, CURRENT_DATE + 365),
          COALESCE((v_rec->>'remainingQuantity')::numeric, (v_rec->>'quantityReceived')::numeric, 0),
          (v_rec->>'mrp')::numeric,
          COALESCE((v_rec->>'unitCost')::numeric, 0)
        )
        ON CONFLICT (id) DO NOTHING;
      ELSE
        INSERT INTO public.product_batches (
          id, business_id, product_id, batch_number, manufacturing_date, expiry_date, quantity, mrp, unit_cost
        ) VALUES (
          v_rec->>'id', p_business_id, v_rec->>'productId',
          COALESCE(NULLIF(v_rec->>'batchNumber', ''), 'BATCH-1'),
          NULLIF(v_rec->>'manufacturingDate', '')::date,
          COALESCE(NULLIF(v_rec->>'expiryDate', '')::date, CURRENT_DATE + 365),
          COALESCE((v_rec->>'remainingQuantity')::numeric, (v_rec->>'quantityReceived')::numeric, 0),
          (v_rec->>'mrp')::numeric,
          COALESCE((v_rec->>'unitCost')::numeric, 0)
        )
        ON CONFLICT (id) DO UPDATE SET
          quantity = EXCLUDED.quantity,
          unit_cost = EXCLUDED.unit_cost,
          expiry_date = EXCLUDED.expiry_date;
      END IF;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{productBatches}', to_jsonb(v_inserted));
  v_skipped := jsonb_set(v_skipped, '{productBatches}', to_jsonb(GREATEST(0, v_total - v_inserted)));

  -- Stock Movements (only when valid warehouse exists)
  v_total := COALESCE(jsonb_array_length(p_payload->'stockMovements'), 0);
  v_inserted := 0;
  IF v_total > 0 AND v_fallback_wh IS NOT NULL THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'stockMovements') LOOP
      IF COALESCE(NULLIF(v_rec->>'id', ''), '') = '' OR COALESCE(NULLIF(v_rec->>'productId', ''), '') = '' THEN
        CONTINUE;
      END IF;
      IF p_mode = 'skip_duplicates' THEN
        INSERT INTO public.stock_movements (
          id, business_id, product_id, product_name, sku, warehouse_id, warehouse_name,
          movement_type, quantity_in, quantity_out, quantity_change, running_balance,
          unit_cost, total_cost, reference_type, reference_id, reference_number, batch_number, notes
        ) VALUES (
          v_rec->>'id', p_business_id, v_rec->>'productId',
          COALESCE(NULLIF(v_rec->>'productName', ''), 'Item'),
          NULLIF(v_rec->>'sku', ''),
          COALESCE(NULLIF(v_rec->>'warehouseId', ''), v_fallback_wh),
          NULLIF(v_rec->>'warehouseName', ''),
          COALESCE(NULLIF(v_rec->>'movementType', ''), 'stock_adjustment'),
          COALESCE((v_rec->>'quantityIn')::numeric, 0),
          COALESCE((v_rec->>'quantityOut')::numeric, 0),
          COALESCE((v_rec->>'quantityChange')::numeric, 0),
          (v_rec->>'runningBalance')::numeric,
          COALESCE((v_rec->>'unitCost')::numeric, 0),
          COALESCE((v_rec->>'totalCost')::numeric, 0),
          COALESCE(NULLIF(v_rec->>'referenceType', ''), 'manual'),
          COALESCE(NULLIF(v_rec->>'referenceId', ''), v_rec->>'id'),
          NULLIF(v_rec->>'referenceNumber', ''),
          NULLIF(v_rec->>'batchNumber', ''),
          NULLIF(v_rec->>'notes', '')
        )
        ON CONFLICT (id) DO NOTHING;
      ELSE
        INSERT INTO public.stock_movements (
          id, business_id, product_id, product_name, sku, warehouse_id, warehouse_name,
          movement_type, quantity_in, quantity_out, quantity_change, running_balance,
          unit_cost, total_cost, reference_type, reference_id, reference_number, batch_number, notes
        ) VALUES (
          v_rec->>'id', p_business_id, v_rec->>'productId',
          COALESCE(NULLIF(v_rec->>'productName', ''), 'Item'),
          NULLIF(v_rec->>'sku', ''),
          COALESCE(NULLIF(v_rec->>'warehouseId', ''), v_fallback_wh),
          NULLIF(v_rec->>'warehouseName', ''),
          COALESCE(NULLIF(v_rec->>'movementType', ''), 'stock_adjustment'),
          COALESCE((v_rec->>'quantityIn')::numeric, 0),
          COALESCE((v_rec->>'quantityOut')::numeric, 0),
          COALESCE((v_rec->>'quantityChange')::numeric, 0),
          (v_rec->>'runningBalance')::numeric,
          COALESCE((v_rec->>'unitCost')::numeric, 0),
          COALESCE((v_rec->>'totalCost')::numeric, 0),
          COALESCE(NULLIF(v_rec->>'referenceType', ''), 'manual'),
          COALESCE(NULLIF(v_rec->>'referenceId', ''), v_rec->>'id'),
          NULLIF(v_rec->>'referenceNumber', ''),
          NULLIF(v_rec->>'batchNumber', ''),
          NULLIF(v_rec->>'notes', '')
        )
        ON CONFLICT (id) DO UPDATE SET
          quantity_change = EXCLUDED.quantity_change,
          unit_cost = EXCLUDED.unit_cost,
          total_cost = EXCLUDED.total_cost;
      END IF;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{stockMovements}', to_jsonb(v_inserted));
  v_skipped := jsonb_set(v_skipped, '{stockMovements}', to_jsonb(GREATEST(0, v_total - v_inserted)));

  -- Stock Transfers
  v_total := COALESCE(jsonb_array_length(p_payload->'stockTransfers'), 0);
  v_inserted := 0;
  IF v_total > 0 AND v_fallback_wh IS NOT NULL THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'stockTransfers') LOOP
      IF COALESCE(NULLIF(v_rec->>'id', ''), '') = '' THEN CONTINUE; END IF;
      IF p_mode = 'skip_duplicates' THEN
        INSERT INTO public.stock_transfers (
          id, business_id, transfer_number, date, source_warehouse_id, destination_warehouse_id, status, items, notes
        ) VALUES (
          v_rec->>'id', p_business_id,
          COALESCE(NULLIF(v_rec->>'transferNumber', ''), 'TRF-1'),
          COALESCE(NULLIF(v_rec->>'date', '')::date, CURRENT_DATE),
          COALESCE(NULLIF(v_rec->>'sourceWarehouseId', ''), v_fallback_wh),
          COALESCE(NULLIF(v_rec->>'destinationWarehouseId', ''), v_fallback_wh),
          COALESCE(NULLIF(v_rec->>'status', ''), 'completed'),
          COALESCE(v_rec->'lines', v_rec->'items', '[]'::jsonb),
          NULLIF(v_rec->>'notes', '')
        )
        ON CONFLICT (id) DO NOTHING;
      ELSE
        INSERT INTO public.stock_transfers (
          id, business_id, transfer_number, date, source_warehouse_id, destination_warehouse_id, status, items, notes
        ) VALUES (
          v_rec->>'id', p_business_id,
          COALESCE(NULLIF(v_rec->>'transferNumber', ''), 'TRF-1'),
          COALESCE(NULLIF(v_rec->>'date', '')::date, CURRENT_DATE),
          COALESCE(NULLIF(v_rec->>'sourceWarehouseId', ''), v_fallback_wh),
          COALESCE(NULLIF(v_rec->>'destinationWarehouseId', ''), v_fallback_wh),
          COALESCE(NULLIF(v_rec->>'status', ''), 'completed'),
          COALESCE(v_rec->'lines', v_rec->'items', '[]'::jsonb),
          NULLIF(v_rec->>'notes', '')
        )
        ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, items = EXCLUDED.items;
      END IF;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{stockTransfers}', to_jsonb(v_inserted));
  v_skipped := jsonb_set(v_skipped, '{stockTransfers}', to_jsonb(GREATEST(0, v_total - v_inserted)));

  -- Stock Adjustments
  v_total := COALESCE(jsonb_array_length(p_payload->'stockAdjustments'), 0);
  v_inserted := 0;
  IF v_total > 0 AND v_fallback_wh IS NOT NULL THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'stockAdjustments') LOOP
      IF COALESCE(NULLIF(v_rec->>'id', ''), '') = '' THEN CONTINUE; END IF;
      IF p_mode = 'skip_duplicates' THEN
        INSERT INTO public.stock_adjustments (
          id, business_id, adjustment_number, date, warehouse_id, reason, total_loss_value, items, notes
        ) VALUES (
          v_rec->>'id', p_business_id,
          COALESCE(NULLIF(v_rec->>'adjustmentNumber', ''), 'ADJ-1'),
          COALESCE(NULLIF(v_rec->>'date', '')::date, CURRENT_DATE),
          COALESCE(NULLIF(v_rec->>'warehouseId', ''), v_fallback_wh),
          COALESCE(NULLIF(v_rec->>'reason', ''), 'physical_count'),
          COALESCE((v_rec->>'totalLossValue')::numeric, 0),
          COALESCE(v_rec->'lines', v_rec->'items', '[]'::jsonb),
          NULLIF(v_rec->>'notes', '')
        )
        ON CONFLICT (id) DO NOTHING;
      ELSE
        INSERT INTO public.stock_adjustments (
          id, business_id, adjustment_number, date, warehouse_id, reason, total_loss_value, items, notes
        ) VALUES (
          v_rec->>'id', p_business_id,
          COALESCE(NULLIF(v_rec->>'adjustmentNumber', ''), 'ADJ-1'),
          COALESCE(NULLIF(v_rec->>'date', '')::date, CURRENT_DATE),
          COALESCE(NULLIF(v_rec->>'warehouseId', ''), v_fallback_wh),
          COALESCE(NULLIF(v_rec->>'reason', ''), 'physical_count'),
          COALESCE((v_rec->>'totalLossValue')::numeric, 0),
          COALESCE(v_rec->'lines', v_rec->'items', '[]'::jsonb),
          NULLIF(v_rec->>'notes', '')
        )
        ON CONFLICT (id) DO UPDATE SET items = EXCLUDED.items, notes = EXCLUDED.notes;
      END IF;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{stockAdjustments}', to_jsonb(v_inserted));
  v_skipped := jsonb_set(v_skipped, '{stockAdjustments}', to_jsonb(GREATEST(0, v_total - v_inserted)));

  -- Bank Statements & Lines & Reconciliations
  v_total := COALESCE(jsonb_array_length(p_payload->'bankStatements'), 0);
  v_inserted := 0;
  IF v_total > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'bankStatements') LOOP
      IF COALESCE(NULLIF(v_rec->>'id', ''), '') = '' THEN CONTINUE; END IF;
      INSERT INTO public.bank_statements (
        id, business_id, bank_account_id, filename, opening_balance, closing_balance, total_lines, reconciled_lines
      ) VALUES (
        v_rec->>'id', p_business_id, COALESCE(NULLIF(v_rec->>'bankAccountId', ''), ''),
        COALESCE(NULLIF(v_rec->>'filename', ''), 'statement.csv'),
        (v_rec->>'openingBalance')::numeric, (v_rec->>'closingBalance')::numeric,
        COALESCE((v_rec->>'totalLines')::int, 0), COALESCE((v_rec->>'reconciledLines')::int, 0)
      )
      ON CONFLICT (id) DO NOTHING;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{bankStatements}', to_jsonb(v_inserted));
  v_skipped := jsonb_set(v_skipped, '{bankStatements}', to_jsonb(GREATEST(0, v_total - v_inserted)));

  v_total := COALESCE(jsonb_array_length(p_payload->'bankReconciliations'), 0);
  v_inserted := 0;
  IF v_total > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'bankReconciliations') LOOP
      IF COALESCE(NULLIF(v_rec->>'id', ''), '') = '' THEN CONTINUE; END IF;
      INSERT INTO public.bank_reconciliations (
        id, business_id, bank_account_id, reconciliation_date, book_balance, bank_statement_balance, difference, status, notes
      ) VALUES (
        v_rec->>'id', p_business_id, COALESCE(NULLIF(v_rec->>'bankAccountId', ''), ''),
        COALESCE(NULLIF(v_rec->>'reconciliationDate', '')::date, CURRENT_DATE),
        COALESCE((v_rec->>'bookClosingBalance')::numeric, 0),
        COALESCE((v_rec->>'statementClosingBalance')::numeric, 0),
        COALESCE((v_rec->>'difference')::numeric, 0),
        CASE WHEN COALESCE((v_rec->>'isBalanced')::boolean, false) THEN 'balanced' ELSE 'discrepancy' END,
        NULLIF(v_rec->>'notes', '')
      )
      ON CONFLICT (id) DO NOTHING;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{bankReconciliations}', to_jsonb(v_inserted));
  v_skipped := jsonb_set(v_skipped, '{bankReconciliations}', to_jsonb(GREATEST(0, v_total - v_inserted)));

  -- Preserve GST fields on expenses uploaded in payload
  IF COALESCE(jsonb_array_length(p_payload->'expenses'), 0) > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'expenses') LOOP
      IF COALESCE(NULLIF(v_rec->>'id', ''), '') = '' THEN CONTINUE; END IF;
      UPDATE public.expenses
      SET
        taxable_amount = COALESCE((v_rec->>'taxableAmount')::numeric, amount),
        gst_rate = COALESCE((v_rec->>'gstRate')::numeric, 0),
        cgst = COALESCE((v_rec->>'cgst')::numeric, 0),
        sgst = COALESCE((v_rec->>'sgst')::numeric, 0),
        utgst = COALESCE((v_rec->>'utgst')::numeric, 0),
        igst = COALESCE((v_rec->>'igst')::numeric, 0),
        cess = COALESCE((v_rec->>'cess')::numeric, 0),
        hsn_sac_code = NULLIF(v_rec->>'hsnSacCode', ''),
        place_of_supply_code = NULLIF(v_rec->>'placeOfSupplyCode', ''),
        itc_eligibility = COALESCE(NULLIF(v_rec->>'itcEligibility', ''), 'eligible'),
        reverse_charge_applicable = COALESCE((v_rec->>'reverseChargeApplicable')::boolean, false)
      WHERE id = v_rec->>'id' AND business_id = p_business_id;
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'appliedCounts', v_applied,
    'skippedCounts', v_skipped
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.restore_business_backup_atomic_v2(
  p_business_id UUID,
  p_mode TEXT,
  p_payload JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_core JSONB;
  v_ext JSONB;
BEGIN
  v_core := public.restore_business_backup_atomic(p_business_id, p_mode, p_payload);
  v_ext := public._restore_business_backup_subcollections(p_business_id, p_mode, p_payload);
  RETURN jsonb_build_object(
    'appliedCounts', COALESCE(v_core->'appliedCounts', '{}'::jsonb) || COALESCE(v_ext->'appliedCounts', '{}'::jsonb),
    'skippedCounts', COALESCE(v_core->'skippedCounts', '{}'::jsonb) || COALESCE(v_ext->'skippedCounts', '{}'::jsonb)
  );
END;
$$;

REVOKE ALL ON FUNCTION public._restore_business_backup_subcollections(UUID, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._restore_business_backup_subcollections(UUID, TEXT, JSONB) TO service_role;
REVOKE ALL ON FUNCTION public.restore_business_backup_atomic_v2(UUID, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.restore_business_backup_atomic_v2(UUID, TEXT, JSONB) TO service_role;
