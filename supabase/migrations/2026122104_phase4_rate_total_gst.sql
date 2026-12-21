-- Phase 4: Two Line Entry Modes (Quantity + Unit Rate vs Quantity + Line Total)
-- Additive schema only: preserves all existing posted invoices and tax breakdowns intact.

ALTER TABLE public.invoice_items
  ADD COLUMN IF NOT EXISTS entry_mode TEXT,
  ADD COLUMN IF NOT EXISTS entered_line_total NUMERIC(15, 2);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'invoice_items_entry_mode_check'
  ) THEN
    ALTER TABLE public.invoice_items
      ADD CONSTRAINT invoice_items_entry_mode_check
      CHECK (entry_mode IS NULL OR entry_mode IN ('rate', 'line_total'));
  END IF;
END $$;
