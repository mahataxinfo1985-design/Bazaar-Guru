# Phase 3 Prerequisite Verification Report

**Project:** Bazaar-Guru (`invoicepro`)  
**Verification Date:** 2026-12-14  
**Mode:** Direct Source Code, Config & Remote Endpoint Inspection

---

## 1. Phase 1 Foundation Verification

| Prerequisite | Status Locally | Verified Implementation Details | Notes / Gaps Addressed |
|---|---|---|---|
| **Canonical Role Definitions** | Verified | `src/types/workspace.ts` & `src/services/auth/rbacService.ts` define 9 canonical roles (`owner`, `admin`, `accountant`, `sales_manager`, `sales_staff`, `purchase_manager`, `inventory_manager`, `cashier`, `viewer`), `hasPermission`, `assertPermission`, `canManageRole`, `normalizeBusinessRole`. | Consistent across Express & SQL constraints. |
| **Backend Auth & RBAC Middleware** | Verified | `server/auth/authMiddleware.ts` enforces Bearer JWT (`401`), verifies `business_members` (`is_active = TRUE` and `revoked_at IS NULL`), removes `userId` fallback, attaches `req.businessRole`, and exposes `requirePermission(action, resource)`. | All Express business routers invoke `createAuthMiddleware` + `requirePermission`. |
| **Frontend Business Resolution** | Verified | `src/lib/db.ts` (`resolveActiveBusinessContext`, `BusinessResolutionError`) verifies `profiles.active_business_id` against `business_members` without `userId` fallback or auto-creation on error. | Cleanly blocks invalid or revoked business pointers. |
| **PostgreSQL RLS Migrations** | Prepared Locally / **Not Deployed Remotely** | `supabase/migrations/20261212` through `2026121404` harden `business_members`, `businesses`, `profiles`, `audit_events`, and tenant tables. | Live REST check still shows `PGRST205` remotely until operator executes migrations in Supabase. |

---

## 2. Phase 2 Shared Cloud Business & Switching Verification

Prior to implementing Phase 3, inspection identified two Phase 2 components still needing completion:
1. **Shared Cloud Snapshot Path (`server/routes/workspaceRoutes.ts:14-18`):** Previously keyed snapshots under `workspace-snapshots/${safeUser}/${safeBiz}.json` (isolated per user), preventing team members of the same business from reading/writing the same snapshot. **Action:** Updating `workspaceRoutes.ts` to key shared business snapshots by `workspace-snapshots/biz/${safeBiz}.json` (with safe read-fallback to legacy `${safeUser}/${safeBiz}.json`).
2. **Multi-Business & Business Switching Layer:** Previously missing `organizations` / `organization_members`, `/api/businesses` list/create/switch API endpoints, `switch_active_business` DB RPC, and UI business switcher. **Action:** Implementing these Phase 2 components first alongside `2026121501_phase2_organizations_and_multi_business.sql` before Phase 3 invitations.

---

## 3. Supabase Auth & External Provider Inspection

Checked live `GET /auth/v1/settings` on `https://lftbzabnaxvnhbamyhot.supabase.co` and inspected `.env`:
- **Email Auth (`external.email`):** `true` (`mailer_autoconfirm: false`).
- **Google OAuth (`external.google`):** `true`.
- **Phone Auth (`external.phone`):** `false` (`sms_provider: "twilio"` placeholder slot, disabled in Supabase Auth).
- **Email Delivery Credentials in `.env`:** None configured (`RESEND_API_KEY`, `SMTP_HOST`, `EMAIL_FROM` absent).
- **SMS Delivery Credentials in `.env`:** None configured (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` absent).

**Design Impact:** Real provider abstractions (`EmailProvider`, `SmsProvider`) will be built for Resend HTTP / Twilio REST cleanly, and unconfigured providers will return explicit configuration errors (`delivery_status = 'skipped_unconfigured'` / HTTP `503`) rather than simulating delivery.
