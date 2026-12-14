# Phase 3: Email Invitation Delivery Configuration (Brevo)

**Provider Implementation:** `server/services/emailProvider.ts` (`BrevoEmailProvider`, with `ResendEmailProvider` fallback if configured, and `UnconfiguredEmailProvider`)  
**Policy:** **Email Invitations Only** — SMS / Phone OTP invitations are disabled (`EMAIL_ONLY_POLICY`).

---

## 1. Required Environment Variables

Add these **server-side only** variables to local `.env` (never commit `.env`) and Render environment variables (never prefix with `VITE_`):

```env
APP_BASE_URL=https://your-production-domain.com
BREVO_API_KEY=xkeysib-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
BREVO_SENDER_EMAIL=noreply@your-verified-sender.com
BREVO_SENDER_NAME=Bazaar-Guru
INVITATION_EXPIRY_HOURS=72
```

- `APP_BASE_URL` (falls back to `APP_URL`): Used by `resolveAppBaseUrl()` to build `${APP_BASE_URL}/?invite=<token>` without hardcoding domains.
- `BREVO_API_KEY`: Server-side Brevo transactional API key sent only in the `api-key` HTTP header to `https://api.brevo.com/v3/smtp/email`.
- `BREVO_SENDER_EMAIL` & `BREVO_SENDER_NAME`: Verified sender email and display name configured in Brevo.

---

## 2. Failure & Honest Reporting Behavior

- If `BREVO_API_KEY` or `BREVO_SENDER_EMAIL` (and `RESEND_API_KEY` fallback) is missing:
  - `UnconfiguredEmailProvider` becomes active.
  - Invitation creation persists the pending DB record cleanly with `delivery_status = 'skipped_unconfigured'` and returns `delivery.ok = false`, `delivery.configured = false` plus clear setup instructions.
  - Bazaar-Guru **never** fakes a "Sent" status or logs raw invitation tokens.
- If Brevo returns an error (`4xx`, `429`, or `>= 500`):
  - `delivery_status = 'delivery_failed'` is persisted on `business_invitations` along with `delivery_error` so the Team Members dashboard renders **Delivery Failed** and lets the owner click **Resend Invitation**.
