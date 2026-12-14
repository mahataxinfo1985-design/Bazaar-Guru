# Bazaar-Guru: Mobile Application Phase M0 Audit & Architecture Plan
## Expo + React Native (Android & iOS) | Shared Express Backend & Supabase PostgreSQL

**Audit Date:** December 14, 2026  
**Scope:** Complete repository audit, backend & live database readiness verification, web-to-mobile feature inventory, code-reuse separation (`pure TS` vs `browser/IDB-coupled`), cross-device synchronization readiness analysis, and incremental implementation roadmap (`M1`–`M8`).  
**Web Preservation Guarantee:** Zero modifications made to the existing React 19 + Vite 6 + Tailwind v4 web UI (`src/features/*`, `src/components/*`).

---

## 1. Executive Readiness & Live Database Findings

### 1.1 Verified Current Architecture
- **Web Frontend:** React `^19.0.1`, TypeScript `~5.8.2`, Vite `^6.2.3`, Tailwind CSS v4 (`@tailwindcss/vite`), Motion (`motion ^12.23.24`), `lucide-react`, JS/Canvas PDF & Excel exports (`jspdf`, `html2canvas-pro`, `xlsx`, `qrcode`), IndexedDB (`idb ^8.0.4`).
- **Backend API:** Node.js (`>=22.13.0`) + Express `^4.21.2` (`server.ts`, compiled cleanly to `dist/server.cjs`) serving Vite/static web assets + `/api/*` REST routes.
- **Database, Auth, Realtime & Storage:** Supabase (`@supabase/supabase-js ^2.108.2`), `https://lftbzabnaxvnhbamyhot.supabase.co`.
- **Transactional Email:** Brevo (`server/services/emailProvider.ts`, `BrevoEmailProvider`, email-only team invitations).

### 1.2 Verified Live Supabase Project State (`lftbzabnaxvnhbamyhot`)
Direct read-only inspection via `@supabase/supabase-js` confirmed:
1. **PostgreSQL Privilege Error (`42501: permission denied for table ...`)**: All 20 existing tables (`profiles`, `businesses`, `business_members`, `business_invitations`, `parties`, `items`, `invoices`, `expenses`, `accounts`, `journal_entries`, `payment_vouchers`, `stock_movements`, `customer_groups`, `customer_branches`, `party_gst_registrations`, `party_contacts`, `hsn_master`, `sac_master`, `audit_events`, etc.) currently lack `GRANT` privileges for `authenticated` and `service_role`, causing both frontend queries (`DATABASE_ERROR`) and Express backend `getSupabaseAdmin()` lookups to fail (`503`/`403`).
2. **Unapplied Phase 4 & Phase 7 Tables (`404 PGRST205`)**: `document_number_sequences`, `idempotency_keys`, `client_business_access`, `staff_client_assignments`, `document_requests`, `client_documents`, `portal_tasks`, `portal_comments`, and `portal_notifications` are not yet present in the remote schema cache.
3. **Missing SQL Helper Functions (`42883`) Fixed in Repo**: `20261215025` and `2026121505` referenced `public.is_business_admin_or_owner(UUID)` and `public.has_business_permission(UUID, TEXT, TEXT)`, which were missing prior to commit `d8cf681`. Both functions are now defined in `supabase/migrations/2026121402_phase1_security_definer_helpers_and_membership_rls.sql` and bundled with `2026121602_grant_table_privileges_and_verify.sql` inside **`supabase/RUN_IN_SUPABASE_SQL_EDITOR.sql`**.

> **Required Manual Action (Blocker #0):** Execute `supabase/RUN_IN_SUPABASE_SQL_EDITOR.sql` once in **Supabase Dashboard → SQL Editor** and confirm `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME`, and `APP_BASE_URL` are set on **Render**.

---

## 2. Complete Web Feature Inventory & Mobile Readiness Matrix

| Feature | Web Frontend (`src/`) | Backend API (`server/`) & Client Services | Database Tables & Storage | Business Logic / Calculation Engine | RBAC Scope (`rbacService.ts`) | Existing Automated Tests | Mobile Implementation Notes |
|---|---|---|---|---|---|---|---|
| **Auth, OAuth, Onboarding & Session** | `AuthScreen.tsx`, `LandingPage.tsx`, `App.tsx` | Supabase Auth (`src/lib/supabase.ts`), `authMiddleware.ts` | `auth.users`, `public.profiles` | JWT verification, `handle_new_user()` | Public + Authenticated | `tests/phase1_security_and_rbac.test.ts`, `tests/e2e_production_readiness.test.ts` | Mobile uses `expo-secure-store` for Supabase session + Google OAuth deep-link PKCE redirect; no `localStorage`. |
| **Multi-Business Selector & Switching** | `App.tsx` (header workspace menu) | `server/routes/businessRoutes.ts` (`/api/businesses`, `/switch`), `teamClientService.ts` | `businesses`, `business_members`, `organizations`, `organization_members`, `profiles.active_business_id` | Server-verified membership (`defaultMembershipResolver`) | Active membership required | `tests/phase2_and_phase3_team_collaboration.test.ts` | Native business switcher modal/sheet; persists active selection in DB via `POST /api/businesses/switch`, never `userId` fallback. |
| **Dashboard & KPI Summary** | `src/features/dashboard/DashboardView.tsx` | Aggregates loaded invoices, parties, items, accounts | `invoices`, `parties`, `items`, `accounts`, `payment_vouchers` | `financialReports.ts`, `decimal.ts`, `ageingService.ts` | Authenticated business member | `tests/phase4_inventory_reports.test.ts`, `tests/e2e_production_readiness.test.ts` | Needs lightweight `GET /api/dashboard/summary` or paginated TanStack queries so mobile avoids downloading entire workspace blobs. |
| **Sales Invoices & Credit Notes** | `CreateSalesInvoiceView.tsx`, `SalesRegisterView.tsx`, `ReturnModal.tsx` | `/api/invoices`, `/api/credit-notes`, `/api/returns`, `/api/sequences/next` (`entityRoutes.ts`, `sequenceRoutes.ts`); client currently also calls `src/lib/db.ts` + snapshot | `invoices`, `invoice_items`, `document_number_sequences`, `idempotency_keys`, `stock_movements`, `journal_entries` | `gstEngine.ts`, `decimal.ts`, `journalEngine.ts`, `valuationService.ts` | `sales` (`view`, `create`, `edit`, `cancel`, `export`) | `src/utils/gstEngine.test.ts`, `tests/hsn_master_validation.test.ts`, `tests/phase4_concurrency_and_audit.test.ts` | **Gap:** Wire `POST /api/invoices` directly to `create_invoice_atomic` / relational persistence so mobile & desktop share identical atomic commits. Add barcode scan → add line item. |
| **Purchase Bills & Debit Notes** | `CreatePurchaseBillView.tsx`, `PurchaseRegisterView.tsx`, `ReturnModal.tsx` | `/api/purchases`, `/api/debit-notes` (`entityRoutes.ts`), `src/lib/db.ts` | `invoices`, `invoice_items`, `stock_movements`, `inventory_layers`, `journal_entries` | `gstEngine.ts`, `journalEngine.ts`, `valuationService.ts` | `purchases` (`view`, `create`, `edit`, `cancel`, `export`) | `tests/accounting_engine.test.ts`, `tests/hsn_master_validation.test.ts` | Mobile adds camera capture of physical supplier bill → private `business-documents` bucket via signed upload/URL. |
| **Products, Services & HSN/SAC Master** | `InventoryView.tsx`, `ProductModal.tsx`, `ItemModal.tsx`, `HsnSelector.tsx` | `/api/hsn/*`, `/api/sac/*`, `/api/products`, `/api/products/:id`, `/api/products/bulk-import` | `items`, `hsn_master`, `sac_master`, `hsn_sac_import_batches` | `hsnRepository.ts` (exact 21,935 HSN + 681 SAC string matching) | `inventory` (`view`, `create`, `edit`, `export`) | `tests/hsn_master_validation.test.ts` | **Gap:** Make `PUT /api/products/:id` persist directly to `public.items` in addition to `POST /api/products`. Mobile adds camera barcode scanner (`expo-camera`) for SKU/barcode lookup & invoice entry. |
| **Inventory, Stock Movements & Godowns** | `InventoryView.tsx`, `StockAdjustmentModal.tsx`, `StockTransferModal.tsx` | `stockMovementService.ts`, `valuationService.ts`, `warehouseService.ts`, `adjustmentService.ts`, `batchService.ts` | `warehouses`, `stock_movements`, `inventory_layers`, `product_batches`, `stock_transfers`, `stock_adjustments` | WAC & FIFO valuation (`valuationService.ts`) | `inventory` (`view`, `create`, `edit`, `post`) | `tests/phase4_inventory_reports.test.ts`, `tests/phase6_business_workspace.test.ts` | **Gap:** Currently `stockMovementService.ts` writes IDB + `App.tsx` snapshot. Must expose relational server endpoints for adjustments/transfers & derive stock server-side. |
| **Parties & Customer Hierarchy** | `PartiesView.tsx`, `PartyModal.tsx`, `CustomerDetailModal.tsx`, `PartyLedgerModal.tsx` | `/api/customers/*` (`customerRoutes.ts`, `customerHierarchyService.ts`), `partyService.ts`, `src/lib/db.ts` | `parties`, `customer_groups`, `customer_group_members`, `customer_branches`, `party_gst_registrations`, `party_contacts` | Parent/child depth-1 validation, GSTIN state-code validation, duplicate checks | `parties`, `customers`, `suppliers` | `tests/phase5_customer_hierarchy.test.ts`, `tests/phase6_business_workspace.test.ts` | Backend hierarchy REST API is rich and ready (`customerRoutes.ts`); mobile can query `/api/customers/*` directly. |
| **Payments, Banking, Transfers & Cheques** | `BankingView.tsx`, `ReceiptVoucherModal.tsx`, `PaymentOutModal.tsx`, `BankAccountModal.tsx`, `FundTransferModal.tsx`, `ChequeActionModal.tsx`, `StatementImportModal.tsx` | `bankAccountService.ts`, `fundTransferService.ts`, `chequeService.ts`, `reconciliationService.ts`, `statementImportService.ts`, `cashBankBookService.ts` | `bank_accounts`, `cash_accounts`, `fund_transfers`, `cheque_records`, `payment_vouchers`, `payment_allocations`, `bank_statements`, `bank_statement_lines`, `bank_reconciliations` | FIFO receipt/payment allocation (`journalEngine.ts`), BRS matching | `banking` (`view`, `create`, `edit`, `post`) | `tests/phase3_banking.test.ts` | Extract `cashBankBookService.ts` away from IDB; move atomic voucher posting + FIFO allocation into backend routes with `Idempotency-Key`. |
| **Expenses** | `ExpensesView.tsx`, `ExpenseModal.tsx` | `src/lib/db.ts` (`fetchExpenses`, `upsertExpense`), `journalEngine.ts` | `expenses`, `journal_entries`, `journal_lines` | Expense JE posting & ITC tracking | `expenses` (`view`, `create`, `edit`, `post`) | `tests/accounting_engine.test.ts` | Mobile captures receipt photo via `expo-camera` and uploads privately to `business-documents`. |
| **Accounting, Ledgers & Hierarchical Ageing** | `AccountingView.tsx`, `AccountModal.tsx`, `JournalVoucherModal.tsx`, `AccountLedgerModal.tsx` | `/api/accounting/hierarchy/*` (`accountingHierarchyRoutes.ts`), `journalEngine.ts`, `hierarchicalLedger.ts`, `periodService.ts` | `accounts`, `journal_entries`, `journal_lines`, `accounting_periods`, `invoices`, `payment_vouchers` | Double-entry $Dr == Cr$, FY lock enforcement, zero-double-counting consolidated receivables | `accounting` (`view`, `create`, `edit`, `post`) | `tests/accounting_engine.test.ts`, `tests/phase6_hierarchical_accounting.test.ts` | `accountingHierarchyRoutes.ts` already provides consolidated/child/branch ledger & ageing endpoints over Supabase. |
| **GST & Financial Reports** | `ReportsView.tsx` | `financialReports.ts`, `ageingService.ts`, `exportHelpers.ts` | Computed from relational ledgers & invoices | P&L, Balance Sheet, Trial Balance, Cash Flow, GSTR-1/3B summaries | `reports` (`view`, `export`) | `tests/phase4_inventory_reports.test.ts`, `tests/phase6_hierarchical_accounting.test.ts` | Reuse `financialReports.ts` & `ageingService.ts` directly; replace browser Blob `exportHelpers.ts` with `expo-file-system` + `expo-sharing`. |
| **PDF Preview, Print, UPI QR & Sharing** | `DocumentViewerModal.tsx`, `PaymentVoucherPrintModal.tsx` | `pdfGenerator.ts` (`jsPDF`), `upiQr.ts`, `fonts.ts` | Reads active invoice/profile | `buildUpiPaymentUri()`, GST tax breakdown | Inherited from Sales/Banking | Covered in `npm run build` & `tests/e2e_production_readiness.test.ts` | `jsPDF` + DOM canvas cannot run directly in RN. Mobile uses `expo-print` (HTML→PDF matching all 6 Bazaar-Guru themes + embedded UPI SVG QR) + `expo-sharing`. |
| **Team Members (Email-Only via Brevo)** | `TeamMembersView.tsx`, `AddMemberModal.tsx`, `InviteAcceptancePage.tsx`, `SettingsView.tsx` (Tab 7) | `/api/businesses/:id/team`, `/invitations`, `/invitations/:id/resend`, `/api/invitations/:token/*` (`teamRoutes.ts`, `teamService.ts`, `emailProvider.ts`) | `business_members`, `business_invitations`, `audit_events` | Crypto token hashing, rate limiting, last-owner guard, `EMAIL_ONLY_POLICY`, Brevo HTML+text template | `team` (`view`, `manage_users`) | `tests/team_members_email_only.test.ts`, `tests/phase2_and_phase3_team_collaboration.test.ts` | Fully backend-driven and mobile-ready! Add deep-link route `bazaarguru://invite?token=...` & universal link mapping to `InviteAcceptancePage`. |
| **Client Collaboration & Client Portal** | `StaffClientCollabView.tsx`, `ClientPortalView.tsx` | `/api/staff/clients/*`, `/api/portal/*` (`clientPortalRoutes.ts`, `clientPortalService.ts`), `portalRealtime.ts` | `client_business_access`, `staff_client_assignments`, `document_requests`, `client_documents`, `portal_tasks`, `portal_comments`, `portal_notifications`, private bucket `client-portal-documents` | Strict staff vs client boundary, SHA-256 checksums, 120s signed URLs, visibility filtering | `documents` / `client_business_access` | `tests/phase7_client_portal.test.ts` | Mobile integrates `expo-camera` / `expo-document-picker` upload to `/api/portal/documents` & signed download viewing. |
| **Settings, Numbering & Backups** | `SettingsView.tsx` (10 tabs) | `settingsService.ts`, `/api/sequences/*`, `/api/backup/*` (`backupRoutes.ts`, `vyb/*`), `/api/audit-events` | `businesses`, `document_number_sequences`, `audit_events`, `vyb_id_mappings`, `backup_history` | CompleteBusinessSettings, monotonic sequences, `.invbak`/`.json`/`.vyb` | `settings` (`view`, `manage_settings`), `audit` (`view`) | `tests/vyb_import_export.test.ts`, `tests/unified_backup_manager.test.ts` | **Gap:** Move `settingsService.ts` from IDB/`localStorage` fallback to authoritative `businesses.settings_payload` column / API endpoint so settings sync between web & mobile. |

---

## 3. Critical Blockers & Cross-Device Synchronization Architecture Assessment

Inspecting `src/App.tsx`, `src/lib/db.ts`, `server/routes/workspaceRoutes.ts`, and `server/routes/entityRoutes.ts` surfaced **5 critical architectural items** that MUST be cleanly resolved as part of the mobile rollout (without breaking web):

1. **Snapshot Blob Overwrites vs. Relational Single Source of Truth (HIGH RISK FOR MULTI-DEVICE)**
   - **Current State:** `App.tsx` still calls `flushWorkspaceSnapshot()` (`PUT /api/workspace/snapshot`), which uploads an entire JSON snapshot (`workspace-snapshots/biz/<businessId>.json`) to Supabase Storage, while `src/lib/db.ts` also upserts some individual rows directly from the browser (`parties`, `items`, `invoices`, `expenses`) and stores state in browser `idb.ts`.
   - **Multi-Device Problem:** If a desktop user edits Inventory while a mobile employee creates an Invoice, a full-workspace JSON `PUT` overwrites the other user's changes ("last-writer-wins blob corruption"), and React Native cannot use browser IndexedDB (`idb.ts`).
   - **Required Correction (Phases M1–M4):** Make authenticated Express REST + Supabase PostgreSQL tables authoritative for **all** CRUD writes (`invoices`, `purchases`, `payments`, `parties`, `items`, `stock_movements`, `expenses`, `journal_entries`, `settings`) using the already-written atomic RPCs (`create_invoice_atomic()`, `next_document_number()`, `bump_record_version()`, `idempotency_keys`). Keep `/api/workspace/snapshot` purely as legacy migration fallback during transition.

2. **Stubbed Persistence on Some Express `entityRoutes` (HIGH)**
   - **Current State:** In `server/routes/entityRoutes.ts`:
     - `POST /api/products` validates HSN/SAC strictly and attempts a best-effort `admin.from('items').upsert(...)` inside a swallowed `try/catch`.
     - `PUT /api/products/:id`, `POST /api/invoices`, `POST /api/purchases`, `POST /api/quotations`, `POST /api/credit-notes`, `POST /api/debit-notes` validate HSN/SAC & idempotency cleanly and return `{ success: true, invoice/product }` JSON **without committing rows to PostgreSQL**.
   - **Required Correction:** Upgrade `entityRoutes.ts` (and new transaction endpoints for payments/expenses/stock adjustments) to execute atomic PostgreSQL writes via `create_invoice_atomic()` / Supabase admin client with strict `business_id` checks, returning `409 VERSION_CONFLICT` on stale updates and `Idempotency-Key` replay safety.

3. **Limited Supabase Realtime Coverage (MEDIUM)**
   - **Current State:** `src/services/portal/portalRealtime.ts` subscribes only to Phase 7 portal tables (`document_requests`, `client_documents`, `portal_tasks`, `portal_comments`).
   - **Required Correction (Phase M2):** Create a shared business-scoped Realtime subscriber (`business_id=eq.<businessId>`) for `invoices`, `parties`, `items`, `stock_movements`, `payment_vouchers`, `expenses`, `business_members`, `business_invitations`, and `businesses` that invalidates targeted TanStack Query keys (with debouncing and full cleanup on logout or business switch).

4. **Client Service API Base URL Coupling (LOW)**
   - **Current State:** `src/services/team/teamClientService.ts`, `portalClientService.ts`, `customerHierarchyClient.ts`, and `hsnClientService.ts` call relative URLs (`/api/...`) and read browser `supabase.auth.getSession()`.
   - **Required Correction (Phase M1):** Extract a platform-agnostic `packages/api-client` factory accepting `{ baseUrl, getAccessToken, getBusinessId }` so web injects `''` (same-origin) and mobile injects `EXPO_PUBLIC_API_URL` (e.g. `https://bazaar-guru.onrender.com`).

5. **Push Notifications & Device Token Registry (NEW FOR MOBILE M7)**
   - **Current State:** `portal_notifications` + `notificationService.ts` handle in-app notification rules/persistence; no `device_push_tokens` table or Expo Push API dispatcher exists yet.
   - **Required Correction (Phase M7):** Add `device_push_tokens` migration (user-scoped, multi-device, RLS protected), Express registration/unregister endpoints, and server-side Expo Push dispatch obeying user permissions & sanitized lock-screen text (no invoice amounts/party balances exposed on lock screen).

---

## 4. Shared Code Classification (`packages/*`)

### Directly Reusable Platform-Agnostic TypeScript (33 Files Verified Pure)
- **Types (`packages/shared-types`):** `src/types.ts`, `src/types/accounting.ts`, `src/types/banking.ts`, `src/types/hierarchy.ts`, `src/types/inventory.ts`, `src/types/portal.ts`, `src/types/settings.ts`, `src/types/workspace.ts`
- **Money & GST Rules (`packages/business-rules`):** `src/utils/decimal.ts`, `src/utils/formatters.ts`, `src/utils/gstEngine.ts`, pure UPI helpers from `src/utils/upiQr.ts` (`resolveEffectiveBusinessProfile`, `hasConfiguredBankDetails`, `buildUpiPaymentUri`)
- **Authorization Matrix (`packages/permissions`):** `src/services/auth/rbacService.ts` (`CANONICAL_ROLES`, `ROLE_METADATA`, `ROLE_PERMISSIONS`, `hasPermission`, `canManageRole`, `normalizeBusinessRole`)
- **Accounting, Inventory & Ageing Engines:** `src/services/accounting/chartOfAccounts.ts`, `journalEngine.ts`, `financialReports.ts`, `hierarchicalLedger.ts`, `partyLedger.ts`, `periodService.ts`, `accountingService.ts`, `migration.ts`, `src/services/inventory/valuationService.ts`, `adjustmentService.ts`, `batchService.ts`, `warehouseService.ts`, `src/services/banking/ageingService.ts`, `bankAccountService.ts`, `chequeService.ts`, `fundTransferService.ts`, `reconciliationService.ts`, `statementImportService.ts`

### Browser-Coupled Modules Requiring Native Adapters / Separation (29 Files)
- **Storage (`idb` / `localStorage`):** `idb.ts`, `syncQueue.ts`, `outboxEngine.ts`, `conflictService.ts`, `deviceService.ts`, `attachmentSyncService.ts`, `cloudMigrator.ts`, `backupRestore.ts`, `auditTrailService.ts`, `notificationService.ts`, `settingsService.ts`, `numberingService.ts`, `globalSearchService.ts`, `stockMovementService.ts`, `partyService.ts`, `productCatalogService.ts`, `cashBankBookService.ts`, `documentWorkflowService.ts`, `returnService.ts`, `documentStorageService.ts` → Split pure logic from `idb` calls cleanly over M1–M5.
- **Browser DOM / Canvas Exports:** `pdfGenerator.ts`, `fonts.ts`, `exportHelpers.ts`, `JsonBackupAdapter.ts`, `VybExportAdapter.ts`, `BackupRestorer.ts`, `BackupValidator.ts`, `upiQr.ts` (browser `QRCode.toDataURL` part only) → Mobile uses native `expo-print` (HTML/CSS template rendering matching all 6 Bazaar-Guru themes), `react-native-svg` / inline SVG UPI QR, and `expo-file-system` + `expo-sharing`.

---

## 5. Target Incremental Workspace Structure & Expo Tech Stack

### 5.1 Non-Breaking Incremental Layout
Preserve the existing root web build (`npm run build` → `dist/index.html` + `dist/server.cjs`) and tests (`tests/*.test.ts`) completely intact during early phases:

```text
invoicepro/
├── src/                        # Existing React 19 + Vite 6 web app (UNCHANGED)
├── server/                     # Shared Express backend & services
├── supabase/
│   ├── migrations/             # Authoritative PostgreSQL DDL + RLS
│   └── RUN_IN_SUPABASE_SQL_EDITOR.sql
├── packages/
│   ├── shared-types/           # Re-exported/shared TS interfaces
│   ├── permissions/            # Canonical RBAC matrix
│   ├── business-rules/         # Decimal, GST, accounting & valuation engines
│   └── api-client/             # Platform-agnostic typed REST client
├── apps/
│   └── mobile/                 # Expo (Managed Workflow, SDK 53 / RN 0.79 verified compatible)
│       ├── app/                # Expo Router file-based navigation
│       │   ├── (auth)/         # Sign In, Sign Up, Forgot Password, Invite Accept
│       │   ├── (tabs)/         # Dashboard, Sales, Purchases, Parties, Inventory, More
│       │   ├── billing/        # Invoice/Purchase/Receipt create, preview, barcode scan
│       │   ├── accounting/     # General Ledger, Trial Balance, P&L, Ageing, Reports
│       │   ├── collaboration/  # Team Members (Brevo email-only) & Client Portal
│       │   └── settings/       # Business Switcher, Profile, Tax, Biometric Lock, Security
│       ├── components/         # Native Bazaar-Guru themed UI (Cream #FFF8EC, Navy #12263A, Blue #1F86CC, Orange #E0771A)
│       ├── providers/          # AuthProvider (SecureStore), BusinessProvider, QueryProvider, RealtimeProvider
│       ├── services/           # Biometrics, Camera/Barcode, Notifications, Expo Print PDF, Draft Cache
│       ├── app.json / app.config.ts
│       └── eas.json            # Development, Internal Preview (APK/IPA), Production (AAB/TestFlight)
└── tests/                      # Existing web/server tests + dedicated mobile test suite
```

### 5.2 Compatible Expo Dependency Set (Verified Compatibility Guidelines)
When initializing `apps/mobile` in Phase M1, use `npx create-expo-app@latest --template blank-typescript` pinned cleanly via `npx expo install` (which automatically resolves SDK-exact compatible versions):
- Core & Router: `expo`, `react-native`, `expo-router`, `react-native-safe-area-context`, `react-native-screens`, `expo-linking`, `expo-constants`
- Animations & Icons: `react-native-reanimated`, `react-native-gesture-handler`, `lucide-react-native`, `react-native-svg`
- State & Networking: `@tanstack/react-query`, `zustand`, `zod`, `@supabase/supabase-js`
- Native Modules: `expo-secure-store`, `expo-camera`, `expo-image-picker`, `expo-document-picker`, `expo-file-system`, `expo-print`, `expo-sharing`, `expo-notifications`, `expo-local-authentication`, `expo-haptics`, `@react-native-community/netinfo`

---

## 6. Recommended Phased Implementation Plan (`M1` – `M8`)

1. **Phase M1 — Mobile Foundation & Shared Packages:**
   - Scaffold `apps/mobile` with Expo + TypeScript + Expo Router + Bazaar-Guru theme tokens (`#FFF8EC`, `#FFFBF3`, `#12263A`, `#3E5368`, `#1F86CC`, `#E0771A`, `#1E8E5A`, `#C23B3B`).
   - Create `packages/shared-types`, `packages/permissions`, `packages/business-rules`, and `packages/api-client` (zero breakage to root web imports).
   - Verify web `tsc`, `181/181` backend/web tests, and `npm run build` still pass cleanly.
2. **Phase M2 — Authentication, Business Access & Cross-Device Realtime Sync:**
   - Configure Supabase Auth on mobile backed by `expo-secure-store` (never AsyncStorage) + deep-link OAuth & invitation callback (`bazaarguru://`).
   - Implement Business Selector, Membership Role Hydration, and Connection Banner.
   - Implement Express relational endpoints (`GET/POST/PUT` for core entities backed by PostgreSQL RPCs + `Idempotency-Key`) and expand Supabase Realtime business channels + TanStack Query invalidation.
3. **Phase M3 — Core Business Modules & Barcode Scanner:**
   - Dashboard KPIs & Recent Activity, Customers & Suppliers (plus full Hierarchy views), Products/Services with live HSN/SAC server search, Inventory stock movements/transfers/adjustments, and `expo-camera` Barcode/QR product scanner.
4. **Phase M4 — Financial Workflows & Mobile PDF/UPI:**
   - Sales Invoices, Quotations/Credit/Debit Notes, Purchase Bills, Payment Receipts/Payouts, Expenses, server-locked numbering (`POST /api/sequences/next`), `expo-print` 6-theme Invoice PDF with embedded UPI QR SVG + `expo-sharing`.
5. **Phase M5 — Accounting & Hierarchical Reports:**
   - Double-entry General Ledger, Customer/Supplier/Branch/Consolidated Ledgers (`/api/accounting/hierarchy/*`), Ageing Reports, P&L, Balance Sheet, Trial Balance, and Tax/GSTR summaries.
6. **Phase M6 — Collaboration:**
   - Simplified Team Members dashboard (Name, Email, Role via Brevo; email-only), Pending Invites (Resend/Revoke), Deep-linked Invite Acceptance, and Client Collaboration (Document Requests, Camera/File Uploads, Review Notes, Internal vs Client visibility).
7. **Phase M7 — Native Device Features & Controlled Local Drafts:**
   - Camera invoice/receipt photo capture (private signed URLs), Push Notifications (`device_push_tokens` + Expo Push), Biometric App Lock (`expo-local-authentication`), Android hardware back handling, Haptics, and strictly isolated unconfirmed local draft recovery.
8. **Phase M8 — Testing, EAS Android/iOS Builds & Security Audit:**
   - Full mobile Jest/Vitest + API cross-device sync test suite, EAS Development/Preview/Production `app.json`/`eas.json` configuration, secret-leak audit, and release readiness verification.
