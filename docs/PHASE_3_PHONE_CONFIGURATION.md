# Phase 3: Phone Invitations & SMS OTP Configuration

**Implementation:** `server/services/phoneOtpService.ts` (`TwilioSmsProvider` + `UnconfiguredSmsProvider`)  
**Current Project Status (Verified Live):**
- Supabase Auth `external.phone`: `false` (`sms_provider: "twilio"` unconfigured).
- `.env`: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` absent -> **SMS provider currently unconfigured**.

---

## 1. Required Environment Variables

Configure Twilio REST credentials on the Express server (and/or enable Twilio in Supabase Auth -> Providers -> Phone):

```env
TWILIO_ACCOUNT_SID=ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWILIO_AUTH_TOKEN=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWILIO_FROM_NUMBER=+14155550123
```

---

## 2. Phone Normalization & Security Controls

1. **E.164 Normalization (`normalizePhoneE164`):**
   - Accepts 10-digit Indian mobile numbers (`9876543210` / `09876543210` -> `+919876543210`) or full E.164 (`+[country][digits]`).
   - Enforced on backend & PostgreSQL check constraint (`^\+[1-9][0-9]{6,14}$`).
2. **Salted Hash OTP Storage (`phone_otp_challenges`):**
   - Cryptographic 6-digit OTP (`crypto.randomInt(100000, 1000000)`).
   - Stored ONLY as `SHA-256(salt + ':' + otp + ':' + invitationId)` with 16-byte random salt.
   - Client direct table access revoked (`REVOKE ALL ON public.phone_otp_challenges FROM anon, authenticated`).
3. **Abuse, Expiry & Brute-Force Protection:**
   - **Challenge TTL:** `10 minutes`.
   - **Attempt Limit:** Max `5` failed guesses per challenge -> locks (`429 OTP_LOCKED`).
   - **Send Rate Limiting:** 30-second resend cooldown + max `5` SMS dispatches per 15-minute window per invitation (`429 OTP_RATE_LIMITED`).
   - **Single-Use:** Marked `consumed_at` upon verification; OTP reuse rejected with `400 OTP_NOT_FOUND`.
   - **No Fake OTPs:** When `SmsProvider.isConfigured()` is `false`, `POST /phone-otp/send` returns `503 SMS_PROVIDER_NOT_CONFIGURED` cleanly without creating challenges or granting access.
