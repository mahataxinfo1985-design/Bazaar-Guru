-- ============================================================================
-- BAZAAR-GURU MIGRATION: EMAIL-ONLY TEAM INVITATIONS SUPPORT, CLIENT EMAIL BINDING
-- & IDEMPOTENT BACKFILL FOR PRE-EXISTING USERS
-- Migration: 2026121601_team_members_email_only_and_backfill.sql
-- Purpose:
--   1. Backfill valid `businesses`, `'owner'` `business_members`, and `profiles`
--      rows for any existing `auth.users` created before triggers were deployed.
--      (Idempotent & non-destructive; never modifies existing memberships.)
--   2. Allow external client portal access grants to be created by Client Email
--      without requiring a manual Supabase Auth User UUID (`user_id` nullable until
--      the client registers/signs in with matching email).
-- Rollback Guidance:
--   - Do NOT drop backfilled businesses or memberships; only restore constraint
--     on `client_business_access.user_id` in staging if needed.
-- ============================================================================

-- 1. Support email-first external client portal grants without requiring technical UUIDs
ALTER TABLE public.client_business_access
  ALTER COLUMN user_id DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_client_biz_email') THEN
    ALTER TABLE public.client_business_access
      ADD CONSTRAINT uq_client_biz_email UNIQUE (business_id, client_email);
  END IF;
END $$;

-- Link pending email-bound client access or invited employee signups smoothly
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
  v_has_pending_client BOOLEAN;
BEGIN
  -- Auto-bind any pre-existing external client portal grants matching this verified email
  UPDATE public.client_business_access
  SET user_id = new.id,
      updated_at = timezone('utc'::text, now())
  WHERE LOWER(client_email) = LOWER(new.email)
    AND user_id IS NULL
    AND access_status IN ('active', 'pending');

  SELECT EXISTS (
    SELECT 1 FROM public.client_business_access
    WHERE user_id = new.id AND access_status IN ('active', 'pending')
  ) INTO v_has_pending_client;

  v_skip_default_biz :=
    COALESCE((new.raw_app_meta_data->>'skip_default_business')::BOOLEAN, FALSE)
    OR (new.raw_user_meta_data ? 'invite_token')
    OR v_has_pending_client;

  IF v_skip_default_biz THEN
    INSERT INTO public.profiles (id, name, email, active_business_id)
    VALUES (
      new.id,
      COALESCE(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name', 'Workspace User'),
      new.email,
      NULL
    )
    ON CONFLICT (id) DO NOTHING;
    RETURN new;
  END IF;

  v_biz_name := COALESCE(
    NULLIF(BTRIM(new.raw_user_meta_data->>'business_name'), ''),
    NULLIF(BTRIM(new.raw_user_meta_data->>'full_name'), ''),
    SPLIT_PART(COALESCE(new.email, 'My Business'), '@', 1) || '''s Business'
  );

  INSERT INTO public.businesses (owner_id, name, email)
  VALUES (new.id, v_biz_name, new.email)
  RETURNING id INTO v_biz_id;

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

-- 2. Idempotent backfill for pre-existing `auth.users` lacking any business membership
DO $$
DECLARE
  u RECORD;
  v_new_biz_id UUID;
  v_label TEXT;
BEGIN
  FOR u IN
    SELECT au.id, au.email, au.raw_user_meta_data
    FROM auth.users au
    WHERE NOT EXISTS (
      SELECT 1 FROM public.business_members bm WHERE bm.user_id = au.id AND bm.is_active = TRUE
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.client_business_access cba WHERE cba.user_id = au.id AND cba.access_status = 'active'
    )
  LOOP
    -- Reuse owned business if one already exists; otherwise create one safely
    SELECT id INTO v_new_biz_id
    FROM public.businesses
    WHERE owner_id = u.id
    ORDER BY created_at ASC
    LIMIT 1;

    IF v_new_biz_id IS NULL THEN
      v_label := COALESCE(
        NULLIF(BTRIM(u.raw_user_meta_data->>'business_name'), ''),
        NULLIF(BTRIM(u.raw_user_meta_data->>'full_name'), ''),
        SPLIT_PART(COALESCE(u.email, 'My Business'), '@', 1)
      );
      INSERT INTO public.businesses (owner_id, name, email)
      VALUES (u.id, v_label, u.email)
      RETURNING id INTO v_new_biz_id;
    END IF;

    INSERT INTO public.business_members (business_id, user_id, role, is_active)
    VALUES (v_new_biz_id, u.id, 'owner', TRUE)
    ON CONFLICT (business_id, user_id) DO NOTHING;

    INSERT INTO public.profiles (id, name, email, active_business_id)
    VALUES (
      u.id,
      COALESCE(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', SPLIT_PART(COALESCE(u.email, 'Owner'), '@', 1)),
      u.email,
      v_new_biz_id
    )
    ON CONFLICT (id) DO UPDATE SET
      active_business_id = COALESCE(public.profiles.active_business_id, EXCLUDED.active_business_id),
      updated_at = timezone('utc'::text, now());
  END LOOP;
END $$;
