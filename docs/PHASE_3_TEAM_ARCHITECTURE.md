# Phase 2 & 3: Shared Cloud Workspace & Team Collaboration Architecture

**Project:** Bazaar-Guru (`invoicepro`)  
**Updated:** 2026-12-14  
**Scope:** Multi-Business Context Switching (Phase 2) + Authoritative Team Invitations, Membership & RBAC Collaboration (Phase 3)

---

## 1. Architecture Overview

1. **Multi-Business & Organizations (Phase 2):**
   - `public.organizations` and `public.organization_members` (`2026121501_phase2_organizations_and_multi_business.sql`) support multi-business grouping without altering existing solo accounts.
   - `server/routes/businessRoutes.ts` (`GET /api/businesses`, `POST /api/businesses`, `POST /api/businesses/switch`) and `public.switch_active_business(UUID)` allow an authenticated user to switch active business context (`profiles.active_business_id`) ONLY among businesses where they hold active, unrevoked membership.
   - **Shared Cloud Snapshot Key (`server/routes/workspaceRoutes.ts`):** Cloud workspace snapshots save to `workspace-snapshots/biz/${businessId}.json` (reading legacy `workspace-snapshots/${userId}/${businessId}.json` transparently as a fallback) so collaborators on the same business share state instead of writing isolated user copies.
2. **Real Team Collaboration (Phase 3):**
   - **Database Authoritative State:** `public.business_members` and `public.business_invitations` (`2026121502_phase3_team_invitations_and_otp.sql`) replace the legacy client-only `settings.team` JSON array.
   - **Canonical Role Alignment:** Uses `src/services/auth/rbacService.ts` (`CANONICAL_ROLES`, `canManageRole`, `ROLE_METADATA`). Invitations cannot assign `'owner'`, and admins cannot assign or alter `'owner'` / `'admin'`.
   - **Last-Owner Protection:** Enforced at both `TeamService` application logic AND PostgreSQL `BEFORE UPDATE OR DELETE` trigger (`trg_protect_last_business_owner`).
   - **Immediate Access Revocation:** Revoking a member marks `is_active = FALSE`, sets `revoked_at`, clears `profiles.active_business_id` if pointing to that business, and is immediately rejected (`403 MEMBERSHIP_REVOKED`) by `server/auth/authMiddleware.ts` and Postgres `is_business_member()`.

---

## 2. Security Guarantees

- **Zero Raw Token Persistence:** Cryptographically random tokens (`32` bytes `base64url`) are hashed with SHA-256 (`hashInvitationToken`) before persisting; `token_hash` is stripped from every API DTO.
- **Zero Plaintext OTP Storage:** 6-digit SMS OTPs are hashed with per-challenge random salts (`SHA-256(salt + ':' + otp + ':' + invitationId)`), never returned in JSON or logged.
- **Atomic Concurrency Guard:** `accept_business_invitation_atomic` uses `SELECT ... FOR UPDATE` row locking in PostgreSQL (and mutex serialization in test stores) to prevent race-condition duplicate memberships.
- **Cross-Business Tampering Guard:** `teamRoutes.ts` enforces `:businessId === req.businessId` and queries `memberId` / `invitationId` strictly scoped by `.eq('business_id', businessId)`.
