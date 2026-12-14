# Phase 7 Client Access Model

- **Strict Identity Boundary**: External clients reside exclusively in `public.client_business_access` (`client_viewer`, `client_uploader`, `client_approver`) and are NEVER placed inside internal `public.business_members`.
- `/api/portal/*` uses JWT authentication (`requireAuthentication`) + `assertActiveClient()` and never grants access to internal sales/purchase/ledger/banking routes.
- Internal CA firm staff access uses `business_members` plus optional `public.staff_client_assignments` (`is_portal_authorized_staff()`), preventing unassigned staff from inspecting restricted client engagement workspaces.
- Access revocation sets `access_status = 'revoked'` + `revoked_at` and rejects future client portal & storage requests immediately (`403 CLIENT_ACCESS_DENIED`).
