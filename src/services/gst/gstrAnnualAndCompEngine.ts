import * as XLSX from 'xlsx';
import { BusinessProfile, Expense, Invoice, Party } from '../../types';
import type { Account, JournalEntry } from '../../types/accounting';
import { round2, safeAdd, safeSub } from '../../utils/decimal';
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
  isEligible: boolean;
  eligibilityWarnings: string[];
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
  disclaimer: string;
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
  disclaimer: string;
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
  const eligibilityWarnings: string[] = [];

  const isCompProfile =
    Boolean(params.profile.isComposition) || params.profile.registrationType === 'composition';
  if (!isCompProfile) {
    eligibilityWarnings.push(
      'Business GST profile is not registered under Composition Scheme; GSTR-4 is only applicable to Composition Taxpayers.'
    );
  }

  let hasInterstateOutward = false;
  for (const inv of params.invoices || []) {
    if (inv.deleted || inv.status === 'Draft' || inv.status === 'Cancelled' || !inRange(inv.date)) continue;
    if (
      inv.type === 'Tax Invoice' ||
      inv.type === 'Bill of Supply' ||
      inv.type === 'Non-GST Invoice' ||
      inv.type === 'Export Invoice' ||
      inv.type === 'SEZ Invoice' ||
      inv.type === 'Credit Note' ||
      inv.type === 'Sales Debit Note'
    ) {
      const sign = inv.type === 'Credit Note' ? -1 : 1;
      const val = round2(sign * Number(inv.taxableAmount || inv.grandTotal || 0));
      outwardTurnover = round2(outwardTurnover + val);
      if (Number(inv.igst || 0) > 0 || inv.type === 'Export Invoice' || inv.type === 'SEZ Invoice') {
        hasInterstateOutward = true;
      }
      if (
        inv.supplyCategory === 'exempt' ||
        inv.supplyCategory === 'nil_rated' ||
        inv.supplyCategory === 'non_gst' ||
        inv.type === 'Non-GST Invoice'
      ) {
        exemptTurnover = round2(exemptTurnover + val);
      }
    } else if (
      ((inv.type as string) === 'Purchase' ||
        inv.type === 'Purchase Invoice' ||
        inv.type === 'Debit Note' ||
        inv.type === 'Purchase Return' ||
        inv.type === 'Purchase Credit Note') &&
      (inv.isReverseCharge || inv.reverseChargeApplicable)
    ) {
      const sign =
        inv.type === 'Debit Note' || inv.type === 'Purchase Return' || inv.type === 'Purchase Credit Note'
          ? -1
          : 1;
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
  const maxTurnover = category === 'service_6pct' ? 5000000 : 15000000;
  if (outwardTurnover > maxTurnover) {
    eligibilityWarnings.push(
      `Outward turnover (₹${outwardTurnover.toLocaleString('en-IN')}) exceeds the Sec 10 threshold (₹${maxTurnover.toLocaleString('en-IN')}).`
    );
  }
  if (hasInterstateOutward) {
    eligibilityWarnings.push(
      'Interstate/Export/SEZ outward supplies are generally ineligible under the Composition Scheme (Sec 10).'
    );
  }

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
    isEligible: isCompProfile && outwardTurnover <= maxTurnover && !hasInterstateOutward,
    eligibilityWarnings,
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
    disclaimer:
      'Application-side GSTR-4 / CMP-08 summary preparation only. Does not submit or verify with GSTN portal.',
  };
}

export function buildGstr4WorkbookBuffer(report: Gstr4Report): Buffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      {
        GSTIN: report.gstin,
        BusinessName: report.businessName,
        FinancialYear: report.financialYear,
        Category: report.category,
        RatePercent: report.ratePercent,
        CompositionEligible: report.isEligible ? 'YES' : 'WARNING',
        OutwardTurnover: report.outwardTurnover,
        ExemptTurnover: report.exemptTurnover,
        TaxableTurnover: report.taxableTurnover,
        CompositionCGST: report.compositionTaxCgst,
        CompositionSGST: report.compositionTaxSgst,
        CompositionUTGST: report.compositionTaxUtgst,
        TotalCompositionTax: report.totalCompositionTax,
        InwardRcmTaxable: report.inwardRcmTaxable,
        InwardRcmTax: report.inwardRcmTax,
        TotalCashPayable: report.totalPayableInCash,
        PreparationOnly: true,
      },
    ]),
    'GSTR4_CMP08_Summary'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      report.eligibilityWarnings.length > 0
        ? report.eligibilityWarnings.map((w, idx) => ({ Item: idx + 1, Warning: w, Disclaimer: report.disclaimer }))
        : [{ Item: 1, Warning: 'No composition eligibility warnings detected.', Disclaimer: report.disclaimer }]
    ),
    'Eligibility_Notes'
  );
  const out = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  return Buffer.isBuffer(out) ? out : Buffer.from(out);
}

/**
 * Generates Annual Return GSTR-9 & GSTR-9C Books-vs-Returns Reconciliation summary.
 */
export function buildGstr9Report(params: {
  profile: Partial<BusinessProfile>;
  invoices: Invoice[];
  expenses: Expense[];
  parties: Party[];
  accounts?: Account[];
  journalEntries?: JournalEntry[];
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

  // Derive genuine Books figures from posted double-entry journals when provided,
  // or independently from active posted outward invoices when ledger journals are omitted.
  let booksTurnover = 0;
  let booksTotalTax = 0;
  if (params.journalEntries && params.journalEntries.length > 0) {
    const codeByAccId = new Map((params.accounts || []).map((a) => [a.id, a.code]));
    for (const je of params.journalEntries) {
      if (je.status !== 'posted' || je.date < dateFrom || je.date > dateTo) continue;
      for (const line of je.lines) {
        const code = line.accountCode || codeByAccId.get(line.accountId) || '';
        if (code === '4010' || code === '4030') {
          booksTurnover = round2(safeAdd(booksTurnover, safeSub(line.credit, line.debit)));
        } else if (code === '2210' || code === '2220' || code === '2225' || code === '2230' || code === '2240') {
          booksTotalTax = round2(safeAdd(booksTotalTax, safeSub(line.credit, line.debit)));
        }
      }
    }
  } else {
    for (const inv of params.invoices || []) {
      if (inv.deleted || inv.status === 'Draft' || inv.status === 'Cancelled') continue;
      if (inv.date < dateFrom || inv.date > dateTo) continue;
      if (
        inv.type === 'Tax Invoice' ||
        inv.type === 'Bill of Supply' ||
        inv.type === 'Non-GST Invoice' ||
        inv.type === 'Export Invoice' ||
        inv.type === 'SEZ Invoice' ||
        inv.type === 'Credit Note' ||
        inv.type === 'Sales Debit Note'
      ) {
        const sign = inv.type === 'Credit Note' ? -1 : 1;
        booksTurnover = round2(booksTurnover + sign * Number(inv.taxableAmount || 0));
        booksTotalTax = round2(
          booksTotalTax + sign * safeAdd(inv.igst || 0, inv.cgst || 0, inv.sgst || 0, inv.utgst || 0, inv.cess || 0)
        );
      }
    }
  }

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
      booksTurnover,
      gstr1Turnover: g1.totals.totalTaxableValue,
      gstr3bTurnover: g3Turnover,
      turnoverVariance: round2(booksTurnover - g3Turnover),
      booksTotalTax,
      gstr3bTotalTax: g3Tax,
      taxVariance: round2(booksTotalTax - g3Tax),
      reconciled:
        Math.abs(booksTurnover - g3Turnover) <= 1 &&
        Math.abs(booksTotalTax - g3Tax) <= 1,
    },
    preparationOnly: true,
    governmentVerified: false,
    disclaimer:
      'Application-side annual working paper and internal reconciliation only. This is NOT a government-certified Form GSTR-9C statutory audit.',
  };
}

export function buildGstr9cReport(params: Parameters<typeof buildGstr9Report>[0]) {
  const annual = buildGstr9Report(params);
  return {
    gstin: annual.gstin,
    businessName: annual.businessName,
    financialYear: annual.financialYear,
    dateFrom: annual.dateFrom,
    dateTo: annual.dateTo,
    reconciliation: annual.gstr9cBooksVsReturns,
    itcSummary: annual.table6And7ItcSummary,
    taxPayableVsBooks: annual.table9TaxPayableVsBooks,
    preparationOnly: true as const,
    governmentVerified: false as const,
    certifiedAudit: false as const,
    disclaimer: annual.disclaimer,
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
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      {
        PreparationOnly: report.preparationOnly,
        GovernmentVerified: report.governmentVerified,
        Disclaimer: report.disclaimer,
      },
    ]),
    'Disclaimer_Notes'
  );
  const out = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  return Buffer.isBuffer(out) ? out : Buffer.from(out);
}
