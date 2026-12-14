-- ============================================================================
-- BAZAAR-GURU MIGRATION: OPERATION-SPECIFIC TENANT, AUDIT & STORAGE RLS
-- Migration: 2026121404_phase1_tenant_and_audit_rls.sql
-- Purpose:
--   1. Remove unsafe `OR business_id = auth.uid()` fallback and broad `FOR ALL` policies.
--   2. Enforce role-aware SELECT / INSERT / UPDATE / DELETE across all tenant tables.
--   3. Harden `public.audit_events` as append-only for authenticated users.
--   4. Secure Storage bucket policies (`business-logos`, `business-documents`,
--      `invoice-attachments`, `expense-receipts`).
-- Rollback Guidance:
--   - Re-enable previous policies only if rolling back to legacy single-user mode.
-- ============================================================================

-- 1. Lock down public.audit_events (restricted reads, validated inserts, no client updates/deletes)
ALTER TABLE public.audit_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "audit_events_all" ON public.audit_events;
DROP POLICY IF EXISTS "audit_events_select" ON public.audit_events;
DROP POLICY IF EXISTS "audit_events_insert" ON public.audit_events;

CREATE POLICY "audit_events_select"
  ON public.audit_events FOR SELECT
  TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']));

-- Note: postgres superusers & backend service_role bypass RLS; ordinary client users are strictly append-only.
CREATE POLICY "audit_events_insert"
  ON public.audit_events FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_business_member(business_id)
    AND user_id = auth.uid()
  );

REVOKE UPDATE, DELETE, TRUNCATE ON public.audit_events FROM anon, authenticated;

-- 2. Role-scoped policy helper generator block for business tables
--    Drops old broad `*_all` and `*_tenant_isolation` policies and replaces with
--    operation-specific rules aligned with canonical roles.

-- Parties (Customers & Suppliers)
ALTER TABLE public.parties ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "parties_all" ON public.parties;
CREATE POLICY "parties_select" ON public.parties FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
CREATE POLICY "parties_insert" ON public.parties FOR INSERT TO authenticated
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'sales_manager', 'sales_staff', 'purchase_manager']));
CREATE POLICY "parties_update" ON public.parties FOR UPDATE TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'sales_manager', 'purchase_manager']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'sales_manager', 'purchase_manager']));
CREATE POLICY "parties_delete" ON public.parties FOR DELETE TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin']));

-- Inventory & Warehouses
ALTER TABLE public.warehouses ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "warehouses_all" ON public.warehouses;
CREATE POLICY "warehouses_select" ON public.warehouses FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
CREATE POLICY "warehouses_write" ON public.warehouses FOR INSERT TO authenticated
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'inventory_manager']));
CREATE POLICY "warehouses_update" ON public.warehouses FOR UPDATE TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'inventory_manager']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'inventory_manager']));
CREATE POLICY "warehouses_delete" ON public.warehouses FOR DELETE TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin']));

ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "products_all" ON public.products;
CREATE POLICY "products_select" ON public.products FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
CREATE POLICY "products_insert" ON public.products FOR INSERT TO authenticated
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'purchase_manager', 'inventory_manager']));
CREATE POLICY "products_update" ON public.products FOR UPDATE TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'purchase_manager', 'inventory_manager']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'purchase_manager', 'inventory_manager']));
CREATE POLICY "products_delete" ON public.products FOR DELETE TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin']));

ALTER TABLE public.items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "items_all" ON public.items;
CREATE POLICY "items_select" ON public.items FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
CREATE POLICY "items_insert" ON public.items FOR INSERT TO authenticated
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'purchase_manager', 'inventory_manager']));
CREATE POLICY "items_update" ON public.items FOR UPDATE TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'purchase_manager', 'inventory_manager']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'purchase_manager', 'inventory_manager']));
CREATE POLICY "items_delete" ON public.items FOR DELETE TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin']));

-- Stock Movements, Batches, Transfers & Adjustments
ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "stock_movements_all" ON public.stock_movements;
CREATE POLICY "stock_movements_select" ON public.stock_movements FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
CREATE POLICY "stock_movements_insert" ON public.stock_movements FOR INSERT TO authenticated
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'sales_manager', 'sales_staff', 'purchase_manager', 'inventory_manager', 'cashier']));
CREATE POLICY "stock_movements_delete" ON public.stock_movements FOR DELETE TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin']));

ALTER TABLE public.product_batches ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "product_batches_all" ON public.product_batches;
CREATE POLICY "product_batches_select" ON public.product_batches FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
CREATE POLICY "product_batches_write" ON public.product_batches FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'purchase_manager', 'inventory_manager']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'purchase_manager', 'inventory_manager']));

ALTER TABLE public.stock_transfers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "stock_transfers_all" ON public.stock_transfers;
CREATE POLICY "stock_transfers_select" ON public.stock_transfers FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
CREATE POLICY "stock_transfers_write" ON public.stock_transfers FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'inventory_manager']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'inventory_manager']));

ALTER TABLE public.stock_adjustments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "stock_adjustments_all" ON public.stock_adjustments;
CREATE POLICY "stock_adjustments_select" ON public.stock_adjustments FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
CREATE POLICY "stock_adjustments_write" ON public.stock_adjustments FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'inventory_manager']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'inventory_manager']));

-- Invoices & Invoice Line Items
ALTER TABLE public.invoices ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "invoices_all" ON public.invoices;
CREATE POLICY "invoices_select" ON public.invoices FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
CREATE POLICY "invoices_insert" ON public.invoices FOR INSERT TO authenticated
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'sales_manager', 'sales_staff', 'purchase_manager', 'cashier']));
CREATE POLICY "invoices_update" ON public.invoices FOR UPDATE TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'sales_manager', 'purchase_manager']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'sales_manager', 'purchase_manager']));
CREATE POLICY "invoices_delete" ON public.invoices FOR DELETE TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin']));

ALTER TABLE public.invoice_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "invoice_items_all" ON public.invoice_items;
CREATE POLICY "invoice_items_select" ON public.invoice_items FOR SELECT TO authenticated
  USING (invoice_id IN (SELECT id FROM public.invoices WHERE public.is_business_member(business_id)));
CREATE POLICY "invoice_items_insert" ON public.invoice_items FOR INSERT TO authenticated
  WITH CHECK (invoice_id IN (SELECT id FROM public.invoices WHERE public.has_business_role(business_id, ARRAY['owner', 'admin', 'sales_manager', 'sales_staff', 'purchase_manager', 'cashier'])));
CREATE POLICY "invoice_items_update" ON public.invoice_items FOR UPDATE TO authenticated
  USING (invoice_id IN (SELECT id FROM public.invoices WHERE public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'sales_manager', 'purchase_manager'])))
  WITH CHECK (invoice_id IN (SELECT id FROM public.invoices WHERE public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'sales_manager', 'purchase_manager'])));
CREATE POLICY "invoice_items_delete" ON public.invoice_items FOR DELETE TO authenticated
  USING (invoice_id IN (SELECT id FROM public.invoices WHERE public.has_business_role(business_id, ARRAY['owner', 'admin', 'sales_manager', 'purchase_manager'])));

-- Banking, Treasury, Vouchers & Accounting
ALTER TABLE public.bank_accounts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "bank_accounts_all" ON public.bank_accounts;
CREATE POLICY "bank_accounts_select" ON public.bank_accounts FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
CREATE POLICY "bank_accounts_write" ON public.bank_accounts FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']));

ALTER TABLE public.cash_accounts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "cash_accounts_all" ON public.cash_accounts;
CREATE POLICY "cash_accounts_select" ON public.cash_accounts FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
CREATE POLICY "cash_accounts_write" ON public.cash_accounts FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']));

ALTER TABLE public.fund_transfers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "fund_transfers_all" ON public.fund_transfers;
CREATE POLICY "fund_transfers_select" ON public.fund_transfers FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
CREATE POLICY "fund_transfers_write" ON public.fund_transfers FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']));

ALTER TABLE public.cheque_records ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "cheque_records_all" ON public.cheque_records;
CREATE POLICY "cheque_records_select" ON public.cheque_records FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
CREATE POLICY "cheque_records_write" ON public.cheque_records FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']));

ALTER TABLE public.bank_statements ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "bank_statements_all" ON public.bank_statements;
CREATE POLICY "bank_statements_select" ON public.bank_statements FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
CREATE POLICY "bank_statements_write" ON public.bank_statements FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']));

ALTER TABLE public.bank_statement_lines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "bank_statement_lines_all" ON public.bank_statement_lines;
CREATE POLICY "bank_statement_lines_select" ON public.bank_statement_lines FOR SELECT TO authenticated
  USING (statement_id IN (SELECT id FROM public.bank_statements WHERE public.is_business_member(business_id)));
CREATE POLICY "bank_statement_lines_write" ON public.bank_statement_lines FOR ALL TO authenticated
  USING (statement_id IN (SELECT id FROM public.bank_statements WHERE public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant'])))
  WITH CHECK (statement_id IN (SELECT id FROM public.bank_statements WHERE public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant'])));

ALTER TABLE public.bank_reconciliations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "bank_reconciliations_all" ON public.bank_reconciliations;
CREATE POLICY "bank_reconciliations_select" ON public.bank_reconciliations FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
CREATE POLICY "bank_reconciliations_write" ON public.bank_reconciliations FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']));

ALTER TABLE public.accounting_periods ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "accounting_periods_all" ON public.accounting_periods;
CREATE POLICY "accounting_periods_select" ON public.accounting_periods FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
CREATE POLICY "accounting_periods_write" ON public.accounting_periods FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']));

ALTER TABLE public.accounts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "accounts_all" ON public.accounts;
CREATE POLICY "accounts_select" ON public.accounts FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
CREATE POLICY "accounts_write" ON public.accounts FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']));

ALTER TABLE public.journal_entries ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "journal_entries_all" ON public.journal_entries;
CREATE POLICY "journal_entries_select" ON public.journal_entries FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
CREATE POLICY "journal_entries_insert" ON public.journal_entries FOR INSERT TO authenticated
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'sales_manager', 'purchase_manager', 'cashier']));
CREATE POLICY "journal_entries_update" ON public.journal_entries FOR UPDATE TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']));
CREATE POLICY "journal_entries_delete" ON public.journal_entries FOR DELETE TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin']));

ALTER TABLE public.journal_lines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "journal_lines_all" ON public.journal_lines;
CREATE POLICY "journal_lines_select" ON public.journal_lines FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
CREATE POLICY "journal_lines_insert" ON public.journal_lines FOR INSERT TO authenticated
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'sales_manager', 'purchase_manager', 'cashier']));
CREATE POLICY "journal_lines_update" ON public.journal_lines FOR UPDATE TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']));
CREATE POLICY "journal_lines_delete" ON public.journal_lines FOR DELETE TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin']));

ALTER TABLE public.payment_vouchers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "payment_vouchers_all" ON public.payment_vouchers;
CREATE POLICY "payment_vouchers_select" ON public.payment_vouchers FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
CREATE POLICY "payment_vouchers_insert" ON public.payment_vouchers FOR INSERT TO authenticated
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'cashier']));
CREATE POLICY "payment_vouchers_update" ON public.payment_vouchers FOR UPDATE TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']));
CREATE POLICY "payment_vouchers_delete" ON public.payment_vouchers FOR DELETE TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin']));

ALTER TABLE public.payment_allocations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "payment_allocations_all" ON public.payment_allocations;
CREATE POLICY "payment_allocations_select" ON public.payment_allocations FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
CREATE POLICY "payment_allocations_insert" ON public.payment_allocations FOR INSERT TO authenticated
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'cashier']));
CREATE POLICY "payment_allocations_delete" ON public.payment_allocations FOR DELETE TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']));

-- Expenses & Documents
ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "expenses_all" ON public.expenses;
CREATE POLICY "expenses_select" ON public.expenses FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
CREATE POLICY "expenses_insert" ON public.expenses FOR INSERT TO authenticated
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'purchase_manager', 'cashier']));
CREATE POLICY "expenses_update" ON public.expenses FOR UPDATE TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'purchase_manager']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'purchase_manager']));
CREATE POLICY "expenses_delete" ON public.expenses FOR DELETE TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin']));

ALTER TABLE public.business_documents ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "business_documents_all" ON public.business_documents;
CREATE POLICY "business_documents_select" ON public.business_documents FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
CREATE POLICY "business_documents_insert" ON public.business_documents FOR INSERT TO authenticated
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'sales_manager', 'purchase_manager']));
CREATE POLICY "business_documents_delete" ON public.business_documents FOR DELETE TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin']));

-- Sync & Backup Metadata (repair 20261213 policies too)
ALTER TABLE public.sync_devices ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "sync_devices_all" ON public.sync_devices;
CREATE POLICY "sync_devices_select" ON public.sync_devices FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
CREATE POLICY "sync_devices_write" ON public.sync_devices FOR ALL TO authenticated
  USING (public.is_business_member(business_id) AND user_id = auth.uid())
  WITH CHECK (public.is_business_member(business_id) AND user_id = auth.uid());

ALTER TABLE public.sync_outbox_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "sync_outbox_log_all" ON public.sync_outbox_log;
CREATE POLICY "sync_outbox_log_select" ON public.sync_outbox_log FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
CREATE POLICY "sync_outbox_log_write" ON public.sync_outbox_log FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin']));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'vyb_id_mappings') THEN
    DROP POLICY IF EXISTS "vyb_mappings_tenant_isolation" ON public.vyb_id_mappings;
    CREATE POLICY "vyb_mappings_select" ON public.vyb_id_mappings FOR SELECT TO authenticated
      USING (public.is_business_member(business_id));
    CREATE POLICY "vyb_mappings_write" ON public.vyb_id_mappings FOR ALL TO authenticated
      USING (public.has_business_role(business_id, ARRAY['owner', 'admin']))
      WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin']));
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'backup_history') THEN
    DROP POLICY IF EXISTS "backup_history_tenant_isolation" ON public.backup_history;
    CREATE POLICY "backup_history_select" ON public.backup_history FOR SELECT TO authenticated
      USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']));
    CREATE POLICY "backup_history_insert" ON public.backup_history FOR INSERT TO authenticated
      WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']) AND (user_id IS NULL OR user_id = auth.uid()));
  END IF;
END $$;

-- 3. Harden storage.objects policies for business buckets
--    First folder path segment must match a business UUID where user holds membership (except legacy folder = auth.uid() read-only migration compatibility)
DROP POLICY IF EXISTS "bg_storage_select_private" ON storage.objects;
DROP POLICY IF EXISTS "bg_storage_insert_auth" ON storage.objects;
DROP POLICY IF EXISTS "bg_storage_update_auth" ON storage.objects;
DROP POLICY IF EXISTS "bg_storage_delete_auth" ON storage.objects;

CREATE POLICY "bg_storage_select_private"
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id IN ('business-logos', 'business-documents', 'invoice-attachments', 'expense-receipts')
    AND (
      public.is_business_member(NULLIF((storage.foldername(name))[1], '')::uuid)
      OR (storage.foldername(name))[1] = auth.uid()::text
    )
  );

CREATE POLICY "bg_storage_insert_auth"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id IN ('business-logos', 'business-documents', 'invoice-attachments', 'expense-receipts')
    AND (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND public.has_business_role((storage.foldername(name))[1]::uuid, ARRAY['owner', 'admin', 'accountant', 'sales_manager', 'purchase_manager'])
  );

CREATE POLICY "bg_storage_delete_auth"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id IN ('business-logos', 'business-documents', 'invoice-attachments', 'expense-receipts')
    AND (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND public.has_business_role((storage.foldername(name))[1]::uuid, ARRAY['owner', 'admin'])
  );
