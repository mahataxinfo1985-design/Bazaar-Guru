# Customer Hierarchy Audit (Phase 0)

**Project:** Bazaar-Guru (`invoicepro`)  
**Audit Date:** 2026-12-14  
**Mode:** Strict Read-Only Code, Schema & Runtime State Audit  
**Estimated Completion:** **12.5%** (`1.5 / 12` total including baseline flat customer + single shipping address; **0%** for true parent-child hierarchy, customer groups, multi-branch, multi-GSTIN, multi-contact, or consolidated parent-level reporting)

---

## 1. Executive Summary

Bazaar-Guru currently models customers and suppliers as **flat, single-level rows** in `public.parties` (`supabase/all_migrations.sql:79-98`) and `Party` (`src/types.ts`). Every customer has at most one `phone`, one optional `email`, one optional `gstin`, one `billing_address`, and one optional `shipping_address`.

There is **zero database schema, backend API, accounting rollup, or UI support** for:
- Parent-child customer hierarchies (e.g., `ABC Group` -> `ABC Mumbai`, `ABC Pune`, `ABC Ahmedabad`),
- Customer groups/categories (even Vyapar `.vyb` `kb_party_groups` are bypassed in `vyaparV111Adapter.ts:37`),
- Multiple customer branches or locations,
- Multiple GSTIN registrations per parent customer,
- Multiple normalized contact persons per customer or branch, or
- Consolidated parent-customer ledger statements and receivable ageing without double-counting.

---

## 2. Existing Customer & Party Data Structure

### Database (`supabase/all_migrations.sql:79-98`)
Table `public.parties` contains:
- Keys & scoping: `id TEXT PRIMARY KEY`, `business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE`
- Identity: `name TEXT NOT NULL`, `phone TEXT`, `email TEXT`, `gstin TEXT`, `type TEXT CHECK (type IN ('customer', 'supplier')) DEFAULT 'customer'`
- Address: `billing_address TEXT`, `shipping_address TEXT`, `state TEXT`
- Balances & terms: `credit_limit`, `credit_period_days`, `opening_balance`, `opening_balance_type`, `outstanding_balance`, `is_active`, `created_at`, `updated_at`

**Missing Columns & Tables:**
- Zero `parent_party_id` self-referential FK.
- Zero `customer_group_id` / `party_groups` table.
- Zero `customer_branches` or `party_addresses` table.
- Zero `customer_contacts` table.
- Zero `party_gstins` or branch-level GST registration mapping.

### TypeScript Models
- `Party` (`src/types.ts`): flat entity synced by `src/lib/db.ts`.
- `EnhancedParty` (`src/types/workspace.ts:152-190`): defines optional client-only fields (`legalName`, `displayName`, `contactPerson?: string`, `partyRole`, `registrationType`, `pan`, `billingAddressDetails?: PartyAddress`, `shippingAddressDetails?: PartyAddress`, `pinCode`, `documents?: PartyDocument[]`) — still a single customer record with at most one scalar `contactPerson` and one billing/shipping pair, and **no parent ID, branch array, or contacts array**.

---

## 3. UI & CRUD Workflow Audit

### Customer List (`src/features/parties/PartiesView.tsx`)
- Renders flat customer/supplier cards filtered by `activeType` (`customer` / `supplier`) and flat text search.
- Shows a single `GSTIN`, `Phone`, `Address`, and `Ledger Outstanding` per card, with `View Statement` and `Receive Payment` / `Pay Supplier` buttons.
- **No tree view, group filter, branch expander, or parent consolidation toggle.**

### Customer Modal (`src/components/PartyModal.tsx`)
- Supports **creation only** of a single flat `Party` (`id: 'party_' + Date.now()`).
- Captures: Name, Phone, Email, GSTIN, PAN, Registration Type, State, Billing Address, Shipping Address (with `Same as Billing` checkbox), Opening Balance, Credit Limit, Credit Period Days.
- **Missing:** Cannot select a parent customer, assign a group, add multiple branches/addresses, add multiple contact persons (billing/accounts/delivery), or even edit existing hierarchy fields.

### Importer Gap (`server/vyb/adapters/vyaparV111Adapter.ts:37, 363-403`)
- `'kb_party_groups'` is listed inside `MAPPED_TABLES` (line 37) to suppress unmapped-table warnings, yet lines 363–403 query only `kb_names` and `kb_address` and **never query `kb_party_groups` or preserve customer group links**.

---

## 4. Transaction Attribution, Ledgers & Financial Rollups

Inspection of the accounting, ledger, and ageing engines confirms strict 1:1 flat attribution by `party_id`:

| Workflow / Engine | Observed Implementation | Hierarchy Limitation |
|---|---|---|
| **Sales & Purchase Invoices (`supabase/all_migrations.sql:249`, `src/App.tsx`)** | `invoices` stores `party_id TEXT NOT NULL` and `party_type TEXT`. | No `parent_party_id`, `branch_id`, `contact_id`, or `party_gstin` snapshot column. Place-of-supply defaults from flat customer `state`. |
| **Payment Vouchers & Allocations (`supabase/all_migrations.sql:487-510`)** | `payment_vouchers` stores `party_id TEXT NOT NULL`; `payment_allocations` links `voucher_id -> invoice_id`. | Cannot allocate a lump-sum payment received from `ABC Group (HQ)` across invoices raised against `ABC Mumbai` and `ABC Pune`, unless consolidated attribution is added. |
| **Party Ledger (`src/services/accounting/partyLedger.ts:62-64`)** | `buildPartyLedger(party, invoices, vouchers, ...)` filters strictly with `inv.partyId === party.id`. | Cannot produce a consolidated `ABC Group` statement aggregating `[parentId, ...childBranchIds]` without distorting opening balances or risking double-counting if parent balance fields are naively summed. |
| **Receivables & Payables Ageing (`src/services/banking/ageingService.ts:73-81`)** | `computeReceivablesPayablesAgeing` iterates `parties` and filters `inv.partyId !== party.id`. | Cannot group overdue buckets by Parent Customer -> Branches, or enforce a consolidated credit limit (`verifyCreditLimit` in `partyService.ts` checks only flat `party.id` in IndexedDB!). |
| **Party Master Balance (`src/services/parties/partyService.ts`)** | `getAuthoritativePartyBalance(partyId)` reads IndexedDB `'parties'`, `'invoices'`, `'payment_vouchers'`, `'journal_entries'` by single `partyId`. | Works only locally against IndexedDB and only for single flat `partyId`. |

---

## 5. Double-Counting Prevention Analysis

For the required scenario:
- `ABC Group` (Parent) with branches `ABC Mumbai` (`₹50,000`), `ABC Pune` (`₹30,000`), `ABC Ahmedabad` (`₹20,000`), and consolidated `₹1,00,000`:
- **Current system risk:** If users today manually create 4 separate `parties` rows (`ABC Group`, `ABC Mumbai`, `ABC Pune`, `ABC Ahmedabad`), there is **zero programmatic link** between them. Conversely, any future parent summary must compute consolidated balances by **aggregating transactions across the distinct `{parent + child}` ID set** (or maintaining separate cached sub-ledger totals per branch only and deriving parent totals via aggregation), **never** summing transactions under both `branch_id` and `parent_party_id` at the same ledger row level without deduplication.

---

## 6. Feature-by-Feature Completion Score

| # | Capability | Status | Score |
|---|---|---|---|
| 1 | Flat Customer/Supplier Master & GSTIN/PAN/PIN Validation (`parties`, `partyService.ts`) | `COMPLETE` (flat baseline only) | 1.0 |
| 2 | Multiple Addresses per Customer (`billing_address` + 1 `shipping_address`) | `PARTIAL` | 0.5 |
| 3 | Parent-Child Customer Relationship (`parent_party_id`, hierarchy tree, cycle guard) | `MISSING` | 0.0 |
| 4 | Customer Groups / Categories (`customer_groups` + Vyapar `kb_party_groups` import) | `MISSING` | 0.0 |
| 5 | Customer Branches / Locations Table (`customer_branches`) | `MISSING` | 0.0 |
| 6 | Multiple GST Registrations per Customer (Branch-specific GSTIN & Place of Supply) | `MISSING` | 0.0 |
| 7 | Multiple Contact Persons per Customer/Branch (`customer_contacts`) | `MISSING` | 0.0 |
| 8 | Branch / Parent Attribution on Invoices, Estimates, Orders & Vouchers | `MISSING` | 0.0 |
| 9 | Consolidated vs Branch-Level Ledger & Non-Double-Counted Rollups | `MISSING` | 0.0 |
| 10 | Consolidated Credit Limit Enforcement & Ageing Reports | `MISSING` | 0.0 |
| 11 | Hierarchy, Branch & Contact Management UI (`PartiesView`, `PartyModal`, `PartyLedgerModal`) | `MISSING` | 0.0 |
| 12 | Tenant / RLS Enforcement on Branch & Contact Tables | `MISSING` | 0.0 |
| **Total** | **Customer Hierarchy Overall** | **Not Implemented Beyond Flat Party** | **1.5 / 12 (12.5%)** |
