-- ============================================================================
-- BAZAAR-GURU MIGRATION: PHASE 5 CUSTOMER HIERARCHY, GROUPS, BRANCHES,
-- MULTI-GST REGISTRATIONS & CONTACTS
-- Migration: 2026121503_phase5_customer_hierarchy.sql
-- Purpose:
--   1. Extend `public.parties` cleanly with optional max-1-level `parent_party_id`,
--      `legal_name`, `display_name`, `party_kind`, `registration_type`, `pan`, `status`.
--   2. Prevent self-parenting, circular hierarchies, cross-business links, >1 parent level,
--      and silent parent deletion (`ON DELETE RESTRICT`).
--   3. Create normalized tables: `customer_groups`, `customer_group_members`,
--      `customer_branches`, `party_gst_registrations`, `party_contacts`.
--   4. Add strict RLS & same-business triggers on every hierarchy table.
--   5. Idempotently preserve/backfill legacy parties without inventing hierarchy.
-- Rollback Guidance:
--   - Drop hierarchy triggers, tables (`party_contacts`, `party_gst_registrations`,
--     `customer_branches`, `customer_group_members`, `customer_groups`), and
--     added columns only in staging; preserve existing `parties` rows.
-- ============================================================================

-- 1. Extend public.parties (preserving all existing IDs, invoices, and balances)
ALTER TABLE public.parties
  ADD COLUMN IF NOT EXISTS parent_party_id TEXT REFERENCES public.parties(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS legal_name TEXT,
  ADD COLUMN IF NOT EXISTS display_name TEXT,
  ADD COLUMN IF NOT EXISTS party_kind TEXT NOT NULL DEFAULT 'standalone',
  ADD COLUMN IF NOT EXISTS registration_type TEXT NOT NULL DEFAULT 'regular',
  ADD COLUMN IF NOT EXISTS pan TEXT,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS dual_role BOOLEAN NOT NULL DEFAULT FALSE;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_parties_kind') THEN
    ALTER TABLE public.parties
      ADD CONSTRAINT chk_parties_kind
      CHECK (party_kind IN ('standalone', 'parent_group', 'child_entity'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_parties_status') THEN
    ALTER TABLE public.parties
      ADD CONSTRAINT chk_parties_status
      CHECK (status IN ('active', 'inactive'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_parties_no_self_parent') THEN
    ALTER TABLE public.parties
      ADD CONSTRAINT chk_parties_no_self_parent
      CHECK (parent_party_id IS NULL OR parent_party_id <> id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_parties_business_parent
  ON public.parties (business_id, parent_party_id)
  WHERE parent_party_id IS NOT NULL;

-- Enforce same-business, anti-cycle, and max-1-parent-level invariant on public.parties
CREATE OR REPLACE FUNCTION public.guard_party_hierarchy()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_parent public.parties%ROWTYPE;
  v_has_children BOOLEAN;
BEGIN
  IF NEW.parent_party_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.parent_party_id = NEW.id THEN
    RAISE EXCEPTION 'HIERARCHY_SELF_PARENT: A party cannot be its own parent.';
  END IF;

  SELECT * INTO v_parent
  FROM public.parties
  WHERE id = NEW.parent_party_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'HIERARCHY_PARENT_NOT_FOUND: Parent customer (%) does not exist.', NEW.parent_party_id;
  END IF;

  IF v_parent.business_id <> NEW.business_id THEN
    RAISE EXCEPTION 'HIERARCHY_CROSS_BUSINESS: Parent and child parties must belong to the same business.';
  END IF;

  -- Enforce max 1 parent level (parent cannot itself be a child)
  IF v_parent.parent_party_id IS NOT NULL THEN
    RAISE EXCEPTION 'HIERARCHY_MAX_DEPTH: Only one parent level is permitted (parent % already has a parent).', NEW.parent_party_id;
  END IF;

  -- Reject assigning a parent to a party that already has child customers (prevents 3+ levels & cycles)
  SELECT EXISTS (
    SELECT 1 FROM public.parties c WHERE c.parent_party_id = NEW.id
  ) INTO v_has_children;

  IF v_has_children THEN
    RAISE EXCEPTION 'HIERARCHY_CYCLE_OR_DEPTH: Party % already has child entities and cannot become a child.', NEW.id;
  END IF;

  NEW.party_kind := 'child_entity';
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_party_hierarchy ON public.parties;
CREATE TRIGGER trg_guard_party_hierarchy
  BEFORE INSERT OR UPDATE OF parent_party_id, business_id ON public.parties
  FOR EACH ROW EXECUTE FUNCTION public.guard_party_hierarchy();

-- 2. Customer Groups & Group Membership (segments only; does NOT alter ownership or accounting)
CREATE TABLE IF NOT EXISTS public.customer_groups (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'inactive')) DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_customer_group_biz_name UNIQUE (business_id, name)
);

CREATE TABLE IF NOT EXISTS public.customer_group_members (
  id TEXT PRIMARY KEY DEFAULT ('cgm_' || gen_random_uuid()::text),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  group_id TEXT NOT NULL REFERENCES public.customer_groups(id) ON DELETE CASCADE,
  party_id TEXT NOT NULL REFERENCES public.parties(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_customer_group_member UNIQUE (group_id, party_id)
);

CREATE OR REPLACE FUNCTION public.guard_customer_group_member_biz()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_group_biz UUID;
  v_party_biz UUID;
BEGIN
  SELECT business_id INTO v_group_biz FROM public.customer_groups WHERE id = NEW.group_id;
  SELECT business_id INTO v_party_biz FROM public.parties WHERE id = NEW.party_id;

  IF v_group_biz IS NULL OR v_party_biz IS NULL THEN
    RAISE EXCEPTION 'GROUP_MEMBER_NOT_FOUND: Group or customer does not exist.';
  END IF;
  IF v_group_biz <> NEW.business_id OR v_party_biz <> NEW.business_id THEN
    RAISE EXCEPTION 'GROUP_CROSS_BUSINESS: Group membership records must belong to the same business.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_cgm_biz ON public.customer_group_members;
CREATE TRIGGER trg_guard_cgm_biz
  BEFORE INSERT OR UPDATE ON public.customer_group_members
  FOR EACH ROW EXECUTE FUNCTION public.guard_customer_group_member_biz();

-- 3. Physical / Operational Branches belonging to a Party
CREATE TABLE IF NOT EXISTS public.customer_branches (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  party_id TEXT NOT NULL REFERENCES public.parties(id) ON DELETE RESTRICT,
  branch_name TEXT NOT NULL,
  branch_code TEXT,
  address TEXT NOT NULL DEFAULT '',
  city TEXT,
  state TEXT NOT NULL,
  pincode TEXT,
  phone TEXT,
  email TEXT,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_branch_party_code UNIQUE (party_id, branch_code)
);

CREATE INDEX IF NOT EXISTS idx_branches_biz_party ON public.customer_branches (business_id, party_id);

CREATE OR REPLACE FUNCTION public.guard_branch_business()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_party_biz UUID;
BEGIN
  SELECT business_id INTO v_party_biz FROM public.parties WHERE id = NEW.party_id;
  IF v_party_biz IS NULL THEN
    RAISE EXCEPTION 'BRANCH_PARTY_NOT_FOUND';
  END IF;
  IF v_party_biz <> NEW.business_id THEN
    RAISE EXCEPTION 'BRANCH_CROSS_BUSINESS: Branch and customer must belong to the same business.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_branch_biz ON public.customer_branches;
CREATE TRIGGER trg_guard_branch_biz
  BEFORE INSERT OR UPDATE ON public.customer_branches
  FOR EACH ROW EXECUTE FUNCTION public.guard_branch_business();

-- 4. Party GST Registrations (Multiple GSTINs per party + optional branch binding)
CREATE TABLE IF NOT EXISTS public.party_gst_registrations (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  party_id TEXT NOT NULL REFERENCES public.parties(id) ON DELETE RESTRICT,
  branch_id TEXT REFERENCES public.customer_branches(id) ON DELETE SET NULL,
  gstin TEXT NOT NULL CHECK (gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  legal_name TEXT,
  trade_name TEXT,
  registration_type TEXT NOT NULL CHECK (
    registration_type IN ('regular', 'composition', 'unregistered', 'consumer', 'sez', 'uin_holder')
  ) DEFAULT 'regular',
  state_code TEXT NOT NULL CHECK (state_code ~ '^[0-9]{2}$'),
  status TEXT NOT NULL CHECK (status IN ('active', 'inactive', 'cancelled', 'historical')) DEFAULT 'active',
  effective_from DATE,
  effective_to DATE,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT chk_gstin_state_prefix CHECK (SUBSTRING(gstin FROM 1 FOR 2) = state_code),
  CONSTRAINT uq_party_gst_biz_gstin UNIQUE (business_id, gstin)
);

CREATE INDEX IF NOT EXISTS idx_party_gst_biz_party ON public.party_gst_registrations (business_id, party_id);

CREATE OR REPLACE FUNCTION public.guard_gst_reg_business()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_party_biz UUID;
  v_branch_party TEXT;
  v_branch_biz UUID;
BEGIN
  SELECT business_id INTO v_party_biz FROM public.parties WHERE id = NEW.party_id;
  IF v_party_biz IS NULL OR v_party_biz <> NEW.business_id THEN
    RAISE EXCEPTION 'GST_REG_CROSS_BUSINESS: GST registration party mismatch.';
  END IF;

  IF NEW.branch_id IS NOT NULL THEN
    SELECT party_id, business_id INTO v_branch_party, v_branch_biz
    FROM public.customer_branches WHERE id = NEW.branch_id;
    IF v_branch_party IS NULL OR v_branch_biz <> NEW.business_id OR v_branch_party <> NEW.party_id THEN
      RAISE EXCEPTION 'GST_REG_BRANCH_MISMATCH: Associated branch must belong to the same customer and business.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_gst_reg_biz ON public.party_gst_registrations;
CREATE TRIGGER trg_guard_gst_reg_biz
  BEFORE INSERT OR UPDATE ON public.party_gst_registrations
  FOR EACH ROW EXECUTE FUNCTION public.guard_gst_reg_business();

-- 5. Party Contact Persons (Customer or Branch level)
CREATE TABLE IF NOT EXISTS public.party_contacts (
  id TEXT PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  party_id TEXT NOT NULL REFERENCES public.parties(id) ON DELETE CASCADE,
  branch_id TEXT REFERENCES public.customer_branches(id) ON DELETE SET NULL,
  contact_name TEXT NOT NULL,
  designation TEXT,
  email TEXT,
  phone TEXT,
  alternate_phone TEXT,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_party_contacts_biz_party ON public.party_contacts (business_id, party_id);

CREATE OR REPLACE FUNCTION public.guard_party_contact_business()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_party_biz UUID;
  v_branch_party TEXT;
  v_branch_biz UUID;
BEGIN
  SELECT business_id INTO v_party_biz FROM public.parties WHERE id = NEW.party_id;
  IF v_party_biz IS NULL OR v_party_biz <> NEW.business_id THEN
    RAISE EXCEPTION 'CONTACT_CROSS_BUSINESS: Contact must belong to a customer in the same business.';
  END IF;

  IF NEW.branch_id IS NOT NULL THEN
    SELECT party_id, business_id INTO v_branch_party, v_branch_biz
    FROM public.customer_branches WHERE id = NEW.branch_id;
    IF v_branch_party IS NULL OR v_branch_biz <> NEW.business_id OR v_branch_party <> NEW.party_id THEN
      RAISE EXCEPTION 'CONTACT_BRANCH_MISMATCH: Contact branch must belong to the same customer and business.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_contact_biz ON public.party_contacts;
CREATE TRIGGER trg_guard_contact_biz
  BEFORE INSERT OR UPDATE ON public.party_contacts
  FOR EACH ROW EXECUTE FUNCTION public.guard_party_contact_business();

-- 6. RLS Policies on Phase 5 Customer Hierarchy Tables (Business-Scoped & Role-Checked)
ALTER TABLE public.customer_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_group_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.party_gst_registrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.party_contacts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "cg_select" ON public.customer_groups;
DROP POLICY IF EXISTS "cg_write" ON public.customer_groups;
CREATE POLICY "cg_select" ON public.customer_groups FOR SELECT TO authenticated USING (public.is_business_member(business_id));
CREATE POLICY "cg_write" ON public.customer_groups FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'sales_manager', 'purchase_manager', 'accountant']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'sales_manager', 'purchase_manager', 'accountant']));

DROP POLICY IF EXISTS "cgm_select" ON public.customer_group_members;
DROP POLICY IF EXISTS "cgm_write" ON public.customer_group_members;
CREATE POLICY "cgm_select" ON public.customer_group_members FOR SELECT TO authenticated USING (public.is_business_member(business_id));
CREATE POLICY "cgm_write" ON public.customer_group_members FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'sales_manager', 'purchase_manager', 'accountant']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'sales_manager', 'purchase_manager', 'accountant']));

DROP POLICY IF EXISTS "cb_select" ON public.customer_branches;
DROP POLICY IF EXISTS "cb_write" ON public.customer_branches;
CREATE POLICY "cb_select" ON public.customer_branches FOR SELECT TO authenticated USING (public.is_business_member(business_id));
CREATE POLICY "cb_write" ON public.customer_branches FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'sales_manager', 'sales_staff', 'purchase_manager', 'accountant']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'sales_manager', 'sales_staff', 'purchase_manager', 'accountant']));

DROP POLICY IF EXISTS "pgr_select" ON public.party_gst_registrations;
DROP POLICY IF EXISTS "pgr_write" ON public.party_gst_registrations;
CREATE POLICY "pgr_select" ON public.party_gst_registrations FOR SELECT TO authenticated USING (public.is_business_member(business_id));
CREATE POLICY "pgr_write" ON public.party_gst_registrations FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'sales_manager', 'purchase_manager']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'sales_manager', 'purchase_manager']));

-- Contacts: restrict PII reads away from unassigned outsiders; cashier/viewer read-only permitted only as business members
DROP POLICY IF EXISTS "pc_select" ON public.party_contacts;
DROP POLICY IF EXISTS "pc_write" ON public.party_contacts;
CREATE POLICY "pc_select" ON public.party_contacts FOR SELECT TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'sales_manager', 'sales_staff', 'purchase_manager', 'cashier', 'viewer']));
CREATE POLICY "pc_write" ON public.party_contacts FOR ALL TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'sales_manager', 'sales_staff', 'purchase_manager']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'sales_manager', 'sales_staff', 'purchase_manager']));

-- 7. Idempotent Legacy Party Backfill (preserves standalone rows, never invents hierarchy or branches)
UPDATE public.parties
SET
  display_name = COALESCE(NULLIF(BTRIM(display_name), ''), name),
  legal_name = COALESCE(NULLIF(BTRIM(legal_name), ''), name),
  status = CASE WHEN is_active THEN 'active' ELSE 'inactive' END,
  party_kind = CASE WHEN parent_party_id IS NOT NULL THEN 'child_entity' ELSE COALESCE(party_kind, 'standalone') END
WHERE display_name IS NULL OR legal_name IS NULL;

INSERT INTO public.party_gst_registrations (
  id, business_id, party_id, gstin, legal_name, trade_name, registration_type, state_code, status, is_primary
)
SELECT
  'gstreg_' || p.id,
  p.business_id,
  p.id,
  UPPER(BTRIM(p.gstin)),
  COALESCE(p.legal_name, p.name),
  COALESCE(p.display_name, p.name),
  COALESCE(NULLIF(p.registration_type, ''), 'regular'),
  SUBSTRING(UPPER(BTRIM(p.gstin)) FROM 1 FOR 2),
  CASE WHEN p.is_active THEN 'active' ELSE 'inactive' END,
  TRUE
FROM public.parties p
WHERE p.gstin IS NOT NULL
  AND UPPER(BTRIM(p.gstin)) ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'
ON CONFLICT (business_id, gstin) DO NOTHING;
