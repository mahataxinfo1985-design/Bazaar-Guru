-- ============================================================================
-- BAZAAR-GURU MIGRATION: PHASE 7 COMPLETE ATOMIC RESTORE RPC
-- Migration: 2026122106_phase7_complete_atomic_restore.sql
-- Purpose:
--   1. Fix base schema column drift in `2026121703_atomic_backup_restore_rpc.sql`
--      (`warehouses` without non-existent `contact_number`; `product_batches`
--      aligned to `quantity` / base schema columns).
--   2. Restore customer hierarchy tables (`customer_groups`,
--      `customer_group_members`, `customer_branches`, `party_gst_registrations`,
--      `party_contacts`), `payment_allocations`, `bank_statement_lines`, and
--      `inventory_valuation_layers` inside the SAME single-transaction RPC.
--   3. Preserve Phase 3/4/5 fields (`invoice_mode`, `warehouse_id`,
--      `warehouse_name`, `original_invoice_id`, `entry_mode`, `entered_line_total`,
--      `dual_role`, `parent_party_id`, `credit_limit`, `credit_policy`).
--   4. Clean `replace_all` wipe in strict child -> parent FK order.
-- Data Safety:
--   - Additive `CREATE OR REPLACE FUNCTION`; never alters historical production
--     data unless restore RPC is explicitly invoked with confirmed intent.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.restore_business_backup_atomic(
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
  v_profile JSONB;
  v_rec JSONB;
  v_line JSONB;
  v_inv_id TEXT;
  v_je_id TEXT;
  v_inserted INT;
  v_total INT;
  v_applied JSONB := '{}'::jsonb;
  v_skipped JSONB := '{}'::jsonb;
BEGIN
  IF p_mode IS NULL OR p_mode NOT IN ('skip_duplicates', 'overwrite_existing', 'replace_all') THEN
    RAISE EXCEPTION 'Invalid restore mode: %', p_mode USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.businesses WHERE id = p_business_id) THEN
    RAISE EXCEPTION 'Target business % not found', p_business_id USING ERRCODE = 'P0002';
  END IF;

  PERFORM 1 FROM public.businesses WHERE id = p_business_id FOR UPDATE;

  -- 1. Strict child -> parent clean wipe on replace_all
  IF p_mode = 'replace_all' THEN
    DELETE FROM public.bank_reconciliations WHERE business_id = p_business_id;
    DELETE FROM public.bank_statement_lines WHERE statement_id IN (
      SELECT id FROM public.bank_statements WHERE business_id = p_business_id
    );
    DELETE FROM public.bank_statements WHERE business_id = p_business_id;
    DELETE FROM public.cheque_records WHERE business_id = p_business_id;
    DELETE FROM public.fund_transfers WHERE business_id = p_business_id;
    DELETE FROM public.payment_allocations WHERE business_id = p_business_id;
    DELETE FROM public.payment_vouchers WHERE business_id = p_business_id;
    DELETE FROM public.journal_lines WHERE business_id = p_business_id;
    DELETE FROM public.journal_entries WHERE business_id = p_business_id;
    DELETE FROM public.invoice_items WHERE invoice_id IN (
      SELECT id FROM public.invoices WHERE business_id = p_business_id
    );
    DELETE FROM public.invoices WHERE business_id = p_business_id;
    DELETE FROM public.expenses WHERE business_id = p_business_id;
    DELETE FROM public.stock_transfers WHERE business_id = p_business_id;
    DELETE FROM public.stock_adjustments WHERE business_id = p_business_id;
    DELETE FROM public.inventory_valuation_layers WHERE business_id = p_business_id;
    DELETE FROM public.stock_movements WHERE business_id = p_business_id;
    DELETE FROM public.product_batches WHERE business_id = p_business_id;
    DELETE FROM public.items WHERE business_id = p_business_id;
    DELETE FROM public.party_contacts WHERE business_id = p_business_id;
    DELETE FROM public.party_gst_registrations WHERE business_id = p_business_id;
    DELETE FROM public.customer_branches WHERE business_id = p_business_id;
    DELETE FROM public.customer_group_members WHERE business_id = p_business_id;
    DELETE FROM public.customer_groups WHERE business_id = p_business_id;
    DELETE FROM public.parties WHERE business_id = p_business_id;
    DELETE FROM public.accounting_periods WHERE business_id = p_business_id;
    DELETE FROM public.accounts WHERE business_id = p_business_id;
    DELETE FROM public.bank_accounts WHERE business_id = p_business_id;
    DELETE FROM public.cash_accounts WHERE business_id = p_business_id;
    DELETE FROM public.warehouses WHERE business_id = p_business_id;
  END IF;

  -- 2. Business profile
  v_profile := p_payload->'profile';
  IF v_profile IS NOT NULL AND COALESCE(NULLIF(trim(v_profile->>'name'), ''), '') <> '' THEN
    UPDATE public.businesses
    SET
      name = COALESCE(NULLIF(v_profile->>'name', ''), name),
      trade_name = v_profile->>'name',
      gstin = NULLIF(v_profile->>'gstin', ''),
      address = NULLIF(v_profile->>'address', ''),
      state = NULLIF(v_profile->>'state', ''),
      phone = NULLIF(v_profile->>'phone', ''),
      email = NULLIF(v_profile->>'email', ''),
      bank_name = NULLIF(v_profile->>'bankName', ''),
      bank_account = NULLIF(v_profile->>'bankAccount', ''),
      bank_ifsc = NULLIF(v_profile->>'bankIFSC', ''),
      bank_branch = NULLIF(v_profile->>'bankBranch', ''),
      upi_id = NULLIF(v_profile->>'upiId', ''),
      terms_template = NULLIF(v_profile->>'termsTemplate', ''),
      updated_at = timezone('utc'::text, now())
    WHERE id = p_business_id;
  END IF;

  -- 3. Warehouses (aligned to actual base schema columns)
  v_total := COALESCE(jsonb_array_length(p_payload->'warehouses'), 0);
  v_inserted := 0;
  IF v_total > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'warehouses') LOOP
      IF p_mode = 'skip_duplicates' THEN
        INSERT INTO public.warehouses (id, business_id, name, code, address, is_default, is_active)
        VALUES (
          v_rec->>'id', p_business_id, v_rec->>'name', COALESCE(NULLIF(v_rec->>'code', ''), 'MAIN'),
          NULLIF(v_rec->>'address', ''),
          COALESCE((v_rec->>'isDefault')::boolean, false), COALESCE((v_rec->>'isActive')::boolean, true)
        )
        ON CONFLICT (id) DO NOTHING;
      ELSE
        INSERT INTO public.warehouses (id, business_id, name, code, address, is_default, is_active)
        VALUES (
          v_rec->>'id', p_business_id, v_rec->>'name', COALESCE(NULLIF(v_rec->>'code', ''), 'MAIN'),
          NULLIF(v_rec->>'address', ''),
          COALESCE((v_rec->>'isDefault')::boolean, false), COALESCE((v_rec->>'isActive')::boolean, true)
        )
        ON CONFLICT (id) DO UPDATE SET
          name = EXCLUDED.name,
          code = EXCLUDED.code,
          address = EXCLUDED.address,
          is_default = EXCLUDED.is_default,
          is_active = EXCLUDED.is_active,
          updated_at = timezone('utc'::text, now());
      END IF;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{warehouses}', to_jsonb(v_inserted));
  v_skipped := jsonb_set(v_skipped, '{warehouses}', to_jsonb(v_total - v_inserted));

  -- 4. Parties (ordered parents-first by caller, with hierarchy & dual_role fields)
  v_total := COALESCE(jsonb_array_length(p_payload->'parties'), 0);
  v_inserted := 0;
  IF v_total > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'parties') LOOP
      IF p_mode = 'skip_duplicates' THEN
        INSERT INTO public.parties (
          id, business_id, parent_party_id, name, legal_name, display_name, party_kind,
          dual_role, pan, registration_type, credit_limit, credit_period_days, credit_policy, status,
          phone, email, gstin, billing_address, shipping_address, state, type,
          opening_balance, opening_balance_type, outstanding_balance
        ) VALUES (
          v_rec->>'id', p_business_id, NULLIF(v_rec->>'parentPartyId', ''),
          v_rec->>'name',
          COALESCE(NULLIF(v_rec->>'legalName', ''), v_rec->>'name'),
          COALESCE(NULLIF(v_rec->>'displayName', ''), v_rec->>'name'),
          COALESCE(NULLIF(v_rec->>'partyKind', ''), CASE WHEN NULLIF(v_rec->>'parentPartyId', '') IS NOT NULL THEN 'child_entity' ELSE 'standalone' END),
          COALESCE((v_rec->>'dualRole')::boolean, false),
          NULLIF(v_rec->>'pan', ''),
          COALESCE(NULLIF(v_rec->>'registrationType', ''), CASE WHEN NULLIF(v_rec->>'gstin', '') IS NOT NULL THEN 'regular' ELSE 'unregistered' END),
          (v_rec->>'creditLimit')::numeric,
          COALESCE((v_rec->>'creditPeriodDays')::integer, 30),
          COALESCE(NULLIF(v_rec->>'creditPolicy', ''), 'child_independent'),
          COALESCE(NULLIF(v_rec->>'status', ''), 'active'),
          NULLIF(v_rec->>'phone', ''), NULLIF(v_rec->>'email', ''), NULLIF(v_rec->>'gstin', ''),
          NULLIF(v_rec->>'billingAddress', ''), NULLIF(v_rec->>'shippingAddress', ''),
          COALESCE(NULLIF(v_rec->>'state', ''), 'Maharashtra'),
          CASE WHEN v_rec->>'type' = 'supplier' THEN 'supplier' ELSE 'customer' END,
          COALESCE((v_rec->>'openingBalance')::numeric, 0),
          CASE WHEN v_rec->>'openingBalanceType' = 'credit' THEN 'credit' ELSE 'debit' END,
          COALESCE((v_rec->>'outstandingBalance')::numeric, COALESCE((v_rec->>'openingBalance')::numeric, 0))
        )
        ON CONFLICT (id) DO NOTHING;
      ELSE
        INSERT INTO public.parties (
          id, business_id, parent_party_id, name, legal_name, display_name, party_kind,
          dual_role, pan, registration_type, credit_limit, credit_period_days, credit_policy, status,
          phone, email, gstin, billing_address, shipping_address, state, type,
          opening_balance, opening_balance_type, outstanding_balance
        ) VALUES (
          v_rec->>'id', p_business_id, NULLIF(v_rec->>'parentPartyId', ''),
          v_rec->>'name',
          COALESCE(NULLIF(v_rec->>'legalName', ''), v_rec->>'name'),
          COALESCE(NULLIF(v_rec->>'displayName', ''), v_rec->>'name'),
          COALESCE(NULLIF(v_rec->>'partyKind', ''), CASE WHEN NULLIF(v_rec->>'parentPartyId', '') IS NOT NULL THEN 'child_entity' ELSE 'standalone' END),
          COALESCE((v_rec->>'dualRole')::boolean, false),
          NULLIF(v_rec->>'pan', ''),
          COALESCE(NULLIF(v_rec->>'registrationType', ''), CASE WHEN NULLIF(v_rec->>'gstin', '') IS NOT NULL THEN 'regular' ELSE 'unregistered' END),
          (v_rec->>'creditLimit')::numeric,
          COALESCE((v_rec->>'creditPeriodDays')::integer, 30),
          COALESCE(NULLIF(v_rec->>'creditPolicy', ''), 'child_independent'),
          COALESCE(NULLIF(v_rec->>'status', ''), 'active'),
          NULLIF(v_rec->>'phone', ''), NULLIF(v_rec->>'email', ''), NULLIF(v_rec->>'gstin', ''),
          NULLIF(v_rec->>'billingAddress', ''), NULLIF(v_rec->>'shippingAddress', ''),
          COALESCE(NULLIF(v_rec->>'state', ''), 'Maharashtra'),
          CASE WHEN v_rec->>'type' = 'supplier' THEN 'supplier' ELSE 'customer' END,
          COALESCE((v_rec->>'openingBalance')::numeric, 0),
          CASE WHEN v_rec->>'openingBalanceType' = 'credit' THEN 'credit' ELSE 'debit' END,
          COALESCE((v_rec->>'outstandingBalance')::numeric, COALESCE((v_rec->>'openingBalance')::numeric, 0))
        )
        ON CONFLICT (id) DO UPDATE SET
          parent_party_id = EXCLUDED.parent_party_id,
          name = EXCLUDED.name,
          legal_name = EXCLUDED.legal_name,
          display_name = EXCLUDED.display_name,
          dual_role = EXCLUDED.dual_role,
          pan = EXCLUDED.pan,
          registration_type = EXCLUDED.registration_type,
          credit_limit = EXCLUDED.credit_limit,
          credit_period_days = EXCLUDED.credit_period_days,
          credit_policy = EXCLUDED.credit_policy,
          status = EXCLUDED.status,
          phone = EXCLUDED.phone,
          email = EXCLUDED.email,
          gstin = EXCLUDED.gstin,
          billing_address = EXCLUDED.billing_address,
          shipping_address = EXCLUDED.shipping_address,
          state = EXCLUDED.state,
          type = EXCLUDED.type,
          opening_balance = EXCLUDED.opening_balance,
          opening_balance_type = EXCLUDED.opening_balance_type,
          outstanding_balance = EXCLUDED.outstanding_balance,
          updated_at = timezone('utc'::text, now());
      END IF;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{parties}', to_jsonb(v_inserted));
  v_skipped := jsonb_set(v_skipped, '{parties}', to_jsonb(v_total - v_inserted));

  -- 5. Items
  v_total := COALESCE(jsonb_array_length(p_payload->'items'), 0);
  v_inserted := 0;
  IF v_total > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'items') LOOP
      IF p_mode = 'skip_duplicates' THEN
        INSERT INTO public.items (
          id, business_id, name, hsn_code, unit, unit_price, purchase_price, cost_price, mrp, gst_rate, stock_qty
        ) VALUES (
          v_rec->>'id', p_business_id, v_rec->>'name',
          COALESCE(NULLIF(v_rec->>'hsnCode', ''), NULLIF(v_rec->>'sacCode', ''), ''),
          COALESCE(NULLIF(v_rec->>'unit', ''), 'PCS'),
          COALESCE((v_rec->>'unitPrice')::numeric, 0),
          COALESCE((v_rec->>'purchasePrice')::numeric, 0),
          COALESCE((v_rec->>'costPrice')::numeric, COALESCE((v_rec->>'purchasePrice')::numeric, 0)),
          COALESCE((v_rec->>'mrp')::numeric, 0),
          COALESCE((v_rec->>'gstRate')::numeric, 0),
          COALESCE((v_rec->>'stockQty')::numeric, 0)
        )
        ON CONFLICT (id) DO NOTHING;
      ELSE
        INSERT INTO public.items (
          id, business_id, name, hsn_code, unit, unit_price, purchase_price, cost_price, mrp, gst_rate, stock_qty
        ) VALUES (
          v_rec->>'id', p_business_id, v_rec->>'name',
          COALESCE(NULLIF(v_rec->>'hsnCode', ''), NULLIF(v_rec->>'sacCode', ''), ''),
          COALESCE(NULLIF(v_rec->>'unit', ''), 'PCS'),
          COALESCE((v_rec->>'unitPrice')::numeric, 0),
          COALESCE((v_rec->>'purchasePrice')::numeric, 0),
          COALESCE((v_rec->>'costPrice')::numeric, COALESCE((v_rec->>'purchasePrice')::numeric, 0)),
          COALESCE((v_rec->>'mrp')::numeric, 0),
          COALESCE((v_rec->>'gstRate')::numeric, 0),
          COALESCE((v_rec->>'stockQty')::numeric, 0)
        )
        ON CONFLICT (id) DO UPDATE SET
          name = EXCLUDED.name,
          hsn_code = EXCLUDED.hsn_code,
          unit = EXCLUDED.unit,
          unit_price = EXCLUDED.unit_price,
          purchase_price = EXCLUDED.purchase_price,
          cost_price = EXCLUDED.cost_price,
          mrp = EXCLUDED.mrp,
          gst_rate = EXCLUDED.gst_rate,
          stock_qty = EXCLUDED.stock_qty,
          updated_at = timezone('utc'::text, now());
      END IF;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{items}', to_jsonb(v_inserted));
  v_skipped := jsonb_set(v_skipped, '{items}', to_jsonb(v_total - v_inserted));

  -- 6. Bank & Cash Accounts
  v_total := COALESCE(jsonb_array_length(p_payload->'bankAccounts'), 0);
  v_inserted := 0;
  IF v_total > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'bankAccounts') LOOP
      IF p_mode = 'skip_duplicates' THEN
        INSERT INTO public.bank_accounts (
          id, business_id, account_name, bank_name, account_holder_name, account_number,
          ifsc_code, branch_name, account_type, opening_balance, current_balance, upi_id, is_default, is_active
        ) VALUES (
          v_rec->>'id', p_business_id,
          COALESCE(NULLIF(v_rec->>'accountName', ''), v_rec->>'bankName', 'Bank Account'),
          COALESCE(NULLIF(v_rec->>'bankName', ''), 'Bank'),
          NULLIF(v_rec->>'accountHolderName', ''),
          COALESCE(v_rec->>'accountNumber', ''),
          NULLIF(v_rec->>'ifscCode', ''), NULLIF(v_rec->>'branchName', ''),
          COALESCE(NULLIF(v_rec->>'accountType', ''), 'current'),
          COALESCE((v_rec->>'openingBalance')::numeric, 0),
          COALESCE((v_rec->>'currentBalance')::numeric, COALESCE((v_rec->>'openingBalance')::numeric, 0)),
          NULLIF(v_rec->>'upiId', ''),
          COALESCE((v_rec->>'isDefault')::boolean, false),
          COALESCE((v_rec->>'isActive')::boolean, true)
        )
        ON CONFLICT (id) DO NOTHING;
      ELSE
        INSERT INTO public.bank_accounts (
          id, business_id, account_name, bank_name, account_holder_name, account_number,
          ifsc_code, branch_name, account_type, opening_balance, current_balance, upi_id, is_default, is_active
        ) VALUES (
          v_rec->>'id', p_business_id,
          COALESCE(NULLIF(v_rec->>'accountName', ''), v_rec->>'bankName', 'Bank Account'),
          COALESCE(NULLIF(v_rec->>'bankName', ''), 'Bank'),
          NULLIF(v_rec->>'accountHolderName', ''),
          COALESCE(v_rec->>'accountNumber', ''),
          NULLIF(v_rec->>'ifscCode', ''), NULLIF(v_rec->>'branchName', ''),
          COALESCE(NULLIF(v_rec->>'accountType', ''), 'current'),
          COALESCE((v_rec->>'openingBalance')::numeric, 0),
          COALESCE((v_rec->>'currentBalance')::numeric, COALESCE((v_rec->>'openingBalance')::numeric, 0)),
          NULLIF(v_rec->>'upiId', ''),
          COALESCE((v_rec->>'isDefault')::boolean, false),
          COALESCE((v_rec->>'isActive')::boolean, true)
        )
        ON CONFLICT (id) DO UPDATE SET
          account_name = EXCLUDED.account_name,
          bank_name = EXCLUDED.bank_name,
          account_number = EXCLUDED.account_number,
          ifsc_code = EXCLUDED.ifsc_code,
          current_balance = EXCLUDED.current_balance,
          upi_id = EXCLUDED.upi_id,
          is_default = EXCLUDED.is_default,
          is_active = EXCLUDED.is_active,
          updated_at = timezone('utc'::text, now());
      END IF;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{bankAccounts}', to_jsonb(v_inserted));
  v_skipped := jsonb_set(v_skipped, '{bankAccounts}', to_jsonb(v_total - v_inserted));

  v_total := COALESCE(jsonb_array_length(p_payload->'cashAccounts'), 0);
  v_inserted := 0;
  IF v_total > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'cashAccounts') LOOP
      IF p_mode = 'skip_duplicates' THEN
        INSERT INTO public.cash_accounts (
          id, business_id, name, account_type, opening_balance, current_balance, is_default, is_active
        ) VALUES (
          v_rec->>'id', p_business_id,
          COALESCE(NULLIF(v_rec->>'name', ''), v_rec->>'accountName', 'Cash Drawer'),
          CASE WHEN v_rec->>'accountType' = 'petty_cash' THEN 'petty_cash' ELSE 'main_cash' END,
          COALESCE((v_rec->>'openingBalance')::numeric, 0),
          COALESCE((v_rec->>'currentBalance')::numeric, 0),
          COALESCE((v_rec->>'isDefault')::boolean, false),
          COALESCE((v_rec->>'isActive')::boolean, true)
        )
        ON CONFLICT (id) DO NOTHING;
      ELSE
        INSERT INTO public.cash_accounts (
          id, business_id, name, account_type, opening_balance, current_balance, is_default, is_active
        ) VALUES (
          v_rec->>'id', p_business_id,
          COALESCE(NULLIF(v_rec->>'name', ''), v_rec->>'accountName', 'Cash Drawer'),
          CASE WHEN v_rec->>'accountType' = 'petty_cash' THEN 'petty_cash' ELSE 'main_cash' END,
          COALESCE((v_rec->>'openingBalance')::numeric, 0),
          COALESCE((v_rec->>'currentBalance')::numeric, 0),
          COALESCE((v_rec->>'isDefault')::boolean, false),
          COALESCE((v_rec->>'isActive')::boolean, true)
        )
        ON CONFLICT (id) DO UPDATE SET
          name = EXCLUDED.name,
          current_balance = EXCLUDED.current_balance,
          updated_at = timezone('utc'::text, now());
      END IF;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{cashAccounts}', to_jsonb(v_inserted));
  v_skipped := jsonb_set(v_skipped, '{cashAccounts}', to_jsonb(v_total - v_inserted));

  -- 7. Accounting Periods & Accounts (before journals)
  v_total := COALESCE(jsonb_array_length(p_payload->'accountingPeriods'), 0);
  v_inserted := 0;
  IF v_total > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'accountingPeriods') LOOP
      IF p_mode = 'skip_duplicates' THEN
        INSERT INTO public.accounting_periods (id, business_id, name, start_date, end_date, status)
        VALUES (
          v_rec->>'id', p_business_id, v_rec->>'name', (v_rec->>'startDate')::date, (v_rec->>'endDate')::date,
          COALESCE(NULLIF(v_rec->>'status', ''), 'open')
        )
        ON CONFLICT (id) DO NOTHING;
      ELSE
        INSERT INTO public.accounting_periods (id, business_id, name, start_date, end_date, status)
        VALUES (
          v_rec->>'id', p_business_id, v_rec->>'name', (v_rec->>'startDate')::date, (v_rec->>'endDate')::date,
          COALESCE(NULLIF(v_rec->>'status', ''), 'open')
        )
        ON CONFLICT (id) DO UPDATE SET
          status = EXCLUDED.status,
          start_date = EXCLUDED.start_date,
          end_date = EXCLUDED.end_date;
      END IF;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{accountingPeriods}', to_jsonb(v_inserted));
  v_skipped := jsonb_set(v_skipped, '{accountingPeriods}', to_jsonb(v_total - v_inserted));

  v_total := COALESCE(jsonb_array_length(p_payload->'accounts'), 0);
  v_inserted := 0;
  IF v_total > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'accounts') LOOP
      IF p_mode = 'skip_duplicates' THEN
        INSERT INTO public.accounts (
          id, business_id, code, name, type, subtype, parent_id, opening_balance, opening_balance_type, current_balance, is_system, is_active
        ) VALUES (
          v_rec->>'id', p_business_id, v_rec->>'code', v_rec->>'name', v_rec->>'type',
          COALESCE(NULLIF(v_rec->>'subtype', ''), v_rec->>'type'),
          NULLIF(v_rec->>'parentId', ''),
          COALESCE((v_rec->>'openingBalance')::numeric, 0),
          CASE WHEN v_rec->>'openingBalanceType' = 'credit' THEN 'credit' ELSE 'debit' END,
          COALESCE((v_rec->>'currentBalance')::numeric, 0),
          COALESCE((v_rec->>'isSystem')::boolean, false),
          COALESCE((v_rec->>'isActive')::boolean, true)
        )
        ON CONFLICT (id) DO NOTHING;
      ELSE
        INSERT INTO public.accounts (
          id, business_id, code, name, type, subtype, parent_id, opening_balance, opening_balance_type, current_balance, is_system, is_active
        ) VALUES (
          v_rec->>'id', p_business_id, v_rec->>'code', v_rec->>'name', v_rec->>'type',
          COALESCE(NULLIF(v_rec->>'subtype', ''), v_rec->>'type'),
          NULLIF(v_rec->>'parentId', ''),
          COALESCE((v_rec->>'openingBalance')::numeric, 0),
          CASE WHEN v_rec->>'openingBalanceType' = 'credit' THEN 'credit' ELSE 'debit' END,
          COALESCE((v_rec->>'currentBalance')::numeric, 0),
          COALESCE((v_rec->>'isSystem')::boolean, false),
          COALESCE((v_rec->>'isActive')::boolean, true)
        )
        ON CONFLICT (id) DO UPDATE SET
          name = EXCLUDED.name,
          current_balance = EXCLUDED.current_balance,
          opening_balance = EXCLUDED.opening_balance,
          is_active = EXCLUDED.is_active;
      END IF;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{accounts}', to_jsonb(v_inserted));
  v_skipped := jsonb_set(v_skipped, '{accounts}', to_jsonb(v_total - v_inserted));

  -- 8. Invoices + Invoice Line Items (preserving invoice_mode, warehouse_id, line entry_mode, entered_line_total)
  v_total := COALESCE(jsonb_array_length(p_payload->'invoices'), 0);
  v_inserted := 0;
  IF v_total > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'invoices') LOOP
      v_inv_id := v_rec->>'id';
      IF p_mode = 'skip_duplicates' AND EXISTS (
        SELECT 1 FROM public.invoices WHERE id = v_inv_id AND business_id = p_business_id
      ) THEN
        CONTINUE;
      END IF;

      INSERT INTO public.invoices (
        id, business_id, invoice_number, type, invoice_mode, warehouse_id, warehouse_name,
        date, due_date, party_id, party_type,
        subtotal, discount, taxable_amount, cgst, sgst, igst, cess, round_off, grand_total,
        amount_in_words, payment_mode, amount_received, balance_due, payment_status, status, deleted
      ) VALUES (
        v_inv_id, p_business_id, v_rec->>'invoiceNumber', v_rec->>'type',
        NULLIF(v_rec->>'invoiceMode', ''), NULLIF(v_rec->>'warehouseId', ''), NULLIF(v_rec->>'warehouseName', ''),
        (v_rec->>'date')::date, COALESCE(NULLIF(v_rec->>'dueDate', ''), v_rec->>'date')::date,
        COALESCE(NULLIF(v_rec->>'partyId', ''), 'cash_party'), COALESCE(NULLIF(v_rec->>'partyType', ''), 'customer'),
        COALESCE((v_rec->>'subtotal')::numeric, 0), COALESCE((v_rec->>'discount')::numeric, 0),
        COALESCE((v_rec->>'taxableAmount')::numeric, 0), COALESCE((v_rec->>'cgst')::numeric, 0),
        COALESCE((v_rec->>'sgst')::numeric, 0), COALESCE((v_rec->>'igst')::numeric, 0),
        COALESCE((v_rec->>'cess')::numeric, 0), COALESCE((v_rec->>'roundOff')::numeric, 0),
        COALESCE((v_rec->>'grandTotal')::numeric, 0), COALESCE(v_rec->>'amountInWords', ''),
        COALESCE(NULLIF(v_rec->>'paymentMode', ''), 'Credit'),
        COALESCE((v_rec->>'amountReceived')::numeric, 0),
        COALESCE((v_rec->>'balanceDue')::numeric, 0),
        COALESCE(NULLIF(v_rec->>'paymentStatus', ''), 'Unpaid'),
        COALESCE(NULLIF(v_rec->>'status', ''), 'Active'),
        COALESCE((v_rec->>'deleted')::boolean, false)
      )
      ON CONFLICT (id) DO UPDATE SET
        invoice_number = EXCLUDED.invoice_number,
        type = EXCLUDED.type,
        invoice_mode = EXCLUDED.invoice_mode,
        warehouse_id = EXCLUDED.warehouse_id,
        warehouse_name = EXCLUDED.warehouse_name,
        date = EXCLUDED.date,
        due_date = EXCLUDED.due_date,
        party_id = EXCLUDED.party_id,
        grand_total = EXCLUDED.grand_total,
        amount_received = EXCLUDED.amount_received,
        balance_due = EXCLUDED.balance_due,
        payment_status = EXCLUDED.payment_status,
        status = EXCLUDED.status,
        deleted = EXCLUDED.deleted,
        updated_at = timezone('utc'::text, now());

      DELETE FROM public.invoice_items WHERE invoice_id = v_inv_id;
      IF v_rec->'items' IS NOT NULL AND jsonb_array_length(v_rec->'items') > 0 THEN
        FOR v_line IN SELECT * FROM jsonb_array_elements(v_rec->'items') LOOP
          INSERT INTO public.invoice_items (
            id, invoice_id, item_id, name, hsn_code, qty, unit, unit_price, discount,
            taxable_value, gst_rate, cgst, sgst, igst, total, warehouse_id, entry_mode, entered_line_total
          ) VALUES (
            COALESCE(NULLIF(v_line->>'id', ''), gen_random_uuid()::text),
            v_inv_id, NULLIF(v_line->>'itemId', ''), COALESCE(v_line->>'name', 'Item'),
            COALESCE(NULLIF(v_line->>'hsnCode', ''), NULLIF(v_line->>'sacCode', ''), ''),
            COALESCE((v_line->>'qty')::numeric, 1), COALESCE(NULLIF(v_line->>'unit', ''), 'PCS'),
            COALESCE((v_line->>'unitPrice')::numeric, 0), COALESCE((v_line->>'discount')::numeric, 0),
            COALESCE((v_line->>'taxableValue')::numeric, 0), COALESCE((v_line->>'gstRate')::numeric, 0),
            COALESCE((v_line->>'cgst')::numeric, 0), COALESCE((v_line->>'sgst')::numeric, 0),
            COALESCE((v_line->>'igst')::numeric, 0), COALESCE((v_line->>'total')::numeric, 0),
            NULLIF(v_line->>'warehouseId', ''),
            COALESCE(NULLIF(v_line->>'entryMode', ''), 'rate'),
            (v_line->>'enteredLineTotal')::numeric
          );
        END LOOP;
      END IF;
      v_inserted := v_inserted + 1;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{invoices}', to_jsonb(v_inserted));
  v_skipped := jsonb_set(v_skipped, '{invoices}', to_jsonb(v_total - v_inserted));

  -- 9. Expenses
  v_total := COALESCE(jsonb_array_length(p_payload->'expenses'), 0);
  v_inserted := 0;
  IF v_total > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'expenses') LOOP
      IF p_mode = 'skip_duplicates' THEN
        INSERT INTO public.expenses (
          id, business_id, date, category, vendor_name, vendor_gstin, amount, gst_amount, payment_mode, description, receipt_url
        ) VALUES (
          v_rec->>'id', p_business_id, (v_rec->>'date')::date, COALESCE(v_rec->>'category', 'Others'),
          COALESCE(NULLIF(v_rec->>'vendorName', ''), 'Vendor'), NULLIF(v_rec->>'vendorGstin', ''),
          GREATEST(0.01, COALESCE((v_rec->>'amount')::numeric, 0.01)),
          COALESCE((v_rec->>'gstAmount')::numeric, 0),
          COALESCE(NULLIF(v_rec->>'paymentMode', ''), 'Cash'),
          NULLIF(v_rec->>'description', ''), NULLIF(v_rec->>'receiptUrl', '')
        )
        ON CONFLICT (id) DO NOTHING;
      ELSE
        INSERT INTO public.expenses (
          id, business_id, date, category, vendor_name, vendor_gstin, amount, gst_amount, payment_mode, description, receipt_url
        ) VALUES (
          v_rec->>'id', p_business_id, (v_rec->>'date')::date, COALESCE(v_rec->>'category', 'Others'),
          COALESCE(NULLIF(v_rec->>'vendorName', ''), 'Vendor'), NULLIF(v_rec->>'vendorGstin', ''),
          GREATEST(0.01, COALESCE((v_rec->>'amount')::numeric, 0.01)),
          COALESCE((v_rec->>'gstAmount')::numeric, 0),
          COALESCE(NULLIF(v_rec->>'paymentMode', ''), 'Cash'),
          NULLIF(v_rec->>'description', ''), NULLIF(v_rec->>'receiptUrl', '')
        )
        ON CONFLICT (id) DO UPDATE SET
          category = EXCLUDED.category,
          amount = EXCLUDED.amount,
          gst_amount = EXCLUDED.gst_amount,
          description = EXCLUDED.description,
          receipt_url = EXCLUDED.receipt_url;
      END IF;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{expenses}', to_jsonb(v_inserted));
  v_skipped := jsonb_set(v_skipped, '{expenses}', to_jsonb(v_total - v_inserted));

  -- 10. Journals & Journal Lines
  v_total := COALESCE(jsonb_array_length(p_payload->'journalEntries'), 0);
  v_inserted := 0;
  IF v_total > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'journalEntries') LOOP
      v_je_id := v_rec->>'id';
      IF p_mode = 'skip_duplicates' AND EXISTS (
        SELECT 1 FROM public.journal_entries WHERE id = v_je_id AND business_id = p_business_id
      ) THEN
        CONTINUE;
      END IF;

      INSERT INTO public.journal_entries (
        id, business_id, entry_number, date, source_type, source_id, party_id, narration,
        total_debit, total_credit, status
      ) VALUES (
        v_je_id, p_business_id, v_rec->>'entryNumber', (v_rec->>'date')::date,
        COALESCE(NULLIF(v_rec->>'sourceType', ''), 'manual'),
        COALESCE(NULLIF(v_rec->>'sourceId', ''), v_je_id),
        NULLIF(v_rec->>'partyId', ''), NULLIF(v_rec->>'narration', ''),
        COALESCE((v_rec->>'totalDebit')::numeric, 0),
        COALESCE((v_rec->>'totalCredit')::numeric, 0),
        COALESCE(NULLIF(v_rec->>'status', ''), 'posted')
      )
      ON CONFLICT (id) DO UPDATE SET
        narration = EXCLUDED.narration,
        status = EXCLUDED.status;

      DELETE FROM public.journal_lines WHERE entry_id = v_je_id;
      IF v_rec->'lines' IS NOT NULL AND jsonb_array_length(v_rec->'lines') > 0 THEN
        FOR v_line IN SELECT * FROM jsonb_array_elements(v_rec->'lines') LOOP
          INSERT INTO public.journal_lines (
            id, entry_id, business_id, account_id, party_id, description, debit, credit
          ) VALUES (
            COALESCE(NULLIF(v_line->>'id', ''), gen_random_uuid()::text),
            v_je_id, p_business_id, v_line->>'accountId',
            NULLIF(v_line->>'partyId', ''),
            NULLIF(v_line->>'description', ''),
            COALESCE((v_line->>'debit')::numeric, 0),
            COALESCE((v_line->>'credit')::numeric, 0)
          );
        END LOOP;
      END IF;
      v_inserted := v_inserted + 1;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{journalEntries}', to_jsonb(v_inserted));
  v_skipped := jsonb_set(v_skipped, '{journalEntries}', to_jsonb(v_total - v_inserted));

  -- 11. Payment Vouchers (allocations handled in _restore_business_backup_subcollections)
  v_total := COALESCE(jsonb_array_length(p_payload->'paymentVouchers'), 0);
  v_inserted := 0;
  IF v_total > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'paymentVouchers') LOOP
      IF p_mode = 'skip_duplicates' THEN
        INSERT INTO public.payment_vouchers (
          id, business_id, voucher_number, type, party_id, date, payment_mode, account_id, amount, reference_number, notes, status
        ) VALUES (
          v_rec->>'id', p_business_id, v_rec->>'voucherNumber',
          CASE WHEN v_rec->>'type' = 'payment_out' THEN 'payment_out' ELSE 'payment_in' END,
          v_rec->>'partyId', (v_rec->>'date')::date,
          COALESCE(NULLIF(v_rec->>'paymentMode', ''), 'Cash'),
          COALESCE(NULLIF(v_rec->>'accountId', ''), 'acc_1010'),
          GREATEST(0.01, COALESCE((v_rec->>'amount')::numeric, 0.01)),
          NULLIF(v_rec->>'referenceNumber', ''), NULLIF(v_rec->>'notes', ''),
          COALESCE(NULLIF(v_rec->>'status', ''), 'posted')
        )
        ON CONFLICT (id) DO NOTHING;
      ELSE
        INSERT INTO public.payment_vouchers (
          id, business_id, voucher_number, type, party_id, date, payment_mode, account_id, amount, reference_number, notes, status
        ) VALUES (
          v_rec->>'id', p_business_id, v_rec->>'voucherNumber',
          CASE WHEN v_rec->>'type' = 'payment_out' THEN 'payment_out' ELSE 'payment_in' END,
          v_rec->>'partyId', (v_rec->>'date')::date,
          COALESCE(NULLIF(v_rec->>'paymentMode', ''), 'Cash'),
          COALESCE(NULLIF(v_rec->>'accountId', ''), 'acc_1010'),
          GREATEST(0.01, COALESCE((v_rec->>'amount')::numeric, 0.01)),
          NULLIF(v_rec->>'referenceNumber', ''), NULLIF(v_rec->>'notes', ''),
          COALESCE(NULLIF(v_rec->>'status', ''), 'posted')
        )
        ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status;
      END IF;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{paymentVouchers}', to_jsonb(v_inserted));
  v_skipped := jsonb_set(v_skipped, '{paymentVouchers}', to_jsonb(v_total - v_inserted));

  -- 12. Cheques & Fund Transfers
  v_total := COALESCE(jsonb_array_length(p_payload->'chequeRecords'), 0);
  v_inserted := 0;
  IF v_total > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'chequeRecords') LOOP
      IF p_mode = 'skip_duplicates' THEN
        INSERT INTO public.cheque_records (
          id, business_id, cheque_number, cheque_date, amount, party_id, type, bank_name, status, deposit_date, clearing_date, bounce_reason, voucher_id
        ) VALUES (
          v_rec->>'id', p_business_id, v_rec->>'chequeNumber', (v_rec->>'chequeDate')::date,
          COALESCE((v_rec->>'amount')::numeric, 0), v_rec->>'partyId',
          CASE WHEN v_rec->>'type' = 'issued' THEN 'issued' ELSE 'received' END,
          COALESCE(NULLIF(v_rec->>'bankName', ''), 'Bank'),
          COALESCE(NULLIF(v_rec->>'status', ''), 'received'),
          NULLIF(v_rec->>'depositDate', '')::date,
          NULLIF(v_rec->>'clearingDate', '')::date,
          NULLIF(v_rec->>'bounceReason', ''),
          NULLIF(v_rec->>'paymentVoucherId', '')
        )
        ON CONFLICT (id) DO NOTHING;
      ELSE
        INSERT INTO public.cheque_records (
          id, business_id, cheque_number, cheque_date, amount, party_id, type, bank_name, status, deposit_date, clearing_date, bounce_reason, voucher_id
        ) VALUES (
          v_rec->>'id', p_business_id, v_rec->>'chequeNumber', (v_rec->>'chequeDate')::date,
          COALESCE((v_rec->>'amount')::numeric, 0), v_rec->>'partyId',
          CASE WHEN v_rec->>'type' = 'issued' THEN 'issued' ELSE 'received' END,
          COALESCE(NULLIF(v_rec->>'bankName', ''), 'Bank'),
          COALESCE(NULLIF(v_rec->>'status', ''), 'received'),
          NULLIF(v_rec->>'depositDate', '')::date,
          NULLIF(v_rec->>'clearingDate', '')::date,
          NULLIF(v_rec->>'bounceReason', ''),
          NULLIF(v_rec->>'paymentVoucherId', '')
        )
        ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status;
      END IF;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{chequeRecords}', to_jsonb(v_inserted));
  v_skipped := jsonb_set(v_skipped, '{chequeRecords}', to_jsonb(v_total - v_inserted));

  v_total := COALESCE(jsonb_array_length(p_payload->'fundTransfers'), 0);
  v_inserted := 0;
  IF v_total > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'fundTransfers') LOOP
      IF p_mode = 'skip_duplicates' THEN
        INSERT INTO public.fund_transfers (
          id, business_id, transfer_number, date, source_account_id, source_account_type,
          destination_account_id, destination_account_type, amount, transfer_mode, narration, status
        ) VALUES (
          v_rec->>'id', p_business_id, v_rec->>'transferNumber', (v_rec->>'date')::date,
          v_rec->>'sourceAccountId', CASE WHEN v_rec->>'sourceAccountType' = 'cash' THEN 'cash' ELSE 'bank' END,
          v_rec->>'destinationAccountId', CASE WHEN v_rec->>'destinationAccountType' = 'cash' THEN 'cash' ELSE 'bank' END,
          GREATEST(0.01, COALESCE((v_rec->>'amount')::numeric, 0.01)),
          COALESCE(NULLIF(v_rec->>'transferMode', ''), 'internal_transfer'),
          NULLIF(v_rec->>'narration', ''), COALESCE(NULLIF(v_rec->>'status', ''), 'completed')
        )
        ON CONFLICT (id) DO NOTHING;
      ELSE
        INSERT INTO public.fund_transfers (
          id, business_id, transfer_number, date, source_account_id, source_account_type,
          destination_account_id, destination_account_type, amount, transfer_mode, narration, status
        ) VALUES (
          v_rec->>'id', p_business_id, v_rec->>'transferNumber', (v_rec->>'date')::date,
          v_rec->>'sourceAccountId', CASE WHEN v_rec->>'sourceAccountType' = 'cash' THEN 'cash' ELSE 'bank' END,
          v_rec->>'destinationAccountId', CASE WHEN v_rec->>'destinationAccountType' = 'cash' THEN 'cash' ELSE 'bank' END,
          GREATEST(0.01, COALESCE((v_rec->>'amount')::numeric, 0.01)),
          COALESCE(NULLIF(v_rec->>'transferMode', ''), 'internal_transfer'),
          NULLIF(v_rec->>'narration', ''), COALESCE(NULLIF(v_rec->>'status', ''), 'completed')
        )
        ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status;
      END IF;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{fundTransfers}', to_jsonb(v_inserted));
  v_skipped := jsonb_set(v_skipped, '{fundTransfers}', to_jsonb(v_total - v_inserted));

  RETURN jsonb_build_object(
    'appliedCounts', v_applied,
    'skippedCounts', v_skipped
  );
END;
$$;

-- Extend subcollections atomic helper to also restore hierarchy, payment_allocations,
-- bank_statement_lines, and inventory_valuation_layers in one PostgreSQL transaction.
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
  v_alloc JSONB;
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

  -- Customer Groups
  v_total := COALESCE(jsonb_array_length(p_payload->'customerGroups'), 0);
  v_inserted := 0;
  IF v_total > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'customerGroups') LOOP
      IF COALESCE(NULLIF(v_rec->>'id', ''), '') = '' THEN CONTINUE; END IF;
      INSERT INTO public.customer_groups (id, business_id, name, description, status)
      VALUES (
        v_rec->>'id', p_business_id, COALESCE(NULLIF(v_rec->>'name', ''), 'Segment'),
        NULLIF(v_rec->>'description', ''), COALESCE(NULLIF(v_rec->>'status', ''), 'active')
      )
      ON CONFLICT (id) DO NOTHING;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{customerGroups}', to_jsonb(v_inserted));

  -- Customer Group Members
  v_total := COALESCE(jsonb_array_length(p_payload->'customerGroupMembers'), 0);
  v_inserted := 0;
  IF v_total > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'customerGroupMembers') LOOP
      IF COALESCE(NULLIF(v_rec->>'id', ''), '') = '' THEN CONTINUE; END IF;
      INSERT INTO public.customer_group_members (id, business_id, group_id, party_id)
      VALUES (v_rec->>'id', p_business_id, v_rec->>'groupId', v_rec->>'partyId')
      ON CONFLICT (id) DO NOTHING;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{customerGroupMembers}', to_jsonb(v_inserted));

  -- Customer Branches
  v_total := COALESCE(jsonb_array_length(p_payload->'customerBranches'), 0);
  v_inserted := 0;
  IF v_total > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'customerBranches') LOOP
      IF COALESCE(NULLIF(v_rec->>'id', ''), '') = '' THEN CONTINUE; END IF;
      INSERT INTO public.customer_branches (
        id, business_id, party_id, branch_name, branch_code, address, city, state, pincode, phone, email, is_default, is_active
      ) VALUES (
        v_rec->>'id', p_business_id, v_rec->>'partyId', v_rec->>'branchName', NULLIF(v_rec->>'branchCode', ''),
        COALESCE(v_rec->>'address', ''), NULLIF(v_rec->>'city', ''), COALESCE(NULLIF(v_rec->>'state', ''), 'Maharashtra'),
        NULLIF(v_rec->>'pincode', ''), NULLIF(v_rec->>'phone', ''), NULLIF(v_rec->>'email', ''),
        COALESCE((v_rec->>'isDefault')::boolean, false), COALESCE((v_rec->>'isActive')::boolean, true)
      )
      ON CONFLICT (id) DO NOTHING;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{customerBranches}', to_jsonb(v_inserted));

  -- Party GST Registrations
  v_total := COALESCE(jsonb_array_length(p_payload->'partyGstRegistrations'), 0);
  v_inserted := 0;
  IF v_total > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'partyGstRegistrations') LOOP
      IF COALESCE(NULLIF(v_rec->>'id', ''), '') = '' THEN CONTINUE; END IF;
      INSERT INTO public.party_gst_registrations (
        id, business_id, party_id, branch_id, gstin, legal_name, trade_name, registration_type, state_code, status, is_primary
      ) VALUES (
        v_rec->>'id', p_business_id, v_rec->>'partyId', NULLIF(v_rec->>'branchId', ''),
        v_rec->>'gstin', NULLIF(v_rec->>'legalName', ''), NULLIF(v_rec->>'tradeName', ''),
        COALESCE(NULLIF(v_rec->>'registrationType', ''), 'regular'),
        COALESCE(NULLIF(v_rec->>'stateCode', ''), '27'),
        COALESCE(NULLIF(v_rec->>'status', ''), 'active'),
        COALESCE((v_rec->>'isPrimary')::boolean, false)
      )
      ON CONFLICT (id) DO NOTHING;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{partyGstRegistrations}', to_jsonb(v_inserted));

  -- Party Contacts
  v_total := COALESCE(jsonb_array_length(p_payload->'partyContacts'), 0);
  v_inserted := 0;
  IF v_total > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'partyContacts') LOOP
      IF COALESCE(NULLIF(v_rec->>'id', ''), '') = '' THEN CONTINUE; END IF;
      INSERT INTO public.party_contacts (
        id, business_id, party_id, branch_id, contact_name, designation, email, phone, is_primary, is_active
      ) VALUES (
        v_rec->>'id', p_business_id, v_rec->>'partyId', NULLIF(v_rec->>'branchId', ''),
        v_rec->>'contactName', NULLIF(v_rec->>'designation', ''), NULLIF(v_rec->>'email', ''),
        NULLIF(v_rec->>'phone', ''), COALESCE((v_rec->>'isPrimary')::boolean, false), COALESCE((v_rec->>'isActive')::boolean, true)
      )
      ON CONFLICT (id) DO NOTHING;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{partyContacts}', to_jsonb(v_inserted));

  -- Payment Allocations (nested under paymentVouchers)
  v_inserted := 0;
  IF COALESCE(jsonb_array_length(p_payload->'paymentVouchers'), 0) > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'paymentVouchers') LOOP
      IF v_rec->'allocations' IS NOT NULL AND jsonb_array_length(v_rec->'allocations') > 0 THEN
        FOR v_alloc IN SELECT * FROM jsonb_array_elements(v_rec->'allocations') LOOP
          INSERT INTO public.payment_allocations (id, voucher_id, business_id, invoice_id, amount)
          VALUES (
            COALESCE(NULLIF(v_alloc->>'id', ''), gen_random_uuid()::text),
            v_rec->>'id',
            p_business_id,
            v_alloc->>'invoiceId',
            GREATEST(0.01, COALESCE((v_alloc->>'amount')::numeric, (v_alloc->>'allocatedAmount')::numeric, 0.01))
          )
          ON CONFLICT (id) DO NOTHING;
          IF FOUND THEN v_inserted := v_inserted + 1; END IF;
        END LOOP;
      END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{paymentAllocations}', to_jsonb(v_inserted));

  -- Product Batches
  v_total := COALESCE(jsonb_array_length(p_payload->'productBatches'), 0);
  v_inserted := 0;
  IF v_total > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'productBatches') LOOP
      IF COALESCE(NULLIF(v_rec->>'id', ''), '') = '' OR COALESCE(NULLIF(v_rec->>'productId', ''), NULLIF(v_rec->>'itemId', ''), '') = '' THEN CONTINUE; END IF;
      IF p_mode = 'skip_duplicates' THEN
        INSERT INTO public.product_batches (
          id, business_id, product_id, batch_number, manufacturing_date, expiry_date, quantity, mrp, unit_cost
        ) VALUES (
          v_rec->>'id', p_business_id, COALESCE(NULLIF(v_rec->>'productId', ''), NULLIF(v_rec->>'itemId', '')),
          COALESCE(NULLIF(v_rec->>'batchNumber', ''), 'BATCH-1'),
          NULLIF(v_rec->>'manufacturingDate', '')::date,
          COALESCE(NULLIF(v_rec->>'expiryDate', '')::date, CURRENT_DATE + 365),
          COALESCE((v_rec->>'remainingQuantity')::numeric, (v_rec->>'currentStock')::numeric, (v_rec->>'quantityReceived')::numeric, (v_rec->>'openingStock')::numeric, 0),
          (v_rec->>'mrp')::numeric,
          COALESCE((v_rec->>'unitCost')::numeric, (v_rec->>'purchaseRate')::numeric, 0)
        )
        ON CONFLICT (id) DO NOTHING;
      ELSE
        INSERT INTO public.product_batches (
          id, business_id, product_id, batch_number, manufacturing_date, expiry_date, quantity, mrp, unit_cost
        ) VALUES (
          v_rec->>'id', p_business_id, COALESCE(NULLIF(v_rec->>'productId', ''), NULLIF(v_rec->>'itemId', '')),
          COALESCE(NULLIF(v_rec->>'batchNumber', ''), 'BATCH-1'),
          NULLIF(v_rec->>'manufacturingDate', '')::date,
          COALESCE(NULLIF(v_rec->>'expiryDate', '')::date, CURRENT_DATE + 365),
          COALESCE((v_rec->>'remainingQuantity')::numeric, (v_rec->>'currentStock')::numeric, (v_rec->>'quantityReceived')::numeric, (v_rec->>'openingStock')::numeric, 0),
          (v_rec->>'mrp')::numeric,
          COALESCE((v_rec->>'unitCost')::numeric, (v_rec->>'purchaseRate')::numeric, 0)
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

  -- Stock Movements
  v_total := COALESCE(jsonb_array_length(p_payload->'stockMovements'), 0);
  v_inserted := 0;
  IF v_total > 0 AND v_fallback_wh IS NOT NULL THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'stockMovements') LOOP
      IF COALESCE(NULLIF(v_rec->>'id', ''), '') = '' OR COALESCE(NULLIF(v_rec->>'productId', ''), '') = '' THEN CONTINUE; END IF;
      INSERT INTO public.stock_movements (
        id, business_id, product_id, product_name, sku, warehouse_id, warehouse_name,
        movement_type, quantity_in, quantity_out, quantity_change, running_balance,
        unit_cost, total_cost, reference_type, reference_id, reference_number, batch_number, notes
      ) VALUES (
        v_rec->>'id', p_business_id, v_rec->>'productId',
        COALESCE(NULLIF(v_rec->>'productName', ''), 'Item'), NULLIF(v_rec->>'sku', ''),
        COALESCE(NULLIF(v_rec->>'warehouseId', ''), v_fallback_wh), NULLIF(v_rec->>'warehouseName', ''),
        COALESCE(NULLIF(v_rec->>'movementType', ''), 'stock_adjustment'),
        COALESCE((v_rec->>'quantityIn')::numeric, 0), COALESCE((v_rec->>'quantityOut')::numeric, 0),
        COALESCE((v_rec->>'quantityChange')::numeric, 0), (v_rec->>'runningBalance')::numeric,
        COALESCE((v_rec->>'unitCost')::numeric, 0), COALESCE((v_rec->>'totalCost')::numeric, 0),
        COALESCE(NULLIF(v_rec->>'referenceType', ''), 'manual'),
        COALESCE(NULLIF(v_rec->>'referenceId', ''), v_rec->>'id'),
        NULLIF(v_rec->>'referenceNumber', ''), NULLIF(v_rec->>'batchNumber', ''), NULLIF(v_rec->>'notes', '')
      )
      ON CONFLICT (id) DO NOTHING;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{stockMovements}', to_jsonb(v_inserted));
  v_skipped := jsonb_set(v_skipped, '{stockMovements}', to_jsonb(GREATEST(0, v_total - v_inserted)));

  -- Inventory Valuation Layers
  v_total := COALESCE(jsonb_array_length(p_payload->'inventoryLayers'), 0);
  v_inserted := 0;
  IF v_total > 0 AND v_fallback_wh IS NOT NULL THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'inventoryLayers') LOOP
      IF COALESCE(NULLIF(v_rec->>'id', ''), '') = '' OR COALESCE(NULLIF(v_rec->>'productId', ''), NULLIF(v_rec->>'itemId', ''), '') = '' THEN CONTINUE; END IF;
      INSERT INTO public.inventory_valuation_layers (
        id, business_id, product_id, warehouse_id, purchase_date, reference_type, reference_id,
        original_quantity, remaining_quantity, unit_cost, total_cost
      ) VALUES (
        v_rec->>'id',
        p_business_id,
        COALESCE(NULLIF(v_rec->>'productId', ''), NULLIF(v_rec->>'itemId', '')),
        COALESCE(NULLIF(v_rec->>'warehouseId', ''), v_fallback_wh),
        COALESCE(NULLIF(v_rec->>'purchaseDate', '')::date, NULLIF(v_rec->>'date', '')::date, CURRENT_DATE),
        COALESCE(NULLIF(v_rec->>'referenceType', ''), NULLIF(v_rec->>'sourceType', ''), 'opening'),
        NULLIF(COALESCE(NULLIF(v_rec->>'referenceId', ''), NULLIF(v_rec->>'sourceId', '')), ''),
        COALESCE((v_rec->>'originalQuantity')::numeric, (v_rec->>'quantityReceived')::numeric, (v_rec->>'remainingQuantity')::numeric, (v_rec->>'qtyRemaining')::numeric, 0),
        COALESCE((v_rec->>'remainingQuantity')::numeric, (v_rec->>'qtyRemaining')::numeric, (v_rec->>'quantityReceived')::numeric, 0),
        COALESCE((v_rec->>'unitCost')::numeric, 0),
        COALESCE((v_rec->>'totalCost')::numeric, COALESCE((v_rec->>'remainingQuantity')::numeric, (v_rec->>'qtyRemaining')::numeric, 0) * COALESCE((v_rec->>'unitCost')::numeric, 0))
      )
      ON CONFLICT (id) DO NOTHING;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{inventoryLayers}', to_jsonb(v_inserted));

  -- Stock Transfers
  v_total := COALESCE(jsonb_array_length(p_payload->'stockTransfers'), 0);
  v_inserted := 0;
  IF v_total > 0 AND v_fallback_wh IS NOT NULL THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'stockTransfers') LOOP
      IF COALESCE(NULLIF(v_rec->>'id', ''), '') = '' THEN CONTINUE; END IF;
      INSERT INTO public.stock_transfers (
        id, business_id, transfer_number, date, source_warehouse_id, destination_warehouse_id, status, items, notes
      ) VALUES (
        v_rec->>'id', p_business_id, COALESCE(NULLIF(v_rec->>'transferNumber', ''), 'TRF-1'),
        COALESCE(NULLIF(v_rec->>'date', '')::date, CURRENT_DATE),
        COALESCE(NULLIF(v_rec->>'sourceWarehouseId', ''), v_fallback_wh),
        COALESCE(NULLIF(v_rec->>'destinationWarehouseId', ''), v_fallback_wh),
        COALESCE(NULLIF(v_rec->>'status', ''), 'completed'),
        COALESCE(v_rec->'lines', v_rec->'items', '[]'::jsonb), NULLIF(v_rec->>'notes', '')
      )
      ON CONFLICT (id) DO NOTHING;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{stockTransfers}', to_jsonb(v_inserted));

  -- Stock Adjustments
  v_total := COALESCE(jsonb_array_length(p_payload->'stockAdjustments'), 0);
  v_inserted := 0;
  IF v_total > 0 AND v_fallback_wh IS NOT NULL THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'stockAdjustments') LOOP
      IF COALESCE(NULLIF(v_rec->>'id', ''), '') = '' THEN CONTINUE; END IF;
      INSERT INTO public.stock_adjustments (
        id, business_id, adjustment_number, date, warehouse_id, reason, total_loss_value, items, notes
      ) VALUES (
        v_rec->>'id', p_business_id, COALESCE(NULLIF(v_rec->>'adjustmentNumber', ''), 'ADJ-1'),
        COALESCE(NULLIF(v_rec->>'date', '')::date, CURRENT_DATE),
        COALESCE(NULLIF(v_rec->>'warehouseId', ''), v_fallback_wh),
        COALESCE(NULLIF(v_rec->>'reason', ''), 'physical_count'),
        COALESCE((v_rec->>'totalLossValue')::numeric, 0),
        COALESCE(v_rec->'lines', v_rec->'items', '[]'::jsonb), NULLIF(v_rec->>'notes', '')
      )
      ON CONFLICT (id) DO NOTHING;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{stockAdjustments}', to_jsonb(v_inserted));

  -- Bank Statements & Bank Statement Lines & Reconciliations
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

  v_total := COALESCE(jsonb_array_length(p_payload->'bankStatementLines'), 0);
  v_inserted := 0;
  IF v_total > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'bankStatementLines') LOOP
      IF COALESCE(NULLIF(v_rec->>'id', ''), '') = '' OR COALESCE(NULLIF(v_rec->>'statementId', ''), '') = '' THEN CONTINUE; END IF;
      INSERT INTO public.bank_statement_lines (
        id, statement_id, bank_account_id, date, description, reference_number, debit, credit, balance, status, matched_voucher_id
      ) VALUES (
        v_rec->>'id', v_rec->>'statementId', COALESCE(NULLIF(v_rec->>'bankAccountId', ''), ''),
        COALESCE(NULLIF(v_rec->>'date', '')::date, CURRENT_DATE),
        COALESCE(NULLIF(v_rec->>'description', ''), 'Bank line'),
        NULLIF(v_rec->>'referenceNumber', ''),
        COALESCE((v_rec->>'debit')::numeric, 0),
        COALESCE((v_rec->>'credit')::numeric, 0),
        (v_rec->>'balance')::numeric,
        COALESCE(NULLIF(v_rec->>'status', ''), NULLIF(v_rec->>'matchStatus', ''), 'unmatched'),
        NULLIF(v_rec->>'matchedVoucherId', '')
      )
      ON CONFLICT (id) DO NOTHING;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{bankStatementLines}', to_jsonb(v_inserted));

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
