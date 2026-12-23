import { ReturnItemRequest, ReturnProcessingResult } from '../../types/workspace';
import { BusinessProfile, Invoice, InvoiceItem, Party } from '../../types';
import { idbGetAll, idbPut } from '../storage/idb';
import { recordStockMovement } from '../inventory/stockMovementService';
import { isPhysicalGoodsLine, shouldAffectInventoryForDocument } from '../inventory/invoiceModeService';
import { StockMovement } from '../../types/inventory';
import { createSalesReturnJournalEntry, createPurchaseReturnJournalEntry } from '../accounting/journalEngine';
import { generateDefaultAccounts } from '../accounting/chartOfAccounts';
import { calculateGstDocument } from '../../utils/gstEngine';
import { round2, safeAdd, safeSub } from '../../utils/decimal';
import { supabase } from '../../lib/supabase';
import { fetchAccounts, fetchInvoices, insertJournalEntry, upsertInvoice } from '../../lib/db';

const NON_RETURNABLE_TYPES = new Set<string>([
  'Credit Note',
  'Debit Note',
  'Sales Debit Note',
  'Purchase Credit Note',
  'Purchase Return',
  'Quotation',
  'Proforma Invoice',
  'Delivery Challan',
  'Purchase Order',
]);

function round3(value: number): number {
  return Math.round((Number(value) || 0) * 1000) / 1000;
}

export interface ReturnContextOptions {
  businessProfile?: Partial<BusinessProfile>;
  party?: Partial<Party>;
  allInvoices?: Invoice[];
  stockMovements?: StockMovement[];
  returnDate?: string;
}

export async function getPreviouslyReturnedByItem(
  originalInvoice: Invoice,
  allInvoicesOverride?: Invoice[]
): Promise<Record<string, number>> {
  let allInvoices: Invoice[] = allInvoicesOverride || [];
  if (!allInvoices.length) {
    try {
      const cloudInvs = await fetchInvoices();
      if (cloudInvs.length > 0) allInvoices = cloudInvs;
    } catch {
      // ignore if offline / unauthenticated
    }
  }
  if (!allInvoices.length) {
    allInvoices = await idbGetAll('invoices');
  }

  const returnTypes =
    originalInvoice.partyType === 'supplier'
      ? new Set(['Debit Note', 'Purchase Return', 'Purchase Credit Note'])
      : new Set(['Credit Note', 'Sales Debit Note']);

  const existingNotes = allInvoices.filter(
    (inv) =>
      !inv.deleted &&
      inv.status !== 'Cancelled' &&
      returnTypes.has(inv.type) &&
      (inv.originalInvoiceId === originalInvoice.id ||
        inv.originalInvoiceNumber === originalInvoice.invoiceNumber ||
        inv.referenceNumber === originalInvoice.invoiceNumber)
  );

  const previouslyReturnedMap: Record<string, number> = {};
  for (const note of existingNotes) {
    for (const item of note.items || []) {
      const key = item.itemId || item.name;
      if (key) {
        previouslyReturnedMap[key] = round3((previouslyReturnedMap[key] || 0) + Number(item.qty || 0));
      }
      if (item.name && item.name !== key) {
        previouslyReturnedMap[item.name] = round3((previouslyReturnedMap[item.name] || 0) + Number(item.qty || 0));
      }
    }
  }
  return previouslyReturnedMap;
}

/**
 * Validates whether the requested return quantities are within the eligible limits of the original invoice.
 */
export async function validateReturnEligibility(
  originalInvoice: Invoice,
  requestedItems: ReturnItemRequest[],
  allInvoicesOverride?: Invoice[]
): Promise<{ isEligible: boolean; errors: string[] }> {
  const errors: string[] = [];

  if (originalInvoice.status === 'Cancelled') {
    errors.push(`Cannot process a return against cancelled document ${originalInvoice.invoiceNumber}.`);
    return { isEligible: false, errors };
  }
  if (originalInvoice.status === 'Draft') {
    errors.push(`Cannot process a return against draft document ${originalInvoice.invoiceNumber}. Post it first.`);
    return { isEligible: false, errors };
  }
  if (NON_RETURNABLE_TYPES.has(originalInvoice.type)) {
    errors.push(`Document type "${originalInvoice.type}" (${originalInvoice.invoiceNumber}) cannot be returned.`);
    return { isEligible: false, errors };
  }
  if (!requestedItems || requestedItems.length === 0) {
    errors.push('At least one line item with return quantity greater than zero is required.');
    return { isEligible: false, errors };
  }

  const previouslyReturnedMap = await getPreviouslyReturnedByItem(originalInvoice, allInvoicesOverride);

  // Guard against duplicate request rows for the same line item exceeding remaining qty
  const requestedTotals: Record<string, number> = {};
  for (const req of requestedItems) {
    const origItem = originalInvoice.items.find(
      (i) => (i.itemId && i.itemId === req.itemId) || i.id === req.itemId || i.name === req.name
    );
    if (!origItem) {
      errors.push(`Item "${req.name}" was not part of original invoice ${originalInvoice.invoiceNumber}.`);
      continue;
    }

    const lineKey = origItem.itemId || origItem.name;
    const prevReturned = previouslyReturnedMap[lineKey] ?? previouslyReturnedMap[origItem.name] ?? 0;
    const reqQty = round3(req.returnQty);
    requestedTotals[lineKey] = round3((requestedTotals[lineKey] || 0) + reqQty);
    const eligibleQty = round3(Number(origItem.qty || 0) - prevReturned);

    if (reqQty <= 0) {
      errors.push(`Return quantity for "${req.name}" must be greater than zero.`);
    } else if (requestedTotals[lineKey] > eligibleQty + 1e-6) {
      errors.push(
        `Cannot return ${requestedTotals[lineKey]} units of "${req.name}". Eligible quantity is ${Math.max(0, eligibleQty)} (Original: ${origItem.qty}, Previously returned: ${prevReturned}).`
      );
    }
  }

  return {
    isEligible: errors.length === 0,
    errors,
  };
}

async function resolveAccountsForReturn() {
  let accounts = [];
  try {
    accounts = await fetchAccounts();
  } catch {
    // ignore
  }
  if (!accounts || accounts.length === 0) {
    accounts = await idbGetAll('accounts');
  }
  if (!accounts || accounts.length === 0) {
    accounts = generateDefaultAccounts('default_biz');
  }
  return accounts;
}

async function persistReturnToCloudAndLocal(doc: Invoice, updatedOriginal: Invoice, je: any) {
  await idbPut('journal_entries', je);
  await idbPut('invoices', doc);
  await idbPut('invoices', updatedOriginal);

  try {
    const { data: sessionData } = await supabase.auth.getSession();
    const userId = sessionData?.session?.user?.id;
    if (userId) {
      await upsertInvoice(doc, userId);
      await upsertInvoice(updatedOriginal, userId);
      await insertJournalEntry(je, userId);
    }
  } catch (err) {
    console.warn('Return cloud sync warning:', err);
  }
}

function calculateReturnDocument(
  originalInvoice: Invoice,
  returnItems: ReturnItemRequest[],
  context?: ReturnContextOptions
) {
  const businessState =
    context?.businessProfile?.state ||
    originalInvoice.sellerStateCodeSnapshot ||
    'Maharashtra';
  const businessGstin =
    context?.businessProfile?.gstin ||
    originalInvoice.sellerGstinSnapshot ||
    null;
  const partyState =
    originalInvoice.placeOfSupplyCode ||
    originalInvoice.placeOfSupplyState ||
    originalInvoice.placeOfSupply ||
    originalInvoice.billedStateSnapshot ||
    context?.party?.state ||
    businessState;
  const partyGstin =
    originalInvoice.billedGstinSnapshot ||
    context?.party?.gstin ||
    null;

  const rawLines = returnItems.map((req, idx) => {
    const origItem = originalInvoice.items.find((i) => i.itemId === req.itemId || i.name === req.name)!;
    const origQty = Math.max(Number(origItem.qty || 1), 1);
    const fixedDiscPerUnit =
      origItem.discountType === 'fixed' ? round2(Number(origItem.discount || 0) / origQty) : 0;
    const discValue =
      origItem.discountType === 'fixed'
        ? round2(fixedDiscPerUnit * req.returnQty)
        : Number(origItem.discount || 0);
    const unitCess = origItem.cessFixedPerUnit ?? (origItem.cessAmount ? round2(origItem.cessAmount / origQty) : 0);

    return {
      id: `ret_item_${Date.now()}_${idx}_${Math.random().toString(36).substring(2, 6)}`,
      itemId: req.itemId,
      name: req.name,
      itemType: origItem.itemType || 'goods',
      hsnCode: origItem.hsnCode || '',
      sacCode: origItem.sacCode,
      classificationDescription: origItem.classificationDescription ?? null,
      supplyCategory: origItem.supplyCategory,
      taxInclusive: origItem.taxInclusive ?? originalInvoice.taxInclusiveSnapshot ?? false,
      qty: req.returnQty,
      unit: origItem.unit || 'PCS',
      uqc: origItem.uqc || origItem.unit || 'NOS',
      unitPrice: req.unitPrice ?? origItem.unitPrice,
      discount: discValue,
      discountType: origItem.discountType || 'percentage',
      gstRate: req.gstRate ?? origItem.gstRate,
      cessRate: origItem.cessRate || 0,
      cessType: origItem.cessType || (unitCess > 0 ? 'fixed_per_unit' : 'percentage'),
      cessFixedPerUnit: unitCess,
      itcEligibility: origItem.itcEligibility || originalInvoice.itcEligibility || 'eligible',
      batchNumber: req.batchNumber || origItem.batchNumber,
    };
  });

  return calculateGstDocument(rawLines, {
    businessState,
    businessGstin,
    partyState,
    partyGstin,
    documentType: originalInvoice.type === 'Bill of Supply' ? 'Bill of Supply' : 'Tax Invoice',
    businessRegime: context?.businessProfile?.gstRegime || (originalInvoice.isComposition ? 'composition' : 'regular'),
    supplyCategory: originalInvoice.supplyCategory,
    isReverseCharge: Boolean(originalInvoice.isReverseCharge || originalInvoice.reverseChargeApplicable),
    taxInclusiveDefault: Boolean(originalInvoice.taxInclusiveSnapshot),
    roundOffTaxMode: context?.businessProfile?.roundOffTaxMode || 'total',
  });
}

/**
 * Processes a Sales Return: creates Credit Note preserving original invoice POS/IGST/UTGST/Cess,
 * restocks inventory, posts balanced journal entry, and persists to Supabase.
 */
export async function processSalesReturn(
  originalInvoice: Invoice,
  creditNoteNumber: string,
  returnItems: ReturnItemRequest[],
  warehouseId: string = 'wh_default_01',
  partyName: string = 'Customer',
  context?: ReturnContextOptions
): Promise<ReturnProcessingResult> {
  const eligibility = await validateReturnEligibility(originalInvoice, returnItems, context?.allInvoices);
  if (!eligibility.isEligible) {
    throw new Error(`Sales Return validation failed: ${eligibility.errors.join('; ')}`);
  }

  const accounts = await resolveAccountsForReturn();
  const now = new Date().toISOString();
  const docDate = context?.returnDate || now.split('T')[0];
  const cnId = `cn_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;

  const calc = calculateReturnDocument(originalInvoice, returnItems, context);
  const taxReturned = round2(safeAdd(calc.cgst, calc.sgst, calc.utgst, calc.igst, calc.cess));

  const creditNote: Invoice = {
    id: cnId,
    branchId: originalInvoice.branchId,
    gstRegistrationId: originalInvoice.gstRegistrationId,
    invoiceNumber: creditNoteNumber,
    referenceNumber: originalInvoice.invoiceNumber,
    originalInvoiceId: originalInvoice.id,
    originalInvoiceNumber: originalInvoice.invoiceNumber,
    originalInvoiceDate: originalInvoice.date,
    returnReason: returnItems.map((r) => `${r.name}: ${r.reason}`).join(', '),
    type: 'Credit Note',
    invoiceMode: originalInvoice.invoiceMode ?? 'non_inventory',
    warehouseId: originalInvoice.invoiceMode === 'inventory_linked' ? originalInvoice.warehouseId || warehouseId : undefined,
    warehouseName: originalInvoice.invoiceMode === 'inventory_linked' ? originalInvoice.warehouseName : undefined,
    date: docDate,
    dueDate: docDate,
    partyId: originalInvoice.partyId,
    partyType: 'customer',
    items: calc.items,
    subtotal: calc.subtotal,
    discount: calc.discount,
    taxableAmount: calc.taxableAmount,
    cgst: calc.cgst,
    sgst: calc.sgst,
    utgst: calc.utgst,
    igst: calc.igst,
    cess: calc.cess,
    roundOff: calc.roundOff,
    grandTotal: calc.grandTotal,
    amountInWords: calc.amountInWords,
    placeOfSupplyCode: calc.placeOfSupplyCode,
    placeOfSupplyState: calc.placeOfSupplyState,
    placeOfSupply: calc.placeOfSupplyState,
    supplyType: calc.isInterstate ? 'INTER' : 'INTRA',
    supplyCategory: originalInvoice.supplyCategory || 'taxable',
    isReverseCharge: Boolean(originalInvoice.isReverseCharge || originalInvoice.reverseChargeApplicable),
    reverseChargeApplicable: Boolean(originalInvoice.isReverseCharge || originalInvoice.reverseChargeApplicable),
    sellerGstinSnapshot: context?.businessProfile?.gstin || originalInvoice.sellerGstinSnapshot,
    billedGstinSnapshot: context?.party?.gstin || originalInvoice.billedGstinSnapshot,
    billedStateSnapshot: context?.party?.state || originalInvoice.billedStateSnapshot,
    calculationMetadata: calc.calculationMetadata,
    paymentMode: 'Credit',
    amountReceived: 0,
    balanceDue: calc.grandTotal,
    paymentStatus: 'Unpaid',
    status: 'Active',
    createdAt: now,
    updatedAt: now,
    notes: `Sales Return against ${originalInvoice.invoiceNumber} — ${returnItems.map((r) => `${r.name}: ${r.reason}`).join(', ')}`,
    auditTrail: [
      {
        timestamp: now,
        action: `Credit Note created against Sales Invoice ${originalInvoice.invoiceNumber}`,
        user: 'system',
      },
    ],
  };

  const stockMovementIds: string[] = [];
  const allMovements = context?.stockMovements ?? (await idbGetAll('stock_movements'));
  const shouldRestock = shouldAffectInventoryForDocument(originalInvoice, allMovements);
  if (shouldRestock) {
    const targetWarehouseId = originalInvoice.warehouseId || warehouseId;
    for (const item of calc.items) {
      if (item.itemId && isPhysicalGoodsLine(item)) {
        const sm = await recordStockMovement({
          productId: item.itemId,
          warehouseId: targetWarehouseId,
          movementType: 'in',
          quantity: item.qty,
          unitCost: item.unitPrice,
          referenceType: 'credit_note',
          referenceId: cnId,
          date: creditNote.date,
          notes: `Sales Return Restock for ${originalInvoice.invoiceNumber}`,
        });
        stockMovementIds.push(sm.id);
      }
    }
  }

  const je = createSalesReturnJournalEntry(creditNote, accounts, partyName);
  const updatedOriginal: Invoice = {
    ...originalInvoice,
    auditTrail: [
      ...(originalInvoice.auditTrail || []),
      {
        timestamp: now,
        action: `Sales Return processed: Credit Note ${creditNoteNumber} for ₹${calc.grandTotal}`,
        user: 'system',
      },
    ],
    updatedAt: now,
  };

  await persistReturnToCloudAndLocal(creditNote, updatedOriginal, je);

  return {
    returnDocType: 'credit_note',
    returnDocId: cnId,
    returnDocNumber: creditNoteNumber,
    originalInvoiceId: originalInvoice.id,
    originalInvoiceNumber: originalInvoice.invoiceNumber,
    subtotalReturned: calc.taxableAmount,
    taxReturned,
    totalReturned: calc.grandTotal,
    journalEntryId: je.id,
    stockMovementIds,
    partyBalanceDelta: safeSub(0, calc.grandTotal),
    returnDocument: creditNote,
    updatedOriginalInvoice: updatedOriginal,
    journalEntry: je,
  };
}

/**
 * Processes a Purchase Return: creates Debit Note preserving original bill POS/IGST/UTGST/Cess,
 * removes stock, posts balanced journal entry, and persists to Supabase.
 */
export async function processPurchaseReturn(
  originalInvoice: Invoice,
  debitNoteNumber: string,
  returnItems: ReturnItemRequest[],
  warehouseId: string = 'wh_default_01',
  partyName: string = 'Supplier',
  context?: ReturnContextOptions
): Promise<ReturnProcessingResult> {
  const eligibility = await validateReturnEligibility(originalInvoice, returnItems, context?.allInvoices);
  if (!eligibility.isEligible) {
    throw new Error(`Purchase Return validation failed: ${eligibility.errors.join('; ')}`);
  }

  const accounts = await resolveAccountsForReturn();
  const now = new Date().toISOString();
  const docDate = context?.returnDate || now.split('T')[0];
  const dnId = `dn_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;

  const calc = calculateReturnDocument(originalInvoice, returnItems, context);
  const taxReturned = round2(safeAdd(calc.cgst, calc.sgst, calc.utgst, calc.igst, calc.cess));

  const debitNote: Invoice = {
    id: dnId,
    branchId: originalInvoice.branchId,
    gstRegistrationId: originalInvoice.gstRegistrationId,
    invoiceNumber: debitNoteNumber,
    referenceNumber: originalInvoice.invoiceNumber,
    originalInvoiceId: originalInvoice.id,
    originalInvoiceNumber: originalInvoice.invoiceNumber,
    originalInvoiceDate: originalInvoice.date,
    returnReason: returnItems.map((r) => `${r.name}: ${r.reason}`).join(', '),
    type: 'Debit Note',
    invoiceMode: originalInvoice.invoiceMode ?? 'non_inventory',
    warehouseId: originalInvoice.invoiceMode === 'inventory_linked' ? originalInvoice.warehouseId || warehouseId : undefined,
    warehouseName: originalInvoice.invoiceMode === 'inventory_linked' ? originalInvoice.warehouseName : undefined,
    date: docDate,
    dueDate: docDate,
    partyId: originalInvoice.partyId,
    partyType: 'supplier',
    items: calc.items,
    subtotal: calc.subtotal,
    discount: calc.discount,
    taxableAmount: calc.taxableAmount,
    cgst: calc.cgst,
    sgst: calc.sgst,
    utgst: calc.utgst,
    igst: calc.igst,
    cess: calc.cess,
    roundOff: calc.roundOff,
    grandTotal: calc.grandTotal,
    amountInWords: calc.amountInWords,
    placeOfSupplyCode: calc.placeOfSupplyCode,
    placeOfSupplyState: calc.placeOfSupplyState,
    placeOfSupply: calc.placeOfSupplyState,
    supplyType: calc.isInterstate ? 'INTER' : 'INTRA',
    supplyCategory: originalInvoice.supplyCategory || 'taxable',
    isReverseCharge: Boolean(originalInvoice.isReverseCharge || originalInvoice.reverseChargeApplicable),
    reverseChargeApplicable: Boolean(originalInvoice.isReverseCharge || originalInvoice.reverseChargeApplicable),
    itcEligibility: originalInvoice.itcEligibility || 'eligible',
    calculationMetadata: calc.calculationMetadata,
    paymentMode: 'Credit',
    amountReceived: 0,
    balanceDue: calc.grandTotal,
    paymentStatus: 'Unpaid',
    status: 'Active',
    createdAt: now,
    updatedAt: now,
    notes: `Purchase Return against ${originalInvoice.invoiceNumber} — ${returnItems.map((r) => `${r.name}: ${r.reason}`).join(', ')}`,
    auditTrail: [
      {
        timestamp: now,
        action: `Debit Note created against Purchase Bill ${originalInvoice.invoiceNumber}`,
        user: 'system',
      },
    ],
  };

  const stockMovementIds: string[] = [];
  const allMovements = context?.stockMovements ?? (await idbGetAll('stock_movements'));
  const shouldDeduct = shouldAffectInventoryForDocument(originalInvoice, allMovements);
  if (shouldDeduct) {
    const targetWarehouseId = originalInvoice.warehouseId || warehouseId;
    for (const item of calc.items) {
      if (item.itemId && isPhysicalGoodsLine(item)) {
        const sm = await recordStockMovement({
          productId: item.itemId,
          warehouseId: targetWarehouseId,
          movementType: 'out',
          quantity: item.qty,
          unitCost: item.unitPrice,
          referenceType: 'debit_note',
          referenceId: dnId,
          date: debitNote.date,
          notes: `Purchase Return for ${originalInvoice.invoiceNumber}`,
        });
        stockMovementIds.push(sm.id);
      }
    }
  }

  const je = createPurchaseReturnJournalEntry(debitNote, accounts, partyName);
  const updatedOriginal: Invoice = {
    ...originalInvoice,
    auditTrail: [
      ...(originalInvoice.auditTrail || []),
      {
        timestamp: now,
        action: `Purchase Return processed: Debit Note ${debitNoteNumber} for ₹${calc.grandTotal}`,
        user: 'system',
      },
    ],
    updatedAt: now,
  };

  await persistReturnToCloudAndLocal(debitNote, updatedOriginal, je);

  return {
    returnDocType: 'debit_note',
    returnDocId: dnId,
    returnDocNumber: debitNoteNumber,
    originalInvoiceId: originalInvoice.id,
    originalInvoiceNumber: originalInvoice.invoiceNumber,
    subtotalReturned: calc.taxableAmount,
    taxReturned,
    totalReturned: calc.grandTotal,
    journalEntryId: je.id,
    stockMovementIds,
    partyBalanceDelta: round2(calc.grandTotal),
    returnDocument: debitNote,
    updatedOriginalInvoice: updatedOriginal,
    journalEntry: je,
  };
}
