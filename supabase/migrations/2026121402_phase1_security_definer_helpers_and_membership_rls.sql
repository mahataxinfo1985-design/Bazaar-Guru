-- ============================================================================
-- BAZAAR-GURU MIGRATION: HARDENED SECURITY DEFINER HELPERS & MEMBERSHIP RLS
-- Migration: 2026121402_phase1_security_definer_helpers_and_membership_rls.sql
-- Purpose:
--   1. Create non-recursive SECURITY DEFINER helpers with locked search_path.
--   2. Eliminate CRITICAL `members_insert` self-join vulnerability (`user_id = auth.uid()`).
--   3. Enforce owner vs admin hierarchy & prevent self-promotion / role escalation.
-- Rollback Guidance:
--   - Drop newly created `bm_*` policies and `trg_guard_business_member_mutation`.
--   - Restore previous policies (NOT recommended due to privilege escalation).
-- ============================================================================

-- 1. Non-recursive SECURITY DEFINER membership helpers
CREATE OR REPLACE FUNCTION public.is_business_member(b_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, auth
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.business_members bm
    WHERE bm.business_id = b_id
      AND bm.user_id = auth.uid()
      AND bm.is_active = TRUE
      AND bm.revoked_at IS NULL
  );
$$;

CREATE OR REPLACE FUNCTION public.get_business_role(b_id UUID)
RETURNS TEXT
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, auth
AS $$
  SELECT bm.role
  FROM public.business_members bm
  WHERE bm.business_id = b_id
    AND bm.user_id = auth.uid()
    AND bm.is_active = TRUE
    AND bm.revoked_at IS NULL
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_business_owner(b_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, auth
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.businesses b
    WHERE b.id = b_id
      AND b.owner_id = auth.uid()
  );
$$;

CREATE OR REPLACE FUNCTION public.has_business_role(b_id UUID, allowed_roles TEXT[])
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, auth
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.business_members bm
    WHERE bm.business_id = b_id
      AND bm.user_id = auth.uid()
      AND bm.is_active = TRUE
      AND bm.revoked_at IS NULL
      AND bm.role = ANY(allowed_roles)
  );
$$;

REVOKE ALL ON FUNCTION public.is_business_member(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_business_role(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_business_owner(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.has_business_role(UUID, TEXT[]) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.is_business_member(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_business_role(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_business_owner(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.has_business_role(UUID, TEXT[]) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.is_business_admin_or_owner(b_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, auth
AS $$
  SELECT public.is_business_owner(b_id)
      OR public.has_business_role(b_id, ARRAY['owner', 'admin']);
$$;

CREATE OR REPLACE FUNCTION public.has_business_permission(
  b_id UUID,
  p_action TEXT,
  p_resource TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public, auth
AS $$
DECLARE
  v_role TEXT;
BEGIN
  IF public.is_business_owner(b_id) THEN
    RETURN p_action IN ('view', 'create', 'edit', 'delete_draft', 'approve', 'post', 'cancel', 'export', 'manage_settings', 'manage_users');
  END IF;

  v_role := public.get_business_role(b_id);
  IF v_role IS NULL THEN
    RETURN FALSE;
  END IF;

  RETURN CASE v_role
    WHEN 'owner' THEN p_action IN ('view', 'create', 'edit', 'delete_draft', 'approve', 'post', 'cancel', 'export', 'manage_settings', 'manage_users')
    WHEN 'admin' THEN
      (p_resource <> 'audit' AND p_action IN ('view', 'create', 'edit', 'delete_draft', 'approve', 'post', 'cancel', 'export', 'manage_settings', 'manage_users'))
      OR (p_resource = 'audit' AND p_action IN ('view', 'create'))
    WHEN 'accountant' THEN
      (p_resource IN ('sales', 'purchases') AND p_action IN ('view', 'post', 'export'))
      OR (p_resource = 'inventory' AND p_action IN ('view', 'export'))
      OR (p_resource IN ('banking', 'accounting', 'expenses') AND p_action IN ('view', 'create', 'edit', 'post', 'export'))
      OR (p_resource IN ('parties', 'customers', 'suppliers') AND p_action IN ('view', 'edit', 'export'))
      OR (p_resource = 'reports' AND p_action IN ('view', 'export'))
      OR (p_resource = 'documents' AND p_action IN ('view', 'create', 'export'))
      OR (p_resource = 'audit' AND p_action IN ('view', 'create'))
    WHEN 'sales_manager' THEN
      (p_resource = 'sales' AND p_action IN ('view', 'create', 'edit', 'delete_draft', 'approve', 'post', 'export'))
      OR (p_resource IN ('parties', 'customers') AND p_action IN ('view', 'create', 'edit', 'export'))
      OR (p_resource = 'inventory' AND p_action = 'view')
      OR (p_resource IN ('reports', 'documents') AND p_action IN ('view', 'export', 'create'))
      OR (p_resource = 'audit' AND p_action = 'create')
    WHEN 'sales_staff' THEN
      (p_resource IN ('sales', 'parties', 'customers') AND p_action IN ('view', 'create'))
      OR (p_resource = 'inventory' AND p_action = 'view')
      OR (p_resource = 'audit' AND p_action = 'create')
    WHEN 'purchase_manager' THEN
      (p_resource = 'purchases' AND p_action IN ('view', 'create', 'edit', 'delete_draft', 'approve', 'post', 'export'))
      OR (p_resource IN ('parties', 'suppliers') AND p_action IN ('view', 'create', 'edit', 'export'))
      OR (p_resource IN ('inventory', 'expenses') AND p_action IN ('view', 'create', 'edit'))
      OR (p_resource = 'reports' AND p_action IN ('view', 'export'))
      OR (p_resource = 'documents' AND p_action IN ('view', 'create'))
      OR (p_resource = 'audit' AND p_action = 'create')
    WHEN 'inventory_manager' THEN
      (p_resource = 'inventory' AND p_action IN ('view', 'create', 'edit', 'post', 'export'))
      OR (p_resource IN ('purchases', 'sales', 'suppliers') AND p_action = 'view')
      OR (p_resource = 'reports' AND p_action IN ('view', 'export'))
      OR (p_resource = 'audit' AND p_action = 'create')
    WHEN 'cashier' THEN
      (p_resource IN ('sales', 'banking', 'expenses') AND p_action IN ('view', 'create'))
      OR (p_resource IN ('parties', 'customers') AND p_action = 'view')
      OR (p_resource = 'audit' AND p_action = 'create')
    WHEN 'viewer' THEN
      (p_resource IN ('sales', 'purchases', 'inventory', 'banking', 'accounting', 'parties', 'customers', 'suppliers', 'expenses', 'reports', 'documents') AND p_action = 'view')
    ELSE FALSE
  END;
END;
$$;

REVOKE ALL ON FUNCTION public.is_business_admin_or_owner(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.has_business_permission(UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_business_admin_or_owner(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.has_business_permission(UUID, TEXT, TEXT) TO authenticated, service_role;

-- 2. Trigger preventing self-promotion, owner impersonation, and admin-over-admin tampering
CREATE OR REPLACE FUNCTION public.guard_business_member_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor UUID := auth.uid();
  v_is_service BOOLEAN := (current_setting('request.jwt.claim.role', true) = 'service_role');
  v_actor_is_owner BOOLEAN;
  v_actor_role TEXT;
BEGIN
  -- Trusted backend / SQL trigger context (service_role or internal owner provisioning)
  IF v_is_service OR v_actor IS NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- Users cannot self-insert unless they are literally the verified businesses.owner_id creating their own initial owner row
    v_actor_is_owner := public.is_business_owner(NEW.business_id);
    IF NEW.user_id = v_actor THEN
      IF NOT (v_actor_is_owner AND NEW.role = 'owner') THEN
        RAISE EXCEPTION 'Forbidden: users cannot assign themselves membership or roles.';
      END IF;
      RETURN NEW;
    END IF;

    v_actor_role := public.get_business_role(NEW.business_id);
    IF v_actor_is_owner THEN
      IF NEW.role = 'owner' THEN
        RAISE EXCEPTION 'Forbidden: owner role must be transferred via dedicated ownership transfer.';
      END IF;
      RETURN NEW;
    ELSIF v_actor_role = 'admin' THEN
      IF NEW.role IN ('owner', 'admin') THEN
        RAISE EXCEPTION 'Forbidden: administrators cannot assign owner or admin roles.';
      END IF;
      RETURN NEW;
    ELSE
      RAISE EXCEPTION 'Forbidden: insufficient authority to add business members.';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.user_id = v_actor THEN
      RAISE EXCEPTION 'Forbidden: users cannot modify or promote their own membership.';
    END IF;
    v_actor_is_owner := public.is_business_owner(OLD.business_id);
    v_actor_role := public.get_business_role(OLD.business_id);

    IF NOT v_actor_is_owner THEN
      IF v_actor_role <> 'admin' THEN
        RAISE EXCEPTION 'Forbidden: insufficient authority to update business members.';
      END IF;
      IF OLD.role IN ('owner', 'admin') OR NEW.role IN ('owner', 'admin') THEN
        RAISE EXCEPTION 'Forbidden: administrators cannot modify or assign owner/admin privileges.';
      END IF;
    ELSIF NEW.role = 'owner' AND OLD.role <> 'owner' THEN
      RAISE EXCEPTION 'Forbidden: use dedicated ownership transfer rather than member role update.';
    END IF;

    IF NEW.is_active = FALSE AND NEW.revoked_at IS NULL THEN
      NEW.revoked_at := timezone('utc'::text, now());
      NEW.revoked_by := v_actor;
    ELSIF NEW.is_active = TRUE AND NEW.revoked_at IS NOT NULL THEN
      NEW.revoked_at := NULL;
      NEW.revoked_by := NULL;
    END IF;
    NEW.updated_at := timezone('utc'::text, now());
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD.user_id = v_actor OR OLD.role = 'owner' THEN
      RAISE EXCEPTION 'Forbidden: owner membership cannot be removed directly.';
    END IF;
    v_actor_is_owner := public.is_business_owner(OLD.business_id);
    v_actor_role := public.get_business_role(OLD.business_id);
    IF NOT v_actor_is_owner AND (v_actor_role <> 'admin' OR OLD.role IN ('owner', 'admin')) THEN
      RAISE EXCEPTION 'Forbidden: insufficient authority to remove this member.';
    END IF;
    RETURN OLD;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_business_member_mutation ON public.business_members;
CREATE TRIGGER trg_guard_business_member_mutation
  BEFORE INSERT OR UPDATE OR DELETE ON public.business_members
  FOR EACH ROW EXECUTE FUNCTION public.guard_business_member_mutation();

-- 3. Repair public.business_members RLS policies
ALTER TABLE public.business_members ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "members_select" ON public.business_members;
DROP POLICY IF EXISTS "members_insert" ON public.business_members;
DROP POLICY IF EXISTS "bm_select" ON public.business_members;
DROP POLICY IF EXISTS "bm_insert" ON public.business_members;
DROP POLICY IF EXISTS "bm_update" ON public.business_members;
DROP POLICY IF EXISTS "bm_delete" ON public.business_members;

-- Members can read their own rows or rows of businesses where they have active membership
CREATE POLICY "bm_select"
  ON public.business_members FOR SELECT
  TO authenticated
  USING (user_id = auth.uid() OR public.is_business_member(business_id));

-- Strictly authorize inserts (never allows arbitrary `user_id = auth.uid()` self-join!)
CREATE POLICY "bm_insert"
  ON public.business_members FOR INSERT
  TO authenticated
  WITH CHECK (
    (public.is_business_owner(business_id) AND (user_id <> auth.uid() OR role = 'owner'))
    OR (
      public.has_business_role(business_id, ARRAY['admin'])
      AND user_id <> auth.uid()
      AND role NOT IN ('owner', 'admin')
    )
  );

-- Owners manage non-owner rows; admins manage operational roles below admin (never self)
CREATE POLICY "bm_update"
  ON public.business_members FOR UPDATE
  TO authenticated
  USING (
    user_id <> auth.uid()
    AND (
      public.is_business_owner(business_id)
      OR (public.has_business_role(business_id, ARRAY['admin']) AND role NOT IN ('owner', 'admin'))
    )
  )
  WITH CHECK (
    user_id <> auth.uid()
    AND (
      (public.is_business_owner(business_id) AND role <> 'owner')
      OR (public.has_business_role(business_id, ARRAY['admin']) AND role NOT IN ('owner', 'admin'))
    )
  );

-- Owners or admins (for operational roles) may remove memberships cleanly
CREATE POLICY "bm_delete"
  ON public.business_members FOR DELETE
  TO authenticated
  USING (
    user_id <> auth.uid()
    AND role <> 'owner'
    AND (
      public.is_business_owner(business_id)
      OR (public.has_business_role(business_id, ARRAY['admin']) AND role <> 'admin')
    )
  );
