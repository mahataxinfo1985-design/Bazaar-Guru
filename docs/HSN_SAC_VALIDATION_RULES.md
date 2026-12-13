# Bazaar-Guru: HSN & SAC Validation Rules

## 1. Core Server-Side Validation Engine

All authoritative validation resides in `server/hsn/hsnRepository.ts` (`HsnRepository` and exported helpers `validateHSNCode`, `validateSACCode`, `getHSNDetails`, `getSACDetails`, `searchHSNCodes`, `searchSACCodes`).

### Goods (HSN) Validation (`validateHSNCode`)
1. Trims **only** accidental surrounding whitespace (`String(code).trim()`); internal spaces (`2307 00`, `2514 00`) and leading zeros (`01`, `0101`, `03061910`) are preserved verbatim.
2. Rejects empty values (`400 EMPTY_CODE`).
3. Rejects SAC codes submitted as HSN (`400 CLASSIFICATION_MISMATCH`).
4. Looks up **only** exact membership in `hsn_master`.
5. **No truncation and no prefix fallback:** Submitting an 8-digit code such as `84719999` is rejected (`404 NOT_FOUND`) even though `8471` exists in `hsn_master`. Shorter codes (`01`, `4016`, 5/6/7/8-digit codes) are valid **only** when that exact code row exists in `hsn_master`.
6. Checks `is_active` and optional `effective_from` / `effective_to` dates.

### Services (SAC) Validation (`validateSACCode`)
1. Preserves exact string formatting after surrounding whitespace trim.
2. Rejects empty values (`400 EMPTY_CODE`).
3. Rejects HSN codes submitted as SAC (`400 CLASSIFICATION_MISMATCH`).
4. Looks up **only** exact membership in `sac_master` (`404 NOT_FOUND` when absent).

### Classification Mutual Exclusivity (`validateItemClassification`)
- `itemType === 'goods'`: requires valid `hsnCode` in `hsn_master`; `sacCode` must be empty.
- `itemType === 'service'`: requires valid `sacCode` in `sac_master`; `hsnCode` must be empty.
- Providing both `hsnCode` and `sacCode` non-empty on the same product/service is rejected (`400 CLASSIFICATION_MISMATCH`).

## 2. Workflow Enforcement Points

| Workflow | Enforcement Point | Behaviour |
|---|---|---|
| Product Create (Goods / Service) | `POST /api/products`, `ProductModal.tsx`, `ItemModal.tsx` | Rejects missing/invalid HSN/SAC or swapped code types (`400`) |
| Product Edit | `PUT /api/products/:id`, `ProductModal.tsx` | Re-validates against exact `hsn_master` / `sac_master` |
| Bulk CSV / Row Import | `POST /api/products/bulk-import` | Per-row validation; rejects invalid rows with row & SKU error details (never auto-substitutes default `'8471'`) |
| Sales Invoices | `POST /api/invoices`, `CreateSalesInvoiceView.tsx` | Validates every line item before persistence |
| Purchase Invoices | `POST /api/purchases`, `CreatePurchaseBillView.tsx` | Validates every line item before persistence |
| Quotations / Estimates | `POST /api/quotations`, `validateDocumentViaBackend('quotation', ...)` | Enforces exact HSN/SAC on line items |
| Returns, Credit & Debit Notes | `POST /api/returns`, `POST /api/credit-notes`, `POST /api/debit-notes` | Enforces exact HSN/SAC unless marked immutable historical snapshot |
| Backup Restore (`.vyb`/`.invbak`/`.json`) | `server/vyb/adapters/vyaparV111Adapter.ts` | Preserves historical invoice snapshots immutably; flags unresolved historical codes for review without breaking historical tax totals |
