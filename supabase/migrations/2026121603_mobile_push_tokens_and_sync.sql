-- ============================================================================
-- BAZAAR-GURU MIGRATION: MOBILE PUSH TOKENS, BARCODE/SKU COLUMNS & SETTINGS SYNC
-- Migration: 2026121603_mobile_push_tokens_and_sync.sql
-- Purpose:
--   1. Add `device_push_tokens` for Expo Push Notification registration across
--      multiple Android/iOS devices per authenticated user, scoped by business.
--   2. Add `sku`, `barcode`, `reorder_level`, and `settings_payload` columns
--      if not already present so web & mobile share full catalog & settings state.
--   3. Apply strict RLS + PostgreSQL role GRANTs (`service_role`, `authenticated`).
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

-- Catalog barcode / SKU / reorder & business settings JSON support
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

-- Grant table privileges cleanly
GRANT ALL ON TABLE public.device_push_tokens TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.device_push_tokens TO authenticated;

NOTIFY pgrst, 'reload schema';
