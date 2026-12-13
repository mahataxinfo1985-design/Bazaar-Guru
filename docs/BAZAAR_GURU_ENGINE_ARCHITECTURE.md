# Bazaar-Guru Complete Engine & System Architecture

This document explains how Bazaar-Guru's actual engines operate across the frontend, Express backend, SQLite/IndexedDB stores, and Supabase PostgreSQL layer, including verified workflow diagrams, transaction boundaries, and current gaps.

---

## 1. High-Level System Architecture

```mermaid
flowchart TB
    Browser["React 19 + TypeScript + Vite SPA"] -->|Supabase Auth & Data Calls| SB["Supabase Auth & PostgreSQL (RLS)"]
    Browser -->|HSN Validation & .vyb Binary APIs| Express["Express 4 Server (server.ts)"]
    Browser <-->|Fast Local Cache| IDB["IndexedDB (idb.ts)"]
    Express -->|Read/Write Authoritative HSN Master| HsnDB["SQLite HSN Master (node:sqlite)"]
    Express -->|Isolated Temp .vyp Parsing/Generation| TempVyb["Temp SQLite + fflate ZIP Workspace"]
```

- **Frontend:** React 19, TypeScript, Tailwind CSS v4, built via Vite 6. State orchestration resides in `src/App.tsx`, dispatching across feature views (`src/features/*`) and domain services (`src/services/*`).
- **Backend:** Express (`server.ts`) compiled via `esbuild` (`dist/server.cjs`). Mounts `/api/health`, `/api/hsn/*`, `/api/products`, `/api/invoices`, `/api/purchases`, and `/api/backup/vyb/*`.
- **Supabase Authentication:** Client uses `@supabase/supabase-js` (`src/lib/supabase.ts`) with JWT persisted in `localStorage`. Express validates `Authorization: Bearer <jwt>` using `getSupabaseAdmin().auth.getUser(token)` inside `server/auth/authMiddleware.ts`.
- **Business & Tenant Isolation:**
  - `server/auth/authMiddleware.ts` checks `x-business-id` against `user.id` and queries `public.business_members` whenever a client targets another business ID, rejecting unauthorized tenants with `HTTP 403 TENANT_FORBIDDEN`.
  - Database-level RLS policies are defined in `supabase/all_migrations.sql` and `supabase/migrations/20261213_hsn_master_and_vyb.sql`.
  - *Observed Reality:* Remote Supabase tables currently return `PGRST205` until the SQL migration scripts are executed against the cloud Postgres database; until then, Express endpoints + IDB remain operational while cloud sync catches up automatically once schema deployment is run.

---

## 2. Core Engines Detailed Specification

### 2.1 Sales Invoice Lifecycle Engine (`CreateSalesInvoiceView.tsx`, `src/App.tsx`)

```mermaid
flowchart LR
    UI["Invoice Form UI"] -->|Period Lock Check| Per["canPostToDate"]
    Per -->|HSN Master Check| HSN["POST /api/invoices -> hsnRepository"]
    HSN -->|Tax Calc| GST["gstEngine.calculateInvoiceTotals"]
    GST -->|Stock Availability Check| InvChk["validateStockAvailability"]
    InvChk -->|Persist Header + Items| Store["IDB + Supabase upsertInvoice"]
    Store -->|Double-Entry JE + COGS JE| Acc["journalEngine"]
    Store -->|Stock Out + FIFO/WAC| Stk["stockMovementService / valuationService"]
    Store -->|PDF Render| PDF["pdfGenerator (jsPDF)"]
    Acc --> Rep["financialReports"]
```

- **Inputs:** `Invoice`, `Party` state, `BusinessProfile` state, line items, `AccountingPeriod[]`, `inventoryConfig`.
- **Validation Rules:** Accounting period must be `'open'`; backend `/api/invoices` verifies every line item's `hsnCode` exists, is active, and matches invoice date; stock availability checked when `allowNegativeStock === false`.
- **Transaction Boundary Limitation:** On the Express REST layer `/api/invoices` validates cleanly; `src/lib/db.ts` includes a `create_sales_invoice_atomic` Supabase RPC wrapper with fallback to sequential header/line-item upserts in `App.tsx` when RPC is absent.

### 2.2 GST Calculation Engine (`src/utils/gstEngine.ts`)

- **Inputs:** Line items (`unitPrice`, `qty`, `discount`, `discountType`, `gstRate`), `businessState`, `partyState`, `cess`, `roundOffEnabled`.
- **Processing Logic:**
  - Compares normalized `businessState` vs `partyState`: matches &rarr; splits `gstRate / 2` evenly into rounded `cgst` and `sgst`; differs &rarr; applies `igst`.
  - Computes `taxableValue = max(0, baseAmount - itemDiscountAmount)`.
  - Applies rupee `Math.round` round-off within `±0.50` when enabled and generates Indian Rupees verbal text via `numberToIndianWords()`.
- **Separation:** Does not hardcode or infer GST rates from `hsnRepository`.
- **Status:** **COMPLETE AND TESTED** (`src/utils/gstEngine.test.ts`).

### 2.3 HSN Classification & Validation Engine (`server/hsn/hsnRepository.ts`, `HsnSelector.tsx`)

- **Inputs:** Normalized numeric code (2/4/6/8 digits) + optional `asOfDate`.
- **Processing Logic:** Queries `hsn_master` table (`node:sqlite`); checks existence (never accepts arbitrary numbers), checks `is_active === 1`, validates `effective_from <= date <= effective_to`, returns hierarchy (`chapter` &rarr; `heading` &rarr; `subheading` &rarr; `tariffItem`).
- **Outputs:** `HsnValidationResult` with official description & dataset version (`CBIC-GST-CORE-2026.1`), or explicit rejection (`NOT_FOUND`, `INACTIVE_CODE`, `EFFECTIVE_DATE_MISMATCH`, `INVALID_FORMAT`).
- **Limitation:** Full 12,000+ 8-digit customs CSV is not bundled directly and must be loaded via `scripts/import_hsn_dataset.ts` or `/api/hsn/import`.

### 2.4 Inventory, Stock Movement & Valuation Engine (`stockMovementService.ts`, `valuationService.ts`)

- **Inputs:** Products (`itemType`, `trackStock`), stock-in/out movements (`opening_stock`, `purchase`, `sales`, `transfer`, `adjustment`, returns), valuation method (`weighted_average` | `fifo`).
- **Processing Logic:**
  - Physical stock tracking explicitly skips `service` and `non_stock` items (`isPhysicalInventoryTracked`).
  - Current stock balance is reconstructed deterministically from `StockMovement` ledger (`SUM(quantityIn) - SUM(quantityOut)`).
  - Weighted Average recomputes average cost on incoming purchases; FIFO maintains chronological `InventoryValuationLayer` queues consumed oldest-first on sales and restored on sales returns.
- **Status:** **COMPLETE AND TESTED** (`tests/phase4_inventory_reports.test.ts`).

### 2.5 Double-Entry Accounting & Ledger Engine (`journalEngine.ts`, `accountingService.ts`, `periodService.ts`)

- **Processing Logic:** Generates balanced journals (`Debits == Credits` within `0.01` tolerance) for Sales Invoices, COGS, Purchase Bills, Credit/Debit Notes, Payment In/Out, Operating Expenses, Fund Transfers, Cheque clearances/bounces, and Stock Adjustments.
- **Validation:** `validateJournalEntry` enforces `>= 2` lines, single-directional Dr/Cr, active COA accounts, period lock (`status === 'open'`), and balance equality.
- **Outputs:** Live COA balances, Party Ledgers (`1200` A/R & `2010` A/P), Trial Balance, P&L, Balance Sheet, Cash Flow, Daybook (`financialReports.ts`).
- **Status:** **COMPLETE AND TESTED** (`tests/accounting_engine.test.ts`).

### 2.6 Payments, Banking & Reconciliation Engine (`src/services/banking/*`)

- **Capabilities:** Bank & Cash accounts, FIFO invoice payment allocation, Receipt/Payment Vouchers, Contra Transfers (cash-bank-bank with overdraft protection), Cheque lifecycle (`received -> deposited -> cleared/bounced`), CSV statement import, auto-matching, and Bank Reconciliation Statements.
- **Status:** **COMPLETE AND TESTED** (`tests/phase3_banking.test.ts`).

### 2.7 Purchase & Expense Engines

- **Purchase Engine:** `CreatePurchaseBillView.tsx` + `handleSavePurchaseBill` posts Input GST ITC, increases Accounts Payable, creates WAC/FIFO purchase layers & stock-in movements, and validates HSN codes on `/api/purchases`.
- **Expense Engine:** `ExpensesView.tsx` + `ExpenseModal.tsx` posts Expense debit + Cash/Bank/Payable credit journals via `createExpenseJournalEntry`.

### 2.8 PDF, Print & Export Engines (`pdfGenerator.ts`, `exportHelpers.ts`, `settingsService.ts`)

- **PDF Engine:** `jsPDF` with embedded base64 NotoSans TTF fonts supporting the `₹` symbol across 6 themes (`classic`, `modern`, `compact` 80mm thermal, `elegant`, `bold`, `monochrome`).
- **Export Engine:** CSV (with UTF-8 BOM + RFC 4180 quote escaping), JSON invoice/bulk export, and `.xlsx`/CSV register exports.

### 2.9 Unified Backup, Restore & `.vyb` Interoperability Engine

- **Client Layer (`src/services/backup/`):** `BackupManager` coordinates `InvBakAdapter` (v3.0 JSON SHA-256), `JsonBackupAdapter`, `VybImportAdapter`, `VybExportAdapter`, `BackupValidator`, `BackupRestorer` (pre-restore snapshot + rollback), and `BackupMigrationService` (v2.0 &rarr; v3.0).
- **Server Layer (`server/vyb/`):** `vybArchiveParser` (Central Directory ZIP-bomb + path traversal guard + read-only `node:sqlite`), `VyaparV111Adapter` (preserves historical totals, maps IDs, audits HSN without rejecting old backups, reports unmapped tables), and `vybExporter` (generates genuine `.vyb` SQLite archives).

### 2.10 Audit Logging & Error Handling

- **Audit Trail:** `auditTrailService.ts` appends immutable timestamps & actions into `audit_events` store with entity/user/date filtering.
- **Error Handling:** Backend endpoints validate inputs explicitly, return structured HTTP status codes (`400`, `401`, `403`, `404`, `413`, `500`), strip framework fingerprinting headers (`x-powered-by`), and never log private tenant payloads.
