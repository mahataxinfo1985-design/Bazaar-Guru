# Bazaar-Guru: HSN & SAC Master API Reference

All endpoints are served from Express (`server/routes/hsnRoutes.ts` mounted at `/api/hsn`, `server/routes/sacRoutes.ts` mounted at `/api/sac`, and write enforcement routes at `/api/*` via `server/routes/entityRoutes.ts`).

## 1. HSN Endpoints (`/api/hsn`)

### `GET /api/hsn/search`
- **Query Params:** `q` (max 120 chars), `chapter`, `heading`, `limit` (`1..50`, default `20`), `offset` (`>= 0`, default `0`).
- **Response (`200 OK`):** `{ results, count, total, limit, offset, datasetVersion, fullTariffLoaded }`.
- **Errors:** `400 INVALID_QUERY` if `q.length > 120` or `limit`/`offset` out of bounds.

### `GET /api/hsn/:code`
- Looks up exact `hsn_code` in `hsn_master` (live Supabase PostgreSQL when deployed, fallback workbook store otherwise).
- **Response:** `200 OK` with master record, or `404 NOT_FOUND`.

### `POST /api/hsn/validate` & `GET /api/hsn/validate/:code`
- **Body (`POST`):** `{ "code": "01011010", "asOfDate": "2026-12-13" }`.
- **Responses:**
  - `200 OK`: `{ valid: true, code, codeType: "HSN", classification: "goods", description, ... }`
  - `400`: `EMPTY_CODE`, `INVALID_FORMAT`, or `CLASSIFICATION_MISMATCH` (e.g. passing a SAC code)
  - `404`: `NOT_FOUND`, `INACTIVE_CODE`, or `EFFECTIVE_DATE_MISMATCH`

### `GET /api/hsn/stats`
- Returns dataset totals (`hsnCount`, `sacCount`, `totalRecords`, `expectedHsnCount`, `expectedSacCount`, `fileChecksum`, `datasetVersion`, `warningsCount`).

### `POST /api/hsn/import` (Admin Restricted)
- Requires `Authorization: Bearer <jwt>` AND valid admin secret header (`x-admin-secret`).
- Ordinary authenticated users receive `403 ADMIN_REQUIRED`; unauthenticated requests receive `401 UNAUTHORIZED`.

## 2. SAC Endpoints (`/api/sac`)

### `GET /api/sac/search`
- **Query Params:** `q` (max 120 chars), `limit` (`1..50`, default `20`), `offset` (`>= 0`, default `0`).
- **Response (`200 OK`):** `{ results, count, total, limit, offset, datasetVersion, fullTariffLoaded }`.

### `GET /api/sac/:code`
- Looks up exact `sac_code` in `sac_master`. Returns `200 OK` or `404 NOT_FOUND`.

### `POST /api/sac/validate` & `GET /api/sac/validate/:code`
- **Body (`POST`):** `{ "code": "998313", "asOfDate": "2026-12-13" }`.
- **Responses:**
  - `200 OK`: `{ valid: true, code: "998313", codeType: "SAC", classification: "service", description, ... }`
  - `400`: `EMPTY_CODE`, `INVALID_FORMAT`, or `CLASSIFICATION_MISMATCH` (e.g. passing an HSN goods code like `8471`)
  - `404`: `NOT_FOUND`

## 3. Classification-Enforced Entity Write Endpoints (`/api`)

- `POST /api/products` & `PUT /api/products/:id` (enforces `itemType` -> `hsn_master` or `sac_master`, rejects mixed codes)
- `POST /api/products/bulk-import` (validates CSV/rows per record against `hsn_master`/`sac_master`)
- `POST /api/invoices`
- `POST /api/purchases`
- `POST /api/quotations`
- `POST /api/returns`, `POST /api/credit-notes`, `POST /api/debit-notes`
