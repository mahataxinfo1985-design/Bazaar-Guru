-- ============================================================================
-- BAZAAR-GURU MIGRATION: ATOMIC BACKUP RESTORE RPC
-- Migration: 2026121703_atomic_backup_restore_rpc.sql
-- Purpose: Executes multi-table backup restore (delete + upsert/skip) inside
--          ONE PostgreSQL transaction. Any error rolls back all changes cleanly.
-- NOTE: Review before applying to Supabase; not executed automatically.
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

  -- Serialize concurrent restores for the same business inside this transaction
  PERFORM 1 FROM public.businesses WHERE id = p_business_id FOR UPDATE;

  -- 1. When replace_all, wipe business-scoped child tables first, then parent tables
  IF p_mode = 'replace_all' THEN
    DELETE FROM public.bank_reconciliations WHERE business_id = p_business_id;
    DELETE FROM public.bank_statement_lines WHERE business_id = p_business_id;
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
    DELETE FROM public.stock_movements WHERE business_id = p_business_id;
    DELETE FROM public.product_batches WHERE business_id = p_business_id;
    DELETE FROM public.items WHERE business_id = p_business_id;
    DELETE FROM public.parties WHERE business_id = p_business_id;
    DELETE FROM public.accounting_periods WHERE business_id = p_business_id;
    DELETE FROM public.accounts WHERE business_id = p_business_id;
    DELETE FROM public.bank_accounts WHERE business_id = p_business_id;
    DELETE FROM public.cash_accounts WHERE business_id = p_business_id;
    DELETE FROM public.warehouses WHERE business_id = p_business_id;
  END IF;

  -- 2. Business profile metadata
  v_profile := p_payload->'profile';
  IF v_profile IS NOT NULL AND COALESCE(NULLIF(trim(v_profile->>'name'), ''), '') <> '' THEN
    UPDATE public.businesses
    SET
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

  -- 3. Warehouses
  v_total := COALESCE(jsonb_array_length(p_payload->'warehouses'), 0);
  v_inserted := 0;
  IF v_total > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'warehouses') LOOP
      IF p_mode = 'skip_duplicates' THEN
        INSERT INTO public.warehouses (id, business_id, name, code, address, contact_number, is_default, is_active)
        VALUES (
          v_rec->>'id', p_business_id, v_rec->>'name', COALESCE(NULLIF(v_rec->>'code', ''), 'MAIN'),
          NULLIF(v_rec->>'address', ''), NULLIF(v_rec->>'contactNumber', ''),
          COALESCE((v_rec->>'isDefault')::boolean, false), COALESCE((v_rec->>'isActive')::boolean, true)
        )
        ON CONFLICT (id) DO NOTHING;
      ELSE
        INSERT INTO public.warehouses (id, business_id, name, code, address, contact_number, is_default, is_active)
        VALUES (
          v_rec->>'id', p_business_id, v_rec->>'name', COALESCE(NULLIF(v_rec->>'code', ''), 'MAIN'),
          NULLIF(v_rec->>'address', ''), NULLIF(v_rec->>'contactNumber', ''),
          COALESCE((v_rec->>'isDefault')::boolean, false), COALESCE((v_rec->>'isActive')::boolean, true)
        )
        ON CONFLICT (id) DO UPDATE SET
          name = EXCLUDED.name,
          code = EXCLUDED.code,
          address = EXCLUDED.address,
          contact_number = EXCLUDED.contact_number,
          is_default = EXCLUDED.is_default,
          is_active = EXCLUDED.is_active,
          updated_at = timezone('utc'::text, now());
      END IF;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{warehouses}', to_jsonb(v_inserted));
  v_skipped := jsonb_set(v_skipped, '{warehouses}', to_jsonb(v_total - v_inserted));

  -- 4. Parties
  v_total := COALESCE(jsonb_array_length(p_payload->'parties'), 0);
  v_inserted := 0;
  IF v_total > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'parties') LOOP
      IF p_mode = 'skip_duplicates' THEN
        INSERT INTO public.parties (
          id, business_id, name, phone, email, gstin, billing_address, shipping_address,
          state, type, opening_balance, opening_balance_type, outstanding_balance
        ) VALUES (
          v_rec->>'id', p_business_id, v_rec->>'name', NULLIF(v_rec->>'phone', ''),
          NULLIF(v_rec->>'email', ''), NULLIF(v_rec->>'gstin', ''),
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
          id, business_id, name, phone, email, gstin, billing_address, shipping_address,
          state, type, opening_balance, opening_balance_type, outstanding_balance
        ) VALUES (
          v_rec->>'id', p_business_id, v_rec->>'name', NULLIF(v_rec->>'phone', ''),
          NULLIF(v_rec->>'email', ''), NULLIF(v_rec->>'gstin', ''),
          NULLIF(v_rec->>'billingAddress', ''), NULLIF(v_rec->>'shippingAddress', ''),
          COALESCE(NULLIF(v_rec->>'state', ''), 'Maharashtra'),
          CASE WHEN v_rec->>'type' = 'supplier' THEN 'supplier' ELSE 'customer' END,
          COALESCE((v_rec->>'openingBalance')::numeric, 0),
          CASE WHEN v_rec->>'openingBalanceType' = 'credit' THEN 'credit' ELSE 'debit' END,
          COALESCE((v_rec->>'outstandingBalance')::numeric, COALESCE((v_rec->>'openingBalance')::numeric, 0))
        )
        ON CONFLICT (id) DO UPDATE SET
          name = EXCLUDED.name,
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
          id, business_id, name, account_name, account_type, opening_balance, current_balance, is_default, is_active
        ) VALUES (
          v_rec->>'id', p_business_id,
          COALESCE(NULLIF(v_rec->>'name', ''), v_rec->>'accountName', 'Cash Drawer'),
          COALESCE(NULLIF(v_rec->>'accountName', ''), v_rec->>'name', 'Cash Drawer'),
          COALESCE(NULLIF(v_rec->>'accountType', ''), 'main_cash'),
          COALESCE((v_rec->>'openingBalance')::numeric, 0),
          COALESCE((v_rec->>'currentBalance')::numeric, 0),
          COALESCE((v_rec->>'isDefault')::boolean, false),
          COALESCE((v_rec->>'isActive')::boolean, true)
        )
        ON CONFLICT (id) DO NOTHING;
      ELSE
        INSERT INTO public.cash_accounts (
          id, business_id, name, account_name, account_type, opening_balance, current_balance, is_default, is_active
        ) VALUES (
          v_rec->>'id', p_business_id,
          COALESCE(NULLIF(v_rec->>'name', ''), v_rec->>'accountName', 'Cash Drawer'),
          COALESCE(NULLIF(v_rec->>'accountName', ''), v_rec->>'name', 'Cash Drawer'),
          COALESCE(NULLIF(v_rec->>'accountType', ''), 'main_cash'),
          COALESCE((v_rec->>'openingBalance')::numeric, 0),
          COALESCE((v_rec->>'currentBalance')::numeric, 0),
          COALESCE((v_rec->>'isDefault')::boolean, false),
          COALESCE((v_rec->>'isActive')::boolean, true)
        )
        ON CONFLICT (id) DO UPDATE SET
          name = EXCLUDED.name,
          account_name = EXCLUDED.account_name,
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
        INSERT INTO public.accounting_periods (id, business_id, name, start_date, end_date, status, period_type)
        VALUES (
          v_rec->>'id', p_business_id, v_rec->>'name', (v_rec->>'startDate')::date, (v_rec->>'endDate')::date,
          COALESCE(NULLIF(v_rec->>'status', ''), 'open'), COALESCE(NULLIF(v_rec->>'periodType', ''), 'monthly')
        )
        ON CONFLICT (id) DO NOTHING;
      ELSE
        INSERT INTO public.accounting_periods (id, business_id, name, start_date, end_date, status, period_type)
        VALUES (
          v_rec->>'id', p_business_id, v_rec->>'name', (v_rec->>'startDate')::date, (v_rec->>'endDate')::date,
          COALESCE(NULLIF(v_rec->>'status', ''), 'open'), COALESCE(NULLIF(v_rec->>'periodType', ''), 'monthly')
        )
        ON CONFLICT (id) DO UPDATE SET
          status = EXCLUDED.status,
          start_date = EXCLUDED.start_date,
          end_date = EXCLUDED.end_date,
          updated_at = timezone('utc'::text, now());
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
          id, business_id, code, name, type, subtype, opening_balance, opening_balance_type, current_balance, is_system, is_active
        ) VALUES (
          v_rec->>'id', p_business_id, v_rec->>'code', v_rec->>'name', v_rec->>'type',
          COALESCE(NULLIF(v_rec->>'subtype', ''), v_rec->>'type'),
          COALESCE((v_rec->>'openingBalance')::numeric, 0),
          CASE WHEN v_rec->>'openingBalanceType' = 'credit' THEN 'credit' ELSE 'debit' END,
          COALESCE((v_rec->>'currentBalance')::numeric, 0),
          COALESCE((v_rec->>'isSystem')::boolean, false),
          COALESCE((v_rec->>'isActive')::boolean, true)
        )
        ON CONFLICT (id) DO NOTHING;
      ELSE
        INSERT INTO public.accounts (
          id, business_id, code, name, type, subtype, opening_balance, opening_balance_type, current_balance, is_system, is_active
        ) VALUES (
          v_rec->>'id', p_business_id, v_rec->>'code', v_rec->>'name', v_rec->>'type',
          COALESCE(NULLIF(v_rec->>'subtype', ''), v_rec->>'type'),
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

  -- 8. Invoices + Invoice Line Items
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
        id, business_id, invoice_number, type, date, due_date, party_id, party_type,
        subtotal, discount, taxable_amount, cgst, sgst, igst, cess, round_off, grand_total,
        amount_in_words, payment_mode, amount_received, balance_due, payment_status, status, deleted
      ) VALUES (
        v_inv_id, p_business_id, v_rec->>'invoiceNumber', v_rec->>'type',
        (v_rec->>'date')::date, COALESCE(NULLIF(v_rec->>'dueDate', ''), v_rec->>'date')::date,
        COALESCE(v_rec->>'partyId', ''), COALESCE(NULLIF(v_rec->>'partyType', ''), 'customer'),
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
            taxable_value, gst_rate, cgst, sgst, igst, total
          ) VALUES (
            COALESCE(NULLIF(v_line->>'id', ''), gen_random_uuid()::text),
            v_inv_id, NULLIF(v_line->>'itemId', ''), COALESCE(v_line->>'name', 'Item'),
            COALESCE(NULLIF(v_line->>'hsnCode', ''), NULLIF(v_line->>'sacCode', ''), ''),
            COALESCE((v_line->>'qty')::numeric, 1), COALESCE(NULLIF(v_line->>'unit', ''), 'PCS'),
            COALESCE((v_line->>'unitPrice')::numeric, 0), COALESCE((v_line->>'discount')::numeric, 0),
            COALESCE((v_line->>'taxableValue')::numeric, 0), COALESCE((v_line->>'gstRate')::numeric, 0),
            COALESCE((v_line->>'cgst')::numeric, 0), COALESCE((v_line->>'sgst')::numeric, 0),
            COALESCE((v_line->>'igst')::numeric, 0), COALESCE((v_line->>'total')::numeric, 0)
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

  -- 10. Batches, Stock Transfers, Stock Movements
  v_total := COALESCE(jsonb_array_length(p_payload->'productBatches'), 0);
  v_inserted := 0;
  IF v_total > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'productBatches') LOOP
      IF p_mode = 'skip_duplicates' THEN
        INSERT INTO public.product_batches (
          id, business_id, product_id, warehouse_id, batch_number, manufacturing_date, expiry_date,
          quantity_received, remaining_quantity, unit_cost, mrp, is_active
        ) VALUES (
          v_rec->>'id', p_business_id, v_rec->>'productId', NULLIF(v_rec->>'warehouseId', ''),
          v_rec->>'batchNumber', NULLIF(v_rec->>'manufacturingDate', '')::date, (v_rec->>'expiryDate')::date,
          COALESCE((v_rec->>'quantityReceived')::numeric, 0),
          COALESCE((v_rec->>'remainingQuantity')::numeric, 0),
          COALESCE((v_rec->>'unitCost')::numeric, 0),
          NULLIF(v_rec->>'mrp', '')::numeric,
          COALESCE((v_rec->>'isActive')::boolean, true)
        )
        ON CONFLICT (id) DO NOTHING;
      ELSE
        INSERT INTO public.product_batches (
          id, business_id, product_id, warehouse_id, batch_number, manufacturing_date, expiry_date,
          quantity_received, remaining_quantity, unit_cost, mrp, is_active
        ) VALUES (
          v_rec->>'id', p_business_id, v_rec->>'productId', NULLIF(v_rec->>'warehouseId', ''),
          v_rec->>'batchNumber', NULLIF(v_rec->>'manufacturingDate', '')::date, (v_rec->>'expiryDate')::date,
          COALESCE((v_rec->>'quantityReceived')::numeric, 0),
          COALESCE((v_rec->>'remainingQuantity')::numeric, 0),
          COALESCE((v_rec->>'unitCost')::numeric, 0),
          NULLIF(v_rec->>'mrp', '')::numeric,
          COALESCE((v_rec->>'isActive')::boolean, true)
        )
        ON CONFLICT (id) DO UPDATE SET
          remaining_quantity = EXCLUDED.remaining_quantity,
          is_active = EXCLUDED.is_active,
          updated_at = timezone('utc'::text, now());
      END IF;
      IF FOUND THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;
  v_applied := jsonb_set(v_applied, '{productBatches}', to_jsonb(v_inserted));
  v_skipped := jsonb_set(v_skipped, '{productBatches}', to_jsonb(v_total - v_inserted));

  -- 11. Journals & Journal Lines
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
        total_debit, total_credit, status, period_id
      ) VALUES (
        v_je_id, p_business_id, v_rec->>'entryNumber', (v_rec->>'date')::date,
        COALESCE(NULLIF(v_rec->>'sourceType', ''), 'manual'),
        COALESCE(NULLIF(v_rec->>'sourceId', ''), v_je_id),
        NULLIF(v_rec->>'partyId', ''), NULLIF(v_rec->>'narration', ''),
        COALESCE((v_rec->>'totalDebit')::numeric, 0),
        COALESCE((v_rec->>'totalCredit')::numeric, 0),
        COALESCE(NULLIF(v_rec->>'status', ''), 'posted'),
        NULLIF(v_rec->>'periodId', '')
      )
      ON CONFLICT (id) DO UPDATE SET
        narration = EXCLUDED.narration,
        status = EXCLUDED.status;

      DELETE FROM public.journal_lines WHERE entry_id = v_je_id;
      IF v_rec->'lines' IS NOT NULL AND jsonb_array_length(v_rec->'lines') > 0 THEN
        FOR v_line IN SELECT * FROM jsonb_array_elements(v_rec->'lines') LOOP
          INSERT INTO public.journal_lines (
            id, entry_id, business_id, account_id, account_code, account_name, party_id, party_name, description, debit, credit
          ) VALUES (
            COALESCE(NULLIF(v_line->>'id', ''), gen_random_uuid()::text),
            v_je_id, p_business_id, v_line->>'accountId',
            NULLIF(v_line->>'accountCode', ''), NULLIF(v_line->>'accountName', ''),
            NULLIF(v_line->>'partyId', ''), NULLIF(v_line->>'partyName', ''),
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

  -- 12. Payment Vouchers, Cheques, Fund Transfers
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
          COALESCE(NULLIF(v_rec->>'accountId', ''), 'cash'),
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
          COALESCE(NULLIF(v_rec->>'accountId', ''), 'cash'),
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

  v_total := COALESCE(jsonb_array_length(p_payload->'chequeRecords'), 0);
  v_inserted := 0;
  IF v_total > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'chequeRecords') LOOP
      IF p_mode = 'skip_duplicates' THEN
        INSERT INTO public.cheque_records (
          id, business_id, cheque_number, cheque_date, amount, party_id, party_name, type, bank_name, bank_account_id, status
        ) VALUES (
          v_rec->>'id', p_business_id, v_rec->>'chequeNumber', (v_rec->>'chequeDate')::date,
          COALESCE((v_rec->>'amount')::numeric, 0), v_rec->>'partyId', NULLIF(v_rec->>'partyName', ''),
          CASE WHEN v_rec->>'type' = 'issued' THEN 'issued' ELSE 'received' END,
          COALESCE(NULLIF(v_rec->>'bankName', ''), 'Bank'), NULLIF(v_rec->>'bankAccountId', ''),
          COALESCE(NULLIF(v_rec->>'status', ''), 'received')
        )
        ON CONFLICT (id) DO NOTHING;
      ELSE
        INSERT INTO public.cheque_records (
          id, business_id, cheque_number, cheque_date, amount, party_id, party_name, type, bank_name, bank_account_id, status
        ) VALUES (
          v_rec->>'id', p_business_id, v_rec->>'chequeNumber', (v_rec->>'chequeDate')::date,
          COALESCE((v_rec->>'amount')::numeric, 0), v_rec->>'partyId', NULLIF(v_rec->>'partyName', ''),
          CASE WHEN v_rec->>'type' = 'issued' THEN 'issued' ELSE 'received' END,
          COALESCE(NULLIF(v_rec->>'bankName', ''), 'Bank'), NULLIF(v_rec->>'bankAccountId', ''),
          COALESCE(NULLIF(v_rec->>'status', ''), 'received')
        )
        ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, updated_at = timezone('utc'::text, now());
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

REVOKE ALL ON FUNCTION public.restore_business_backup_atomic(UUID, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.restore_business_backup_atomic(UUID, TEXT, JSONB) TO service_role;
