import type { Expense, Invoice, Party } from '../types';
import { isPurchaseScopeDocumentType } from '../services/auth/rbacService';
import { round2, safeAdd } from './decimal';

export const NON_POSTING_DOCUMENT_TYPES = new Set<string>([
  'Quotation',
  'Proforma Invoice',
  'Delivery Challan',
  'Purchase Order',
]);

export function isPostedTransactionDocument(inv: Invoice): boolean {
  if (!inv || inv.deleted) return false;
  if (inv.status === 'Cancelled' || inv.status === 'Draft') return false;
  if (NON_POSTING_DOCUMENT_TYPES.has(inv.type)) return false;
  return true;
}

export function isPostedSalesDocument(inv: Invoice): boolean {
  return isPostedTransactionDocument(inv) && !isPurchaseScopeDocumentType(inv.type);
}

export function isPostedPurchaseDocument(inv: Invoice): boolean {
  return isPostedTransactionDocument(inv) && isPurchaseScopeDocumentType(inv.type);
}

export type GstRegisterType =
  | 'sales'
  | 'purchase'
  | 'output_gst'
  | 'input_itc'
  | 'credit_note'
  | 'debit_note'
  | 'rcm'
  | 'hsn_summary'
  | 'exempt_nil_nongst'
  | 'expenses';

export interface GstRegisterRow {
  id: string;
  invoiceNumber: string;
  date: string;
  type: string;
  partyName: string;
  gstin: string;
  taxableAmount: number;
  cgst: number;
  sgst: number;
  utgst: number;
  igst: number;
  cess: number;
  gstTotal: number;
  grandTotal: number;
  balanceDue: number;
  paymentStatus: string;
  supplyCategory?: string;
  itcEligibility?: string;
  reverseCharge?: boolean;
  hsnCode?: string;
  qty?: number;
}

function inDateRange(date: string, dateFrom?: string, dateTo?: string): boolean {
  const d = String(date || '').slice(0, 10);
  if (dateFrom && d < dateFrom) return false;
  if (dateTo && d > dateTo) return false;
  return true;
}

/**
 * Generates clean, canonical GST registers across all 9 required register views plus expenses,
 * excluding Deleted, Cancelled, Draft, Quotations, Proforma, Delivery Challans, and Purchase Orders.
 */
export function buildGstRegisterRows(params: {
  registerType: GstRegisterType;
  invoices: Invoice[];
  expenses: Expense[];
  parties: Party[];
  dateFrom?: string;
  dateTo?: string;
  partyId?: string;
}): GstRegisterRow[] {
  const partyById = new Map(params.parties.map((p) => [p.id, p]));
  const postedInvoices = params.invoices.filter((inv) => {
    if (!isPostedTransactionDocument(inv)) return false;
    if (!inDateRange(inv.date, params.dateFrom, params.dateTo)) return false;
    if (params.partyId && inv.partyId !== params.partyId) return false;
    return true;
  });

  const activeExpenses = params.expenses.filter((exp) =>
    inDateRange(exp.date, params.dateFrom, params.dateTo)
  );

  const mapInvoice = (inv: Invoice, signedFactor = 1): GstRegisterRow => {
    const p = partyById.get(inv.partyId);
    const cgst = round2(Number(inv.cgst || 0) * signedFactor);
    const sgst = round2(Number(inv.sgst || 0) * signedFactor);
    const utgst = round2(Number(inv.utgst || 0) * signedFactor);
    const igst = round2(Number(inv.igst || 0) * signedFactor);
    const cess = round2(Number(inv.cess || 0) * signedFactor);
    const gstTotal = round2(safeAdd(cgst, sgst, utgst, igst, cess));
    return {
      id: inv.id,
      invoiceNumber: inv.invoiceNumber,
      date: inv.date,
      type: inv.type,
      partyName: inv.buyerSnapshot?.name || p?.name || 'Party',
      gstin: inv.billedGstinSnapshot || inv.buyerSnapshot?.gstin || p?.gstin || '',
      taxableAmount: round2(Number(inv.taxableAmount || 0) * signedFactor),
      cgst,
      sgst,
      utgst,
      igst,
      cess,
      gstTotal,
      grandTotal: round2(Number(inv.grandTotal || 0) * signedFactor),
      balanceDue: round2(Number(inv.balanceDue || 0) * signedFactor),
      paymentStatus: inv.paymentStatus || 'Unpaid',
      supplyCategory: inv.supplyCategory || 'taxable',
      itcEligibility: inv.itcEligibility || 'eligible',
      reverseCharge: Boolean(inv.isReverseCharge),
    };
  };

  switch (params.registerType) {
    case 'expenses':
      return activeExpenses.map((e) => {
        const cgst = round2(Number(e.cgst || 0));
        const sgst = round2(Number(e.sgst || 0));
        const utgst = round2(Number(e.utgst || 0));
        const igst = round2(Number(e.igst || 0));
        const cess = round2(Number(e.cess || 0));
        const explicitTax = round2(safeAdd(cgst, sgst, utgst, igst, cess));
        const gstTotal = explicitTax > 0 ? explicitTax : round2(Number(e.gstAmount || 0));
        const taxableAmount =
          typeof e.taxableAmount === 'number'
            ? round2(e.taxableAmount)
            : Math.max(0, round2(Number(e.amount || 0) - gstTotal));
        return {
          id: e.id,
          invoiceNumber: e.description || e.category,
          date: e.date,
          type: `Expense (${e.category})`,
          partyName: e.vendorName || 'Vendor',
          gstin: e.vendorGstin || '',
          taxableAmount,
          cgst,
          sgst,
          utgst,
          igst,
          cess,
          gstTotal,
          grandTotal: round2(Number(e.amount || 0)),
          balanceDue: 0,
          paymentStatus: e.paymentMode || 'Paid',
          itcEligibility: e.itcEligibility || 'eligible',
          reverseCharge: Boolean(e.reverseChargeApplicable),
        };
      });

    case 'sales':
    case 'output_gst':
      return postedInvoices
        .filter((inv) => {
          if (isPurchaseScopeDocumentType(inv.type)) return false;
          if (params.registerType === 'output_gst') {
            return (
              safeAdd(inv.cgst || 0, inv.sgst || 0, inv.utgst || 0, inv.igst || 0, inv.cess || 0) > 0 ||
              inv.supplyCategory === 'taxable'
            );
          }
          return true;
        })
        .map((inv) => mapInvoice(inv, inv.type === 'Credit Note' ? -1 : 1));

    case 'purchase': {
      return postedInvoices
        .filter((inv) => isPurchaseScopeDocumentType(inv.type))
        .map((inv) =>
          mapInvoice(
            inv,
            inv.type === 'Debit Note' || inv.type === 'Purchase Return' || inv.type === 'Purchase Credit Note' ? -1 : 1
          )
        );
    }

    case 'input_itc': {
      const purRows = postedInvoices
        .filter((inv) => isPurchaseScopeDocumentType(inv.type))
        .map((inv) =>
          mapInvoice(
            inv,
            inv.type === 'Debit Note' || inv.type === 'Purchase Return' || inv.type === 'Purchase Credit Note' ? -1 : 1
          )
        );
      const expRows = buildGstRegisterRows({ ...params, registerType: 'expenses' }).filter(
        (r) => r.gstTotal > 0
      );
      return [...purRows, ...expRows].sort((a, b) => b.date.localeCompare(a.date));
    }

    case 'credit_note':
      return postedInvoices
        .filter((inv) => inv.type === 'Credit Note' || inv.type === 'Purchase Credit Note')
        .map((inv) => mapInvoice(inv, 1));

    case 'debit_note':
      return postedInvoices
        .filter((inv) => inv.type === 'Debit Note' || inv.type === 'Sales Debit Note' || inv.type === 'Purchase Return')
        .map((inv) => mapInvoice(inv, 1));

    case 'rcm': {
      const rcmInv = postedInvoices
        .filter((inv) => Boolean(inv.isReverseCharge))
        .map((inv) => mapInvoice(inv, 1));
      const rcmExp = buildGstRegisterRows({ ...params, registerType: 'expenses' }).filter(
        (r) => Boolean(r.reverseCharge)
      );
      return [...rcmInv, ...rcmExp].sort((a, b) => b.date.localeCompare(a.date));
    }

    case 'hsn_summary': {
      const byHsn = new Map<string, GstRegisterRow>();
      for (const inv of postedInvoices) {
        if (isPurchaseScopeDocumentType(inv.type)) continue;
        const sign = inv.type === 'Credit Note' ? -1 : 1;
        for (const item of inv.items || []) {
          const code = String(item.sacCode || item.hsnCode || 'UNSPECIFIED').trim() || 'UNSPECIFIED';
          const cur = byHsn.get(code) || {
            id: `hsn_${code}`,
            invoiceNumber: code,
            date: params.dateTo || inv.date,
            type: item.itemType === 'service' ? 'SAC' : 'HSN',
            partyName: item.classificationDescription || item.name || code,
            gstin: `${item.gstRate}%`,
            hsnCode: code,
            qty: 0,
            taxableAmount: 0,
            cgst: 0,
            sgst: 0,
            utgst: 0,
            igst: 0,
            cess: 0,
            gstTotal: 0,
            grandTotal: 0,
            balanceDue: 0,
            paymentStatus: 'Active',
          };
          cur.qty = round2((cur.qty || 0) + Number(item.qty || 0) * sign);
          cur.taxableAmount = round2(cur.taxableAmount + Number(item.taxableValue || 0) * sign);
          cur.cgst = round2(cur.cgst + Number(item.cgst || 0) * sign);
          cur.sgst = round2(cur.sgst + Number(item.sgst || 0) * sign);
          cur.utgst = round2(cur.utgst + Number(item.utgst || 0) * sign);
          cur.igst = round2(cur.igst + Number(item.igst || 0) * sign);
          cur.cess = round2(cur.cess + Number(item.cessAmount || 0) * sign);
          cur.gstTotal = round2(safeAdd(cur.cgst, cur.sgst, cur.utgst, cur.igst, cur.cess));
          cur.grandTotal = round2(cur.grandTotal + Number(item.total || 0) * sign);
          byHsn.set(code, cur);
        }
      }
      return Array.from(byHsn.values()).sort((a, b) => (b.taxableAmount - a.taxableAmount));
    }

    case 'exempt_nil_nongst':
      return postedInvoices
        .filter((inv) => {
          const cat = inv.supplyCategory;
          return (
            cat === 'nil_rated' ||
            cat === 'exempt' ||
            cat === 'non_gst' ||
            inv.type === 'Bill of Supply' ||
            inv.type === 'Non-GST Invoice'
          );
        })
        .map((inv) => mapInvoice(inv, inv.type === 'Credit Note' ? -1 : 1));
  }
}
