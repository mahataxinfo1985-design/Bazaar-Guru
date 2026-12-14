-- ============================================================================
-- BAZAAR-GURU MIGRATION: BUSINESS OWNERSHIP, PROFILE POINTERS & PROVISIONING
-- Migration: 2026121403_phase1_business_ownership_and_provisioning.sql
-- Purpose:
--   1. Replace permissive `businesses_update` policy with owner/admin-only checks
--      and trigger protection preventing owner_id theft.
--   2. Enforce `profiles.active_business_id` membership validation trigger.
--   3. Harden `handle_new_user()` for future invitation onboarding safety.
--   4. Provide validated `create_business_with_owner` RPC for explicit creation.
-- Rollback Guidance:
--   - Drop `trg_guard_businesses_owner`, `trg_validate_profile_active_business`,
--     and `create_business_with_owner(TEXT)`.
-- ============================================================================

-- 1. Protect businesses table from unauthorized edits and owner_id changes
CREATE OR REPLACE FUNCTION public.guard_businesses_owner_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor UUID := auth.uid();
  v_is_service BOOLEAN := (current_setting('request.jwt.claim.role', true) = 'service_role');
BEGIN
  IF v_is_service OR v_actor IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
    RAISE EXCEPTION 'Forbidden: business owner_id cannot be modified directly via update.';
  END IF;

  NEW.updated_at := timezone('utc'::text, now());
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_businesses_owner ON public.businesses;
CREATE TRIGGER trg_guard_businesses_owner
  BEFORE UPDATE ON public.businesses
  FOR EACH ROW EXECUTE FUNCTION public.guard_businesses_owner_change();

ALTER TABLE public.businesses ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "businesses_select" ON public.businesses;
DROP POLICY IF EXISTS "businesses_insert" ON public.businesses;
DROP POLICY IF EXISTS "businesses_update" ON public.businesses;
DROP POLICY IF EXISTS "businesses_delete" ON public.businesses;

CREATE POLICY "businesses_select"
  ON public.businesses FOR SELECT
  TO authenticated
  USING (owner_id = auth.uid() OR public.is_business_member(id));

CREATE POLICY "businesses_insert"
  ON public.businesses FOR INSERT
  TO authenticated
  WITH CHECK (owner_id = auth.uid());

-- Only active owner or admin can update business settings/identity (viewers and staff denied)
CREATE POLICY "businesses_update"
  ON public.businesses FOR UPDATE
  TO authenticated
  USING (owner_id = auth.uid() OR public.has_business_role(id, ARRAY['owner', 'admin']))
  WITH CHECK (owner_id = auth.uid() OR public.has_business_role(id, ARRAY['owner', 'admin']));

-- Only verified business owner may delete a business
CREATE POLICY "businesses_delete"
  ON public.businesses FOR DELETE
  TO authenticated
  USING (owner_id = auth.uid());

-- 2. Validate `profiles.active_business_id` always points to an authorized active membership
CREATE OR REPLACE FUNCTION public.validate_profile_active_business()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_has_access BOOLEAN;
BEGIN
  IF NEW.active_business_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.business_members bm
    WHERE bm.business_id = NEW.active_business_id
      AND bm.user_id = NEW.id
      AND bm.is_active = TRUE
      AND bm.revoked_at IS NULL
  ) INTO v_has_access;

  IF NOT v_has_access THEN
    RAISE EXCEPTION 'Forbidden: active_business_id (%) is not an active membership for user (%).',
      NEW.active_business_id, NEW.id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_profile_active_business ON public.profiles;
CREATE TRIGGER trg_validate_profile_active_business
  BEFORE INSERT OR UPDATE OF active_business_id ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.validate_profile_active_business();

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "profiles_select" ON public.profiles;
DROP POLICY IF EXISTS "profiles_insert" ON public.profiles;
DROP POLICY IF EXISTS "profiles_update" ON public.profiles;

CREATE POLICY "profiles_select"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (auth.uid() = id);

CREATE POLICY "profiles_insert"
  ON public.profiles FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = id);

CREATE POLICY "profiles_update"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

-- 3. Harden handle_new_user(): preserve first-time business creation while supporting future invite opt-out
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_biz_id UUID;
  v_biz_name TEXT;
  v_skip_default_biz BOOLEAN;
BEGIN
  v_skip_default_biz :=
    COALESCE((new.raw_app_meta_data->>'skip_default_business')::BOOLEAN, FALSE)
    OR (new.raw_user_meta_data ? 'invite_token');

  IF v_skip_default_biz THEN
    -- Invited users receive a profile cleanly without auto-provisioning an unrelated business
    INSERT INTO public.profiles (id, name, email, active_business_id)
    VALUES (
      new.id,
      COALESCE(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name', 'Team Member'),
      new.email,
      NULL
    )
    ON CONFLICT (id) DO NOTHING;
    RETURN new;
  END IF;

  v_biz_name := COALESCE(
    NULLIF(BTRIM(new.raw_user_meta_data->>'business_name'), ''),
    NULLIF(BTRIM(new.raw_user_meta_data->>'full_name'), ''),
    'My Business'
  );

  INSERT INTO public.businesses (owner_id, name, email)
  VALUES (new.id, v_biz_name, new.email)
  RETURNING id INTO v_biz_id;

  -- Membership must be inserted BEFORE profiles.active_business_id update to satisfy validation trigger
  INSERT INTO public.business_members (business_id, user_id, role, is_active)
  VALUES (v_biz_id, new.id, 'owner', TRUE);

  INSERT INTO public.profiles (id, name, email, active_business_id)
  VALUES (
    new.id,
    COALESCE(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name', 'Business Owner'),
    new.email,
    v_biz_id
  )
  ON CONFLICT (id) DO UPDATE SET active_business_id = v_biz_id;

  RETURN new;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- 4. Intentional validated business creation RPC (replaces silent client auto-provisioning)
CREATE OR REPLACE FUNCTION public.create_business_with_owner(p_name TEXT)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_biz_id UUID;
  v_clean_name TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: authentication required to create a business.';
  END IF;

  v_clean_name := NULLIF(BTRIM(p_name), '');
  IF v_clean_name IS NULL THEN
    RAISE EXCEPTION 'Invalid request: business name cannot be empty.';
  END IF;

  INSERT INTO public.businesses (owner_id, name)
  VALUES (v_uid, v_clean_name)
  RETURNING id INTO v_biz_id;

  INSERT INTO public.business_members (business_id, user_id, role, is_active)
  VALUES (v_biz_id, v_uid, 'owner', TRUE);

  INSERT INTO public.profiles (id, name, active_business_id)
  VALUES (v_uid, v_clean_name, v_biz_id)
  ON CONFLICT (id) DO UPDATE SET
    active_business_id = v_biz_id,
    updated_at = timezone('utc'::text, now());

  RETURN v_biz_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_business_with_owner(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_business_with_owner(TEXT) TO authenticated, service_role;
