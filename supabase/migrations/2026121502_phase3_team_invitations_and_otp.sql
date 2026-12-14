-- ============================================================================
-- BAZAAR-GURU MIGRATION: PHASE 3 TEAM INVITATIONS, PHONE OTP & LAST-OWNER GUARD
-- Migration: 2026121502_phase3_team_invitations_and_otp.sql
-- Purpose:
--   1. Create `business_invitations` (hashed single-use tokens, expiry, delivery tracking).
--   2. Create `phone_otp_challenges` (hashed OTP verification challenges with attempt limits).
--   3. Add DB trigger `trg_protect_last_business_owner` preventing accidental last-owner loss.
--   4. Add atomic `accept_business_invitation` SQL RPC with FOR UPDATE concurrency lock.
-- Rollback Guidance:
--   - Drop RPCs, triggers, `phone_otp_challenges`, and `business_invitations`.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.business_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  invited_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  invited_name TEXT,
  invited_email TEXT,
  invited_phone TEXT,
  invitation_method TEXT NOT NULL CHECK (invitation_method IN ('email', 'phone')),
  assigned_role TEXT NOT NULL CHECK (
    assigned_role IN (
      'admin', 'accountant', 'sales_manager', 'sales_staff',
      'purchase_manager', 'inventory_manager', 'cashier', 'viewer'
    )
  ),
  token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'expired', 'revoked', 'declined')) DEFAULT 'pending',
  delivery_status TEXT NOT NULL CHECK (delivery_status IN ('pending', 'sent', 'delivery_failed', 'skipped_unconfigured')) DEFAULT 'pending',
  delivery_provider TEXT,
  delivery_error TEXT,
  delivery_attempts INTEGER NOT NULL DEFAULT 0,
  last_sent_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ,
  accepted_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  revoked_at TIMESTAMPTZ,
  revoked_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  declined_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT chk_invitation_target CHECK (
    (invitation_method = 'email' AND invited_email IS NOT NULL AND BTRIM(invited_email) <> '')
    OR
    (invitation_method = 'phone' AND invited_phone IS NOT NULL AND invited_phone ~ '^\+[1-9][0-9]{6,14}$')
  )
);

-- Prevent duplicate active pending invitations per contact per business
CREATE UNIQUE INDEX IF NOT EXISTS uq_pending_email_invite
  ON public.business_invitations (business_id, LOWER(invited_email))
  WHERE status = 'pending' AND invited_email IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_pending_phone_invite
  ON public.business_invitations (business_id, invited_phone)
  WHERE status = 'pending' AND invited_phone IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_business_invitations_biz_status
  ON public.business_invitations (business_id, status, expires_at);

CREATE TABLE IF NOT EXISTS public.phone_otp_challenges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invitation_id UUID NOT NULL REFERENCES public.business_invitations(id) ON DELETE CASCADE,
  phone_e164 TEXT NOT NULL CHECK (phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  otp_hash TEXT NOT NULL,
  otp_salt TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  consumed_at TIMESTAMPTZ,
  verified_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_phone_otp_invitation
  ON public.phone_otp_challenges (invitation_id, created_at DESC);

ALTER TABLE public.business_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.phone_otp_challenges ENABLE ROW LEVEL SECURITY;

-- Invitations RLS: owner or admin of business may view/create/revoke (raw tokens never stored here anyway)
DROP POLICY IF EXISTS "invitations_select_admin" ON public.business_invitations;
DROP POLICY IF EXISTS "invitations_insert_admin" ON public.business_invitations;
DROP POLICY IF EXISTS "invitations_update_admin" ON public.business_invitations;

CREATE POLICY "invitations_select_admin"
  ON public.business_invitations FOR SELECT TO authenticated
  USING (
    public.has_business_role(business_id, ARRAY['owner', 'admin'])
  );

CREATE POLICY "invitations_insert_admin"
  ON public.business_invitations FOR INSERT TO authenticated
  WITH CHECK (
    invited_by = auth.uid()
    AND status = 'pending'
    AND (
      public.is_business_owner(business_id)
      OR (public.has_business_role(business_id, ARRAY['admin']) AND assigned_role <> 'admin')
    )
  );

CREATE POLICY "invitations_update_admin"
  ON public.business_invitations FOR UPDATE TO authenticated
  USING (public.has_business_role(business_id, ARRAY['owner', 'admin']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'admin']));

-- Revoke all direct client access to OTP hashes; backend service_role handles OTP verification
REVOKE ALL ON public.phone_otp_challenges FROM anon, authenticated;

-- Last-Owner Protection Trigger on public.business_members
CREATE OR REPLACE FUNCTION public.protect_last_business_owner()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_remaining_owners INTEGER;
BEGIN
  IF OLD.role = 'owner' AND OLD.is_active = TRUE THEN
    IF TG_OP = 'DELETE'
       OR (TG_OP = 'UPDATE' AND (NEW.is_active = FALSE OR NEW.revoked_at IS NOT NULL OR NEW.role <> 'owner')) THEN
      SELECT COUNT(*) INTO v_remaining_owners
      FROM public.business_members bm
      WHERE bm.business_id = OLD.business_id
        AND bm.role = 'owner'
        AND bm.is_active = TRUE
        AND bm.revoked_at IS NULL
        AND bm.id <> OLD.id;

      IF v_remaining_owners = 0 THEN
        RAISE EXCEPTION 'LAST_OWNER_PROTECTED: Business (%) cannot be left without an active owner.', OLD.business_id;
      END IF;
    END IF;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_last_business_owner ON public.business_members;
CREATE TRIGGER trg_protect_last_business_owner
  BEFORE UPDATE OR DELETE ON public.business_members
  FOR EACH ROW EXECUTE FUNCTION public.protect_last_business_owner();

-- Atomic Single-Use Invitation Acceptance RPC (executed by backend with verified identity)
CREATE OR REPLACE FUNCTION public.accept_business_invitation_atomic(
  p_token_hash TEXT,
  p_user_id UUID,
  p_user_email TEXT,
  p_verified_phone TEXT
)
RETURNS TABLE(business_id UUID, assigned_role TEXT, invitation_id UUID)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_inv public.business_invitations%ROWTYPE;
  v_existing_member public.business_members%ROWTYPE;
BEGIN
  SELECT * INTO v_inv
  FROM public.business_invitations
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_NOT_FOUND';
  END IF;

  IF v_inv.status = 'accepted' THEN
    RAISE EXCEPTION 'INVITATION_ALREADY_ACCEPTED';
  ELSIF v_inv.status = 'revoked' THEN
    RAISE EXCEPTION 'INVITATION_REVOKED';
  ELSIF v_inv.status = 'declined' THEN
    RAISE EXCEPTION 'INVITATION_DECLINED';
  ELSIF v_inv.status <> 'pending' THEN
    RAISE EXCEPTION 'INVITATION_NOT_PENDING';
  END IF;

  IF v_inv.expires_at <= timezone('utc'::text, now()) THEN
    UPDATE public.business_invitations
    SET status = 'expired', updated_at = timezone('utc'::text, now())
    WHERE id = v_inv.id;
    RAISE EXCEPTION 'INVITATION_EXPIRED';
  END IF;

  IF v_inv.invitation_method = 'email' THEN
    IF p_user_email IS NULL OR LOWER(BTRIM(p_user_email)) <> LOWER(BTRIM(v_inv.invited_email)) THEN
      RAISE EXCEPTION 'IDENTITY_EMAIL_MISMATCH';
    END IF;
  ELSIF v_inv.invitation_method = 'phone' THEN
    IF p_verified_phone IS NULL OR BTRIM(p_verified_phone) <> BTRIM(v_inv.invited_phone) THEN
      RAISE EXCEPTION 'IDENTITY_PHONE_MISMATCH';
    END IF;
  END IF;

  -- Create or re-activate membership without overwriting existing higher owner role
  SELECT * INTO v_existing_member
  FROM public.business_members bm
  WHERE bm.business_id = v_inv.business_id
    AND bm.user_id = p_user_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing_member.is_active = TRUE AND v_existing_member.revoked_at IS NULL THEN
      UPDATE public.business_invitations
      SET status = 'accepted',
          accepted_at = timezone('utc'::text, now()),
          accepted_by = p_user_id,
          updated_at = timezone('utc'::text, now())
      WHERE id = v_inv.id;
      RETURN QUERY SELECT v_inv.business_id, v_existing_member.role, v_inv.id;
      RETURN;
    END IF;

    UPDATE public.business_members
    SET role = CASE WHEN v_existing_member.role = 'owner' THEN 'owner' ELSE v_inv.assigned_role END,
        is_active = TRUE,
        revoked_at = NULL,
        revoked_by = NULL,
        invited_by = v_inv.invited_by,
        updated_at = timezone('utc'::text, now())
    WHERE id = v_existing_member.id;
  ELSE
    INSERT INTO public.business_members (business_id, user_id, role, is_active, invited_by)
    VALUES (v_inv.business_id, p_user_id, v_inv.assigned_role, TRUE, v_inv.invited_by);
  END IF;

  UPDATE public.business_invitations
  SET status = 'accepted',
      accepted_at = timezone('utc'::text, now()),
      accepted_by = p_user_id,
      updated_at = timezone('utc'::text, now())
  WHERE id = v_inv.id;

  UPDATE public.profiles
  SET active_business_id = v_inv.business_id,
      updated_at = timezone('utc'::text, now())
  WHERE id = p_user_id;

  RETURN QUERY SELECT v_inv.business_id, v_inv.assigned_role, v_inv.id;
END;
$$;

REVOKE ALL ON FUNCTION public.accept_business_invitation_atomic(TEXT, UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.accept_business_invitation_atomic(TEXT, UUID, TEXT, TEXT) TO service_role;
