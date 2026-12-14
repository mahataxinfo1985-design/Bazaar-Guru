-- ============================================================================
-- BAZAAR-GURU MIGRATION: PHASE 2 ORGANIZATIONS, MULTI-BUSINESS & SWITCHING
-- Migration: 2026121501_phase2_organizations_and_multi_business.sql
-- Purpose:
--   1. Introduce `organizations` and `organization_members` for optional
--      multi-business grouping.
--   2. Link `businesses.organization_id` safely.
--   3. Enforce RLS on organization tables via hardened SECURITY DEFINER helpers.
--   4. Provide atomic `switch_active_business(UUID)` RPC verifying membership.
-- Rollback Guidance:
--   - Drop `switch_active_business(UUID)`, `organization_members`, `organizations`,
--     and `organization_id` column on `businesses` only in non-production staging.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.organizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  org_type TEXT NOT NULL CHECK (org_type IN ('business_group', 'solo_enterprise', 'accounting_firm')) DEFAULT 'business_group',
  owner_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.organization_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member')) DEFAULT 'member',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_org_member UNIQUE (organization_id, user_id)
);

ALTER TABLE public.businesses
  ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES public.organizations(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_organizations_owner ON public.organizations(owner_id);
CREATE INDEX IF NOT EXISTS idx_org_members_user ON public.organization_members(user_id, organization_id) WHERE is_active = TRUE;
CREATE INDEX IF NOT EXISTS idx_businesses_org ON public.businesses(organization_id) WHERE organization_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.is_organization_member(org_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, auth
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.organization_members om
    WHERE om.organization_id = org_id
      AND om.user_id = auth.uid()
      AND om.is_active = TRUE
  );
$$;

REVOKE ALL ON FUNCTION public.is_organization_member(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_organization_member(UUID) TO authenticated, service_role;

ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_members ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "orgs_select" ON public.organizations;
DROP POLICY IF EXISTS "orgs_insert" ON public.organizations;
DROP POLICY IF EXISTS "orgs_update" ON public.organizations;
DROP POLICY IF EXISTS "orgs_delete" ON public.organizations;

CREATE POLICY "orgs_select" ON public.organizations FOR SELECT TO authenticated
  USING (owner_id = auth.uid() OR public.is_organization_member(id));
CREATE POLICY "orgs_insert" ON public.organizations FOR INSERT TO authenticated
  WITH CHECK (owner_id = auth.uid());
CREATE POLICY "orgs_update" ON public.organizations FOR UPDATE TO authenticated
  USING (owner_id = auth.uid())
  WITH CHECK (owner_id = auth.uid());
CREATE POLICY "orgs_delete" ON public.organizations FOR DELETE TO authenticated
  USING (owner_id = auth.uid());

DROP POLICY IF EXISTS "org_members_select" ON public.organization_members;
DROP POLICY IF EXISTS "org_members_insert" ON public.organization_members;
DROP POLICY IF EXISTS "org_members_update" ON public.organization_members;
DROP POLICY IF EXISTS "org_members_delete" ON public.organization_members;

CREATE POLICY "org_members_select" ON public.organization_members FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_organization_member(organization_id));
CREATE POLICY "org_members_insert" ON public.organization_members FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = organization_id AND o.owner_id = auth.uid())
  );
CREATE POLICY "org_members_update" ON public.organization_members FOR UPDATE TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = organization_id AND o.owner_id = auth.uid())
    AND user_id <> auth.uid()
  );
CREATE POLICY "org_members_delete" ON public.organization_members FOR DELETE TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = organization_id AND o.owner_id = auth.uid())
    AND user_id <> auth.uid()
  );

-- Switch active business atomically after verifying active membership
CREATE OR REPLACE FUNCTION public.switch_active_business(p_business_id UUID)
RETURNS TABLE(business_id UUID, role TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_role TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: authentication required.';
  END IF;

  SELECT bm.role INTO v_role
  FROM public.business_members bm
  WHERE bm.business_id = p_business_id
    AND bm.user_id = v_uid
    AND bm.is_active = TRUE
    AND bm.revoked_at IS NULL
  LIMIT 1;

  IF v_role IS NULL THEN
    RAISE EXCEPTION 'Forbidden: active membership not found for target business %.', p_business_id;
  END IF;

  UPDATE public.profiles
  SET active_business_id = p_business_id,
      updated_at = timezone('utc'::text, now())
  WHERE id = v_uid;

  RETURN QUERY SELECT p_business_id, v_role;
END;
$$;

REVOKE ALL ON FUNCTION public.switch_active_business(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.switch_active_business(UUID) TO authenticated, service_role;
