# Phase 3 Proposal: Backfilling `invoice_mode` on Existing Invoices

**Status:** PROPOSED ONLY — **Do NOT execute against production or staging data without explicit user approval.**

## 1. Objective
Assign an explicit `invoice_mode` (`'inventory_linked'` or `'non_inventory'`) to existing historical rows in `public.invoices` where `invoice_mode IS NULL`, **without altering historical stock levels (`items.stock_qty`), `stock_movements`, `journal_entries`, invoice amounts, or invoice numbers**.

## 2. Classification Rule (Evidence-Based, Never Item-Flag Inference)
Because `docs/MASTER_SPEC.md` requires storing mode on the invoice and never guessing/changing accounting or stock history:

1. **Invoices with existing stock ledger evidence -> `'inventory_linked'`:**
   - Any row in `public.invoices` whose `id` is referenced by at least one row in `public.stock_movements` (`reference_id = invoices.id` with `reference_type IN ('invoice', 'purchase', 'credit_note', 'debit_note')`).
   - Optionally copy `warehouse_id` from the earliest matching `stock_movements.warehouse_id` if `invoices.warehouse_id IS NULL`.
2. **All remaining historical invoices (`invoice_mode IS NULL` and NO matching `stock_movements`) -> `'non_inventory'`:**
   - These documents have no stock ledger movements tied to them; marking them `'non_inventory'` guarantees future cancellations or returns will not invent reversal stock movements.

## 3. Read-Only Diagnostic SQL (Run First)
```sql
SELECT
  COUNT(*) AS total_unassigned,
  COUNT(*) FILTER (
    WHERE EXISTS (
      SELECT 1 FROM public.stock_movements sm
      WHERE sm.business_id = inv.business_id
        AND sm.reference_id = inv.id
    )
  ) AS candidates_inventory_linked,
  COUNT(*) FILTER (
    WHERE NOT EXISTS (
      SELECT 1 FROM public.stock_movements sm
      WHERE sm.business_id = inv.business_id
        AND sm.reference_id = inv.id
    )
  ) AS candidates_non_inventory
FROM public.invoices inv
WHERE inv.invoice_mode IS NULL;
```

## 4. Proposed Idempotent Backfill SQL (Awaiting Explicit Approval)
```sql
BEGIN;

-- 1. Invoices backed by actual stock movements become inventory_linked (and adopt recorded warehouse_id if unset)
UPDATE public.invoices inv
SET
  invoice_mode = 'inventory_linked',
  warehouse_id = COALESCE(
    inv.warehouse_id,
    (
      SELECT sm.warehouse_id
      FROM public.stock_movements sm
      WHERE sm.business_id = inv.business_id
        AND sm.reference_id = inv.id
      ORDER BY sm.created_at ASC
      LIMIT 1
    )
  )
WHERE inv.invoice_mode IS NULL
  AND EXISTS (
    SELECT 1
    FROM public.stock_movements sm
    WHERE sm.business_id = inv.business_id
      AND sm.reference_id = inv.id
  );

-- 2. All other unassigned invoices become non_inventory
UPDATE public.invoices inv
SET invoice_mode = 'non_inventory'
WHERE inv.invoice_mode IS NULL;

COMMIT;
```

## 5. Safety Guarantees
- Zero `DELETE`, `TRUNCATE`, or `UPDATE` on `items.stock_qty`, `stock_movements`, `journal_entries`, `journal_lines`, `payment_allocations`, or `invoices.grand_total`.
- Guarded with `WHERE inv.invoice_mode IS NULL` so Phase 3+ invoices with explicit modes are untouched.
- Fully reversible (`UPDATE public.invoices SET invoice_mode = NULL WHERE ...` using audit window if needed).
