-- ============================================================================
-- BAZAAR-GURU MIGRATION: GRANT TABLE & SEQUENCE PRIVILEGES FOR SUPABASE ROLES
-- & REPAIR EXISTING WORKSPACE MEMBERSHIPS
-- Migration: 2026121602_grant_table_privileges_and_verify.sql
-- Purpose:
--   1. Resolve PostgreSQL 42501 ("permission denied for table profiles" /
--      businesses / business_members / etc.) for both `authenticated` JWT
--      sessions and server-side `service_role` admin queries.
--   2. Preserve strict security restrictions (`phone_otp_challenges` revoked
--      from client roles, `audit_events` append-only, HSN/SAC read-only).
--   3. Repair any missing/stale `profiles.active_business_id` and ensure all
--      existing `auth.users` have an active business & owner membership.
--   4. Reload PostgREST schema cache cleanly.
-- ============================================================================

-- 1. Schema & object privileges for Supabase roles (RLS governs tenant rows)
GRANT USAGE ON SCHEMA public TO postgres, anon, authenticated, service_role;

GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT ALL ON ALL ROUTINES IN SCHEMA public TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated;

-- Ensure future tables/sequences created in `public` also carry proper role grants
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT ALL ON SEQUENCES TO service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT ALL ON ROUTINES TO service_role;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO authenticated;

-- Re-assert strict client restrictions on sensitive/audit/master tables
DO $$
BEGIN
  IF to_regclass('public.phone_otp_challenges') IS NOT NULL THEN
    REVOKE ALL ON public.phone_otp_challenges FROM anon, authenticated;
  END IF;

  IF to_regclass('public.audit_events') IS NOT NULL THEN
    REVOKE UPDATE, DELETE, TRUNCATE ON public.audit_events FROM anon, authenticated;
  END IF;

  IF to_regclass('public.hsn_master') IS NOT NULL THEN
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.hsn_master FROM anon, authenticated;
    GRANT SELECT ON public.hsn_master TO anon, authenticated;
  END IF;

  IF to_regclass('public.sac_master') IS NOT NULL THEN
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.sac_master FROM anon, authenticated;
    GRANT SELECT ON public.sac_master TO anon, authenticated;
  END IF;

  IF to_regclass('public.hsn_sac_import_batches') IS NOT NULL THEN
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.hsn_sac_import_batches FROM anon, authenticated;
    GRANT SELECT ON public.hsn_sac_import_batches TO authenticated;
  END IF;
END $$;

-- 2. Activate pending email-matched client portal grants on signup inside handle_new_user()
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
  IF to_regclass('public.client_business_access') IS NOT NULL THEN
    UPDATE public.client_business_access
    SET user_id = new.id,
        access_status = CASE WHEN access_status = 'pending' THEN 'active' ELSE access_status END,
        updated_at = timezone('utc'::text, now())
    WHERE LOWER(client_email) = LOWER(new.email)
      AND (user_id IS NULL OR user_id = new.id)
      AND access_status IN ('active', 'pending');

    SELECT EXISTS (
      SELECT 1 FROM public.client_business_access
      WHERE user_id = new.id AND access_status = 'active'
    ) INTO v_has_pending_client;
  ELSE
    v_has_pending_client := FALSE;
  END IF;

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

-- 3. Repair existing profiles whose active_business_id is null or no longer valid
DO $$
DECLARE
  p RECORD;
  v_valid_biz UUID;
BEGIN
  FOR p IN
    SELECT au.id, au.email, au.raw_user_meta_data
    FROM auth.users au
  LOOP
    SELECT bm.business_id INTO v_valid_biz
    FROM public.business_members bm
    WHERE bm.user_id = p.id
      AND bm.is_active = TRUE
      AND bm.revoked_at IS NULL
    ORDER BY bm.created_at ASC
    LIMIT 1;

    IF v_valid_biz IS NOT NULL THEN
      INSERT INTO public.profiles (id, name, email, active_business_id)
      VALUES (
        p.id,
        COALESCE(p.raw_user_meta_data->>'full_name', p.raw_user_meta_data->>'name', SPLIT_PART(COALESCE(p.email, 'Owner'), '@', 1)),
        p.email,
        v_valid_biz
      )
      ON CONFLICT (id) DO UPDATE SET
        active_business_id = CASE
          WHEN public.profiles.active_business_id IS NULL OR NOT EXISTS (
            SELECT 1 FROM public.business_members bm2
            WHERE bm2.business_id = public.profiles.active_business_id
              AND bm2.user_id = p.id
              AND bm2.is_active = TRUE
              AND bm2.revoked_at IS NULL
          )
          THEN v_valid_biz
          ELSE public.profiles.active_business_id
        END,
        email = COALESCE(public.profiles.email, p.email),
        updated_at = timezone('utc'::text, now());
    END IF;
  END LOOP;
END $$;

-- 4. Notify PostgREST to reload schema and privilege cache immediately
NOTIFY pgrst, 'reload schema';
