# Bazaar-Guru Implementation Report: HSN/SAC Master Integration, Workbook Ingestion & UPI QR Fix

**Date:** December 13, 2026  
**Scope:** Full `HSN_SAC.xlsx` Master Ingestion Pipeline, Separate `hsn_master` & `sac_master` Architecture, Backend-Enforced Validation Across Products/Services/Invoices/Purchases/Quotations/Returns, UPI QR Resolution Fix, Automated Tests & Documentation

---

## 1. Summary of Changes by Component

### Database Migrations (`supabase/`)
- `supabase/migrations/20261214_hsn_sac_master_tables.sql` (and mirrored in `supabase/all_migrations.sql`; reconciled with `20261213_hsn_master_and_vyb.sql`):
  - `public.hsn_master`: Separate Goods HSN master (`id UUID PK`, `hsn_code TEXT UNIQUE NOT NULL`, `description TEXT`, `code_length INTEGER`, `source_sheet`, `source_version`, `is_active`, B-tree prefix + GIN trigram/FTS indexes, `SELECT`-only RLS, write privileges revoked from `anon`/`authenticated`).
  - `public.sac_master`: Separate Services SAC master (`id UUID PK`, `sac_code TEXT UNIQUE NOT NULL`, `description TEXT NOT NULL`, `code_length INTEGER`, `source_sheet`, `source_version`, `is_active`, indexes, `SELECT`-only RLS, write privileges revoked from `anon`/`authenticated`).
  - `public.hsn_sac_import_batches`: Checksum-keyed SHA-256 import batch log preventing duplicate re-imports of identical files.
  - `public.items` & `public.invoice_items`: Added `item_type`, `sac_code`, `classification_description`, and goods-vs-service mutual-exclusivity check constraint.

### Backend Workbook Parser, Importer & Validation (`server/` & `scripts/`)
- `server/data/HSN_SAC.xlsx`: Immutable read-only copy of uploaded `HSN_SAC.xlsx` (`SHA-256: 051108e31063f1ef0d6dfb005a622bcc848878fa2d94fae51a73e67f8916871e`).
- `server/hsn/hsnSacWorkbookParser.ts`: Reads `HSN_MSTR` (`21,935` rows) and `SAC_MSTR` (`681` rows) as exact strings, preserving `1,774` leading-zero codes and internal whitespace (`2307 00`, `2514 00`), rejecting empty codes, detecting duplicates, and flagging row 10762 (`52083110`) `#NAME?` formula error (`NULL` description) + 20 `"-"` rows cleanly.
- `server/hsn/supabaseHsnImporter.ts` & `scripts/import_hsn_dataset.ts`: Controlled, idempotent batch upserter and post-import count verifier (`PGRST205` migration check before upsert).
- `server/hsn/hsnRepository.ts`: Replaced local `node:sqlite` DB file with separated `hsn_master` / `sac_master` exact-match lookup, no auto-truncation, no prefix fallback, strict goods (`HSN`) vs service (`SAC`) enforcement (`validateHSNCode`, `validateSACCode`, `validateItemClassification`, `getHSNDetails`, `getSACDetails`, `searchHSNCodes`, `searchSACCodes`), and live Supabase query support.
- `server/routes/hsnRoutes.ts`, `server/routes/sacRoutes.ts`, `server.ts`: Added `GET/POST /api/hsn/validate`, `GET /api/hsn/search` (limit <= 50, query <= 120), `GET /api/hsn/:code`, `GET/POST /api/sac/validate`, `GET /api/sac/search`, `GET /api/sac/:code`, and `403` admin restriction on `POST /api/hsn/import`.
- `server/routes/entityRoutes.ts`: Server-side validation across `POST /api/products`, `PUT /api/products/:id`, `POST /api/products/bulk-import`, `POST /api/invoices`, `POST /api/purchases`, `POST /api/quotations`, `POST /api/returns`, `POST /api/credit-notes`, and `POST /api/debit-notes`, preserving `isHistoricalSnapshot` transactions immutably.

### Frontend UI, Client Services & UPI QR Fix (`src/`)
- Removed hardcoded `HSN_SAC_REGISTRY` mock array and CSV `'8471'` fallback from `src/services/catalog/productCatalogService.ts`, and removed keyword guesser `getAutomatedHsn` from `ItemModal.tsx` & `ProductModal.tsx`.
- Updated `src/services/hsn/hsnClientService.ts`, `src/components/shared/HsnSelector.tsx` (paginated HSN vs SAC dropdown with `Load more`, loading/empty/error states), `ProductModal.tsx`, `ItemModal.tsx`, `CreateSalesInvoiceView.tsx`, `CreatePurchaseBillView.tsx`, `src/types.ts`, `src/types/inventory.ts`, and `src/lib/db.ts`.
- **UPI QR Fix (`src/utils/upiQr.ts`, `src/utils/pdfGenerator.ts`, `src/components/modals/DocumentViewerModal.tsx`, `src/App.tsx`):** Added `resolveEffectiveBusinessProfile(profile, bankAccounts)` so UPI IDs saved in Payments & Banking (`bankAccounts`) or Settings (`primaryBank.upiId`) automatically surface in Invoice Preview & PDF; fixed `generateInvoicePDF` fallback (`precomputedQrDataUrl || await generateUpiQrDataUrl(...)`) when `null` is passed before async preview QR completes; hardened `QRCode` CJS/ESM resolution + canvas fallback.

---

## 2. Workstream Status Summary

| Workstream | Status |
|---|---|
| `HSN_SAC.xlsx` Workbook Parser & Quality Reporting (`21,935` HSN + `681` SAC = `22,616`) | **COMPLETE AND TESTED** |
| Supabase Migrations (`hsn_master`, `sac_master`, `hsn_sac_import_batches`, RLS) | **COMPLETE** *(SQL created; pending SQL Editor execution on remote Supabase)* |
| Live Supabase Batch Import (`scripts/import_hsn_dataset.ts`) | **BLOCKED BY PENDING DDL** *(Stops safely reporting `migrationRequired: true` / `PGRST205`)* |
| Backend HSN/SAC Validation Engine & REST Endpoints (`/api/hsn/*`, `/api/sac/*`) | **COMPLETE AND TESTED** |
| Workflow Enforcement & Frontend Lookup Integration | **COMPLETE AND TESTED** |
| UPI QR Generation & Preview/PDF Sync Fix | **COMPLETE AND TESTED** |
