# Phase 5 Prerequisite Verification Report

**Project:** Bazaar-Guru (`invoicepro`)  
**Audit Date:** 2026-12-14  
**Mode:** Direct Source Inspection Prior to Phase 5 Implementation

---

## 1. Current Party & Transaction Architecture

| Component | Current Implementation Inspected | Limitations Before Phase 5 |
|---|---|---|
| **`public.parties` (`supabase/all_migrations.sql`)** | Single flat entity (`id`, `business_id`, `name`, `phone`, `email`, `gstin`, `billing_address`, `shipping_address`, `state`, `type`, `credit_limit`, `credit_period_days`, balances, `is_active`). | Zero `parent_party_id`, zero `customer_groups`, zero `customer_branches`, zero `party_gst_registrations`, zero `party_contacts`. |
| **`Party` & `EnhancedParty` (`src/types.ts`, `src/types/workspace.ts`)** | `Party` is minimal flat model synced by `src/lib/db.ts`. `EnhancedParty` exists only in TypeScript types with scalar `contactPerson?`, 1 billing + 1 shipping address details. | No multi-branch, multi-GSTIN, or multi-contact normalization. |
| **`PartiesView.tsx` & `PartyModal.tsx`** | Displays flat card grid by `customer` / `supplier`; `PartyModal` supports creation only of a flat party. | No edit mode, no customer detail page, no group filter, no hierarchy tree, no branch/GST/contact tabs. |
| **Ledger & Ageing (`partyLedger.ts`, `ageingService.ts`, `partyService.ts`)** | `buildPartyLedger` filters strictly by `inv.partyId === party.id`. `computeReceivablesPayablesAgeing` iterates flat `parties`. `verifyCreditLimit` checks local IndexedDB flat `party.id`. | Cannot calculate branch-level or consolidated parent ledgers (addressed cleanly in Phase 6 after Phase 5 data model is built). |
| **Vyapar Importer (`server/vyb/adapters/vyaparV111Adapter.ts`)** | Lists `'kb_party_groups'` in `MAPPED_TABLES` (`line 37`), yet `kb_names` loop (`lines 364-403`) never parses or maps customer groups or hierarchy. | Party group assignments from Vyapar `.vyb` backups were skipped silently. |
| **HSN / SAC Master (`server/routes/entityRoutes.ts`)** | Goods (HSN) and Services (SAC) classification validation active on products/invoices/imports. | Independent of party GSTIN; preserved cleanly and kept separate from customer GST registrations. |

---

## 2. Phase 1–4 Foundations Verification

- **Phase 1 (Security, Canonical RBAC, `authMiddleware.ts`, `resolveActiveBusinessContext`):** Implemented locally cleanly (`src/services/auth/rbacService.ts` covers `parties`, `customers`, `suppliers` permissions).
- **Phase 2 (Multi-Business Directory & Switching, Shared Snapshot Key):** Implemented locally in `businessRoutes.ts`, `workspaceRoutes.ts`, `App.tsx`, and `2026121501`.
- **Phase 3 (Real Team Collaboration, Invitations, OTP, Last-Owner Guard):** Implemented locally in `teamService.ts`, `teamRoutes.ts`, `SettingsView.tsx`, and `2026121502`.
- **Phase 4 Gap Noted:** Full per-module frontend permission guards across every screen & full Postgres transactional audit redesign were intentionally left for their own pass (minimal necessary audit calls exist via `/api/audit-events` and RBAC enforcement is active on all backend routes). Phase 5 routes will follow Phase 1–3 Express security (`createAuthMiddleware` + `requirePermission`) and Postgres RLS conventions strictly.
- **Remote Database Status:** Ordered SQL migrations remain prepared locally and unexecuted on remote Supabase (`PGRST205` across base tables), requiring unified chronological deployment.
