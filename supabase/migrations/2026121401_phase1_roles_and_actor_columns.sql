-- ============================================================================
-- BAZAAR-GURU MIGRATION: CANONICAL ROLES, LEGACY MIGRATION & ACTOR COLUMNS
-- Migration: 2026121401_phase1_roles_and_actor_columns.sql
-- Purpose:
--   1. Preserve & safely normalize legacy business_members.role values.
--   2. Enforce canonical 9-role CHECK constraint matching src/services/auth/rbacService.ts.
--   3. Add membership lifecycle & revocation metadata (invited_by, revoked_at, revoked_by).
--   4. Add created_by / updated_by actor attribution columns across business tables.
--   5. Add indexes required by authorization lookups.
-- Rollback Guidance:
--   - Restore original role values from `legacy_role_before_phase1` where non-null.
--   - Drop `chk_business_members_canonical_role` and restore previous check constraint.
-- ============================================================================

-- 1. Preserve legacy role values before normalizing
ALTER TABLE public.business_members
  ADD COLUMN IF NOT EXISTS legacy_role_before_phase1 TEXT,
  ADD COLUMN IF NOT EXISTS invited_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS revoked_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now());

-- Preserve any non-canonical value prior to safe mapping
UPDATE public.business_members
SET legacy_role_before_phase1 = role
WHERE legacy_role_before_phase1 IS NULL
  AND role NOT IN (
    'owner', 'admin', 'accountant', 'sales_manager', 'sales_staff',
    'purchase_manager', 'inventory_manager', 'cashier', 'viewer'
  );

-- Safe mapping of legacy roles -> canonical roles (fail closed to 'viewer' for unknown strings)
UPDATE public.business_members
SET role = CASE LOWER(BTRIM(role))
  WHEN 'owner' THEN 'owner'
  WHEN 'admin' THEN 'admin'
  WHEN 'administrator' THEN 'admin'
  WHEN 'accountant' THEN 'accountant'
  WHEN 'sales_manager' THEN 'sales_manager'
  WHEN 'sales_staff' THEN 'sales_staff'
  WHEN 'salesperson' THEN 'sales_staff'
  WHEN 'sales_rep' THEN 'sales_staff'
  WHEN 'staff' THEN 'sales_staff'
  WHEN 'purchase_manager' THEN 'purchase_manager'
  WHEN 'inventory_manager' THEN 'inventory_manager'
  WHEN 'cashier' THEN 'cashier'
  WHEN 'viewer' THEN 'viewer'
  WHEN 'read_only' THEN 'viewer'
  ELSE 'viewer'
END
WHERE role NOT IN (
  'owner', 'admin', 'accountant', 'sales_manager', 'sales_staff',
  'purchase_manager', 'inventory_manager', 'cashier', 'viewer'
);

-- Drop any legacy role CHECK constraints on public.business_members dynamically
DO $$
DECLARE
  v_con RECORD;
BEGIN
  FOR v_con IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'business_members'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%role%'
  LOOP
    EXECUTE format('ALTER TABLE public.business_members DROP CONSTRAINT IF EXISTS %I', v_con.conname);
  END LOOP;
END $$;

ALTER TABLE public.business_members
  ADD CONSTRAINT chk_business_members_canonical_role
  CHECK (
    role IN (
      'owner',
      'admin',
      'accountant',
      'sales_manager',
      'sales_staff',
      'purchase_manager',
      'inventory_manager',
      'cashier',
      'viewer'
    )
  );

-- Enforce that revocation sets is_active = FALSE consistently
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_business_members_revocation_active'
  ) THEN
    ALTER TABLE public.business_members
      ADD CONSTRAINT chk_business_members_revocation_active
      CHECK (revoked_at IS NULL OR is_active = FALSE);
  END IF;
END $$;

-- 2. Add authorization lookup indexes
CREATE INDEX IF NOT EXISTS idx_business_members_user_active
  ON public.business_members (user_id, business_id)
  WHERE is_active = TRUE AND revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_business_members_biz_role_active
  ON public.business_members (business_id, role)
  WHERE is_active = TRUE AND revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_businesses_owner
  ON public.businesses (owner_id);

CREATE INDEX IF NOT EXISTS idx_profiles_active_business
  ON public.profiles (active_business_id)
  WHERE active_business_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_audit_events_biz_time
  ON public.audit_events (business_id, timestamp DESC);

-- 3. Add actor attribution columns (`created_by`, `updated_by`) across core business tables
ALTER TABLE public.parties
  ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.items
  ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.payment_vouchers
  ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.bank_accounts
  ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.warehouses
  ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_invoices_business ON public.invoices (business_id);
CREATE INDEX IF NOT EXISTS idx_invoices_party ON public.invoices (business_id, party_id);
CREATE INDEX IF NOT EXISTS idx_journal_lines_entry ON public.journal_lines (entry_id);
CREATE INDEX IF NOT EXISTS idx_journal_lines_account ON public.journal_lines (account_id);
