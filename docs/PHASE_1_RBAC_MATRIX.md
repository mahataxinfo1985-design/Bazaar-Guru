# Phase 1D: Canonical Role & RBAC Permission Matrix

**Single Source of Truth:** `src/services/auth/rbacService.ts` + `src/types/workspace.ts`  
**Database Enforcement:** `chk_business_members_canonical_role` (`supabase/migrations/2026121401_phase1_roles_and_actor_columns.sql`) + `has_business_role()` RLS (`2026121404_*.sql`)

---

## 1. Canonical Roles & Legacy Migration Mapping

| Canonical Role (`role`) | Rank | Description | Legacy Alias Mapping (`normalizeBusinessRole` & SQL Migration) |
|---|---:|---|---|
| `owner` | 100 | Legal business owner; full privileges + team/admin management + business deletion | `owner` -> `owner` |
| `admin` | 90 | Business administrator; full operational & settings access; manages operational roles below `admin` | `admin`, `administrator` -> `admin` |
| `accountant` | 70 | Financial controller / CA; posting, banking, reconciliations, accounting, reports, audit view | `accountant` -> `accountant` |
| `sales_manager` | 60 | Full sales pipeline, approvals, customer management, sales reports | `sales_manager` -> `sales_manager` |
| `purchase_manager` | 60 | Purchase orders/bills, supplier management, inventory intake, expenses | `purchase_manager` -> `purchase_manager` |
| `inventory_manager` | 55 | Product/service catalog, warehouses, transfers, stock adjustments | `inventory_manager` -> `inventory_manager` |
| `sales_staff` | 40 | Counter/field biller; sales creation and basic customer creation | `sales_staff`, `salesperson` (legacy SQL), `sales_rep`, `staff` -> `sales_staff` |
| `cashier` | 35 | POS / receipt entry; counter sales, banking receipts, basic expenses | `cashier` -> `cashier` |
| `viewer` | 10 | Strictly read-only visibility across business records; zero writes or admin actions | `viewer`, `read_only` -> `viewer` *(unrecognized legacy DB strings fail closed to `'viewer'` in SQL migration with original preserved in `legacy_role_before_phase1`; unknown runtime roles fail closed to `null`)* |

---

## 2. Canonical Permission Matrix (`ROLE_PERMISSIONS`)

| Resource Scope | `owner` | `admin` | `accountant` | `sales_manager` | `purchase_manager` | `inventory_manager` | `sales_staff` | `cashier` | `viewer` |
|---|---|---|---|---|---|---|---|---|---|
| **Business Settings (`settings`)** | `view`, `manage_settings`, `manage_users` | `view`, `manage_settings` | — | — | — | — | — | — | — |
| **Team & Membership (`team`)** | `view`, `manage_users` *(non-owner)* | `view`, `manage_users` *(excl. owner/admin)* | — | — | — | — | — | — | — |
| **Customers (`customers` / `parties`)** | `view`, `create`, `edit`, `delete_draft`, `export` | `view`, `create`, `edit`, `delete_draft`, `export` | `view`, `edit`, `export` | `view`, `create`, `edit`, `export` | `view`, `create`, `edit`, `export` *(parties/suppliers)* | `view` *(suppliers)* | `view`, `create` | `view` | `view` |
| **Suppliers (`suppliers` / `parties`)** | `view`, `create`, `edit`, `delete_draft`, `export` | `view`, `create`, `edit`, `delete_draft`, `export` | `view`, `edit`, `export` | — | `view`, `create`, `edit`, `export` | `view` | — | — | `view` |
| **Sales Invoices (`sales`)** | `view`, `create`, `edit`, `delete_draft`, `approve`, `post`, `cancel`, `export` | Same as owner | `view`, `post`, `export` | `view`, `create`, `edit`, `delete_draft`, `approve`, `post`, `export` | — | `view` | `view`, `create` | `view`, `create` | `view` |
| **Purchase Invoices (`purchases`)** | `view`, `create`, `edit`, `delete_draft`, `approve`, `post`, `cancel`, `export` | Same as owner | `view`, `post`, `export` | — | `view`, `create`, `edit`, `delete_draft`, `approve`, `post`, `export` | `view` | — | — | `view` |
| **Payments & Banking (`banking`)** | Full (`view..export`) | Full | `view`, `create`, `edit`, `post`, `export` | — | — | — | — | `view`, `create` | `view` |
| **Inventory & Stock (`inventory`)** | Full | Full | `view`, `export` | `view` | `view`, `create`, `edit` | `view`, `create`, `edit`, `post`, `export` | `view` | — | `view` |
| **Expenses (`expenses`)** | Full | Full | `view`, `create`, `edit`, `post`, `export` | — | `view`, `create`, `edit` | — | — | `view`, `create` | `view` |
| **Reports (`reports`)** | `view`, `export` | `view`, `export` | `view`, `export` | `view`, `export` | `view`, `export` | `view`, `export` | — | — | `view` |
| **Accounting & Ledgers (`accounting`)** | Full | Full | `view`, `create`, `edit`, `post`, `export` | — | — | — | — | — | `view` |
| **Data Export / Docs (`documents`)** | `view`, `create`, `edit`, `delete_draft`, `export` | Same as owner | `view`, `create`, `export` | `view`, `create`, `export` | `view`, `create` | — | — | — | `view` |
| **Audit Log (`audit`)** | `view`, `create` *(append-only; NO edit/delete)* | `view`, `create` | `view`, `create` | `create` *(actor events)* | `create` | `create` | `create` | `create` | — |

---

## 3. Express Endpoint Enforcement Mapping

| Endpoint | Required Action / Guard | Permitted Roles |
|---|---|---|
| `POST /api/products`, `POST /api/products/bulk-import` | `create` on `inventory` | `owner`, `admin`, `purchase_manager`, `inventory_manager` |
| `PUT /api/products/:id` | `edit` on `inventory` | `owner`, `admin`, `purchase_manager`, `inventory_manager` |
| `POST /api/invoices`, `POST /api/quotations`, `POST /api/returns`, `POST /api/credit-notes` | `create` on `sales` | `owner`, `admin`, `sales_manager`, `sales_staff`, `cashier` |
| `POST /api/purchases`, `POST /api/debit-notes` | `create` on `purchases` | `owner`, `admin`, `purchase_manager` |
| `POST /api/backup/vyb/inspect` | `view` on `settings` | `owner`, `admin` |
| `POST /api/backup/vyb/import` | `manage_settings` on `settings` | `owner`, `admin` |
| `POST /api/backup/vyb/export` | `export` on `documents` | `owner`, `admin`, `accountant`, `sales_manager` |
| `GET /api/workspace/snapshot` | Active verified membership | All 9 active roles |
| `PUT /api/workspace/snapshot` | `requireNonReadOnlyMember()` | All active roles except `viewer` |
| `DELETE /api/workspace/snapshot` | `manage_settings` on `settings` | `owner`, `admin` |
| `GET /api/audit-events` | `view` on `audit` | `owner`, `admin`, `accountant` |
| `POST /api/audit-events` | `create` on `audit` | Active members (`owner..cashier`); server forces `user_id` & `business_id` |
| `PUT/PATCH/DELETE /api/audit-events*` | Blocked unconditionally (`405 AUDIT_IMMUTABLE`) | None |
