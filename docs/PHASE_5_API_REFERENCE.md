# Phase 5 Customer Hierarchy API Reference

All endpoints require Bearer JWT (`createAuthMiddleware`), verified active business membership (`x-business-id`), and canonical RBAC permissions on `'customers'`.

- `GET /api/customers` — List customers with hierarchy summary counts, parent name, groups, branches, GSTIN counts (`view`).
- `POST /api/customers` — Create standalone, parent, or child customer (`create`).
- `GET /api/customers/:id` — Full detail bundle (party, parent, children, groups, branches, GST registrations, contacts) (`view`).
- `PATCH /api/customers/:id` — Update customer details & hierarchy attributes (`edit`).
- `DELETE /api/customers/:id?mode=deactivate|delete` — Deactivate or delete customer if unlinked (`delete_draft`).
- `GET /api/customers/:id/children` — List direct child customers (`view`).
- `PUT /api/customers/:id/parent` & `DELETE /api/customers/:id/parent` — Assign or remove parent relationship (`edit`).
- `GET/POST /api/customers/groups`, `PATCH /api/customers/groups/:groupId`, `POST/DELETE /api/customers/groups/:groupId/members` — Group & segment management.
- `GET/POST /api/customers/:id/branches`, `PATCH/DELETE /api/customers/:id/branches/:branchId` — Branch creation, update, and non-destructive archival.
- `GET/POST /api/customers/:id/gst-registrations`, `PATCH /api/customers/:id/gst-registrations/:regId` — Multi-GSTIN management.
- `GET/POST /api/customers/:id/contacts`, `PATCH /api/customers/:id/contacts/:contactId` — Contact management.
- `POST /api/customers/validate-gstin`, `GET /api/customers/migration-preview`, `POST /api/customers/import`, `GET /api/customers/export` — Utilities & structured import/export.
