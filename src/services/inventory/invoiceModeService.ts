import { InvoiceMode, InvoiceItem, Item } from '../../types';
import { StockMovement, Warehouse } from '../../types/inventory';
import { round2 } from '../../utils/decimal';

export const INVOICE_MODE_OPTIONS: ReadonlyArray<{
  value: InvoiceMode;
  label: string;
  shortLabel: string;
  description: string;
}> = [
  {
    value: 'non_inventory',
    label: 'Non-Inventory Invoice',
    shortLabel: 'Non-Inventory',
    description: 'Catalogue or custom items without stock check, stock change, or purchase bill requirement.',
  },
  {
    value: 'inventory_linked',
    label: 'Inventory-Linked Invoice',
    shortLabel: 'Inventory-Linked',
    description: 'Validates stock per godown, deducts/adds stock on posting, and records movements & COGS valuation.',
  },
];

export function normalizeInvoiceMode(mode: unknown): InvoiceMode | undefined {
  if (mode === 'non_inventory' || mode === 'inventory_linked') {
    return mode;
  }
  return undefined;
}

/**
 * Resolves explicit mode for new invoices.
 * Per Phase 3 spec: default is "Non-Inventory Invoice" ('non_inventory'); NEVER inferred from item flags.
 */
export function resolveNewInvoiceMode(explicitMode?: unknown): InvoiceMode {
  return normalizeInvoiceMode(explicitMode) ?? 'non_inventory';
}

export function getInvoiceModeLabel(mode?: InvoiceMode | null): string {
  if (mode === 'inventory_linked') return 'Inventory-Linked Invoice';
  if (mode === 'non_inventory') return 'Non-Inventory Invoice';
  return 'Legacy (Unassigned Mode)';
}

export function isNonPostingDocument(doc: { status?: string; type?: string }): boolean {
  return (
    doc.status === 'Draft' ||
    doc.type === 'Quotation' ||
    doc.type === 'Proforma Invoice'
  );
}

/**
 * Determines whether a document should mutate inventory on post / reverse / return.
 * - Uses explicit invoice.invoiceMode whenever set (never inferred from catalog flags).
 * - For pre-Phase-3 legacy records (invoiceMode == null), falls back strictly to whether
 *   recorded stock movements already reference that invoice ID so cancellations/returns stay consistent
 *   with historical stock without inventing movements for non-inventory history.
 */
export function shouldAffectInventoryForDocument(
  doc: {
    id?: string;
    invoiceMode?: InvoiceMode | null;
    type?: string;
    status?: string;
    autoStockAddition?: boolean;
  },
  stockMovements?: ReadonlyArray<Pick<StockMovement, 'referenceId'>>
): boolean {
  if (isNonPostingDocument(doc)) {
    return false;
  }
  const explicit = normalizeInvoiceMode(doc.invoiceMode);
  if (explicit === 'non_inventory') {
    return false;
  }
  if (explicit === 'inventory_linked') {
    return doc.type !== 'Purchase Order';
  }
  // Legacy record without invoiceMode: only reverse stock if stock movements actually exist for it
  if (doc.id && stockMovements && stockMovements.length > 0) {
    return stockMovements.some((m) => m.referenceId === doc.id);
  }
  return false;
}

export function resolveEffectiveWarehouse(
  warehouses: ReadonlyArray<Warehouse>,
  preferredWarehouseId?: string | null
): { id: string; name: string; isDefault?: boolean } {
  const activeList = warehouses.filter((w) => w.isActive !== false);
  const cleanPref = String(preferredWarehouseId || '').trim();
  if (cleanPref && cleanPref !== 'wh_default' && cleanPref !== 'wh_default_01') {
    const exact = activeList.find((w) => w.id === cleanPref) || warehouses.find((w) => w.id === cleanPref);
    if (exact) {
      return { id: exact.id, name: exact.name, isDefault: Boolean(exact.isDefault) };
    }
  }
  const def =
    activeList.find((w) => w.isDefault) ||
    warehouses.find((w) => w.isDefault) ||
    activeList[0] ||
    warehouses[0];
  if (def) {
    return { id: def.id, name: def.name, isDefault: Boolean(def.isDefault) };
  }
  return {
    id: cleanPref || 'wh_default_01',
    name: 'Main Godown',
    isDefault: true,
  };
}

function isLegacyDefaultWarehouseAlias(id: string | undefined | null): boolean {
  return !id || id === 'wh_default' || id === 'wh_default_01';
}

/**
 * Computes available stock for an item within a specific godown (warehouseId).
 * Combines movement ledger deltas in that warehouse with any initial untracked base stock
 * belonging to the item's home/default warehouse.
 */
export function computeGodownStockQty(params: {
  item: Pick<Item, 'id' | 'stockQty' | 'warehouseId'>;
  warehouseId: string;
  stockMovements: ReadonlyArray<Pick<StockMovement, 'productId' | 'warehouseId' | 'quantityChange'>>;
  warehouses?: ReadonlyArray<Warehouse>;
}): number {
  const { item, warehouseId, stockMovements, warehouses = [] } = params;
  const defWh = resolveEffectiveWarehouse(warehouses);

  let whMovementNet = 0;
  let totalMovementNet = 0;
  for (const m of stockMovements) {
    if (m.productId !== item.id) continue;
    const change = Number(m.quantityChange || 0);
    totalMovementNet += change;
    const moveWhMatches =
      m.warehouseId === warehouseId ||
      (warehouseId === defWh.id && isLegacyDefaultWarehouseAlias(m.warehouseId));
    if (moveWhMatches) {
      whMovementNet += change;
    }
  }

  const untrackedBase = round2(Number(item.stockQty || 0) - totalMovementNet);
  const itemHomeWhId = isLegacyDefaultWarehouseAlias(item.warehouseId) ? defWh.id : String(item.warehouseId);
  const targetIsHome =
    warehouseId === itemHomeWhId ||
    (itemHomeWhId === defWh.id && isLegacyDefaultWarehouseAlias(warehouseId));

  if (targetIsHome) {
    return round2(whMovementNet + untrackedBase);
  }
  return round2(whMovementNet);
}

export function isPhysicalGoodsLine(line: Partial<InvoiceItem>): boolean {
  return line.itemType !== 'service' && Boolean(String(line.itemId || '').trim());
}
