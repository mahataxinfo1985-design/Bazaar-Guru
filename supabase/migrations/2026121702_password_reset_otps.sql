-- Email-OTP password reset storage (server-side service-role access only)
CREATE TABLE IF NOT EXISTS public.password_reset_otps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  user_id UUID NOT NULL,
  otp_hash TEXT NOT NULL,
  otp_expires_at TIMESTAMPTZ NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  reset_token_hash TEXT,
  reset_token_expires_at TIMESTAMPTZ,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_password_reset_otps_email
  ON public.password_reset_otps (email);

ALTER TABLE public.password_reset_otps ENABLE ROW LEVEL SECURITY;

-- Restrict direct client/anon access: only service role / backend manages OTP records.
REVOKE ALL ON TABLE public.password_reset_otps FROM anon, authenticated;
GRANT ALL ON TABLE public.password_reset_otps TO service_role;
