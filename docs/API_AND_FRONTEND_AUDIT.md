# API, Persistence & Frontend Audit (Phase 0)

**Project:** Bazaar-Guru (`invoicepro`)  
**Audit Date:** 2026-12-14  
**Mode:** Strict Read-Only Inspection of `server/`, `src/lib/`, `src/services/`, and `src/features/`

---

## 1. Backend Express API Audit (`server.ts` & `server/routes/*`)

Mounted routers in `server.ts`:
- `GET /api/health` (public health endpoint)
- `/api/workspace/*` (`server/routes/workspaceRoutes.ts`):
  - `GET /api/workspace/snapshot`
  - `PUT /api/workspace/snapshot`
  - `DELETE /api/workspace/snapshot`
  - Uses `requireAuth`. **Critical Team Bug:** Stores snapshot at `workspace-snapshots/${safeUser}/${safeBiz}.json` inside Supabase Storage (`business-documents`). Collaborating users on the same `businessId` get isolated snapshots. No role check on `PUT`/`DELETE` (a `viewer` can wipe the snapshot).
- `/api/hsn/*` & `/api/sac/*` (`hsnRoutes.ts`, `sacRoutes.ts`): HSN/SAC search and validation.
- `/api/*` (`server/routes/entityRoutes.ts`):
  - `POST /api/products`, `PUT /api/products/:id`, `POST /api/products/bulk-import`
  - `POST /api/invoices`, `POST /api/purchases`, `POST /api/quotations`, `POST /api/returns`, `POST /api/credit-notes`, `POST /api/debit-notes`
  - Uses `requireAuth` (tenant check only) + HSN/SAC validation.
  - **Missing APIs & Authorization:**
    - Zero endpoints for `organizations`, `businesses`, `invitations`, `members`, `roles`, `audit-events`, or `parties` (customers/branches/contacts).
    - `POST /api/invoices`, `/purchases`, etc. validate line items and echo payload, **but do not atomically persist invoices/stock/journals to Supabase Postgres in a DB transaction**.
    - Zero RBAC role checks (`admin`, `accountant`, `salesperson`, `viewer` all have identical access).
- `/api/backup/*` (`server/routes/backupRoutes.ts`): `.vyb` inspection, import, export. Requires auth; **lacks owner/admin role restriction** (`viewer` can trigger workspace `.vyb` import).

---

## 2. Frontend Persistence & Offline Coupling (`src/lib/db.ts`, `src/App.tsx`, `src/services/storage/idb.ts`)

Despite cloud sync helpers in `src/lib/db.ts`, `src/App.tsx` still executes an offline-first hybrid loop:
1. Operations (e.g., `handleSaveSalesInvoice` at `App.tsx:711-855`, `handleSaveParty` at `1137-1160`) write to IndexedDB (`idbPut`), enqueue outbox mutations (`enqueueMutation`), and execute **non-awaited** fire-and-forget Supabase calls (`upsertParty(...).catch(...)`, `upsertInvoice(...).catch(...)`).
2. `upsertInvoice` (`src/lib/db.ts:682-711`) executes three separate un-transactional calls (`upsert('invoices')` -> `delete('invoice_items')` -> `insert('invoice_items')`), creating data corruption risk under network failures or concurrent team edits.
3. `src/services/settings/numberingService.ts:50-100` reads/writes `numbering_sequences` in browser IndexedDB (`idbGetAll`/`idbPut`), guaranteeing duplicate document numbers across concurrent multi-user sessions.
4. `src/services/audit/auditTrailService.ts:1-49` reads/writes `audit_events` exclusively in IndexedDB — never querying or persisting to Supabase Postgres `public.audit_events`.
5. `src/services/parties/partyService.ts` computes `getAuthoritativePartyBalance` and `verifyCreditLimit` against IndexedDB stores rather than authoritative server/Postgres queries.

---

## 3. Frontend Components & Views Audit

| Component / File | Team Collaboration State | Customer Hierarchy State |
|---|---|---|
| `src/components/AuthScreen.tsx` | Supports Email/Password, Google OAuth, Magic Link, Reset Password. Missing Phone OTP and invite-acceptance landing state (`/invite/:token`). | N/A |
| `src/features/settings/SettingsView.tsx` | **Tab 7 (`Team & RBAC`)**: UI-only list & `Add User` modal (`handleAddTeamMember`, `handleRemoveTeamMember`) storing arbitrary objects in `settings.team` JSON. Hardcodes 8 roles (`ROLE_PERMISSIONS`) not aligned with SQL schema. **Tab 9 (`Security & Audit`)**: Displays signed-in email and password modal (`minLength=6` discrepancy vs `8` on signup); has no live team activity feed from Postgres. **No Business Switcher**. | N/A |
| `src/features/parties/PartiesView.tsx` | No RBAC conditional hiding (e.g., for `viewer`). | Displays flat `Customer` and `Supplier` cards only; no parent filter, customer group filter, branch sub-rows, or consolidated vs branch toggle. |
| `src/components/PartyModal.tsx` | No RBAC check. | Create-only modal for a flat party (1 name, 1 phone, 1 email, 1 GSTIN, 1 billing + 1 shipping address). Cannot edit existing customer, link `parentPartyId`, assign customer group, add branches, or add multiple contacts. |
| `src/components/modals/PartyLedgerModal.tsx` | No RBAC check. | Renders `buildPartyLedger` for a single flat `Party`. No branch selector or consolidated parent statement option. |
| `src/utils/gstEngine.ts` & invoice builder | Creates invoices using `parties.find(p => p.id === invoice.partyId)` flatly. | No branch-level GSTIN / billing vs shipping place-of-supply resolution from customer branches. |
