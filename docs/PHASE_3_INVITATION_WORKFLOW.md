# Phase 3: Team Invitation Lifecycle & Acceptance Workflow

**Project:** Bazaar-Guru (`invoicepro`)  
**Default Expiry:** `72 hours` (configurable via `INVITATION_EXPIRY_HOURS`, clamped `1..720`)

---

## 1. Invitation State Machine

| State | Entry Conditions | Permitted Transitions | Acceptance Allowed? |
|---|---|---|---|
| `pending` | Created with `expires_at = now + INVITATION_EXPIRY_HOURS`, `token_hash` | `accepted`, `expired`, `revoked`, `declined` | Yes (until `expires_at`) |
| `accepted` | Valid recipient accepted atomically via `accept_business_invitation_atomic` | Terminal | **No (409)** |
| `expired` | Past `expires_at` (auto-transitioned lazily on preview/list/accept) | `pending` *(only via owner/admin **Resend**, which rotates `token_hash` & refreshes expiry)* | **No (410)** |
| `revoked` | Cancelled by authorized owner/admin | Terminal | **No (410)** |
| `declined` | Declined by recipient | Terminal | **No (410)** |

### Delivery Tracking States (Separate from Lifecycle Status)
- `pending`: Created, delivery attempt starting.
- `sent`: Provider accepted message (`delivery.ok === true`). *(Note: provider acceptance does not prove recipient opened/read the email or SMS.)*
- `delivery_failed`: Provider configured but returned an error or network failure (`deliveryError` recorded for retry/Resend).
- `skipped_unconfigured`: Provider environment credentials absent; backend **never** simulates `sent`.

---

## 2. Duplicate & Token Rotation Policy

- **Duplicate Pending Guard:** Partial unique indexes (`uq_pending_email_invite`, `uq_pending_phone_invite`) plus `findPendingDuplicate()` reject duplicate pending invitations for the same `(business_id, email/phone)` with `409 DUPLICATE_PENDING_INVITATION`.
- **Token Rotation on Resend:** `POST /api/businesses/:businessId/invitations/:invitationId/resend` generates a brand-new 32-byte token, overwrites `token_hash`, extends `expires_at`, and re-dispatches notification — immediately invalidating all previously emailed/texted links.

---

## 3. End-to-End Acceptance Flow (`InviteAcceptancePage.tsx`)

1. Recipient opens `${APP_URL}/?invite=<rawToken>`.
2. Frontend calls `GET /api/invitations/:token/preview` (rate-limited, masked contact).
3. Unauthenticated or new users sign in or register via `AuthScreen` (`invite_token` passed in Supabase signup metadata so `handle_new_user()` trigger skips auto-provisioning an unrelated empty business).
4. Authenticated recipient verifies identity:
   - **Email invites:** backend requires signed-in `req.userEmail` exact case-insensitive match with `invited_email`.
   - **Phone invites:** recipient completes 6-digit SMS OTP send + verify (`POST .../phone-otp/send` -> `verify`) proving control of `invited_phone`.
5. `POST /api/invitations/:token/accept` runs `accept_business_invitation_atomic`, creates/reactivates membership, switches `profiles.active_business_id`, and returns `{ businessId, role, businessName }`.
6. Existing active members accepting safely preserve existing higher roles without duplicate rows.
