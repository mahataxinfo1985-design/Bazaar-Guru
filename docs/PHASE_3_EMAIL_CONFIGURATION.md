# Phase 3: Email Invitation Delivery Configuration

**Provider Implementation:** `server/services/emailProvider.ts` (`ResendEmailProvider` + `UnconfiguredEmailProvider`)  
**Current Server Configuration Status:** **Not Configured** in `.env` (`RESEND_API_KEY` and `EMAIL_FROM` absent)

---

## 1. Required Environment Variables

Add these **server-side only** variables to `.env` / Render environment (never prefix with `VITE_`):

```env
APP_URL=https://your-production-domain.com
RESEND_API_KEY=re_xxxxxxxxxxxxxxxxxxxxxxxxxxxxx
EMAIL_FROM="Bazaar-Guru <invites@your-verified-domain.com>"
INVITATION_EXPIRY_HOURS=72
```

- `APP_URL`: Used by `resolveAppBaseUrl()` to build `${APP_URL}/?invite=<token>` without hardcoding `localhost` or fixed domains.
- `RESEND_API_KEY` + `EMAIL_FROM`: Verified sender domain in Resend (`https://resend.com/domains`).

---

## 2. Failure & Honest Reporting Behavior

- If `RESEND_API_KEY` or `EMAIL_FROM` is missing:
  - `UnconfiguredEmailProvider` is active.
  - Invitation creation persists the pending DB record cleanly with `delivery_status = 'skipped_unconfigured'` and returns `delivery.ok = false`, `delivery.configured = false` plus explicit instructions.
  - Bazaar-Guru **never** fakes a "Sent" badge or logs raw invitation tokens.
- If Resend returns HTTP `429` or `>= 500`:
  - `delivery_status = 'delivery_failed'`, `retryable = true`, error message saved on `delivery_error` for operator visibility and safe retry via **Resend**.
