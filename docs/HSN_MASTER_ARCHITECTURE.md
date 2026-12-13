# HSN Master Architecture & Backend Validation Enforcement

---

## 1. Overview

Bazaar-Guru enforces authoritative server-side HSN (Harmonized System of Nomenclature) and SAC (Services Accounting Code) validation backed by a dedicated database table (`hsn_master`). Numeric pattern matching alone is explicitly rejected: every code must **exist in the HSN master database**, be **active (`is_active = 1`)**, and match **effective dates (`effective_from <= date <= effective_to`)**.

---

## 2. Database Schema

Defined in both:
- Server SQLite database (`server/hsn/hsnRepository.ts` -> `data/hsn_master.db`)
- Supabase PostgreSQL migration (`supabase/migrations/20261213_hsn_master_and_vyb.sql` -> `public.hsn_master`)

Columns & Hierarchy:
- `code` (PK), `code_type` (`HSN` | `SAC`)
- Hierarchy: `chapter` (2-digit) &rarr; `heading` (4-digit) &rarr; `subheading` (6-digit) &rarr; `tariff_item` (8-digit), linked via `parent_code`
- `description` (official WCO / CBIC tariff description)
- Lifecycle: `effective_from`, `effective_to`, `is_active`, `source`, `dataset_version`, `updated_at`

---

## 3. Backend Validation Endpoints (`server/routes/hsnRoutes.ts` & `entityRoutes.ts`)

| Method & Endpoint | Auth | Purpose |
|---|---|---|
| `GET /api/hsn/stats` | Public | Returns dataset counts, version, sources, and `fullTariffLoaded` flag |
| `GET /api/hsn/validate/:code?date=YYYY-MM-DD` | Public | Authoritative format, existence, active flag & effective-date check |
| `GET /api/hsn/search?q=...&chapter=...&heading=...&type=...` | Public | Search by code prefix, description keywords, chapter, or heading |
| `GET /api/hsn/:code` | Public | Fetch full classification hierarchy record |
| `POST /api/hsn/import` | Bearer JWT | Authenticated dataset loader for CSV/JSON official tariff updates |
| `POST /api/products`, `PUT /api/products/:id` | Bearer JWT | Rejects HTTP 400 (`INVALID_HSN_CODE`) if HSN invalid/missing |
| `POST /api/products/bulk-import` | Bearer JWT | Parses CSV and rejects individual invalid HSN rows cleanly |
| `POST /api/invoices`, `POST /api/purchases` | Bearer JWT | Rejects HTTP 400 (`INVALID_HSN_CODE`) if any line item fails HSN validation |

---

## 4. Frontend Integration (`HsnSelector.tsx` & `hsnClientService.ts`)

- Integrated across `ProductModal.tsx`, `ItemModal.tsx`, `CreateSalesInvoiceView.tsx`, `CreatePurchaseBillView.tsx`, and `App.tsx` save handlers.
- Provides debounced search across code/description/chapter/heading, shows live official classification badge (`HSN 4016 (Ch. 40 / Hdg. 4016): Other articles of vulcanised rubber...`), and prevents saving invalid codes with:
  > *"This HSN code does not exist in the HSN master. Please enter a valid HSN code."*

---

## 5. GST Rate Separation & Historical Backup Preservation

- **Separation of Concerns:** HSN master stores classification & lifecycle ONLY; GST slab rates (`gstRate`) and tax calculations (`gstEngine.ts`) remain cleanly decoupled without blindly overriding user-entered or historical tax rates.
- **Historical Restoration Rule:** During `.vyb` or `.invbak` historical restoration, historical invoices and products are **never rejected** or altered if their historical HSN codes are absent from today's dataset. Instead, `VybImportAdapter` evaluates and flags them cleanly under `hsnAudit` (`valid_active`, `historical_unverified`, `inactive_code`, `effective_date_mismatch`, `missing_code`).
