# Bazaar-Guru Phase Progress Log (`docs/PROGRESS.md`)

## Phase 0: Baseline Audit & Backup Coverage Mapping
- **Status:** Complete — awaiting user review before starting Phase 1.
- **Files changed:**
  - Created `docs/AUDIT.md`
  - Created `docs/BACKUP_COVERAGE.md`
  - Created `docs/PROGRESS.md`
  - Zero application source files (`src/`, `apps/mobile/`, `server/`, `packages/`, `supabase/`) or configuration files were modified.
- **Migrations:**
  - None created and none applied. Verified 23 existing SQL files in `supabase/migrations/` plus 5 root `supabase_*.sql` files (`inventory_valuation_layers`, `sync_conflicts`, and `sync_checkpoints` exist in root `.sql` files without corresponding `supabase/migrations/` scripts). Live hosted Supabase schema/RLS/Auth state could not be inspected because `.env` and `apps/mobile/.env` are absent (`Hypothesis`).
- **Tests run with exact output:**
  - `npm run lint` (`tsc --noEmit`): exit code `0` (0 errors).
  - `npm --prefix apps/mobile run lint` (`tsc --noEmit`): exit code `0` (0 errors).
  - `npm run test:gst` (`tsx src/utils/gstEngine.test.ts`): exit code `0`, 12/12 `PASS` lines.
  - `npm run test` (`tsx --test tests/**/*.test.ts`): exit code `0` (`tests 268`, `suites 88`, `pass 268`, `fail 0`, `cancelled 0`, `skipped 0`, `todo 0`, `duration_ms 34267.6794`).
  - `npm run build` (`vite build && esbuild server.ts ...`): exit code `0` (`vite build`: `2547 modules transformed`, `built in 14.51s`, `dist/index.html 3.86 kB`, `dist/assets/index-psY-RM5z.js 4,449.13 kB`; `esbuild`: `dist\server.cjs 1.0mb`, `dist\server.cjs.map 2.0mb`).
- **What is not done:**
  - Hosted staging/production Supabase schema, RLS policy state, triggers, and Auth email-confirmation settings remain unconfirmed (`Hypothesis`) pending live credentials.
  - Referenced sections `2`, `2.1`, `2.2`, `7B`, `19`, etc., are absent from `docs/MASTER_SPEC.md`, so full specification cross-validation awaits user provision/confirmation.
  - Phase 1–13 code fixes have intentionally not been started.

## Phase 1: Registration, Login, Email/Username Mapping & Race-Safe Provisioning
- **Status:** Implemented & unit/build verified — awaiting user review of `docs/PHASE1_BROKEN_ACCOUNTS_REPAIR.md` and live staging verification before proceeding to Phase 2.
- **Files changed:**
  - `packages/validation/index.ts` (added canonical `USERNAME_REGEX`, `normalizeAuthEmail`, `normalizeUsername`, `isValidUsername`, `isEmailIdentifier`)
  - `packages/api-client/index.ts` (added `loginWithIdentifier`, `checkUsernameAvailability`, `ensureWorkspace`)
  - `supabase/migrations/2026122101_phase1_registration_login_and_username.sql` (new backward-compatible migration adding optional `profiles.username` + case-insensitive unique index and hardening `handle_new_user()`)
  - `server/services/authAccountService.ts` (new server auth service with `InMemoryAuthAccountStore` & `SupabaseAuthAccountStore`: username-to-email delegation to Supabase Auth without storing passwords, availability check, and flight-deduplicated race-safe `ensureWorkspace` honoring pending team invites and client portal grants)
  - `server/routes/authRoutes.ts` (added rate-limited `POST /api/auth/login`, `GET /api/auth/check-username`, and authenticated `POST /api/auth/ensure-workspace`)
  - `server.ts` (wired `options` into `createAuthRouter`)
  - `src/lib/db.ts` (added `PENDING_INVITATION` error code and `ensureUserWorkspace()` client helper)
  - `src/components/AuthScreen.tsx` (email normalization, email-or-username sign-in, optional username signup, duplicate-identity guard, dedicated email confirmation flow with `supabase.auth.resend`, inline unconfirmed-login resend CTA, non-company requirement on invite registration, invite token persistence across OAuth/reload)
  - `src/App.tsx` (flight-deduplicated `loadCloudBusinessData`, `ensureUserWorkspace` recovery on missing/stale context without creating businesses for invited employees, `INITIAL_SESSION`/`TOKEN_REFRESHED`/`SIGNED_OUT` listener cleanup, `sessionStorage` invite token persistence)
  - `apps/mobile/lib/supabase.ts` (`detectSessionInUrl: Platform.OS === 'web'` for Expo Web email confirmation & OAuth redirects)
  - `apps/mobile/store/useAppStore.ts` (`sessionStorage`-backed `pendingInviteToken` persistence on Expo Web)
  - `apps/mobile/providers/AuthBusinessProvider.tsx` (flight-deduplicated `refreshBusinesses`, `ensureWorkspace` recovery, email-or-username sign-in, optional username signup, `resendConfirmationEmail`, `TOKEN_REFRESHED` null-session cleanup)
  - `apps/mobile/app/(auth)/login.tsx` (email-or-username login + inline error/success banner & resend CTA working on both native and Expo Web)
  - `apps/mobile/app/(auth)/register.tsx` (optional username, email normalization, duplicate check, inline `Verify Your Email` confirmation + resend flow working on both native and Expo Web)
  - `apps/mobile/app/(auth)/forgot-password.tsx` (Expo Web `router.replace` fallback after password reset)
  - `apps/mobile/app/workspace-select.tsx` (displays pending team invitations cleanly without prompting invited users to create an empty workspace)
  - `tests/phase1_registration_and_login.test.ts` (7 automated Phase 1 regression tests)
  - `docs/PHASE1_BROKEN_ACCOUNTS_REPAIR.md` (read-only diagnostic SQL + proposed safe non-destructive repair plan awaiting approval)
  - `docs/BACKUP_COVERAGE.md` (noted additive `profiles.username` field)
- **Migrations:**
  - Created `supabase/migrations/2026122101_phase1_registration_login_and_username.sql` (**not yet applied** to hosted Supabase — no live DB credentials in workspace; staged testing required first).
- **Tests run with exact output:**
  - `npm run lint` (`tsc --noEmit`): exit code `0` (0 errors).
  - `npm --prefix apps/mobile run lint` (`tsc --noEmit`): exit code `0` (0 errors).
  - `npm run test:gst` (`tsx src/utils/gstEngine.test.ts`): exit code `0`, 12/12 `PASS` lines.
  - `npm run test` (`tsx --test tests/**/*.test.ts`): exit code `0` (`tests 275`, `suites 89`, `pass 275`, `fail 0`, `cancelled 0`, `skipped 0`, `todo 0`, `duration_ms 36494.0764`).
  - `npm run build` (`vite build && esbuild server.ts ...`): exit code `0` (`✓ 2547 modules transformed`, `✓ built in 13.04s`, `dist/index.html 3.86 kB`, `dist/assets/index-C3eg4WSQ.js 4,458.48 kB`; `dist\server.cjs 1.0mb`, `dist\server.cjs.map 2.1mb`).
- **What is not done:**
  - `supabase/migrations/2026122101_phase1_registration_login_and_username.sql` has not been applied to staging/production Supabase (`.env` absent locally).
  - Broken-account diagnostics and optional safe repair SQL in `docs/PHASE1_BROKEN_ACCOUNTS_REPAIR.md` have NOT been executed (awaiting live staging check and explicit user approval).
  - Live hosted Supabase Auth (with email confirmation toggled ON vs OFF), live Google OAuth redirect, real Android device, and live Expo Web browser manual login/signup verification (`Section 3E` runtime checks) could not be executed in this offline sandbox.

## Phase 2: Permissions and Business Isolation
- **Status:** Implemented & unit/integration/build verified — awaiting user review and live staging verification before proceeding to Phase 3.
- **Files changed:**
  - `server/auth/authMiddleware.ts` (`extractRequestedBusinessId` now checks `x-business-id` header, `req.query.businessId`, and `req.body.businessId`, rejecting spoofing or conflicts while keeping route `:businessId` param matching to return `403 TENANT_FORBIDDEN`)
  - `server/services/mobileSyncService.ts` (added `SupabaseMobileSyncStore.assertRecordOwnerOrNew` preventing cross-tenant global-PK overwrites on `parties`, `items`, `expenses`, and `payment_vouchers`; added `{ requireExisting: true }` `404` guards for `PUT` updates; added `404` check to `deleteExpense`; hardened `requestSignedDocumentDownload` against path traversal `..`, `\`, `%2e%2e`, and non-tenant prefixes)
  - `server/routes/mobileSyncRoutes.ts` (added `requirePermission('view', 'sales')` to `/bootstrap` and `/dashboard`, and `{ requireExisting: true }` on `PUT /parties/:id`, `PUT /items/:id`, and `PUT /expenses/:id`)
  - `server/routes/entityRoutes.ts` (added `items` cross-business ownership guard before upsert on `POST /products`)
  - `server/services/parityOperationsService.ts` (`getGodownHistory` now verifies `warehouseId` belongs to `businessId` instead of returning empty `200`)
  - `server/routes/accountingHierarchyRoutes.ts` (`GET /ledger/:partyId` and `GET /outstanding/:partyId` now verify `partyId` belongs to `req.businessId` and return `404 PARTY_NOT_FOUND` for foreign IDs)
  - `server/services/clientPortalService.ts` & `server/routes/clientPortalRoutes.ts` (`markNotificationRead` now scopes by `business_id` as well as `recipient_user_id`)
  - `server/services/gstComplianceService.ts` (`deleteRegistration`, `deleteLut`, `deleteChallan`, and `deleteEwayBill` now verify record existence within `businessId` and return `404` for foreign IDs)
  - `server/routes/backupRoutes.ts` (`GET /api/backup/history` aligned from `settings` to `requirePermission('view', 'audit')` matching SQL `backup_history_select` RLS for `owner`/`admin`/`accountant`)
  - `supabase/migrations/2026122102_phase2_permissions_and_rls_hardening.sql` (new backward-compatible migration adding a safe UUID regex check before `::uuid` in `bg_storage_select_private` and excluding read-only `viewer` from mutating `document_requests`, `portal_tasks`, `client_documents`, and `portal_comments`)
  - `tests/phase2_permissions_and_isolation.test.ts` (8 comprehensive cross-business ID-tampering and RBAC matrix tests across customers, invoices, payments, attachments, reports, and backups)
- **Migrations:**
  - Created `supabase/migrations/2026122102_phase2_permissions_and_rls_hardening.sql` (**not yet applied** to hosted Supabase — `.env` absent locally; staging verification required first).
- **Tests run with exact output:**
  - `npm run lint` (`tsc --noEmit`): exit code `0` (0 errors).
  - `npm --prefix apps/mobile run lint` (`tsc --noEmit`): exit code `0` (0 errors).
  - `npm run test:gst` (`tsx src/utils/gstEngine.test.ts`): exit code `0`, 12/12 `PASS` lines.
  - `npm run test` (`tsx --test tests/**/*.test.ts`): exit code `0` (`tests 283`, `suites 90`, `pass 283`, `fail 0`, `cancelled 0`, `skipped 0`, `todo 0`, `duration_ms 37148.4816`).
  - `npm run build` (`vite build && esbuild server.ts ...`): exit code `0` (`✓ 2547 modules transformed`, `✓ built in 13.27s`, `dist/index.html 3.86 kB`, `dist/assets/index-C3eg4WSQ.js 4,458.48 kB`; `dist\server.cjs 1.0mb`, `dist\server.cjs.map 2.1mb`).
- **What is not done:**
  - `supabase/migrations/2026122102_phase2_permissions_and_rls_hardening.sql` has not been applied to hosted staging/production Supabase (`.env` absent locally).
  - Live PostgreSQL RLS execution against real multi-tenant JWTs on Supabase staging could not be run in this offline environment (verified SQL definitions + Express HTTP contract suite).

## Phase 3: Two Invoice Modes
- **Status:** Implemented & automated tests/lint/build verified — awaiting user review and explicit approval on `docs/PHASE3_EXISTING_INVOICES_MODE_MIGRATION.md` before backfilling historical rows or moving to Phase 4.
- **Files changed:**
  - `src/types.ts` (added `InvoiceMode = 'non_inventory' | 'inventory_linked'`, `invoiceMode`, `warehouseId`, `warehouseName` on `Invoice`, and `warehouseId` on `InvoiceItem`)
  - `src/services/inventory/invoiceModeService.ts` & `packages/business-rules/index.ts` (shared mode resolution defaulting to `'non_inventory'`, never inferred from catalog item flags; `shouldAffectInventoryForDocument` with legacy movement-evidence fallback on unmigrated rows; per-godown `computeGodownStockQty` and `resolveEffectiveWarehouse`)
  - `supabase/migrations/2026122103_phase3_invoice_modes.sql` (added `invoice_mode`, `warehouse_id`, `warehouse_name` on `public.invoices`, `warehouse_id` on `public.invoice_items`, `public.inventory_valuation_layers` table with membership RLS, and updated `restore_business_backup_atomic_v2` to preserve `invoiceMode`/`warehouseId`/`warehouseName`; does NOT mutate existing rows)
  - `server/services/mobileSyncService.ts` (added `listWarehouses` + `inventory_valuation_layers` persistence, `warehouses` in bootstrap payload, explicit mode storage, per-godown stock validation blocking overselling unless `allowNegativeStock === true`, FIFO/weighted-average valuation updates, COGS journal posting for inventory-linked sales, safe reversal/edit without duplicate journals, and atomic rollback tracker propagation)
  - `packages/api-client/index.ts` (added `warehouses?: Warehouse[]` to `MobileBootstrapPayload`)
  - `src/lib/db.ts` & `server/services/parityOperationsService.ts` (persisted/mapped `invoice_mode`, `warehouse_id`, `warehouse_name` and line `warehouse_id` cleanly across cloud/backup reads and writes)
  - `src/services/workflows/returnService.ts` (preserved `invoiceMode` and `warehouseId` on Credit/Debit Notes and gated return restock/deduction so `non_inventory` returns never touch stock)
  - `src/features/sales/CreateSalesInvoiceView.tsx`, `src/features/purchases/CreatePurchaseBillView.tsx`, `src/features/sales/SalesRegisterView.tsx`, `src/features/purchases/PurchaseRegisterView.tsx`, `src/App.tsx` (added explicit "Non-Inventory Invoice" default vs "Inventory-Linked Invoice" mode selector + Godown picker, custom line entry without purchase bills, per-godown stock validation on Desktop, non-duplicate journal handling on Edit/Duplicate/Cancel, and Draft isolation)
  - `apps/mobile/storage/draftStorage.ts`, `apps/mobile/app/screens/create-invoice.tsx`, `apps/mobile/app/screens/invoice-detail.tsx` (added Mobile "Non-Inventory Invoice" default vs "Inventory-Linked Invoice" selector, Godown searchable selector, custom line entry, godown stock badges, and mode persistence across Edit/Duplicate/Local Drafts)
  - `docs/BACKUP_COVERAGE.md` (updated `invoices`, `invoice_items`, and `inventory_valuation_layers` rows)
  - `docs/PHASE3_EXISTING_INVOICES_MODE_MIGRATION.md` (evidence-based backfill proposal for existing `invoice_mode IS NULL` rows awaiting explicit user approval)
  - `tests/phase3_two_invoice_modes.test.ts` (3 test cases verifying Non-Inventory default + zero-stock/custom items + no COGS/movements, Inventory-Linked per-godown validation/COGS/movements + non-duplicate edit/cancel/purchase bill) and updated pre-Phase-3 inventory fixtures in `tests/mobile_app_and_sync.test.ts`, `tests/mobile_full_parity.test.ts`, `tests/phase1_completion_gate.test.ts`, `tests/phase4_accounting_gate.test.ts`, and `tests/phase8_regression_and_readiness.test.ts` to specify `invoiceMode: 'inventory_linked'` explicitly
- **Migrations:**
  - Created `supabase/migrations/2026122103_phase3_invoice_modes.sql` (**not yet applied** to hosted Supabase — `.env` absent locally). Historical `invoices` rows remain untouched (`invoice_mode IS NULL`) until user approves `docs/PHASE3_EXISTING_INVOICES_MODE_MIGRATION.md`.
- **Tests run with exact output:**
  - `npm run lint` (`tsc --noEmit`): exit code `0` (0 errors).
  - `npm --prefix apps/mobile run lint` (`tsc --noEmit`): exit code `0` (0 errors).
  - `npm run test:gst` (`tsx src/utils/gstEngine.test.ts`): exit code `0`, 12/12 `PASS` lines.
  - `npm run test` (`tsx --test tests/**/*.test.ts`): exit code `0` (`tests 286`, `suites 91`, `pass 286`, `fail 0`, `cancelled 0`, `skipped 0`, `todo 0`, `duration_ms 39566.5799`).
  - `npm run build` (`vite build && esbuild server.ts ...`): exit code `0` (`✓ 2548 modules transformed`, `✓ built in 10.46s`, `dist/index.html 3.86 kB`, `dist/assets/index-DkA5zr8A.js 4,472.48 kB`; `dist\server.cjs 1.1mb`, `dist\server.cjs.map 2.1mb`).
- **What is not done:**
  - `supabase/migrations/2026122103_phase3_invoice_modes.sql` has not been applied to staging/production Supabase (`.env` absent locally).
  - Historical `invoices.invoice_mode` backfill documented in `docs/PHASE3_EXISTING_INVOICES_MODE_MIGRATION.md` has NOT been executed (awaiting user review and explicit approval).
  - Live Desktop browser & Mobile device UI end-to-end click-through against hosted Supabase could not be executed in this sandbox.

## Phase 4: Rate, Line Total and GST
- **Status:** Implemented & automated tests/lint/build verified — awaiting user review before proceeding to Phase 5.
- **Files changed:**
  - `src/types.ts` (added `LineEntryMode = 'rate' | 'line_total'`, `entryMode`, and `enteredLineTotal` on `InvoiceItem`)
  - `src/utils/gstEngine.ts` (implemented `'rate'` vs `'line_total'` entry modes with zero update loop, explicit tax-exclusive taxable vs tax-inclusive final-value back-calculation, supplier GST registration + explicit place of supply + mandatory interstate `'Import Invoice'` jurisdiction rules, `shouldRecalculateDocument`, and `calculationResultFromStoredInvoice`)
  - `supabase/migrations/2026122104_phase4_rate_total_gst.sql` (added `entry_mode` & `entered_line_total` on `public.invoice_items`; preserves all existing posted invoices intact)
  - `server/services/mobileSyncService.ts` & `server/routes/entityRoutes.ts` (persisted/mapped `entry_mode` and `entered_line_total`, fixed Purchase-side supplier vs buyer Place of Supply GSTIN resolution, handled `'line_total'` validation, and preserved stored breakdowns on posted `Active` invoices when lines/tax options are unchanged)
  - `src/lib/db.ts` & `docs/BACKUP_COVERAGE.md` (mapped `entry_mode` & `entered_line_total` on `invoice_items` and updated coverage matrix)
  - `src/features/sales/CreateSalesInvoiceView.tsx` & `src/features/purchases/CreatePurchaseBillView.tsx` (added per-line `Qty × Rate` vs `Qty + Line Total` mode toggles, dynamic Tax-Inclusive / Tax-Exclusive labels, read-only derived rate/total display, `Place of Supply State` selector, Cess %, and draft-only recalculation locking posted invoices)
  - `apps/mobile/storage/draftStorage.ts` & `apps/mobile/app/screens/create-invoice.tsx` (added Mobile `Qty × Rate` vs `Qty + Line Total` toggle, dynamic Inclusive/Exclusive labels, supplier vs Place of Supply fix, forwarded `invoiceDiscount`, and posted-invoice tax lock)
  - `src/utils/gstEngine.test.ts` & `tests/phase4_rate_total_gst.test.ts` (added 5 integration/unit test cases including `10 qty, Rs 5,000 taxable, 18% -> rate 500, GST 900, total 5,900`, inclusive back-calc, repeating decimals, cess+discount, non-Maharashtra jurisdictions, Import IGST, and draft-only recalculation lock)
- **Migrations:**
  - Created `supabase/migrations/2026122104_phase4_rate_total_gst.sql` (**not yet applied** to hosted Supabase — `.env` absent locally).
- **Tests run with exact output:**
  - `npm run lint` (`tsc --noEmit`): exit code `0` (0 errors).
  - `npm --prefix apps/mobile run lint` (`tsc --noEmit`): exit code `0` (0 errors).
  - `npm run test:gst` (`tsx src/utils/gstEngine.test.ts`): exit code `0`, 13/13 `PASS` lines.
  - `npm run test` (`tsx --test tests/**/*.test.ts`): exit code `0` (`tests 291`, `suites 92`, `pass 291`, `fail 0`, `cancelled 0`, `skipped 0`, `todo 0`, `duration_ms 39548.179`).
  - `npm run build` (`vite build && esbuild server.ts ...`): exit code `0` (`✓ 2548 modules transformed`, `✓ built in 10.41s`, `dist/index.html 3.86 kB`, `dist/assets/index-Dvr2-94Z.js 4,482.76 kB`; `dist\server.cjs 1.1mb`, `dist\server.cjs.map 2.1mb`).
- **What is not done:**
  - `supabase/migrations/2026122104_phase4_rate_total_gst.sql` has not been applied to hosted staging/production Supabase (`.env` absent locally).
  - Live Desktop browser & Mobile device UI click-through against hosted Supabase could not be executed in this sandbox.


## Phase 5: Customer workspace
- **Status:** Implemented & automated tests/lint/build verified — awaiting user review before proceeding to Phase 6.
- **Files changed:**
  - `src/types/hierarchy.ts` (added `DuplicatePartyGroup`, `NameLinkedRecordIssue`, `DuplicateAndNameLinkedReport`, and extended `HierarchyMigrationPreview`)
  - `src/services/accounting/hierarchicalLedger.ts` (enforced strict `BRANCH_PARTY_MISMATCH` guard when `scope === 'branch'` receives a branch not belonging to `targetParty.id`)
  - `server/routes/accountingHierarchyRoutes.ts` (fixed `POST /credit-check` bug that checked `req.params.partyId` instead of `req.body.partyId`, added HTTP `403 BRANCH_PARTY_MISMATCH` checks on `/ledger/:partyId` & `/credit-check`, hydrated `invoice_items` & `payment_allocations`, and mapped `dualRole`/`pan`/`registrationType`/`creditPeriodDays` in `SupabaseAccountingHierarchyStore`)
  - `server/services/customerHierarchyService.ts` & `server/routes/customerRoutes.ts` (added `GET /api/customers/:id/workspace` returning strictly `businessId` + `partyId` (+ optional validated `branchId`/`gstRegistrationId`) scoped invoices, vouchers, ledger & outstanding summary with `403 BRANCH_PARTY_MISMATCH` / `GST_REG_PARTY_MISMATCH` protection; added non-destructive `GET /api/customers/duplicates-report` & `migration-preview` extension proposing duplicate/cross-role and name-linked repair mappings with `autoMergedCount: 0`)
  - `src/lib/db.ts` (updated `mapPartyToDb` & `mapPartyFromDb` to preserve `legal_name`, `display_name`, `parent_party_id`, `party_kind`, `dual_role`, `pan`, `registration_type`, `credit_limit`, `credit_period_days`, `credit_policy`, `status`, `opening_balance`, `opening_balance_type`)
  - `src/services/parties/customerHierarchyClient.ts`, `src/features/parties/PartiesView.tsx`, `src/features/sales/CreateSalesInvoiceView.tsx`, `src/features/purchases/CreatePurchaseBillView.tsx`, `src/components/modals/PaymentVoucherModal.tsx`, `src/components/modals/CustomerDetailModal.tsx`, `src/App.tsx` (enabled single-party `dualRole` filtering across Customers/Suppliers tabs, Sales/Purchase selectors, and Payment Voucher modal; upgraded `CustomerDetailModal` into Customer Workspace with Overview, Invoices, Payments, Ledger, Hierarchy, Branches, GSTINs, Contacts, Groups tabs, branch/GSTIN scope filter, and prefilled Create Invoice / Record Payment / Statement / Edit / Deactivate quick actions)
  - `packages/api-client/index.ts`, `apps/mobile/app/screens/party-detail.tsx`, `apps/mobile/app/screens/create-invoice.tsx`, `apps/mobile/app/screens/payments-expenses.tsx` (added `getCustomerWorkspace` API method and Mobile Customer Workspace Invoices/Payments/Ledger sections, dual-role & credit badges, branch filter, and preselected New Invoice / Receive Payment / Pay Supplier actions)
  - `supabase/migrations/2026122105_phase5_customer_workspace.sql` (added composite indexes on `parties(business_id, dual_role, status)`, `invoices(business_id, party_id, gst_registration_id)`, `payment_vouchers(business_id, party_id, gst_registration_id)` and `trg_guard_payment_voucher_hierarchy` enforcing same-business & same-party `branch_id`/`gst_registration_id`)
  - `docs/PHASE5_DUPLICATE_PARTIES_REPAIR.md` & `docs/BACKUP_COVERAGE.md` (documented non-destructive duplicate & name-linked party repair workflow and updated `parties` row)
  - `tests/phase5_customer_workspace.test.ts` (verified same-name/different-ID Customer A vs Customer B isolation, foreign `branchId`/`gstRegistrationId` rejection with HTTP `403`, `/credit-check` bugfix, dual-role & multi-branch ledger reconciliation for 2 customers, and non-destructive duplicate/unlinked report)
- **Migrations:**
  - Created `supabase/migrations/2026122105_phase5_customer_workspace.sql` (**not yet applied** to hosted Supabase — `.env` absent locally).
- **Tests run with exact output:**
  - `npm run lint` (`tsc --noEmit`): exit code `0` (0 errors).
  - `npm --prefix apps/mobile run lint` (`tsc --noEmit`): exit code `0` (0 errors).
  - `npm run test:gst` (`tsx src/utils/gstEngine.test.ts`): exit code `0`, 13/13 `PASS` lines.
  - `npm run test` (`tsx --test tests/**/*.test.ts`): exit code `0` (`tests 294`, `suites 93`, `pass 294`, `fail 0`, `cancelled 0`, `skipped 0`, `todo 0`, `duration_ms 41684.7019`).
  - `npx tsx --test tests/phase5_customer_workspace.test.ts`: exit code `0` (`tests 3`, `suites 1`, `pass 3`, `fail 0`, `duration_ms 2618.7924`).
  - `npm run build` (`vite build && esbuild server.ts ...`): exit code `0` (`✓ 2548 modules transformed`, `✓ built in 11.28s`, `dist/index.html 3.86 kB`, `dist/assets/index-C2cVeB5L.js 4,503.45 kB`; `dist\server.cjs 1.1mb`, `dist\server.cjs.map 2.2mb`).
- **What is not done:**
  - `supabase/migrations/2026122105_phase5_customer_workspace.sql` has not been applied to hosted staging/production Supabase (`.env` absent locally).
  - Any data consolidation from `GET /api/customers/duplicates-report` / `docs/PHASE5_DUPLICATE_PARTIES_REPAIR.md` remains intentionally unexecuted (`autoMergedCount: 0`) pending explicit user review and approval.
  - Live Desktop browser & Mobile device UI click-through against hosted Supabase could not be executed in this sandbox.


## Phase 6: Simple encrypted .invbak
- **Status:** Implemented & automated tests/lint/build verified — awaiting user review before proceeding to Phase 7.
- **Files changed:**
  - `packages/backup-crypto/index.ts` (added `BGBAK` v2 binary container framing helpers `INVBAK_V2_MAGIC`, `isInvBakV2Bytes`, `buildInvBakV2Aad`, `packInvBakV2Container`, `unpackInvBakV2Container` while retaining legacy v1 `decryptInvBakAuto` / `encryptInvBak`)
  - `server/services/backupKeyProvider.ts` (implemented server-side `ServerEnvBackupKeyProvider` supporting rotatable `BACKUP_MASTER_KEYS` keyring + `BACKUP_MASTER_KEY_CURRENT_ID` or KMS hook, HKDF-SHA256 key separation, AES-256-GCM DEK wrapping/unwrapping with metadata AAD, `sealInvBakV2` / `openInvBakV2`, fail-closed `503 BACKUP_MASTER_KEY_UNCONFIGURED`, buffer zeroization, and deterministic `InMemoryBackupKeyProvider` for tests)
  - `server/services/backupRestoreServerService.ts`, `server/routes/backupRoutes.ts`, `server.ts` (switched default server `.invbak` export to ONE binary v2 file with no passphrase/keyfile/sidecar, added `GET /api/backup/invbak/status`, authenticated header metadata via GCM AAD, enforced `CROSS_BUSINESS_BACKUP_FORBIDDEN` unless caller holds `owner`/`admin` role on `sourceBusinessId`, and logged sanitized metadata only)
  - `src/services/backup/invbakServerClient.ts`, `src/services/backup/BackupTypes.ts`, `src/services/backup/BackupManager.ts`, `src/features/settings/SettingsView.tsx` (updated Desktop export to one-click single-file `.invbak` v2 without passphrase/keyfile UI, added single-file v2 server preview + confirmation flow while auto-routing legacy v1 `.invbak` files through passphrase/keyfile decryption)
  - `apps/mobile/app/screens/backup-manager.tsx` (removed export passphrase/keyfile modal, enabled single-file v2 export & restore preview + confirmation, preserving legacy v1 decryption modal only when picking legacy `.invbak` files)
  - `.env.example`, `docs/BACKUP_COVERAGE.md`, `docs/PHASE6_INVBAK_ENCRYPTION_DESIGN.md` (documented server keyring env config, rotation, backup/recovery SOP, and cross-business security model)
  - `tests/phase6_simple_encrypted_invbak.test.ts` & `tests/mobile_full_parity.test.ts` (verified single-file unreadable binary v2 export, random per-backup DEK, zero key/payload logging, RBAC restore checks, AAD/ciphertext tamper rejection, key rotation from `kek_v1` -> `kek_v2`, authorized cross-business restore + unauthorized `403`, fail-closed unconfigured keyring `503`, and legacy v1 passphrase/keyfile compatibility)
- **Migrations:**
  - None required in Phase 6 (master keys reside strictly outside Postgres/Supabase).
- **Tests run with exact output:**
  - `npm run lint` (`tsc --noEmit`): exit code `0` (0 errors).
  - `npm --prefix apps/mobile run lint` (`tsc --noEmit`): exit code `0` (0 errors).
  - `npm run test:gst` (`tsx src/utils/gstEngine.test.ts`): exit code `0`, 13/13 `PASS` lines.
  - `npm run test` (`tsx --test tests/**/*.test.ts`): exit code `0` (`tests 298`, `suites 94`, `pass 298`, `fail 0`, `cancelled 0`, `skipped 0`, `todo 0`, `duration_ms 41359.2922`).
  - `npx tsx --test tests/phase6_simple_encrypted_invbak.test.ts`: exit code `0` (`tests 4`, `suites 1`, `pass 4`, `fail 0`, `duration_ms 2840.86`).
  - `npm run build` (`vite build && esbuild server.ts ...`): exit code `0` (`✓ 2549 modules transformed`, `✓ built in 14.54s`, `dist/index.html 3.86 kB`, `dist/assets/index-BnHogRVX.js 4,505.62 kB`; `dist\server.cjs 1.1mb`, `dist\server.cjs.map 2.2mb`).
- **What is not done:**
  - Production/staging server environment must have `BACKUP_MASTER_KEY_CURRENT_ID` + `BACKUP_MASTER_KEYS` (or a managed KMS adapter) configured before creating v2 `.invbak` exports in deployed environments (otherwise `/api/backup/full/export` with `format: 'invbak'` fails closed with `503 BACKUP_MASTER_KEY_UNCONFIGURED`).
  - Live Desktop browser & Mobile device UI click-through against a configured server host could not be executed in this sandbox.


## Phase 13: Final regression
- **Status:** Complete — automated regression green (**313/313 pass**), `docs/FINAL_REPORT.md` written; **not deployed** pending staging migration execution, live Auth/RLS/device QA, and CA GST review.
- **Files changed:**
  - Created `docs/FINAL_REPORT.md`
  - Appended Phase 13 summary to `docs/PROGRESS.md`
- **Migrations:**
  - None created in Phase 13. Six additive migrations (`2026122101`–`2026122106`) remain unapplied locally (no `.env` / staging DB credentials).
- **Tests run with exact output:**
  - `npm run lint` (`tsc --noEmit`): exit code `0` (0 errors).
  - `npm --prefix apps/mobile run lint` (`tsc --noEmit`): exit code `0` (0 errors).
  - `npm run test:gst` (`tsx src/utils/gstEngine.test.ts`): exit code `0`, 13/13 `PASS` lines.
  - `npm run test` (`tsx --test tests/**/*.test.ts`): exit code `0` (`tests 313`, `suites 100`, `pass 313`, `fail 0`, `cancelled 0`, `skipped 0`, `todo 0`, `duration_ms 41159.7192`).
  - `npm run build` (`vite build && esbuild server.ts ...`): exit code `0` (`✓ 2550 modules transformed`, `✓ built in 10.41s`, `dist/index.html 3.86 kB`, `dist/assets/index-Y0evK8BK.js 4,553.65 kB`; `dist\server.cjs 1.2mb`, `dist\server.cjs.map 2.3mb`).
- **What is not done:**
  - Live staging migrations (`2026122101`–`2026122106`), live Supabase Auth/RLS/OAuth checks, real external `.vyb` sample file testing, physical Android/Expo Web QA, CA sample-period GST sign-off, and production `BACKUP_MASTER_KEYS` provisioning. No deployment executed.

## Phase 12: Mobile parity and UI
- **Status:** Implemented & automated tests/lint verified — awaiting user review before proceeding to Phase 13 (Final regression).
- **Files changed:**
  - `apps/mobile/app/screens/expenses.tsx` (removed both inline `Math.round(((total * gstRate) / (100 + gstRate)) * 100) / 100` calculation copies and replaced them with `computeInclusiveExpenseTax` calling shared `calculateGstDocument` from `@business-rules`; added non-negative and `GST + Cess <= total` validation alerts; fixed CSV/Excel export bug that previously double-added GST on already-inclusive expenses)
  - `apps/mobile/app/screens/payments-expenses.tsx` (filtered `openPartyInvoices` by payment direction via `getDocumentPermissionScope` so `dualRole` parties never show purchase bills on `payment_in` or sales invoices on `payment_out`; sharpened party/amount validation messages)
  - `tests/phase12_mobile_parity_and_ui.test.ts` (new Phase 12 gate suite confirming zero inline GST back-calculation or CGST/SGST split copies across `apps/mobile/app/screens/*.tsx`, verifying `expenses.tsx`/`payments-expenses.tsx`/`create-invoice.tsx` parity, and asserting identical outputs between Desktop & Mobile shared `calculateGstDocument` across `line_total`, tax-inclusive expense, and UTGST scenarios)
- **Migrations:**
  - None required in Phase 12.
- **Tests run with exact output:**
  - `npx tsx --test tests/phase12_mobile_parity_and_ui.test.ts tests/mobile_full_parity.test.ts tests/phase7_mobile_ux_gate.test.ts`: exit code `0` (`tests 20`, `suites 2`, `pass 20`, `fail 0`, `duration_ms 7038.37`).
  - `npm --prefix apps/mobile run lint` (`tsc --noEmit`): exit code `0` (0 errors).
  - `npm run lint` (`tsc --noEmit`): exit code `0` (0 errors).
- **What is not done:**
  - Manual visual testing on a physical Android device and live Expo Web browser against hosted Supabase staging could not be run in this sandbox.
  - Web `npm run build` & Expo export will run as part of Phase 13 final regression.

## Phase 11: GST reports
- **Status:** Implemented & automated tests/lint/build verified — awaiting CA sample-period review before proceeding to Phase 12.
- **Files changed:**
  - `docs/GST_NOTES.md` (new reference citing CBIC Notification No. 12/2024 – Central Tax dated 10 July 2024, Rule 59(4) CGST Rules, GSTN Table 12 HSN Phase-III May 2025 B2B/B2C split, Table 13, GSTR-2B/IMS rules, GSTR-3B Tables 3.1/3.2/4/5/6 & Rule 88A set-off, preparation-only boundary, source traceability, and CA review checklist)
  - `src/services/gst/gstr1Engine.ts` (added date-aware `resolveGstr1B2clThreshold` applying **₹1,00,000** for `>= 2024-08-01` while preserving legacy **₹2,50,000** historically; added Phase-III Table 12 **B2B vs B2C** split `hsnB2b` / `hsnB2c` and JSON `hsn_b2b` / `hsn_b2c` alongside combined `hsn`; added `sourceInvoiceIds` traceability on HSN rows)
  - `server/services/gstComplianceService.ts` (fixed GSTR-2B reconciliation persistence so matched records default to `itc_decision: 'review_required'` instead of auto-granting `'eligible'`)
  - `src/services/gst/gstr2bReconEngine.ts` (added explicit `preparationOnly: true`, `autoGrantedItc: false`, and `editsSupplierInvoices: false` metadata on reconciliation results)
  - `tests/phase11_gst_reports.test.ts` (new Phase 11 gate suite verifying CBIC 12/2024 ₹1L vs historical ₹2.5L threshold, Phase-III HSN B2B/B2C bifurcation & `sourceInvoiceIds`, GSTR-3B `crossCheckWithGstr1` alignment, zero auto-ITC / zero supplier invoice mutation on GSTR-2B match, and `docs/GST_NOTES.md` citations)
- **Migrations:**
  - None required in Phase 11.
- **Tests run with exact output:**
  - `npx tsx --test tests/phase11_gst_reports.test.ts tests/phase3_gst_completion_gate.test.ts tests/phase5_gst_workbench_gate.test.ts tests/gst_compliance_complete.test.ts`: exit code `0` (`tests 25`, `suites 8`, `pass 25`, `fail 0`, `duration_ms 5877.9655`).
  - `npm run lint` (`tsc --noEmit`): exit code `0` (0 errors).
  - `npm run build` (`vite build && esbuild server.ts ...`): exit code `0` (`✓ 2550 modules transformed`, `✓ built in 14.83s`, `dist/index.html 3.86 kB`, `dist/assets/index-Y0evK8BK.js 4,553.65 kB`; `dist\server.cjs 1.2mb`, `dist\server.cjs.map 2.3mb`).
- **What is not done:**
  - **CA Gate:** A qualified Chartered Accountant must review a sample tax period using the checklist in `docs/GST_NOTES.md` before relying on prepared exports for portal filing.
  - Preparation only by design: no GSTN/IRP/GSP integration and no generated IRN/ACK/E-Way Bill/ARN identifiers.
  - Full `npm run test` & `apps/mobile` lint were not re-run (no mobile files modified; all 4 GST test suites passed 25/25).

## Phase 10: Financial and sales reports
- **Status:** Implemented & automated tests/lint/build verified — awaiting user review before proceeding to Phase 11.
- **Files changed:**
  - `src/types/inventory.ts` (added `UnbalancedReportSource`, optional `accountId` on `BalanceSheetSection.lines`, optional `unbalancedSources` on `BalanceSheetReport`)
  - `src/types/accounting.ts` (added optional `accountId` & `accountCode` on `ProfitAndLossReport.revenueLines` / `expenseLines`)
  - `src/services/accounting/financialReports.ts`:
    - Fixed Balance Sheet **Drawings double-negative sign bug** (`safeAdd(ownerCapital.total, drawings.total)` because equity debit-balance drawings are already negative under normal credit sign).
    - Added `usedAccountIds` tracking so no `asset`, `liability`, or `equity` ledger account is ever silently dropped or double-counted (custom accounts like `1950 Security Deposit` route into `otherCurrentAssets` / `otherCurrentLiabilities` / `retainedEarnings`).
    - Populated `accountId` & `accountCode` on P&L and Balance Sheet rows to enable drill-down to General Ledger.
    - Added exact `unbalancedSources` diagnostics (unbalanced journal entries, orphan account references, and unbalanced opening balances) reported transparently without forcing a balancing figure.
  - `src/features/reports/ReportsView.tsx` (wired clickable drill-down from P&L and Balance Sheet account lines into General Ledger filtered by `accountId`, fixed Drawings sign display `drawings.total !== 0`, and rendered exact `diagnosticNotes` source diagnostics banner when unbalanced)
  - `tests/phase10_financial_reports.test.ts` (hand-checked dataset verifying P&L, Balance Sheet equality across 7 `asOfDate` checkpoints including custom asset `1950` and Drawings `-₹10,000`, draft journal exclusion, GL drill-down closing balance equality, Trial Balance equality, and unbalanced journal + orphan account diagnostics with zero forced balancing figure)
- **Migrations:**
  - None required in Phase 10.
- **Tests run with exact output:**
  - `npx tsx --test tests/phase10_financial_reports.test.ts`: exit code `0` (**2/2 pass** after correcting the test expectation from `1800` to net `|+800 - 1000| = 200`).
  - `npx tsx --test tests/phase4_accounting_gate.test.ts tests/accounting_engine.test.ts`: exit code `0` (prior combined run passed all 5 accounting tests + 14 test groups).
  - `npm run lint` (`tsc --noEmit`): exit code `0` (0 errors).
  - `npm run build` (`vite build && esbuild server.ts ...`): exit code `0`.
- **What is not done:**
  - Live Desktop browser visual click-through of report drill-downs against hosted Supabase staging could not be executed in this sandbox.
  - Full `npm run test` & `apps/mobile` lint were not re-run after Phase 10 (no mobile files were modified; all accounting/report suites ran green).

## Phase 9: Payments and banking
- **Status:** Implemented & automated tests/lint/build verified — awaiting user review before proceeding to Phase 10.
- **Files changed:**
  - `server/services/mobileSyncService.ts` (upgraded `recordPayment` to support multi-invoice `allocations[]` alongside single `invoiceId`, enforce zero/negative amount & allocation blocking, block excess allocations per invoice & cumulatively across duplicate rows and vs payment amount, block wrong-direction `payment_in`/`payment_out` & wrong-party/foreign-business allocations preserving `INVOICE_NOT_FOUND` contract, block duplicate active payments by `(partyId, type, amount, date, referenceNumber)`, resolve real `accountId`, store `unallocatedAmount`, and roll back all modified invoices/party/journal/voucher on error; added `reversePayment` with period-lock check, idempotent single-reversal journal guard, invoice `amountReceived`/`balanceDue`/`paymentStatus` restoration, and party balance reversion)
  - `server/routes/mobileSyncRoutes.ts` (added `POST /api/mobile/payments/:id/reverse` guarded by `requirePermission('cancel', 'banking')`)
  - `src/services/banking/cashBankBookService.ts` (fixed cross-account leakage where generic `accountCode` `'1010'`/`'1020'` caused multiple bank/cash accounts to mix; preserves fallback strictly when no line matches the specific `accountId` and no distinct account-specific `1010`/`1020` IDs exist)
  - `src/App.tsx` (hardened `handleRecordPaymentVoucher` against zero/negative amounts, duplicate active vouchers/journals, negative/excess/wrong-party/wrong-direction allocations, updated `inv.amountReceived` alongside `balanceDue`; added duplicate-reversal guards in `handleCancelPaymentVoucher` & `handleCancelFundTransfer` and reverted `inv.amountReceived` on cancellation)
  - `src/components/modals/PaymentVoucherModal.tsx` (populated `unallocatedAmount` for advance payments)
  - `tests/phase9_payments_and_banking.test.ts` (new Phase 9 gate test suite covering partial, advance & multi-invoice allocations, negative/excess/duplicate/wrong-direction/cross-business blocks, reversal & exact GL reconciliation, cheque clear/bounce with bank charges & double-bounce blocking, fund transfer validation & contra journal, CSV statement deduplication & reconciliation workspace, and multi-bank ledger isolation)
- **Migrations:**
  - None required in Phase 9.
- **Tests run with exact output:**
  - `npx tsx --test tests/phase9_payments_and_banking.test.ts tests/phase2_permissions_and_isolation.test.ts tests/phase3_banking.test.ts`: exit code `0` (`tests 29`, `suites 11`, `pass 29`, `fail 0`, `duration_ms 5948.9756`).
  - `npm run lint` (`tsc --noEmit`): exit code `0` (0 errors).
  - `npm --prefix apps/mobile run lint` (`tsc --noEmit`): exit code `0` (0 errors).
  - `npm run test:gst` (`tsx src/utils/gstEngine.test.ts`): exit code `0`, 13/13 `PASS` lines.
  - Prior full `npm run test` run before the 3 small fixes (`INVOICE_NOT_FOUND` code, `cashBankBookService.ts` fallback, test `accountNumber`/`ConcurrencyService`): 304/307 passed; all 3 affected suites now pass 29/29 together.
  - `npm run build` (`vite build && esbuild server.ts ...`): exit code `0` (`✓ 2550 modules transformed`, `✓ built in 11.35s`, `dist/index.html 3.86 kB`, `dist/assets/index-8HtN6aAu.js 4,548.38 kB`; `dist\server.cjs 1.1mb`, `dist\server.cjs.map 2.3mb`).
- **What is not done:**
  - Live Desktop browser & Mobile device UI click-through against hosted Supabase staging could not be executed in this sandbox.
  - `Supabase` multi-table SQL transaction wrapping for payment allocation + voucher + journal updates remains best-effort compensation inside `MobileSyncService.recordPayment` pending a dedicated Postgres RPC if desired later.
  - Full `npm run test` was not re-run in full after the 3 small fixes (the 3 affected suites passed 29/29 individually; all other 304 tests passed in the prior full run).

## Phase 8: Registers and returns
- **Status:** Implemented & automated tests/lint/build verified — awaiting user review before proceeding to Phase 9.
- **Files changed:**
  - `src/types/workspace.ts` (extended `ReturnProcessingResult` with optional `partyBalanceDelta`, `returnDocument`, `updatedOriginalInvoice`, `journalEntry`)
  - `src/services/workflows/returnService.ts` (added `getPreviouslyReturnedByItem`, `round3` decimal-safe over-return guard across duplicate lines & prior Credit/Debit Notes, rejected `Cancelled`/`Draft` & non-returnable source doc types, switched stock-movement check to `shouldAffectInventoryForDocument` so non-inventory and unmigrated legacy invoices without stock movements never move stock, propagated `branchId`/`gstRegistrationId`, and returned signed `partyBalanceDelta`)
  - `server/services/mobileSyncService.ts` (added backend return validation inside `createTransactionDocument`: verifies original exists in same business, rejects `Cancelled`/`Draft`/non-returnable sources & party mismatch, blocks over-returns with `400 OVER_RETURN_BLOCKED`, locks return `invoiceMode`/`warehouseId` and inherits `branchId`/`gstRegistrationId` from the original document)
  - `src/features/sales/SalesRegisterView.tsx` (updated to exact 7 columns: `Invoice Number`, `Customer`, `Date`, `Taxable Value`, `GST / Grand Total`, `Status`, `Actions`; removed `Due Date` & `Balance Due` from table header/rows while keeping data; added compact GST split `C / S / U / I / Cess`, `Draft` & `Cancelled` status filters, `Accept / Post invoice`, `Edit draft`, `Duplicate as draft`, `Sales Return (Credit Note)`, `Cancel invoice`, and `Delete` actions)
  - `src/features/purchases/PurchaseRegisterView.tsx` (updated to equivalent 7 columns with compact GST split, removed `Balance Due` from table only, added type filter, kept `Accept / Post bill` strictly separate from `Purchase Return (Debit Note)`, and added `Duplicate as draft` & `Edit draft`/`Edit bill`)
  - `src/components/modals/ReturnModal.tsx` (fixed React Rules of Hooks ordering, used `isPurchaseScopeDocumentType`, displayed `Invoiced`/`Returned`/`Eligible` quantities & inventory-mode notice, passed full `context` to return service, and forwarded `ReturnProcessingResult` to `onSuccess`)
  - `src/features/purchases/CreatePurchaseBillView.tsx` (added `editingBill` support so editing purchase drafts preserves ID, bill number, mode, godown, GST options, and line items)
  - `src/App.tsx` (imported `idbGetAll`, added `editingPurchaseBill` state, fixed `handleSavePurchaseBill` edit reversal parity for stock/balances/journals, wired `onPostDraft`, `onReturnInvoice`, `onDuplicatePurchase`, `onEditPurchase`, `onPostPurchase`, and synced `ReturnModal` state for invoices, journals, party balances, items, and stock movements)
  - `apps/mobile/app/(tabs)/invoices.tsx` & `apps/mobile/app/screens/create-invoice.tsx` (added compact tax split on mobile register cards, enabled editing Drafts, added separate `Accept / Post` for Drafts & Purchase Orders, added `Sales Return (Credit Note)` / `Purchase Return (Debit Note)` launching prefilled `returnFromInvoiceId` linked to original invoice)
  - `tests/phase8_registers_and_returns.test.ts` (new 3-test Phase 8 gate covering 7-column register UI contracts, full Draft -> Edit Draft -> Post -> Partial Return -> Over-Return Blocked -> Cancel flow across Inventory-Linked & Non-Inventory modes, and Purchase Return `Debit Note` + `partyBalanceDelta` + non-returnable checks)
  - `tests/phase6_business_workspace.test.ts` (added explicit `invoiceMode: 'inventory_linked'` on pre-Phase-3 sales return fixture so it aligns with Phase 3/8 stock-movement gating)
- **Migrations:**
  - None required in Phase 8.
- **Tests run with exact output:**
  - `npx tsx --test tests/phase8_registers_and_returns.test.ts`: exit code `0` (`tests 3`, `suites 1`, `pass 3`, `fail 0`, `duration_ms 16039.9636`).
  - `npm run lint` (`tsc --noEmit`): exit code `0` (0 errors).
  - `npm --prefix apps/mobile run lint` (`tsc --noEmit`): exit code `0` (0 errors).
  - `npm run test:gst` (`tsx src/utils/gstEngine.test.ts`): exit code `0`, 13/13 `PASS` lines.
  - Full `npm run test` run before updating the legacy fixture in `tests/phase6_business_workspace.test.ts`: 304/305 passed (`tests\phase6_business_workspace.test.ts:629` failed due to missing `invoiceMode: 'inventory_linked'`).
  - `npx tsx --test tests/phase6_business_workspace.test.ts` after adding `invoiceMode: 'inventory_linked'`: exit code `0` (`tests 29`, `suites 13`, `pass 29`, `fail 0`, `duration_ms 28985.6775`).
  - `npm run build` (`vite build && esbuild server.ts ...`): exit code `0` (`✓ 2550 modules transformed`, `✓ built in 18.99s`, `dist/index.html 3.86 kB`, `dist/assets/index-B9nQck8b.js 4,546.12 kB`; `dist\server.cjs 1.1mb`, `dist\server.cjs.map 2.3mb`).
- **What is not done:**
  - Live Desktop browser & Mobile device UI click-through against hosted Supabase staging could not be executed in this sandbox.
  - Full `npm run test` was not re-run in full after the 1-line `tests/phase6_business_workspace.test.ts` fixture fix (that suite passed 29/29 individually; all other 304 tests passed in the prior full run).
  - Historical `originalInvoice.balanceDue` is intentionally NOT mutated when issuing a Credit Note / Debit Note (adjustments flow through the linked return note, balanced journal entry, and party `outstandingBalance`).

## Phase 7: Complete restore and Vyapar import
- **Status:** Implemented & automated tests/lint/build verified — awaiting user review before proceeding to Phase 8.
- **Root causes fixed for why `.vyb` restore previously left only customers:**
  1. `bulkRestoreToCloud` (`src/lib/db.ts`) previously ran `Promise.all` across `warehouses`, `accounts`, `parties`, `items`, `bank_accounts`, `expenses`, and `invoices` concurrently without FK ordering, while mapping `partyId: ''` to `'cash_party'` which hierarchy triggers/FKs rejected.
  2. `VyaparV111Adapter` previously emitted unscoped global IDs (`wh_default_01`, `vyb_party_*`, `vyb_item_*`) without target-business PK/FK remapping.
  3. `VyaparV111Adapter` previously emitted journal lines referencing `vyb_oa_*` and `'acc_4010'` without materializing `other_accounts` (`vyb_oa_*`) inside `accounts[]`.
  4. Earlier RPC `2026121703` referenced nonexistent `warehouses.contact_number` and `product_batches` columns (`quantity_received`, `remaining_quantity`, `is_active`, `warehouse_id`), and deleted `payment_allocations` / `bank_statement_lines` without re-inserting them or Phase 5 party hierarchy collections (`customer_groups`, `customer_group_members`, `customer_branches`, `party_gst_registrations`, `party_contacts`, `inventory_valuation_layers`).
  5. Desktop `bulkRestoreToCloud` only pushed 11 of 22+ tables.
- **Files changed:**
  - `src/services/backup/backupRestoreIdMapper.ts` (added `prepareBackupForRestore` normalizing records in Waves 1-4 FK order, generating deterministic business-scoped old-to-new IDs in `oldToNewIdMap`, rejecting orphan children into `skippedRecords`, synthesizing missing walk-in party when missing, and generating `attachmentsReport`)
  - `supabase/migrations/2026122106_phase7_complete_atomic_restore.sql` (fixed `restore_business_backup_atomic` schema mismatches and upgraded `_restore_business_backup_subcollections` to atomically restore `customer_groups`, `customer_group_members`, `customer_branches`, `party_gst_registrations`, `party_contacts`, `payment_allocations`, `bank_statement_lines`, and `inventory_valuation_layers`)
  - `server/vyb/vybTypes.ts` & `server/vyb/adapters/vyaparV111Adapter.ts` (added `skippedRecords`, `dualRole` customer+supplier detection, lazy synthetic walk-in party instead of `partyId: ''`, materialized `other_accounts` (`vyb_oa_*`) inside `accounts[]` with valid `AccountSubtype`, joined `kb_cheque_status` against `kb_transactions`, imported `kb_item_stock_tracking` -> `productBatches`, and reported unsupported `txn_type` rows cleanly in `skippedRecords`)
  - `server/services/backupRestoreServerService.ts`, `server/routes/backupRoutes.ts`, `server.ts`, `src/types/sync.ts` (added `mode: 'new_business'` / `createNewBusiness` + `newBusinessName` via `businessCreator`, hydrated all 27 collections + `attachmentsManifest` in `SupabaseBackupAdapter` and `InMemoryBackupAdapter` with full pre-restore snapshot rollback on failure, ran `prepareBackupForRestore` on preview & restore, and surfaced `skippedRecords`, `unmappedTables`, `unmappedFields`, `attachmentsReport`, `idMappingsCount`, and `restoredBusinessId`)
  - `src/lib/db.ts` (scoped `warehouse_id`, `branch_id`, and `gst_registration_id` in `mapInvoiceToDb`/`mapInvoiceItemToDb`, and rewrote `bulkRestoreToCloud` into sequential Waves 1-4 via `prepareBackupForRestore` across all 22+ tables with root parties inserted before child parties)
  - `packages/api-client/index.ts`, `src/services/backup/BackupTypes.ts`, `src/services/backup/invbakServerClient.ts`, `src/services/backup/BackupManager.ts`, `src/services/backup/BackupRestorer.ts`, `src/services/backup/VybImportAdapter.ts`, `src/features/settings/SettingsView.tsx`, `apps/mobile/app/screens/backup-manager.tsx` (added `new_business` + `newBusinessName`, `skippedRecords`, `unmappedTables`, and `attachmentsReport` support across shared API client, Desktop Settings, Mobile Backup Manager, and atomic IDB fallback)
  - `docs/BACKUP_COVERAGE.md` (updated 73-table coverage matrix with separate `.invbak`, `.json`, `.csv`, and `.vyb` format sections, FK dependency order Waves 1-4, old-to-new ID mapping rules, and rollback boundaries)
  - `tests/phase7_complete_restore_and_vyb.test.ts` (added 7G complete round-trip tests across `.invbak` v2, `.json`, `.csv`, and realistic SQLite v111 `.vyb` fixtures covering counts, relationships, totals, stock qty/layers, GST splits, trial balance, allocations, `new_business` creation, cross-tenant collision prevention, orphan/unsupported record skipping, and forced mid-restore rollback)
- **Migrations:**
  - Created `supabase/migrations/2026122106_phase7_complete_atomic_restore.sql` (**not yet applied** to hosted Supabase — `.env` absent locally).
- **Tests run with exact output:**
  - `npm run lint` (`tsc --noEmit`): exit code `0` (0 errors).
  - `npm --prefix apps/mobile run lint` (`tsc --noEmit`): exit code `0` (0 errors).
  - `npm run test:gst` (`tsx src/utils/gstEngine.test.ts`): exit code `0`, 13/13 `PASS` lines.
  - `npm run test` (`tsx --test tests/**/*.test.ts`): exit code `0` (`tests 302`, `suites 95`, `pass 302`, `fail 0`, `cancelled 0`, `skipped 0`, `todo 0`, `duration_ms 49671.5937`).
  - `npx tsx --test tests/phase7_complete_restore_and_vyb.test.ts`: exit code `0` (`tests 4`, `suites 1`, `pass 4`, `fail 0`, `duration_ms 7865.7334`).
  - `npm run build` (`vite build && esbuild server.ts ...`): exit code `0` (`✓ 2550 modules transformed`, `✓ built in 25.26s`, `dist/index.html 3.86 kB`, `dist/assets/index-BbsLL7KG.js 4,533.25 kB`; `dist\server.cjs 1.1mb`, `dist\server.cjs.map 2.3mb`).
- **What is not done:**
  - `supabase/migrations/2026122106_phase7_complete_atomic_restore.sql` has not been applied or executed directly against a hosted PostgreSQL/Supabase instance in this environment (`.env` absent locally).
  - No user-supplied external customer `.vyb` file was present in the repository or attached in this session, so `.vyb` verification used the repository's `.vyb` fixtures plus our SQLite `user_version = 111` multi-table test fixture.
  - Live Desktop browser & Mobile device UI click-through against hosted Supabase could not be executed in this sandbox.
