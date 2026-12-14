# Phase 2 & 3 API Reference

---

## 1. Multi-Business Context Endpoints (`/api/businesses`)

| Endpoint | Auth / Permission | Purpose |
|---|---|---|
| `GET /api/businesses` | Bearer JWT | Lists all businesses where the authenticated user holds an active, unrevoked membership. |
| `POST /api/businesses` | Bearer JWT | Intentionally creates a new business + owner membership + sets `profiles.active_business_id`. |
| `POST /api/businesses/switch` | Bearer JWT + active membership | Switches `profiles.active_business_id` to `{ businessId }` only if active membership exists (`403` otherwise). |

---

## 2. Team & Membership Endpoints (`/api/businesses/:businessId/*`)

All endpoints require Bearer JWT + verified membership matching `:businessId` (`TENANT_FORBIDDEN` on mismatch) + canonical permission on `'team'`.

| Endpoint | Permission | Description |
|---|---|---|
| `GET /api/businesses/:businessId/team` | `view` on `team` | Returns active/revoked `members`, sanitized `invitations`, and `assignableRoles` filtered by `canManageRole(actorRole, ...)`. |
| `GET /api/businesses/:businessId/invitations` | `view` on `team` | Lists business invitations (auto-expiring past-due pending rows). |
| `POST /api/businesses/:businessId/invitations` | `manage_users` on `team` | Creates single-use hashed-token invite (`email` or `phone`), blocks self-invite & duplicate pending (`409`), dispatches via provider, returns `{ invitation, delivery }`. |
| `POST /api/businesses/:businessId/invitations/:invitationId/resend` | `manage_users` on `team` | Rotates `token_hash` (invalidates prior links), extends `expires_at`, and retries delivery. |
| `DELETE /api/businesses/:businessId/invitations/:invitationId` | `manage_users` on `team` | Revokes pending invitation (`status = 'revoked'`). |
| `PATCH /api/businesses/:businessId/members/:memberId/role` | `manage_users` on `team` | Updates `business_members.role` subject to `canManageRole`, self-change block, and last-owner guard. |
| `DELETE /api/businesses/:businessId/members/:memberId` | `manage_users` on `team` | Revokes member access (`is_active = false`, `revoked_at`, clears `active_business_id`), enforcing last-owner & self-owner protection. |

---

## 3. Recipient Invitation Acceptance Endpoints (`/api/invitations/*`)

Protected against token enumeration with sliding-window IP rate limiting (`30 req/min`).

| Endpoint | Auth | Description |
|---|---|---|
| `GET /api/invitations/:token/preview` | Public (rate-limited) | Returns minimal metadata (`businessName`, `assignedRole`, `maskedContact`, `expiresAt`, `status`, `valid`); never returns secrets or raw addresses. |
| `POST /api/invitations/:token/phone-otp/send` | Bearer JWT | Dispatches 6-digit SMS OTP via configured `SmsProvider` (`503` if unconfigured, `429` on spam). |
| `POST /api/invitations/:token/phone-otp/verify` | Bearer JWT | Verifies 6-digit OTP against salted hash; enforces 5-attempt lockout & single-use. |
| `POST /api/invitations/:token/accept` | Bearer JWT | Verifies recipient email OR verified phone match and executes `accept_business_invitation_atomic` cleanly. |
| `POST /api/invitations/:token/decline` | Optional Bearer JWT | Marks pending invitation `declined`. |
