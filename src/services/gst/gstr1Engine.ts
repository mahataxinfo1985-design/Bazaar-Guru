import * as XLSX from 'xlsx';
import { BusinessProfile, Invoice, InvoiceItem, Party } from '../../types';
import { round2, safeAdd } from '../../utils/decimal';
import { validateGstinDetails } from '../../../packages/validation/index';
import { resolveGstState } from './gstConstants';

function normalizeGstRate(raw: unknown): number {
  const n = Number(raw || 0);
  return Number.isFinite(n) ? round2(n) : 0;
}

export interface Gstr1PeriodFilter {
  period?: string; // YYYY-MM
  dateFrom?: string;
  dateTo?: string;
}

export interface Gstr1B2BEntry {
  invoiceId: string;
  invoiceNumber: string;
  invoiceDate: string;
  partyId: string;
  partyName: string;
  receiverGstin: string;
  posCode: string;
  posName: string;
  reverseCharge: 'Y' | 'N';
  invoiceType: 'R' | 'SEWP' | 'SEWOP' | 'DE';
  invoiceValue: number;
  taxableValue: number;
  igst: number;
  cgst: number;
  sgst: number;
  utgst: number;
  cess: number;
  rateWise: Array<{
    rate: number;
    taxableValue: number;
    igst: number;
    cgst: number;
    sgst: number;
    utgst: number;
    cess: number;
  }>;
}

export interface Gstr1B2CLEntry {
  invoiceId: string;
  invoiceNumber: string;
  invoiceDate: string;
  posCode: string;
  posName: string;
  invoiceValue: number;
  rate: number;
  taxableValue: number;
  igst: number;
  cess: number;
}

export interface Gstr1B2CSEntry {
  supplyType: 'INTRA' | 'INTER';
  posCode: string;
  posName: string;
  rate: number;
  taxableValue: number;
  igst: number;
  cgst: number;
  sgst: number;
  utgst: number;
  cess: number;
}

export interface Gstr1NoteEntry {
  invoiceId: string;
  noteNumber: string;
  noteDate: string;
  noteType: 'C' | 'D';
  partyName: string;
  receiverGstin?: string;
  posCode: string;
  posName: string;
  originalInvoiceNumber?: string;
  originalInvoiceDate?: string;
  reverseCharge: 'Y' | 'N';
  noteValue: number;
  taxableValue: number;
  igst: number;
  cgst: number;
  sgst: number;
  utgst: number;
  cess: number;
  rateWise: Array<{
    rate: number;
    taxableValue: number;
    igst: number;
    cgst: number;
    sgst: number;
    utgst: number;
    cess: number;
  }>;
}

export interface Gstr1ExportEntry {
  invoiceId: string;
  invoiceNumber: string;
  invoiceDate: string;
  exportType: 'WPAY' | 'WOPAY' | 'SEWP' | 'SEWOP';
  buyerGstin?: string;
  lutNumber?: string;
  shippingBillNumber?: string;
  shippingBillDate?: string;
  portCode?: string;
  destinationCountry?: string;
  invoiceValue: number;
  taxableValue: number;
  igst: number;
  cess: number;
  rate: number;
}

export interface Gstr1NilSummaryRow {
  description: string;
  code: 'INTRB2B' | 'INTRB2C' | 'INTRAB2B' | 'INTRAB2C';
  nilRatedAmount: number;
  exemptedAmount: number;
  nonGstAmount: number;
}

/**
 * CBIC Notification No. 12/2024 - Central Tax (dated 10 July 2024), amending Rule 59(4):
 * Inter-state B2CL / CDNUR threshold reduced from Rs. 2,50,000 to Rs. 1,00,000 effective 2024-08-01.
 * Historical documents prior to 2024-08-01 retain the Rs. 2,50,000 threshold.
 */
export function resolveGstr1B2clThreshold(invoiceDate?: string): number {
  const d = String(invoiceDate || '').slice(0, 10);
  if (d && d < '2024-08-01') return 250000;
  return 100000;
}

export interface Gstr1HsnSummaryRow {
  hsnSacCode: string;
  itemType: 'goods' | 'service';
  description: string;
  uqc: string;
  rate: number;
  totalQty: number;
  totalValue: number;
  taxableValue: number;
  igst: number;
  cgst: number;
  sgst: number;
  utgst: number;
  cess: number;
  sourceInvoiceIds?: string[];
}

export interface Gstr1DocIssuedRow {
  docType: string;
  fromSerial: string;
  toSerial: string;
  totalIssued: number;
  cancelled: number;
  netIssued: number;
}

export interface Gstr1ValidationIssue {
  severity: 'error' | 'warning';
  code: string;
  invoiceId?: string;
  invoiceNumber?: string;
  message: string;
}

export interface Gstr1Report {
  gstin: string;
  businessName: string;
  financialPeriod: string; // MMYYYY
  dateFrom: string;
  dateTo: string;
  generatedAt: string;
  preparationOnly: true;
  governmentVerified: false;
  totals: {
    documentCount: number;
    totalTaxableValue: number;
    totalIgst: number;
    totalCgst: number;
    totalSgst: number;
    totalUtgst: number;
    totalCess: number;
    totalTax: number;
    totalInvoiceValue: number;
  };
  b2b: Gstr1B2BEntry[];
  b2cl: Gstr1B2CLEntry[];
  b2cs: Gstr1B2CSEntry[];
  cdnr: Gstr1NoteEntry[];
  cdnur: Gstr1NoteEntry[];
  exp: Gstr1ExportEntry[];
  sez: Gstr1ExportEntry[];
  nilExemptNonGst: Gstr1NilSummaryRow[];
  hsn: Gstr1HsnSummaryRow[];
  hsnB2b?: Gstr1HsnSummaryRow[];
  hsnB2c?: Gstr1HsnSummaryRow[];
  docIssued: Gstr1DocIssuedRow[];
  validationIssues: Gstr1ValidationIssue[];
  hasBlockingErrors: boolean;
}

const OUTWARD_DOC_TYPES = new Set([
  'Tax Invoice',
  'Bill of Supply',
  'Non-GST Invoice',
  'Export Invoice',
  'SEZ Invoice',
  'Credit Note',
  'Sales Debit Note',
]);

function isWithinRange(dateStr: string, dateFrom?: string, dateTo?: string): boolean {
  const d = String(dateStr || '').slice(0, 10);
  if (!d) return false;
  if (dateFrom && d < dateFrom) return false;
  if (dateTo && d > dateTo) return false;
  return true;
}

export function resolvePeriodDateRange(filter: Gstr1PeriodFilter): {
  dateFrom: string;
  dateTo: string;
  financialPeriod: string;
} {
  if (filter.period && /^\d{4}-\d{2}$/.test(filter.period)) {
    const [yyyy, mm] = filter.period.split('-');
    const lastDay = new Date(Number(yyyy), Number(mm), 0).getDate();
    return {
      dateFrom: filter.dateFrom || `${yyyy}-${mm}-01`,
      dateTo: filter.dateTo || `${yyyy}-${mm}-${String(lastDay).padStart(2, '0')}`,
      financialPeriod: `${mm}${yyyy}`,
    };
  }
  const now = new Date();
  const yyyy = String(now.getFullYear());
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const from = filter.dateFrom || `${yyyy}-${mm}-01`;
  const to = filter.dateTo || now.toISOString().slice(0, 10);
  const fParts = from.split('-');
  return {
    dateFrom: from,
    dateTo: to,
    financialPeriod: fParts.length === 3 ? `${fParts[1]}${fParts[0]}` : `${mm}${yyyy}`,
  };
}

function groupItemsByRate(items: InvoiceItem[], isInterState: boolean, isUtgst: boolean) {
  const map = new Map<
    number,
    { rate: number; taxableValue: number; igst: number; cgst: number; sgst: number; utgst: number; cess: number }
  >();
  for (const item of items || []) {
    const rate = normalizeGstRate(item.gstRate);
    const existing = map.get(rate) || {
      rate,
      taxableValue: 0,
      igst: 0,
      cgst: 0,
      sgst: 0,
      utgst: 0,
      cess: 0,
    };
    existing.taxableValue = round2(existing.taxableValue + Number(item.taxableValue || 0));
    existing.igst = round2(existing.igst + Number(item.igst || 0));
    existing.cgst = round2(existing.cgst + Number(item.cgst || 0));
    existing.sgst = round2(existing.sgst + (isInterState ? 0 : isUtgst ? 0 : Number(item.sgst || 0)));
    existing.utgst = round2(existing.utgst + (isInterState ? 0 : Number(item.utgst || (isUtgst ? item.sgst || 0 : 0))));
    existing.cess = round2(existing.cess + Number(item.cess ?? item.cessAmount ?? 0));
    map.set(rate, existing);
  }
  return Array.from(map.values()).sort((a, b) => a.rate - b.rate);
}

/**
 * Builds complete, offline-ready GSTR-1 return report from live Business Invoices & Parties.
 * Excludes Draft/Cancelled/Quotation/Proforma/Delivery Challan/Purchase documents cleanly.
 */
export function buildGstr1Report(params: {
  profile: Partial<BusinessProfile>;
  invoices: Invoice[];
  parties: Party[];
  filter?: Gstr1PeriodFilter;
}): Gstr1Report {
  const { dateFrom, dateTo, financialPeriod } = resolvePeriodDateRange(params.filter || {});
  const sellerState = resolveGstState(params.profile.state, params.profile.gstin);
  const partyById = new Map((params.parties || []).map((p) => [p.id, p]));
  const validationIssues: Gstr1ValidationIssue[] = [];

  if (params.profile.gstin) {
    const selfCheck = validateGstinDetails(params.profile.gstin, { required: false, strictChecksum: true });
    if (!selfCheck.valid) {
      validationIssues.push({
        severity: 'error',
        code: 'INVALID_SELLER_GSTIN',
        message: selfCheck.error || 'Business GSTIN format/checksum is invalid for GSTR-1.',
      });
    }
  } else {
    validationIssues.push({
      severity: 'warning',
      code: 'MISSING_SELLER_GSTIN',
      message: 'Business GSTIN is not configured in Business Profile.',
    });
  }

  // Document tracking includes cancelled active outward docs for Table 13
  const periodAllOutward = (params.invoices || []).filter(
    (inv) =>
      !inv.deleted &&
      OUTWARD_DOC_TYPES.has(inv.type) &&
      isWithinRange(inv.date, dateFrom, dateTo)
  );

  // Financial tax liability excludes Draft & Cancelled
  const activeInvoices = periodAllOutward.filter(
    (inv) => inv.status !== 'Draft' && inv.status !== 'Cancelled'
  );

  const b2b: Gstr1B2BEntry[] = [];
  const b2cl: Gstr1B2CLEntry[] = [];
  const b2csAgg = new Map<string, Gstr1B2CSEntry>();
  const cdnr: Gstr1NoteEntry[] = [];
  const cdnur: Gstr1NoteEntry[] = [];
  const exp: Gstr1ExportEntry[] = [];
  const sez: Gstr1ExportEntry[] = [];

  const nilBuckets: Record<'INTRB2B' | 'INTRB2C' | 'INTRAB2B' | 'INTRAB2C', Gstr1NilSummaryRow> = {
    INTRB2B: { description: 'Inter-State supplies to registered persons', code: 'INTRB2B', nilRatedAmount: 0, exemptedAmount: 0, nonGstAmount: 0 },
    INTRB2C: { description: 'Inter-State supplies to unregistered persons', code: 'INTRB2C', nilRatedAmount: 0, exemptedAmount: 0, nonGstAmount: 0 },
    INTRAB2B: { description: 'Intra-State supplies to registered persons', code: 'INTRAB2B', nilRatedAmount: 0, exemptedAmount: 0, nonGstAmount: 0 },
    INTRAB2C: { description: 'Intra-State supplies to unregistered persons', code: 'INTRAB2C', nilRatedAmount: 0, exemptedAmount: 0, nonGstAmount: 0 },
  };

  const hsnAgg = new Map<string, Gstr1HsnSummaryRow>();
  const hsnB2bAgg = new Map<string, Gstr1HsnSummaryRow>();
  const hsnB2cAgg = new Map<string, Gstr1HsnSummaryRow>();

  for (const inv of activeInvoices) {
    const party = partyById.get(inv.partyId);
    const buyerSnapshotGstin = inv.buyerSnapshot?.gstin;
    const rawBuyerGstin = String(buyerSnapshotGstin || party?.gstin || '').trim().toUpperCase();
    const posState = resolveGstState(inv.placeOfSupplyCode || inv.placeOfSupply || party?.state, rawBuyerGstin) || sellerState;
    const posCode = posState?.code || '97';
    const posName = posState?.name || inv.placeOfSupply || 'Maharashtra';
    const isInterState =
      inv.supplyType === 'INTER' ||
      inv.type === 'Export Invoice' ||
      inv.type === 'SEZ Invoice' ||
      Number(inv.igst || 0) > 0 ||
      Boolean(sellerState && posState && sellerState.code !== posState.code);
    const isUtgst = !isInterState && Boolean(posState?.isUtgstTerritory);
    const rcm: 'Y' | 'N' = inv.isReverseCharge || inv.reverseChargeApplicable ? 'Y' : 'N';
    const isRegistered = Boolean(rawBuyerGstin);

    if (isRegistered) {
      const gstinCheck = validateGstinDetails(rawBuyerGstin, { required: true, strictChecksum: false });
      if (!gstinCheck.valid) {
        validationIssues.push({
          severity: 'error',
          code: 'INVALID_BUYER_GSTIN',
          invoiceId: inv.id,
          invoiceNumber: inv.invoiceNumber,
          message: `${inv.invoiceNumber}: Buyer GSTIN '${rawBuyerGstin}' is invalid (${gstinCheck.error}).`,
        });
      } else if (!gstinCheck.checksumValid) {
        validationIssues.push({
          severity: 'warning',
          code: 'BUYER_GSTIN_CHECKSUM_MISMATCH',
          invoiceId: inv.id,
          invoiceNumber: inv.invoiceNumber,
          message: `${inv.invoiceNumber}: Buyer GSTIN '${rawBuyerGstin}' failed Mod-36 checksum verification.`,
        });
      }
    }

    if (!inv.invoiceNumber) {
      validationIssues.push({
        severity: 'error',
        code: 'MISSING_INVOICE_NUMBER',
        invoiceId: inv.id,
        message: `Document dated ${inv.date} is missing invoice number.`,
      });
    }

    for (const line of inv.items || []) {
      const code = line.itemType === 'service' ? (line.sacCode || line.hsnCode || '') : (line.hsnCode || line.sacCode || '');
      if (!code) {
        validationIssues.push({
          severity: 'warning',
          code: 'MISSING_HSN_SAC',
          invoiceId: inv.id,
          invoiceNumber: inv.invoiceNumber,
          message: `${inv.invoiceNumber}: Item '${line.name}' is missing HSN/SAC code for Table 12.`,
        });
      }
    }

    // Determine sign (+1 for outward sales / debit notes, -1 for credit notes in net turnover & HSN)
    const sign = inv.type === 'Credit Note' ? -1 : 1;
    const rateWise = groupItemsByRate(inv.items || [], isInterState, isUtgst);

    // Table 12 HSN aggregation (Phase 3 May 2025: combined + B2B/B2C split, net of CN, + DN)
    const addHsnRow = (map: Map<string, Gstr1HsnSummaryRow>, line: InvoiceItem) => {
      const hsnCode = (line.itemType === 'service' ? line.sacCode || line.hsnCode : line.hsnCode || line.sacCode) || 'UNCLASSIFIED';
      const uqc = String(line.uqc || line.unit || 'NOS').toUpperCase();
      const rate = normalizeGstRate(line.gstRate);
      const key = `${hsnCode}__${uqc}__${rate}`;
      const existing = map.get(key) || {
        hsnSacCode: hsnCode,
        itemType: line.itemType === 'service' ? 'service' : 'goods',
        description: line.classificationDescription || line.name || '',
        uqc,
        rate,
        totalQty: 0,
        totalValue: 0,
        taxableValue: 0,
        igst: 0,
        cgst: 0,
        sgst: 0,
        utgst: 0,
        cess: 0,
        sourceInvoiceIds: [],
      };
      existing.totalQty = round2(existing.totalQty + sign * Number(line.qty || 0));
      existing.totalValue = round2(existing.totalValue + sign * Number(line.total || 0));
      existing.taxableValue = round2(existing.taxableValue + sign * Number(line.taxableValue || 0));
      existing.igst = round2(existing.igst + sign * Number(line.igst || 0));
      existing.cgst = round2(existing.cgst + sign * Number(line.cgst || 0));
      existing.sgst = round2(existing.sgst + sign * (isInterState || isUtgst ? 0 : Number(line.sgst || 0)));
      existing.utgst = round2(existing.utgst + sign * (isInterState ? 0 : Number(line.utgst || (isUtgst ? line.sgst || 0 : 0))));
      existing.cess = round2(existing.cess + sign * Number(line.cess ?? line.cessAmount ?? 0));
      if (!existing.sourceInvoiceIds!.includes(inv.id)) {
        existing.sourceInvoiceIds!.push(inv.id);
      }
      map.set(key, existing);
    };
    for (const line of inv.items || []) {
      addHsnRow(hsnAgg, line);
      addHsnRow(isRegistered ? hsnB2bAgg : hsnB2cAgg, line);
    }

    // Nil / Exempt / Non-GST bucket check
    const docCategory = inv.supplyCategory || (inv.type === 'Bill of Supply' ? 'exempt' : inv.type === 'Non-GST Invoice' ? 'non_gst' : 'taxable');
    const isNilBucketDoc =
      inv.type === 'Bill of Supply' ||
      inv.type === 'Non-GST Invoice' ||
      docCategory === 'nil_rated' ||
      docCategory === 'exempt' ||
      docCategory === 'non_gst';

    if (isNilBucketDoc) {
      const bKey = isInterState
        ? (isRegistered ? 'INTRB2B' : 'INTRB2C')
        : (isRegistered ? 'INTRAB2B' : 'INTRAB2C');
      const amt = round2(sign * Number(inv.taxableAmount || inv.grandTotal || 0));
      if (docCategory === 'non_gst' || inv.type === 'Non-GST Invoice') {
        nilBuckets[bKey].nonGstAmount = round2(nilBuckets[bKey].nonGstAmount + amt);
      } else if (docCategory === 'nil_rated') {
        nilBuckets[bKey].nilRatedAmount = round2(nilBuckets[bKey].nilRatedAmount + amt);
      } else {
        nilBuckets[bKey].exemptedAmount = round2(nilBuckets[bKey].exemptedAmount + amt);
      }
      continue;
    }

    // Export / SEZ
    if (inv.type === 'Export Invoice' || inv.type === 'SEZ Invoice') {
      const hasTax = Number(inv.igst || 0) > 0;
      const expType =
        inv.type === 'SEZ Invoice'
          ? (hasTax ? 'SEWP' : 'SEWOP')
          : (hasTax ? 'WPAY' : 'WOPAY');
      if ((expType === 'WOPAY' || expType === 'SEWOP') && !inv.lutNumber) {
        validationIssues.push({
          severity: 'warning',
          code: 'MISSING_LUT_FOR_ZERO_RATED',
          invoiceId: inv.id,
          invoiceNumber: inv.invoiceNumber,
          message: `${inv.invoiceNumber}: Zero-rated export/SEZ without tax payment has no LUT reference recorded.`,
        });
      }
      if (inv.type === 'Export Invoice' && !inv.shippingBillNumber && !inv.shippingBillNo) {
        validationIssues.push({
          severity: 'warning',
          code: 'MISSING_SHIPPING_BILL',
          invoiceId: inv.id,
          invoiceNumber: inv.invoiceNumber,
          message: `${inv.invoiceNumber}: Export invoice is missing Shipping Bill number.`,
        });
      }
      const entry: Gstr1ExportEntry = {
        invoiceId: inv.id,
        invoiceNumber: inv.invoiceNumber,
        invoiceDate: inv.date,
        exportType: expType,
        buyerGstin: rawBuyerGstin || undefined,
        lutNumber: inv.lutNumber,
        shippingBillNumber: inv.shippingBillNumber || inv.shippingBillNo,
        shippingBillDate: inv.shippingBillDate,
        portCode: inv.portCode,
        destinationCountry: inv.destinationCountry,
        invoiceValue: round2(inv.grandTotal || 0),
        taxableValue: round2(inv.taxableAmount || 0),
        igst: round2(inv.igst || 0),
        cess: round2(inv.cess || 0),
        rate: rateWise[0]?.rate ?? 0,
      };
      if (inv.type === 'SEZ Invoice') {
        sez.push(entry);
        if (isRegistered) {
          b2b.push({
            invoiceId: inv.id,
            invoiceNumber: inv.invoiceNumber,
            invoiceDate: inv.date,
            partyId: inv.partyId,
            partyName: party?.name || inv.buyerSnapshot?.name || 'SEZ Customer',
            receiverGstin: rawBuyerGstin,
            posCode,
            posName,
            reverseCharge: rcm,
            invoiceType: expType as 'SEWP' | 'SEWOP',
            invoiceValue: round2(inv.grandTotal || 0),
            taxableValue: round2(inv.taxableAmount || 0),
            igst: round2(inv.igst || 0),
            cgst: 0,
            sgst: 0,
            utgst: 0,
            cess: round2(inv.cess || 0),
            rateWise,
          });
        }
      } else {
        exp.push(entry);
      }
      continue;
    }

    // Credit Note & Sales Debit Note (6B / 9B)
    if (inv.type === 'Credit Note' || inv.type === 'Sales Debit Note') {
      if (!inv.originalInvoiceNumber) {
        validationIssues.push({
          severity: 'warning',
          code: 'NOTE_MISSING_ORIGINAL_REF',
          invoiceId: inv.id,
          invoiceNumber: inv.invoiceNumber,
          message: `${inv.invoiceNumber}: Credit/Debit note should link Original Invoice Number.`,
        });
      }
      const note: Gstr1NoteEntry = {
        invoiceId: inv.id,
        noteNumber: inv.invoiceNumber,
        noteDate: inv.date,
        noteType: inv.type === 'Credit Note' ? 'C' : 'D',
        partyName: party?.name || inv.buyerSnapshot?.name || 'Customer',
        receiverGstin: rawBuyerGstin || undefined,
        posCode,
        posName,
        originalInvoiceNumber: inv.originalInvoiceNumber,
        originalInvoiceDate: inv.originalInvoiceDate,
        reverseCharge: rcm,
        noteValue: round2(inv.grandTotal || 0),
        taxableValue: round2(inv.taxableAmount || 0),
        igst: round2(inv.igst || 0),
        cgst: round2(inv.cgst || 0),
        sgst: isInterState || isUtgst ? 0 : round2(inv.sgst || 0),
        utgst: isInterState ? 0 : round2(inv.utgst ?? (isUtgst ? inv.sgst || 0 : 0)),
        cess: round2(inv.cess || 0),
        rateWise,
      };
      if (isRegistered) {
        cdnr.push(note);
      } else if (isInterState && Number(inv.grandTotal || 0) > resolveGstr1B2clThreshold(inv.date)) {
        cdnur.push(note);
      } else {
        // Small unregistered CN/DN nets off directly in Table 7 B2CS per GSTN rules
        const noteSign = inv.type === 'Credit Note' ? -1 : 1;
        for (const r of rateWise) {
          const key = `${isInterState ? 'INTER' : 'INTRA'}__${posCode}__${r.rate}`;
          const cur = b2csAgg.get(key) || {
            supplyType: isInterState ? 'INTER' : 'INTRA',
            posCode,
            posName,
            rate: r.rate,
            taxableValue: 0,
            igst: 0,
            cgst: 0,
            sgst: 0,
            utgst: 0,
            cess: 0,
          };
          cur.taxableValue = round2(cur.taxableValue + noteSign * r.taxableValue);
          cur.igst = round2(cur.igst + noteSign * r.igst);
          cur.cgst = round2(cur.cgst + noteSign * r.cgst);
          cur.sgst = round2(cur.sgst + noteSign * r.sgst);
          cur.utgst = round2(cur.utgst + noteSign * r.utgst);
          cur.cess = round2(cur.cess + noteSign * r.cess);
          b2csAgg.set(key, cur);
        }
      }
      continue;
    }

    // Standard Tax Invoice
    if (isRegistered) {
      b2b.push({
        invoiceId: inv.id,
        invoiceNumber: inv.invoiceNumber,
        invoiceDate: inv.date,
        partyId: inv.partyId,
        partyName: party?.name || inv.buyerSnapshot?.name || 'Customer',
        receiverGstin: rawBuyerGstin,
        posCode,
        posName,
        reverseCharge: rcm,
        invoiceType: 'R',
        invoiceValue: round2(inv.grandTotal || 0),
        taxableValue: round2(inv.taxableAmount || 0),
        igst: round2(inv.igst || 0),
        cgst: round2(inv.cgst || 0),
        sgst: isInterState || isUtgst ? 0 : round2(inv.sgst || 0),
        utgst: isInterState ? 0 : round2(inv.utgst ?? (isUtgst ? inv.sgst || 0 : 0)),
        cess: round2(inv.cess || 0),
        rateWise,
      });
    } else if (isInterState && Number(inv.grandTotal || 0) > resolveGstr1B2clThreshold(inv.date)) {
      for (const r of rateWise) {
        b2cl.push({
          invoiceId: inv.id,
          invoiceNumber: inv.invoiceNumber,
          invoiceDate: inv.date,
          posCode,
          posName,
          invoiceValue: round2(inv.grandTotal || 0),
          rate: r.rate,
          taxableValue: r.taxableValue,
          igst: r.igst,
          cess: r.cess,
        });
      }
    } else {
      for (const r of rateWise) {
        const key = `${isInterState ? 'INTER' : 'INTRA'}__${posCode}__${r.rate}`;
        const cur = b2csAgg.get(key) || {
          supplyType: isInterState ? 'INTER' : 'INTRA',
          posCode,
          posName,
          rate: r.rate,
          taxableValue: 0,
          igst: 0,
          cgst: 0,
          sgst: 0,
          utgst: 0,
          cess: 0,
        };
        cur.taxableValue = round2(cur.taxableValue + r.taxableValue);
        cur.igst = round2(cur.igst + r.igst);
        cur.cgst = round2(cur.cgst + r.cgst);
        cur.sgst = round2(cur.sgst + r.sgst);
        cur.utgst = round2(cur.utgst + r.utgst);
        cur.cess = round2(cur.cess + r.cess);
        b2csAgg.set(key, cur);
      }
    }
  }

  // Table 13 Document Issued summary
  const docGroups = new Map<string, Invoice[]>();
  for (const inv of periodAllOutward) {
    if (inv.status === 'Draft') continue;
    const list = docGroups.get(inv.type) || [];
    list.push(inv);
    docGroups.set(inv.type, list);
  }
  const docIssued: Gstr1DocIssuedRow[] = Array.from(docGroups.entries()).map(([docType, list]) => {
    const sorted = [...list].sort((a, b) => String(a.invoiceNumber).localeCompare(String(b.invoiceNumber)));
    const cancelled = sorted.filter((d) => d.status === 'Cancelled').length;
    return {
      docType,
      fromSerial: sorted[0]?.invoiceNumber || '-',
      toSerial: sorted[sorted.length - 1]?.invoiceNumber || '-',
      totalIssued: sorted.length,
      cancelled,
      netIssued: sorted.length - cancelled,
    };
  });

  // Grand totals net of Credit Notes
  let totalTaxableValue = 0;
  let totalIgst = 0;
  let totalCgst = 0;
  let totalSgst = 0;
  let totalUtgst = 0;
  let totalCess = 0;
  let totalInvoiceValue = 0;

  for (const inv of activeInvoices) {
    const sign = inv.type === 'Credit Note' ? -1 : 1;
    const isInter = Number(inv.igst || 0) > 0 || inv.supplyType === 'INTER';
    const pos = resolveGstState(inv.placeOfSupplyCode || inv.placeOfSupply, inv.buyerSnapshot?.gstin) || sellerState;
    const isUt = !isInter && Boolean(pos?.isUtgstTerritory);
    totalTaxableValue = round2(totalTaxableValue + sign * Number(inv.taxableAmount || 0));
    totalIgst = round2(totalIgst + sign * Number(inv.igst || 0));
    totalCgst = round2(totalCgst + sign * Number(inv.cgst || 0));
    totalSgst = round2(totalSgst + sign * (isInter || isUt ? 0 : Number(inv.sgst || 0)));
    totalUtgst = round2(totalUtgst + sign * (isInter ? 0 : Number(inv.utgst ?? (isUt ? inv.sgst || 0 : 0))));
    totalCess = round2(totalCess + sign * Number(inv.cess || 0));
    totalInvoiceValue = round2(totalInvoiceValue + sign * Number(inv.grandTotal || 0));
  }

  return {
    gstin: String(params.profile.gstin || '').toUpperCase(),
    businessName: String(params.profile.name || 'Business'),
    financialPeriod,
    dateFrom,
    dateTo,
    generatedAt: new Date().toISOString(),
    preparationOnly: true,
    governmentVerified: false,
    totals: {
      documentCount: activeInvoices.length,
      totalTaxableValue,
      totalIgst,
      totalCgst,
      totalSgst,
      totalUtgst,
      totalCess,
      totalTax: safeAdd(totalIgst, totalCgst, totalSgst, totalUtgst, totalCess),
      totalInvoiceValue,
    },
    b2b,
    b2cl,
    b2cs: Array.from(b2csAgg.values()),
    cdnr,
    cdnur,
    exp,
    sez,
    nilExemptNonGst: Object.values(nilBuckets),
    hsn: Array.from(hsnAgg.values()),
    hsnB2b: Array.from(hsnB2bAgg.values()),
    hsnB2c: Array.from(hsnB2cAgg.values()),
    docIssued,
    validationIssues,
    hasBlockingErrors: validationIssues.some((i) => i.severity === 'error'),
  };
}

/**
 * Generates GSTN Offline Utility JSON structure (for manual user upload on portal only).
 */
export function buildGstr1OfflineJson(report: Gstr1Report) {
  const b2bByGstin = new Map<string, Gstr1B2BEntry[]>();
  for (const row of report.b2b) {
    const arr = b2bByGstin.get(row.receiverGstin) || [];
    arr.push(row);
    b2bByGstin.set(row.receiverGstin, arr);
  }

  return {
    schemaVersion: 'GSTR1_OFFLINE_PREPARATION_V2.4',
    preparationOnly: true,
    governmentVerified: false,
    filingStatus: 'PREPARED_OFFLINE_NOT_FILED',
    gstin: report.gstin,
    fp: report.financialPeriod,
    b2b: Array.from(b2bByGstin.entries()).map(([ctin, rows]) => ({
      ctin,
      inv: rows.map((r) => ({
        inum: r.invoiceNumber,
        idt: r.invoiceDate.split('-').reverse().join('-'),
        val: r.invoiceValue,
        pos: r.posCode,
        rchrg: r.reverseCharge,
        inv_typ: r.invoiceType,
        itms: r.rateWise.map((rw, idx) => ({
          num: Number(`${Math.round(rw.rate) || 0}0${idx + 1}`),
          itm_det: {
            rt: rw.rate,
            txval: rw.taxableValue,
            iamt: rw.igst,
            camt: rw.cgst,
            samt: round2(rw.sgst + rw.utgst),
            csamt: rw.cess,
          },
        })),
      })),
    })),
    b2cl: report.b2cl.map((r) => ({
      pos: r.posCode,
      inv: [
        {
          inum: r.invoiceNumber,
          idt: r.invoiceDate.split('-').reverse().join('-'),
          val: r.invoiceValue,
          itms: [{ num: 1, itm_det: { rt: r.rate, txval: r.taxableValue, iamt: r.igst, csamt: r.cess } }],
        },
      ],
    })),
    b2cs: report.b2cs.map((r) => ({
      sply_ty: r.supplyType,
      pos: r.posCode,
      typ: 'OE',
      rt: r.rate,
      txval: r.taxableValue,
      iamt: r.igst,
      camt: r.cgst,
      samt: round2(r.sgst + r.utgst),
      csamt: r.cess,
    })),
    cdnr: report.cdnr.map((n) => ({
      ctin: n.receiverGstin,
      nt: [
        {
          ntty: n.noteType,
          nt_num: n.noteNumber,
          nt_dt: n.noteDate.split('-').reverse().join('-'),
          val: n.noteValue,
          pos: n.posCode,
          rchrg: n.reverseCharge,
          itms: n.rateWise.map((rw, idx) => ({
            num: idx + 1,
            itm_det: {
              rt: rw.rate,
              txval: rw.taxableValue,
              iamt: rw.igst,
              camt: rw.cgst,
              samt: round2(rw.sgst + rw.utgst),
              csamt: rw.cess,
            },
          })),
        },
      ],
    })),
    cdnur: report.cdnur.map((n) => ({
      typ: 'B2CL',
      ntty: n.noteType,
      nt_num: n.noteNumber,
      nt_dt: n.noteDate.split('-').reverse().join('-'),
      val: n.noteValue,
      pos: n.posCode,
      itms: n.rateWise.map((rw, idx) => ({
        num: idx + 1,
        itm_det: { rt: rw.rate, txval: rw.taxableValue, iamt: rw.igst, csamt: rw.cess },
      })),
    })),
    exp: report.exp.map((e) => ({
      exp_typ: e.exportType === 'WPAY' ? 'WPAY' : 'WOPAY',
      inv: [
        {
          inum: e.invoiceNumber,
          idt: e.invoiceDate.split('-').reverse().join('-'),
          val: e.invoiceValue,
          sbpcode: e.portCode || '',
          sbnum: e.shippingBillNumber || '',
          sbdt: e.shippingBillDate ? e.shippingBillDate.split('-').reverse().join('-') : '',
          itms: [{ txval: e.taxableValue, rt: e.rate, iamt: e.igst, csamt: e.cess }],
        },
      ],
    })),
    nil: {
      inv: report.nilExemptNonGst.map((n) => ({
        sply_ty: n.code,
        nil_amt: n.nilRatedAmount,
        expt_amt: n.exemptedAmount,
        ngsup_amt: n.nonGstAmount,
      })),
    },
    hsn: {
      data: report.hsn.map((h, idx) => ({
        num: idx + 1,
        hsn_sc: h.hsnSacCode,
        desc: h.description.slice(0, 30),
        uqc: h.uqc,
        qty: h.totalQty,
        rt: h.rate,
        txval: h.taxableValue,
        iamt: h.igst,
        camt: h.cgst,
        samt: round2(h.sgst + h.utgst),
        csamt: h.cess,
      })),
      hsn_b2b: (report.hsnB2b || []).map((h, idx) => ({
        num: idx + 1,
        hsn_sc: h.hsnSacCode,
        desc: h.description.slice(0, 30),
        uqc: h.uqc,
        qty: h.totalQty,
        rt: h.rate,
        txval: h.taxableValue,
        iamt: h.igst,
        camt: h.cgst,
        samt: round2(h.sgst + h.utgst),
        csamt: h.cess,
      })),
      hsn_b2c: (report.hsnB2c || []).map((h, idx) => ({
        num: idx + 1,
        hsn_sc: h.hsnSacCode,
        desc: h.description.slice(0, 30),
        uqc: h.uqc,
        qty: h.totalQty,
        rt: h.rate,
        txval: h.taxableValue,
        iamt: h.igst,
        camt: h.cgst,
        samt: round2(h.sgst + h.utgst),
        csamt: h.cess,
      })),
    },
    doc_issue: {
      doc_det: report.docIssued.map((d, idx) => ({
        doc_num: idx + 1,
        doc_typ: d.docType,
        docs: [{ num: 1, from: d.fromSerial, to: d.toSerial, totnum: d.totalIssued, cancel: d.cancelled, net_issue: d.netIssued }],
      })),
    },
  };
}

export function buildGstr1WorkbookBuffer(report: Gstr1Report): Buffer {
  const wb = XLSX.utils.book_new();
  const appendSheet = (name: string, rows: Record<string, unknown>[]) => {
    const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{ Notice: 'No records in period' }]);
    XLSX.utils.book_append_sheet(wb, ws, name);
  };

  appendSheet('Summary', [
    {
      Business: report.businessName,
      GSTIN: report.gstin,
      Period: report.financialPeriod,
      DateFrom: report.dateFrom,
      DateTo: report.dateTo,
      PreparationMode: 'OFFLINE_PREPARATION_ONLY',
      Documents: report.totals.documentCount,
      TaxableValue: report.totals.totalTaxableValue,
      IGST: report.totals.totalIgst,
      CGST: report.totals.totalCgst,
      SGST: report.totals.totalSgst,
      UTGST: report.totals.totalUtgst,
      Cess: report.totals.totalCess,
      TotalInvoiceValue: report.totals.totalInvoiceValue,
    },
  ]);
  appendSheet('B2B', report.b2b as unknown as Record<string, unknown>[]);
  appendSheet('B2CL', report.b2cl as unknown as Record<string, unknown>[]);
  appendSheet('B2CS', report.b2cs as unknown as Record<string, unknown>[]);
  appendSheet('CDNR', report.cdnr as unknown as Record<string, unknown>[]);
  appendSheet('CDNUR', report.cdnur as unknown as Record<string, unknown>[]);
  appendSheet('EXP', report.exp as unknown as Record<string, unknown>[]);
  appendSheet('NIL_EXEMPT', report.nilExemptNonGst as unknown as Record<string, unknown>[]);
  appendSheet('HSN_Table12', report.hsn as unknown as Record<string, unknown>[]);
  appendSheet('DOC_Table13', report.docIssued as unknown as Record<string, unknown>[]);

  const out = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  return Buffer.isBuffer(out) ? out : Buffer.from(out);
}
