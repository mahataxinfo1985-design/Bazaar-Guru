-- ============================================================================
-- BAZAAR-GURU MIGRATION: PHASE 1 REGISTRATION, LOGIN & USERNAME MAPPING HARDENING
-- Migration: 2026122101_phase1_registration_login_and_username.sql
-- Purpose:
--   1. Add optional normalized `username` column + case-insensitive unique index
--      on `public.profiles` (without modifying existing users or storing passwords).
--   2. Harden `public.handle_new_user()` trigger so:
--      - Emails and optional usernames are normalized on signup.
--      - Invited employees (including generic signups or OAuth signups whose
--        email matches a pending non-expired `business_invitations` row) NEVER
--        get an unwanted empty "My Business" workspace.
--      - Existing memberships are checked before creating a workspace, keeping
--        user -> business provisioning race-safe and idempotent.
-- Rollback Guidance:
--   - Non-destructive additive change; restore previous `handle_new_user()`
--     definition from 2026121602 if needed. Never drops existing data.
-- ============================================================================

-- 1. Optional case-insensitive username on public.profiles
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS username TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_profiles_username_format'
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT chk_profiles_username_format
      CHECK (username IS NULL OR username ~ '^[a-z0-9][a-z0-9._-]{2,31}$') NOT VALID;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_profiles_username_lower
  ON public.profiles (LOWER(username))
  WHERE username IS NOT NULL;

-- 2. Harden handle_new_user() trigger for email normalization, username storage,
--    and invited-employee / client-portal empty-business prevention
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_email TEXT;
  v_raw_username TEXT;
  v_username TEXT := NULL;
  v_biz_id UUID;
  v_biz_name TEXT;
  v_skip_default_biz BOOLEAN;
  v_has_pending_client BOOLEAN := FALSE;
  v_has_pending_invite BOOLEAN := FALSE;
  v_has_existing_member BOOLEAN := FALSE;
BEGIN
  v_email := NULLIF(LOWER(BTRIM(COALESCE(new.email, ''))), '');
  v_raw_username := NULLIF(REGEXP_REPLACE(LOWER(BTRIM(COALESCE(new.raw_user_meta_data->>'username', ''))), '^@+', ''), '');

  IF v_raw_username IS NOT NULL AND v_raw_username ~ '^[a-z0-9][a-z0-9._-]{2,31}$' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id <> new.id
        AND p.username IS NOT NULL
        AND LOWER(p.username) = v_raw_username
    ) THEN
      v_username := v_raw_username;
    END IF;
  END IF;

  -- Bind any pre-existing external client portal grants matching normalized email
  IF v_email IS NOT NULL AND to_regclass('public.client_business_access') IS NOT NULL THEN
    UPDATE public.client_business_access
    SET user_id = new.id,
        access_status = CASE WHEN access_status = 'pending' THEN 'active' ELSE access_status END,
        updated_at = timezone('utc'::text, now())
    WHERE LOWER(BTRIM(client_email)) = v_email
      AND (user_id IS NULL OR user_id = new.id)
      AND access_status IN ('active', 'pending');

    SELECT EXISTS (
      SELECT 1 FROM public.client_business_access
      WHERE user_id = new.id AND access_status = 'active'
    ) INTO v_has_pending_client;
  END IF;

  -- Detect pending non-expired team invitations for this email even if signed up via generic form or Google OAuth
  IF v_email IS NOT NULL AND to_regclass('public.business_invitations') IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.business_invitations bi
      WHERE bi.invitation_method = 'email'
        AND bi.invited_email IS NOT NULL
        AND LOWER(BTRIM(bi.invited_email)) = v_email
        AND bi.status = 'pending'
        AND bi.expires_at > timezone('utc'::text, now())
    ) INTO v_has_pending_invite;
  END IF;

  -- Check if user somehow already has an active membership (idempotency guard)
  IF to_regclass('public.business_members') IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.business_members bm
      WHERE bm.user_id = new.id
        AND bm.is_active = TRUE
        AND bm.revoked_at IS NULL
    ) INTO v_has_existing_member;
  END IF;

  v_skip_default_biz :=
    COALESCE((new.raw_app_meta_data->>'skip_default_business')::BOOLEAN, FALSE)
    OR (new.raw_user_meta_data ? 'invite_token')
    OR v_has_pending_client
    OR v_has_pending_invite
    OR v_has_existing_member;

  IF v_skip_default_biz THEN
    SELECT bm.business_id INTO v_biz_id
    FROM public.business_members bm
    WHERE bm.user_id = new.id
      AND bm.is_active = TRUE
      AND bm.revoked_at IS NULL
    ORDER BY bm.created_at ASC
    LIMIT 1;

    INSERT INTO public.profiles (id, name, email, username, active_business_id)
    VALUES (
      new.id,
      COALESCE(NULLIF(BTRIM(new.raw_user_meta_data->>'full_name'), ''), NULLIF(BTRIM(new.raw_user_meta_data->>'name'), ''), 'Workspace User'),
      v_email,
      v_username,
      v_biz_id
    )
    ON CONFLICT (id) DO UPDATE SET
      email = COALESCE(public.profiles.email, EXCLUDED.email),
      username = COALESCE(public.profiles.username, EXCLUDED.username),
      active_business_id = COALESCE(public.profiles.active_business_id, EXCLUDED.active_business_id),
      updated_at = timezone('utc'::text, now());
    RETURN new;
  END IF;

  v_biz_name := COALESCE(
    NULLIF(BTRIM(new.raw_user_meta_data->>'business_name'), ''),
    NULLIF(BTRIM(new.raw_user_meta_data->>'full_name'), ''),
    SPLIT_PART(COALESCE(v_email, 'My Business'), '@', 1) || '''s Business'
  );

  INSERT INTO public.businesses (owner_id, name, email)
  VALUES (new.id, v_biz_name, v_email)
  RETURNING id INTO v_biz_id;

  -- Membership must be inserted BEFORE profiles.active_business_id update to satisfy validation trigger
  INSERT INTO public.business_members (business_id, user_id, role, is_active)
  VALUES (v_biz_id, new.id, 'owner', TRUE);

  INSERT INTO public.profiles (id, name, email, username, active_business_id)
  VALUES (
    new.id,
    COALESCE(NULLIF(BTRIM(new.raw_user_meta_data->>'full_name'), ''), NULLIF(BTRIM(new.raw_user_meta_data->>'name'), ''), 'Business Owner'),
    v_email,
    v_username,
    v_biz_id
  )
  ON CONFLICT (id) DO UPDATE SET
    email = COALESCE(public.profiles.email, EXCLUDED.email),
    username = COALESCE(public.profiles.username, EXCLUDED.username),
    active_business_id = v_biz_id,
    updated_at = timezone('utc'::text, now());

  RETURN new;
END;
$$;

NOTIFY pgrst, 'reload schema';
