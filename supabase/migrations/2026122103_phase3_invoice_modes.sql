-- Phase 3: Explicit Two Invoice Modes (Non-Inventory default vs Inventory-Linked with Godown)
-- Safe additive migration: does NOT backfill or alter existing historical invoices, stock, or journals.

ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS invoice_mode TEXT,
  ADD COLUMN IF NOT EXISTS warehouse_id TEXT,
  ADD COLUMN IF NOT EXISTS warehouse_name TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'invoices_invoice_mode_check'
  ) THEN
    ALTER TABLE public.invoices
      ADD CONSTRAINT invoices_invoice_mode_check
      CHECK (invoice_mode IS NULL OR invoice_mode IN ('non_inventory', 'inventory_linked'));
  END IF;
END $$;

ALTER TABLE public.invoice_items
  ADD COLUMN IF NOT EXISTS warehouse_id TEXT;

CREATE INDEX IF NOT EXISTS idx_invoices_business_mode
  ON public.invoices(business_id, invoice_mode);

CREATE INDEX IF NOT EXISTS idx_invoices_business_warehouse
  ON public.invoices(business_id, warehouse_id);

-- Ensure FIFO/valuation layers table exists with tenant-scoped membership RLS (was root-only previously)
CREATE TABLE IF NOT EXISTS public.inventory_valuation_layers (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL,
  warehouse_id TEXT,
  purchase_date DATE NOT NULL,
  reference_type TEXT NOT NULL,
  reference_id TEXT,
  original_quantity NUMERIC(15, 3) NOT NULL,
  remaining_quantity NUMERIC(15, 3) NOT NULL,
  unit_cost NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  total_cost NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_inv_layers_business ON public.inventory_valuation_layers(business_id);
CREATE INDEX IF NOT EXISTS idx_inv_layers_product ON public.inventory_valuation_layers(business_id, product_id);
CREATE INDEX IF NOT EXISTS idx_inv_layers_date ON public.inventory_valuation_layers(business_id, purchase_date);

ALTER TABLE public.inventory_valuation_layers ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can manage their own valuation layers" ON public.inventory_valuation_layers;
DROP POLICY IF EXISTS "inventory_valuation_layers_select" ON public.inventory_valuation_layers;
DROP POLICY IF EXISTS "inventory_valuation_layers_write" ON public.inventory_valuation_layers;

CREATE POLICY "inventory_valuation_layers_select"
  ON public.inventory_valuation_layers
  FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));

CREATE POLICY "inventory_valuation_layers_write"
  ON public.inventory_valuation_layers
  FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'sales_manager', 'sales_staff', 'purchase_manager', 'inventory_manager', 'cashier']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'sales_manager', 'sales_staff', 'purchase_manager', 'inventory_manager', 'cashier']));

-- Extend atomic backup restore RPC v2 to also preserve Phase 3 invoice_mode & warehouse fields
-- while keeping full compatibility with restore_business_backup_atomic & _restore_business_backup_subcollections.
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
  v_rec JSONB;
BEGIN
  v_core := public.restore_business_backup_atomic(p_business_id, p_mode, p_payload);
  v_ext := public._restore_business_backup_subcollections(p_business_id, p_mode, p_payload);

  IF COALESCE(jsonb_array_length(p_payload->'invoices'), 0) > 0 THEN
    FOR v_rec IN SELECT * FROM jsonb_array_elements(p_payload->'invoices') LOOP
      IF COALESCE(NULLIF(v_rec->>'id', ''), '') = '' THEN CONTINUE; END IF;
      UPDATE public.invoices
      SET
        invoice_mode = CASE
          WHEN NULLIF(v_rec->>'invoiceMode', '') IN ('non_inventory', 'inventory_linked')
            THEN v_rec->>'invoiceMode'
          ELSE NULL
        END,
        warehouse_id = NULLIF(v_rec->>'warehouseId', ''),
        warehouse_name = NULLIF(v_rec->>'warehouseName', '')
      WHERE id = v_rec->>'id' AND business_id = p_business_id;
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'appliedCounts', COALESCE(v_core->'appliedCounts', '{}'::jsonb) || COALESCE(v_ext->'appliedCounts', '{}'::jsonb),
    'skippedCounts', COALESCE(v_core->'skippedCounts', '{}'::jsonb) || COALESCE(v_ext->'skippedCounts', '{}'::jsonb)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.restore_business_backup_atomic_v2(UUID, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.restore_business_backup_atomic_v2(UUID, TEXT, JSONB) TO service_role;
