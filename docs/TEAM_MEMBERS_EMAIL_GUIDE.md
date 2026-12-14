# Bazaar-Guru: Team Members Management (Email-Only)

## 1. Architecture & UI Summary

- **Dedicated Dashboard:** `src/features/team/TeamMembersView.tsx` (accessible via the **Team Members** sidebar item and the user profile menu).
- **Compact Invite Dialog:** `src/components/modals/AddMemberModal.tsx` (`+ Add Member` button) requiring ONLY:
  1. **Full Name**
  2. **Email Address**
  3. **Role** (`admin`, `accountant`, `sales_manager`, `sales_staff`, `purchase_manager`, `inventory_manager`, `cashier`, `viewer` — `owner` cannot be invited).
- **Zero Technical Inputs:** Users never enter Supabase Auth UUIDs, Business UUIDs, or database IDs in Team Management or Client Collaboration (`src/features/portal/StaffClientCollabView.tsx`).
- **Email-Only Enforcement:** `POST /api/businesses/:businessId/invitations` and `server/services/teamService.ts` enforce `EMAIL_ONLY_POLICY` (SMS/phone OTP routes are disabled).

## 2. Brevo Email Integration

- Implemented in `server/services/emailProvider.ts` (`BrevoEmailProvider`).
- Generates both branded HTML and plain-text email templates via `renderInvitationEmailTemplate()` containing business name, inviter identity, recipient name, role badge, secure acceptance URL (`${APP_BASE_URL}/?invite=<rawToken>`), and expiry timestamp.
- Only the SHA-256 hash (`token_hash`) is stored in `business_invitations`; raw tokens are never logged or stored in PostgreSQL.
- Endpoints `POST /api/businesses/:businessId/invitations` and `POST /api/businesses/:businessId/invitations/:invitationId/resend` are rate-limited cleanly (`20` requests per 60s window per IP).

## 3. Database Migration & Backfill

Prepared migration file:
- `supabase/migrations/2026121601_team_members_email_only_and_backfill.sql`
  - Idempotently creates businesses, `'owner'` rows in `business_members`, and `profiles.active_business_id` for pre-existing `auth.users` missing an active business.
  - Makes `client_business_access.user_id` nullable and indexes `(business_id, client_email)` so external client portal access can be granted purely by Name + Email.
  - Auto-links pending client access records inside `handle_new_user()` when an invited external client signs up.

> **Note:** Check whether all migrations in `supabase/migrations/` have been applied to the remote Supabase project before using team collaboration and client portal workflows in production.
