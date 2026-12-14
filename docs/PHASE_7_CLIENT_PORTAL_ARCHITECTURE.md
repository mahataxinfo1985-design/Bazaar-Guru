# Phase 7 Client Portal Architecture

- Dual interface preserving Bazaar-Guru's visual system:
  - **Internal Staff Collaboration Desk** (`StaffClientCollabView.tsx`, `/api/staff/clients/*`): Document requests, versioned upload inspection, review workflows, client-visible vs internal-only tasks/notes, and access management.
  - **Isolated External Client Portal** (`ClientPortalView.tsx`, `/api/portal/*`): Standalone workspace switcher scoped exclusively to `client_business_access` (`access_status = 'active'`).
- Realtime sync (`subscribeToBusinessPortalUpdates` in `src/services/portal/portalRealtime.ts`) subscribes strictly per `business_id` and cleans up channels upon business switch or logout.
