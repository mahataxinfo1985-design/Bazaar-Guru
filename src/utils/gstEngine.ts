import { Invoice, InvoiceItem, InvoiceType, LineEntryMode } from '../types';
import {
  GST_STATE_CODES,
  resolveGstState,
  GstSupplyCategory,
  GstRegime,
  CompositionCategory,
  COMPOSITION_CATEGORY_RATES,
} from '../services/gst/gstConstants';
import { round2, safeAdd, safeSub } from './decimal';

export const INDIAN_STATES: readonly string[] = GST_STATE_CODES.map((s) => s.name);

export function numberToIndianWords(num: number): string {
  if (num === 0) return 'Zero Rupees Only';

  const a = [
    '', 'One ', 'Two ', 'Three ', 'Four ', 'Five ', 'Six ', 'Seven ', 'Eight ', 'Nine ', 'Ten ',
    'Eleven ', 'Twelve ', 'Thirteen ', 'Fourteen ', 'Fifteen ', 'Sixteen ', 'SevenTeen ', 'Eighteen ', 'Nineteen ',
  ].map((s) => s.replace('SevenTeen', 'Seventeen'));
  const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

  const inWords = (n: number): string => {
    const str = n.toString();
    if (str.length > 9) return 'Overflow';
    const match = ('000000000' + str).slice(-9).match(/^(\d{2})(\d{2})(\d{2})(\d{1})(\d{2})$/);
    if (!match) return '';
    let result = '';
    result += Number(match[1]) !== 0 ? (a[Number(match[1])] || b[Number(match[1][0])] + ' ' + a[Number(match[1][1])]) + 'Crore ' : '';
    result += Number(match[2]) !== 0 ? (a[Number(match[2])] || b[Number(match[2][0])] + ' ' + a[Number(match[2][1])]) + 'Lakh ' : '';
    result += Number(match[3]) !== 0 ? (a[Number(match[3])] || b[Number(match[3][0])] + ' ' + a[Number(match[3][1])]) + 'Thousand ' : '';
    result += Number(match[4]) !== 0 ? (a[Number(match[4])] || b[Number(match[4][0])] + ' ' + a[Number(match[4][1])]) + 'Hundred ' : '';
    result +=
      Number(match[5]) !== 0
        ? (result !== '' ? 'and ' : '') +
          (a[Number(match[5])] || b[Number(match[5][0])] + ' ' + a[Number(match[5][1])])
        : '';
    return result.trim();
  };

  const absNum = Math.abs(num);
  const integerPart = Math.floor(absNum);
  const decimalPart = Math.round((absNum - integerPart) * 100);

  let finalStr = integerPart > 0 ? `Rupees ${inWords(integerPart)}` : 'Rupees Zero';
  if (decimalPart > 0) {
    finalStr += ` and ${inWords(decimalPart)} Paise`;
  }
  finalStr += ' Only';
  return (num < 0 ? 'Minus ' : '') + finalStr.replace(/\s+/g, ' ');
}

export type RawGstLineInput = Omit<InvoiceItem, 'taxableValue' | 'cgst' | 'sgst' | 'igst' | 'total'> & {
  entryMode?: LineEntryMode;
  enteredLineTotal?: number;
  cessRate?: number;
  cessType?: 'percentage' | 'fixed_per_unit';
  cessFixedPerUnit?: number;
  cessAmount?: number;
  taxInclusive?: boolean;
  supplyCategory?: GstSupplyCategory;
};

export interface GstCalculationOptions {
  businessState: string;
  businessGstin?: string | null;
  supplierState?: string;
  supplierGstin?: string | null;
  partyState: string;
  partyGstin?: string | null;
  placeOfSupplyState?: string;
  placeOfSupplyCode?: string | null;
  documentType?: InvoiceType | string;
  businessRegime?: GstRegime;
  supplyCategory?: GstSupplyCategory;
  exportType?: 'with_payment' | 'without_payment';
  isReverseCharge?: boolean;
  taxInclusiveDefault?: boolean;
  roundOffTaxMode?: 'item' | 'total';
  roundOffEnabled?: boolean;
  invoiceDiscount?: number;
  invoiceDiscountType?: 'fixed' | 'percentage';
  invoiceCess?: number; // flat additional invoice-level cess in INR
  invoiceCessRate?: number; // optional invoice-level percentage cess on taxable value
}

export interface CalculationResult {
  items: InvoiceItem[];
  subtotal: number;
  discount: number;
  taxableAmount: number;
  cgst: number;
  sgst: number;
  utgst: number;
  igst: number;
  cess: number;
  totalTax: number;
  roundOff: number;
  grandTotal: number;
  amountInWords: string;
  isIntrastate: boolean;
  isUtgst: boolean;
  isInterstate: boolean;
  sellerStateCode: string;
  sellerStateName: string;
  placeOfSupplyCode: string;
  placeOfSupplyState: string;
  taxSuppressedReason?: 'bill_of_supply' | 'non_gst' | 'composition_regime' | 'lut_zero_rated' | null;
  calculationMetadata: {
    engineVersion: '2.0';
    sellerStateCode: string;
    placeOfSupplyCode: string;
    taxRegime: GstRegime;
    isIntrastate: boolean;
    isUtgst: boolean;
    isReverseCharge: boolean;
    roundOffTaxMode: 'item' | 'total';
    taxInclusiveDefault: boolean;
  };
}

const NO_TAX_DOC_TYPES = new Set<string>(['Bill of Supply', 'Non-GST Invoice']);
const ZERO_RATED_DOC_TYPES = new Set<string>(['Export Invoice', 'SEZ Invoice']);
const ALWAYS_INTERSTATE_DOC_TYPES = new Set<string>(['Export Invoice', 'SEZ Invoice', 'Import Invoice']);

/**
 * Only drafts (or new unsaved documents) should be recalculated.
 * Posted / Cancelled invoices keep their stored tax breakdown immutable.
 */
export function shouldRecalculateDocument(doc?: Pick<Invoice, 'status'> | null): boolean {
  return !doc || doc.status === 'Draft';
}

export function calculationResultFromStoredInvoice(invoice: Invoice): CalculationResult {
  const sellerResolved = resolveGstState(invoice.sellerSnapshot?.gstin || invoice.sellerGstinSnapshot, undefined) ||
    resolveGstState(invoice.sellerSnapshot?.state) || {
      code: '27',
      name: invoice.sellerSnapshot?.state || 'Maharashtra',
      isUnionTerritory: false,
      isUtgstTerritory: false,
    };
  const posResolved =
    resolveGstState(invoice.placeOfSupplyCode || invoice.placeOfSupply || invoice.placeOfSupplyState || invoice.billedStateSnapshot) ||
    sellerResolved;
  const isInterstate = invoice.supplyType === 'INTER' || Boolean(invoice.igst > 0 && invoice.cgst === 0);
  const isIntrastate = !isInterstate;
  const isUtgst = isIntrastate && Boolean((invoice.utgst || 0) > 0 || posResolved.isUtgstTerritory);
  const totalTax = round2(
    safeAdd(
      Number(invoice.cgst || 0),
      Number(invoice.sgst || 0),
      Number(invoice.utgst || 0),
      Number(invoice.igst || 0),
      Number(invoice.cess || 0)
    )
  );
  return {
    items: invoice.items || [],
    subtotal: Number(invoice.subtotal || 0),
    discount: Number(invoice.discount || 0),
    taxableAmount: Number(invoice.taxableAmount || 0),
    cgst: Number(invoice.cgst || 0),
    sgst: Number(invoice.sgst || 0),
    utgst: Number(invoice.utgst || 0),
    igst: Number(invoice.igst || 0),
    cess: Number(invoice.cess || 0),
    totalTax,
    roundOff: Number(invoice.roundOff || 0),
    grandTotal: Number(invoice.grandTotal || 0),
    amountInWords: invoice.amountInWords || numberToIndianWords(Number(invoice.grandTotal || 0)),
    isIntrastate,
    isUtgst,
    isInterstate,
    sellerStateCode: invoice.calculationMetadata?.sellerStateCode || sellerResolved.code,
    sellerStateName: sellerResolved.name,
    placeOfSupplyCode: invoice.placeOfSupplyCode || invoice.calculationMetadata?.placeOfSupplyCode || posResolved.code,
    placeOfSupplyState: invoice.placeOfSupply || invoice.placeOfSupplyState || posResolved.name,
    taxSuppressedReason: null,
    calculationMetadata: (invoice.calculationMetadata as CalculationResult['calculationMetadata']) || {
      engineVersion: '2.0',
      sellerStateCode: sellerResolved.code,
      placeOfSupplyCode: invoice.placeOfSupplyCode || posResolved.code,
      taxRegime: invoice.isComposition ? 'composition' : 'regular',
      isIntrastate,
      isUtgst,
      isReverseCharge: Boolean(invoice.isReverseCharge || invoice.reverseChargeApplicable),
      roundOffTaxMode: 'total',
      taxInclusiveDefault: Boolean(invoice.taxInclusive),
    },
  };
}

/**
 * Authoritative GST Calculation Engine shared identically by Desktop Web, Mobile, and Express Backend.
 */
export function calculateGstDocument(
  rawItems: RawGstLineInput[],
  options: GstCalculationOptions
): CalculationResult {
  const effectiveSupplierGstin = options.supplierGstin ?? options.businessGstin;
  const effectiveSupplierState = options.supplierState ?? options.businessState;
  const sellerFromGstin =
    effectiveSupplierGstin && effectiveSupplierGstin.trim().length >= 2
      ? resolveGstState(effectiveSupplierGstin.trim().slice(0, 2))
      : null;
  const sellerResolved =
    sellerFromGstin ||
    resolveGstState(effectiveSupplierState, effectiveSupplierGstin) || {
      code: '27',
      name: effectiveSupplierState || 'Maharashtra',
      isUnionTerritory: false,
      isUtgstTerritory: false,
    };

  const hasExplicitPos = Boolean(options.placeOfSupplyCode?.trim() || options.placeOfSupplyState?.trim());
  const posResolved = hasExplicitPos
    ? resolveGstState(options.placeOfSupplyCode || options.placeOfSupplyState, options.placeOfSupplyState) ||
      sellerResolved
    : resolveGstState(options.partyState, options.partyGstin) || sellerResolved;

  const docType = String(options.documentType || 'Tax Invoice');
  const regime: GstRegime = options.businessRegime || 'regular';
  const isOutwardSale =
    !docType.includes('Purchase') && docType !== 'Debit Note' && docType !== 'Import Invoice';

  const docSupplyCategory: GstSupplyCategory =
    options.supplyCategory ||
    (docType === 'Non-GST Invoice'
      ? 'non_gst'
      : docType === 'Export Invoice'
      ? 'zero_rated_export'
      : docType === 'SEZ Invoice'
      ? 'sez_supply'
      : 'taxable');

  const isExportOrSez =
    ZERO_RATED_DOC_TYPES.has(docType) ||
    docSupplyCategory === 'zero_rated_export' ||
    docSupplyCategory === 'sez_supply';

  const isMandatoryInterstate =
    ALWAYS_INTERSTATE_DOC_TYPES.has(docType) || isExportOrSez;

  // Sec 7 IGST Act: Place of supply vs supplier registration state determines CGST+SGST/UTGST vs IGST
  const isIntrastate = !isMandatoryInterstate && sellerResolved.code === posResolved.code;
  const isInterstate = !isIntrastate;
  const isUtgst = isIntrastate && posResolved.isUtgstTerritory;

  const roundOffTaxMode = options.roundOffTaxMode || 'item';
  const roundOffEnabled = options.roundOffEnabled !== false;
  const taxInclusiveDefault = Boolean(options.taxInclusiveDefault);

  let taxSuppressedReason: CalculationResult['taxSuppressedReason'] = null;
  if (docType === 'Bill of Supply') {
    taxSuppressedReason = 'bill_of_supply';
  } else if (docType === 'Non-GST Invoice') {
    taxSuppressedReason = 'non_gst';
  } else if (regime === 'composition' && isOutwardSale) {
    taxSuppressedReason = 'composition_regime';
  } else if (isExportOrSez && options.exportType === 'without_payment') {
    taxSuppressedReason = 'lut_zero_rated';
  }

  // First pass: resolve entry mode ('rate' vs 'line_total') without any input-feedback loop
  const prePass = rawItems.map((item) => {
    const qty = Math.max(0, Number(item.qty || 0));
    const entryMode: LineEntryMode = item.entryMode === 'line_total' ? 'line_total' : 'rate';

    if (entryMode === 'line_total') {
      const enteredTotal = Math.max(0, round2(Number(item.enteredLineTotal ?? 0)));
      const discVal = Math.max(0, Number(item.discount || 0));
      let grossAmount = enteredTotal;
      let itemDiscount = 0;

      if (item.discountType === 'percentage' && discVal > 0 && discVal < 100) {
        grossAmount = round2(enteredTotal / (1 - discVal / 100));
        itemDiscount = Math.max(0, round2(safeSub(grossAmount, enteredTotal)));
      } else if (item.discountType === 'fixed' && discVal > 0) {
        itemDiscount = round2(discVal);
        grossAmount = round2(safeAdd(enteredTotal, itemDiscount));
      }

      const netAfterItemDiscount = enteredTotal;
      const derivedUnitPrice = qty > 0 ? round2(grossAmount / qty) : 0;
      return {
        item,
        qty,
        entryMode,
        enteredTotal,
        unitPrice: derivedUnitPrice,
        grossAmount,
        itemDiscount,
        netAfterItemDiscount,
      };
    }

    const unitPrice = Math.max(0, Number(item.unitPrice || 0));
    const grossAmount = round2(qty * unitPrice);

    let itemDiscount = 0;
    if (item.discountType === 'percentage') {
      itemDiscount = round2((grossAmount * Math.max(0, Number(item.discount || 0))) / 100);
    } else {
      itemDiscount = Math.min(grossAmount, round2(Math.max(0, Number(item.discount || 0))));
    }

    const netAfterItemDiscount = Math.max(0, round2(safeSub(grossAmount, itemDiscount)));
    return {
      item,
      qty,
      entryMode,
      enteredTotal: undefined as number | undefined,
      unitPrice,
      grossAmount,
      itemDiscount,
      netAfterItemDiscount,
    };
  });

  // Optional invoice-level discount allocation across lines proportionally
  const netSumBeforeInvDisc = prePass.reduce((s, r) => safeAdd(s, r.netAfterItemDiscount), 0);
  let totalInvDiscTarget = 0;
  if (options.invoiceDiscount && options.invoiceDiscount > 0 && netSumBeforeInvDisc > 0) {
    totalInvDiscTarget =
      options.invoiceDiscountType === 'percentage'
        ? round2((netSumBeforeInvDisc * options.invoiceDiscount) / 100)
        : Math.min(netSumBeforeInvDisc, round2(options.invoiceDiscount));
  }

  let allocatedInvDiscSoFar = 0;
  let totalSubtotal = 0;
  let totalDiscount = 0;
  let totalTaxableAmount = 0;
  let totalCgst = 0;
  let totalSgst = 0;
  let totalUtgst = 0;
  let totalIgst = 0;
  let totalLineCess = 0;

  let unroundedSumCgst = 0;
  let unroundedSumSgst = 0;
  let unroundedSumUtgst = 0;
  let unroundedSumIgst = 0;

  const calculatedItems: InvoiceItem[] = prePass.map((row, idx) => {
    const { item, qty, entryMode, enteredTotal, unitPrice, grossAmount, itemDiscount, netAfterItemDiscount } = row;

    let invDiscShare = 0;
    if (totalInvDiscTarget > 0 && netSumBeforeInvDisc > 0) {
      if (idx === prePass.length - 1) {
        invDiscShare = round2(safeSub(totalInvDiscTarget, allocatedInvDiscSoFar));
      } else {
        invDiscShare = round2((netAfterItemDiscount / netSumBeforeInvDisc) * totalInvDiscTarget);
        allocatedInvDiscSoFar = safeAdd(allocatedInvDiscSoFar, invDiscShare);
      }
    }

    const netLineAmount = Math.max(0, round2(safeSub(netAfterItemDiscount, invDiscShare)));
    const lineSupplyCat: GstSupplyCategory = item.supplyCategory || docSupplyCategory;
    const isNonTaxLine =
      taxSuppressedReason !== null ||
      NO_TAX_DOC_TYPES.has(docType) ||
      lineSupplyCat === 'nil_rated' ||
      lineSupplyCat === 'exempt' ||
      lineSupplyCat === 'non_gst';

    const effectiveGstRate = isNonTaxLine ? 0 : Math.max(0, Number(item.gstRate || 0));
    const effectiveCessRate = isNonTaxLine ? 0 : Math.max(0, Number(item.cessRate ?? (item as any).cess ?? 0));
    const effectiveFixedCessPerUnit = isNonTaxLine ? 0 : Math.max(0, Number(item.cessFixedPerUnit || 0));
    const explicitFixedLineCess = isNonTaxLine ? 0 : Math.max(0, Number(item.cessAmount || 0));
    const lineInclusive = Boolean(item.taxInclusive ?? taxInclusiveDefault);
    const fixedCessTotal =
      isNonTaxLine
        ? 0
        : explicitFixedLineCess > 0
          ? round2(explicitFixedLineCess)
          : round2(qty * effectiveFixedCessPerUnit);

    let taxableValue = netLineAmount;
    let cessAmount = 0;
    let unroundedTax = 0;

    if (lineInclusive && (effectiveGstRate > 0 || effectiveCessRate > 0 || fixedCessTotal > 0)) {
      const portionForPct = Math.max(0, safeSub(netLineAmount, fixedCessTotal));
      const multiplier = 1 + (effectiveGstRate + effectiveCessRate) / 100;
      taxableValue = round2(portionForPct / multiplier);

      if (effectiveCessRate === 0 && fixedCessTotal === 0) {
        // Exact back-out guarantees taxable + gst == netLineAmount
        unroundedTax = Math.max(0, netLineAmount - taxableValue);
        cessAmount = 0;
      } else {
        unroundedTax = (taxableValue * effectiveGstRate) / 100;
        const pctCess = (taxableValue * effectiveCessRate) / 100;
        cessAmount = round2(pctCess + fixedCessTotal);
      }
    } else {
      taxableValue = netLineAmount;
      unroundedTax = (taxableValue * effectiveGstRate) / 100;
      cessAmount =
        explicitFixedLineCess > 0
          ? round2(explicitFixedLineCess)
          : round2((taxableValue * effectiveCessRate) / 100 + qty * effectiveFixedCessPerUnit);
    }

    const lineTaxRounded = round2(unroundedTax);
    let cgst = 0;
    let sgst = 0;
    let utgst = 0;
    let igst = 0;

    if (isInterstate) {
      igst = lineTaxRounded;
      unroundedSumIgst += unroundedTax;
    } else {
      const halfUnrounded = unroundedTax / 2;
      cgst = round2(halfUnrounded);
      const secondHalf = round2(safeSub(lineTaxRounded, cgst));
      if (isUtgst) {
        utgst = secondHalf;
        unroundedSumUtgst += halfUnrounded;
      } else {
        sgst = secondHalf;
        unroundedSumSgst += halfUnrounded;
      }
      unroundedSumCgst += halfUnrounded;
    }

    const itemTotal = round2(safeAdd(taxableValue, cgst, sgst, utgst, igst, cessAmount));

    const effectiveLineDiscount = round2(safeAdd(itemDiscount, invDiscShare));
    const lineGrossTaxableEquiv =
      lineInclusive && (effectiveGstRate > 0 || effectiveCessRate > 0 || fixedCessTotal > 0)
        ? round2(safeAdd(taxableValue, effectiveLineDiscount))
        : grossAmount;

    totalSubtotal = safeAdd(totalSubtotal, lineGrossTaxableEquiv);
    totalDiscount = safeAdd(totalDiscount, effectiveLineDiscount);
    totalTaxableAmount = safeAdd(totalTaxableAmount, taxableValue);
    totalCgst = safeAdd(totalCgst, cgst);
    totalSgst = safeAdd(totalSgst, sgst);
    totalUtgst = safeAdd(totalUtgst, utgst);
    totalIgst = safeAdd(totalIgst, igst);
    totalLineCess = safeAdd(totalLineCess, cessAmount);

    return {
      ...item,
      entryMode,
      ...(entryMode === 'line_total' ? { enteredLineTotal: enteredTotal } : {}),
      unitPrice,
      supplyCategory: lineSupplyCat,
      taxInclusive: lineInclusive,
      taxableValue,
      gstRate: effectiveGstRate,
      cgst,
      sgst,
      utgst,
      igst,
      cessRate: effectiveCessRate,
      cessAmount,
      cessFixedPerUnit: effectiveFixedCessPerUnit,
      total: itemTotal,
    };
  });

  if (roundOffTaxMode === 'total') {
    totalCgst = round2(unroundedSumCgst);
    totalSgst = round2(unroundedSumSgst);
    totalUtgst = round2(unroundedSumUtgst);
    totalIgst = round2(unroundedSumIgst);
  }

  const invoiceRateCess =
    !taxSuppressedReason && options.invoiceCessRate && options.invoiceCessRate > 0
      ? round2((totalTaxableAmount * options.invoiceCessRate) / 100)
      : 0;
  const flatInvoiceCess =
    !taxSuppressedReason && options.invoiceCess && options.invoiceCess > 0
      ? round2(options.invoiceCess)
      : 0;
  const totalCess = round2(safeAdd(totalLineCess, invoiceRateCess, flatInvoiceCess));
  const totalTax = round2(safeAdd(totalCgst, totalSgst, totalUtgst, totalIgst, totalCess));

  const netTotal = safeAdd(totalTaxableAmount, totalTax);
  let finalGrandTotal = round2(netTotal);
  let roundOffDelta = 0;

  if (roundOffEnabled) {
    finalGrandTotal = Math.round(netTotal);
    roundOffDelta = round2(safeSub(finalGrandTotal, netTotal));
  }

  return {
    items: calculatedItems,
    subtotal: round2(totalSubtotal),
    discount: round2(totalDiscount),
    taxableAmount: round2(totalTaxableAmount),
    cgst: round2(totalCgst),
    sgst: round2(totalSgst),
    utgst: round2(totalUtgst),
    igst: round2(totalIgst),
    cess: totalCess,
    totalTax,
    roundOff: roundOffDelta,
    grandTotal: finalGrandTotal,
    amountInWords: numberToIndianWords(finalGrandTotal),
    isIntrastate,
    isUtgst,
    isInterstate,
    sellerStateCode: sellerResolved.code,
    sellerStateName: sellerResolved.name,
    placeOfSupplyCode: posResolved.code,
    placeOfSupplyState: posResolved.name,
    taxSuppressedReason,
    calculationMetadata: {
      engineVersion: '2.0',
      sellerStateCode: sellerResolved.code,
      placeOfSupplyCode: posResolved.code,
      taxRegime: regime,
      isIntrastate,
      isUtgst,
      isReverseCharge: Boolean(options.isReverseCharge),
      roundOffTaxMode,
      taxInclusiveDefault,
    },
  };
}

/**
 * Backward-compatible wrapper preserving the existing 5-arg signature while
 * using the authoritative calculateGstDocument engine under the hood.
 */
export function calculateInvoiceTotals(
  rawItems: RawGstLineInput[],
  businessState: string,
  partyState: string,
  cessOrOptions: number | Partial<GstCalculationOptions> = 0,
  roundOffEnabled: boolean = true
): CalculationResult {
  const opts: GstCalculationOptions =
    typeof cessOrOptions === 'object' && cessOrOptions !== null
      ? {
          businessState,
          partyState,
          roundOffEnabled,
          ...cessOrOptions,
        }
      : {
          businessState,
          partyState,
          invoiceCess: Number(cessOrOptions || 0),
          roundOffEnabled,
        };

  return calculateGstDocument(rawItems, opts);
}

/**
 * Computes Composition Scheme tax liability on outward turnover (never charged on invoice).
 */
export function calculateCompositionTurnoverTax(params: {
  taxableTurnover: number;
  category: CompositionCategory;
  customRate?: number;
  sellerState?: string;
}): {
  turnover: number;
  appliedRate: number;
  cgst: number;
  sgst: number;
  utgst: number;
  totalCompositionTax: number;
} {
  const turnover = Math.max(0, round2(params.taxableTurnover));
  const rate =
    params.customRate !== undefined && params.customRate >= 0
      ? Number(params.customRate)
      : COMPOSITION_CATEGORY_RATES[params.category]?.rate ?? 1;
  const total = round2((turnover * rate) / 100);
  const cgst = round2(total / 2);
  const stateShare = round2(safeSub(total, cgst));
  const st = resolveGstState(params.sellerState);
  const isUt = Boolean(st?.isUtgstTerritory);
  return {
    turnover,
    appliedRate: rate,
    cgst,
    sgst: isUt ? 0 : stateShare,
    utgst: isUt ? stateShare : 0,
    totalCompositionTax: total,
  };
}
