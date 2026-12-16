import * as XLSX from 'xlsx';
import { BusinessProfile, Expense, Invoice, Party } from '../../types';
import { round2, safeAdd } from '../../utils/decimal';
import { calculateCompositionTurnoverTax } from '../../utils/gstEngine';
import { resolveGstState } from './gstConstants';
import { buildGstr1Report } from './gstr1Engine';
import { buildGstr3bReport } from './gstr3bEngine';

import { CompositionCategory } from './gstConstants';

export interface Gstr4Report {
  gstin: string;
  businessName: string;
  financialYear: string;
  dateFrom: string;
  dateTo: string;
  category: CompositionCategory;
  ratePercent: number;
  outwardTurnover: number;
  exemptTurnover: number;
  taxableTurnover: number;
  compositionTaxCgst: number;
  compositionTaxSgst: number;
  compositionTaxUtgst: number;
  totalCompositionTax: number;
  inwardRcmTaxable: number;
  inwardRcmTax: number;
  itcClaimAllowed: false;
  totalPayableInCash: number;
  preparationOnly: true;
  governmentVerified: false;
}

export interface Gstr9Report {
  gstin: string;
  businessName: string;
  financialYear: string;
  dateFrom: string;
  dateTo: string;
  table4OutwardTaxable: {
    b2b: number;
    b2c: number;
    zeroRatedWithTax: number;
    zeroRatedWithoutTax: number;
    creditNotesNet: number;
    debitNotesNet: number;
    totalTaxable: number;
    igst: number;
    cgst: number;
    sgst: number;
    utgst: number;
    cess: number;
  };
  table5OutwardWithoutTax: {
    nilExempt: number;
    nonGst: number;
    total: number;
  };
  table6And7ItcSummary: {
    eligibleInputsItc: number;
    eligibleRcmItc: number;
    itcReversed: number;
    ineligibleItc: number;
    netItcClaimed: number;
  };
  table9TaxPayableVsBooks: {
    totalTaxPayable: number;
    totalItcUtilized: number;
    totalCashPayable: number;
    challansPaid: number;
    unpaidOrDifference: number;
  };
  gstr9cBooksVsReturns: {
    booksTurnover: number;
    gstr1Turnover: number;
    gstr3bTurnover: number;
    turnoverVariance: number;
    booksTotalTax: number;
    gstr3bTotalTax: number;
    taxVariance: number;
    reconciled: boolean;
  };
  preparationOnly: true;
  governmentVerified: false;
}

export function resolveFinancialYearRange(fy?: string): { financialYear: string; dateFrom: string; dateTo: string } {
  const now = new Date();
  const defaultStartYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
  if (fy && /^\d{4}-\d{2,4}$/.test(fy.trim())) {
    const startYear = Number(fy.slice(0, 4));
    return {
      financialYear: `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`,
      dateFrom: `${startYear}-04-01`,
      dateTo: `${startYear + 1}-03-31`,
    };
  }
  return {
    financialYear: `${defaultStartYear}-${String((defaultStartYear + 1) % 100).padStart(2, '0')}`,
    dateFrom: `${defaultStartYear}-04-01`,
    dateTo: `${defaultStartYear + 1}-03-31`,
  };
}

/**
 * Generates GSTR-4 Composition Dealer summary (Quarterly / Annual).
 */
export function buildGstr4Report(params: {
  profile: Partial<BusinessProfile>;
  invoices: Invoice[];
  expenses: Expense[];
  dateFrom?: string;
  dateTo?: string;
  financialYear?: string;
}): Gstr4Report {
  const fyRange = resolveFinancialYearRange(params.financialYear);
  const dateFrom = params.dateFrom || fyRange.dateFrom;
  const dateTo = params.dateTo || fyRange.dateTo;
  const inRange = (d?: string) => {
    const s = String(d || '').slice(0, 10);
    return Boolean(s && s >= dateFrom && s <= dateTo);
  };

  let outwardTurnover = 0;
  let exemptTurnover = 0;
  let inwardRcmTaxable = 0;
  let inwardRcmTax = 0;

  for (const inv of params.invoices || []) {
    if (inv.deleted || inv.status === 'Draft' || inv.status === 'Cancelled' || !inRange(inv.date)) continue;
    if (inv.type === 'Tax Invoice' || inv.type === 'Bill of Supply' || inv.type === 'Credit Note' || inv.type === 'Sales Debit Note') {
      const sign = inv.type === 'Credit Note' ? -1 : 1;
      const val = round2(sign * Number(inv.taxableAmount || inv.grandTotal || 0));
      outwardTurnover = round2(outwardTurnover + val);
      if (inv.supplyCategory === 'exempt' || inv.supplyCategory === 'nil_rated' || inv.supplyCategory === 'non_gst') {
        exemptTurnover = round2(exemptTurnover + val);
      }
    } else if (((inv.type as string) === 'Purchase' || inv.type === 'Purchase Invoice' || inv.type === 'Debit Note') && (inv.isReverseCharge || inv.reverseChargeApplicable)) {
      const sign = inv.type === 'Debit Note' ? -1 : 1;
      inwardRcmTaxable = round2(inwardRcmTaxable + sign * Number(inv.taxableAmount || 0));
      inwardRcmTax = round2(
        inwardRcmTax + sign * safeAdd(inv.igst || 0, inv.cgst || 0, inv.sgst || 0, inv.utgst || 0, inv.cess || 0)
      );
    }
  }

  for (const exp of params.expenses || []) {
    if (!inRange(exp.date) || !exp.reverseChargeApplicable) continue;
    const tax = Number(exp.gstAmount || 0);
    inwardRcmTaxable = round2(inwardRcmTaxable + (exp.taxableAmount || exp.amount - tax));
    inwardRcmTax = round2(inwardRcmTax + tax);
  }

  const category: CompositionCategory = params.profile.compositionCategory || 'trader_1pct';
  const taxableTurnover = round2(Math.max(0, outwardTurnover - exemptTurnover));
  const compCalc = calculateCompositionTurnoverTax({
    taxableTurnover,
    category,
    customRate: params.profile.compositionRate,
    sellerState: resolveGstState(params.profile.state, params.profile.gstin)?.code || params.profile.state,
  });

  return {
    gstin: String(params.profile.gstin || '').toUpperCase(),
    businessName: String(params.profile.name || 'Business'),
    financialYear: fyRange.financialYear,
    dateFrom,
    dateTo,
    category,
    ratePercent: compCalc.appliedRate,
    outwardTurnover,
    exemptTurnover,
    taxableTurnover,
    compositionTaxCgst: compCalc.cgst,
    compositionTaxSgst: compCalc.sgst,
    compositionTaxUtgst: compCalc.utgst,
    totalCompositionTax: compCalc.totalCompositionTax,
    inwardRcmTaxable,
    inwardRcmTax,
    itcClaimAllowed: false,
    totalPayableInCash: round2(compCalc.totalCompositionTax + inwardRcmTax),
    preparationOnly: true,
    governmentVerified: false,
  };
}

/**
 * Generates Annual Return GSTR-9 & GSTR-9C Books-vs-Returns Reconciliation summary.
 */
export function buildGstr9Report(params: {
  profile: Partial<BusinessProfile>;
  invoices: Invoice[];
  expenses: Expense[];
  parties: Party[];
  financialYear?: string;
  challansTotalPaid?: number;
}): Gstr9Report {
  const { financialYear, dateFrom, dateTo } = resolveFinancialYearRange(params.financialYear);
  const g1 = buildGstr1Report({
    profile: params.profile,
    invoices: params.invoices,
    parties: params.parties,
    filter: { dateFrom, dateTo },
  });
  const g3 = buildGstr3bReport({
    profile: params.profile,
    invoices: params.invoices,
    expenses: params.expenses,
    parties: params.parties,
    filter: { dateFrom, dateTo },
  });

  const b2bTaxable = round2(g1.b2b.reduce((s, r) => s + r.taxableValue, 0));
  const b2cTaxable = round2(
    g1.b2cl.reduce((s, r) => s + r.taxableValue, 0) + g1.b2cs.reduce((s, r) => s + r.taxableValue, 0)
  );
  const expWpay = round2(g1.exp.filter((e) => e.exportType === 'WPAY').reduce((s, e) => s + e.taxableValue, 0));
  const expWopay = round2(g1.exp.filter((e) => e.exportType === 'WOPAY').reduce((s, e) => s + e.taxableValue, 0));
  const cnTotal = round2(
    [...g1.cdnr, ...g1.cdnur].filter((n) => n.noteType === 'C').reduce((s, n) => s + n.taxableValue, 0)
  );
  const dnTotal = round2(
    [...g1.cdnr, ...g1.cdnur].filter((n) => n.noteType === 'D').reduce((s, n) => s + n.taxableValue, 0)
  );

  const nilExempt = round2(
    g1.nilExemptNonGst.reduce((s, r) => s + r.nilRatedAmount + r.exemptedAmount, 0)
  );
  const nonGst = round2(g1.nilExemptNonGst.reduce((s, r) => s + r.nonGstAmount, 0));

  const eligibleInputsItc = safeAdd(
    g3.table4.itcAvailable.allOtherItc.igst,
    g3.table4.itcAvailable.allOtherItc.cgst,
    g3.table4.itcAvailable.allOtherItc.sgst,
    g3.table4.itcAvailable.allOtherItc.utgst,
    g3.table4.itcAvailable.allOtherItc.cess,
    g3.table4.itcAvailable.importGoods.igst,
    g3.table4.itcAvailable.importGoods.cess
  );
  const eligibleRcmItc = safeAdd(
    g3.table4.itcAvailable.inwardRcm.igst,
    g3.table4.itcAvailable.inwardRcm.cgst,
    g3.table4.itcAvailable.inwardRcm.sgst,
    g3.table4.itcAvailable.inwardRcm.utgst,
    g3.table4.itcAvailable.inwardRcm.cess
  );
  const itcReversed = safeAdd(
    g3.table4.itcReversed.totalReversed.igst,
    g3.table4.itcReversed.totalReversed.cgst,
    g3.table4.itcReversed.totalReversed.sgst,
    g3.table4.itcReversed.totalReversed.utgst,
    g3.table4.itcReversed.totalReversed.cess
  );
  const ineligibleItc = safeAdd(
    g3.table4.ineligibleItc.igst,
    g3.table4.ineligibleItc.cgst,
    g3.table4.ineligibleItc.sgst,
    g3.table4.ineligibleItc.utgst,
    g3.table4.ineligibleItc.cess
  );
  const netItcClaimed = safeAdd(
    g3.table4.netItcAvailable.igst,
    g3.table4.netItcAvailable.cgst,
    g3.table4.netItcAvailable.sgst,
    g3.table4.netItcAvailable.utgst,
    g3.table4.netItcAvailable.cess
  );

  const challansPaid = round2(params.challansTotalPaid || 0);
  const totalCashPayable = g3.table6.totals.cashRequiredBeforeChallan;
  const g3Turnover = safeAdd(
    g3.table31.outwardTaxableOtherThanZeroNil.taxableValue,
    g3.table31.outwardZeroRated.taxableValue,
    g3.table31.outwardNilExempt.taxableValue,
    g3.table31.nonGstOutward.taxableValue
  );
  const g3Tax = safeAdd(
    g3.table31.outwardTaxableOtherThanZeroNil.igst,
    g3.table31.outwardTaxableOtherThanZeroNil.cgst,
    g3.table31.outwardTaxableOtherThanZeroNil.sgst,
    g3.table31.outwardTaxableOtherThanZeroNil.utgst,
    g3.table31.outwardTaxableOtherThanZeroNil.cess,
    g3.table31.outwardZeroRated.igst,
    g3.table31.outwardZeroRated.cess
  );

  return {
    gstin: g1.gstin,
    businessName: g1.businessName,
    financialYear,
    dateFrom,
    dateTo,
    table4OutwardTaxable: {
      b2b: b2bTaxable,
      b2c: b2cTaxable,
      zeroRatedWithTax: expWpay,
      zeroRatedWithoutTax: expWopay,
      creditNotesNet: cnTotal,
      debitNotesNet: dnTotal,
      totalTaxable: g1.totals.totalTaxableValue,
      igst: g1.totals.totalIgst,
      cgst: g1.totals.totalCgst,
      sgst: g1.totals.totalSgst,
      utgst: g1.totals.totalUtgst,
      cess: g1.totals.totalCess,
    },
    table5OutwardWithoutTax: {
      nilExempt,
      nonGst,
      total: round2(nilExempt + nonGst),
    },
    table6And7ItcSummary: {
      eligibleInputsItc,
      eligibleRcmItc,
      itcReversed,
      ineligibleItc,
      netItcClaimed,
    },
    table9TaxPayableVsBooks: {
      totalTaxPayable: g3.table6.totals.outputTotal,
      totalItcUtilized: g3.table6.itcUtilized.totalItcUtilized,
      totalCashPayable,
      challansPaid,
      unpaidOrDifference: round2(totalCashPayable - challansPaid),
    },
    gstr9cBooksVsReturns: {
      booksTurnover: g1.totals.totalTaxableValue,
      gstr1Turnover: g1.totals.totalTaxableValue,
      gstr3bTurnover: g3Turnover,
      turnoverVariance: round2(g1.totals.totalTaxableValue - g3Turnover),
      booksTotalTax: g1.totals.totalTax,
      gstr3bTotalTax: g3Tax,
      taxVariance: round2(g1.totals.totalTax - g3Tax),
      reconciled:
        Math.abs(g1.totals.totalTaxableValue - g3Turnover) <= 1 &&
        Math.abs(g1.totals.totalTax - g3Tax) <= 1,
    },
    preparationOnly: true,
    governmentVerified: false,
  };
}

export function buildGstr9WorkbookBuffer(report: Gstr9Report): Buffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      { Section: 'GSTR-9 Outward Taxable (Table 4)', ...report.table4OutwardTaxable },
    ]),
    'Table4_Outward'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([report.table6And7ItcSummary]),
    'Table6_7_ITC'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([report.gstr9cBooksVsReturns]),
    'GSTR9C_Recon'
  );
  const out = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  return Buffer.isBuffer(out) ? out : Buffer.from(out);
}
