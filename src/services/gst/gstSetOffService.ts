import type { Account, JournalEntry } from '../../types/accounting';
import { round2, safeAdd, safeSub } from '../../utils/decimal';

export interface TaxBucket {
  igst: number;
  cgst: number;
  sgst: number;
  utgst: number;
  cess: number;
}

export interface GstSetOffInput {
  openingLiability?: Partial<TaxBucket>;
  openingItcCredit?: Partial<TaxBucket>;
  currentOutputLiability: Partial<TaxBucket>;
  rcmOutputLiability?: Partial<TaxBucket>; // RCM liability must be paid in cash, cannot use ITC
  eligibleItcAvailable: Partial<TaxBucket>;
  challanCashPaid?: Partial<TaxBucket>;
  /**
   * Optional user preference between CGST-first vs SGST/UTGST-first when allocating
   * remaining IGST credit under Section 49A / Rule 88A. Defaults to 'cgst_then_sgst'.
   */
  igstCrossOrder?: 'cgst_then_sgst' | 'sgst_then_cgst' | 'proportional';
}

export interface GstSetOffResult {
  totalOutputLiability: TaxBucket;
  rcmCashOnlyLiability: TaxBucket;
  totalAvailableItc: TaxBucket;
  itcUtilized: {
    igstCreditOnIgst: number;
    igstCreditOnCgst: number;
    igstCreditOnSgst: number;
    igstCreditOnUtgst: number;
    cgstCreditOnCgst: number;
    cgstCreditOnIgst: number;
    sgstCreditOnSgst: number;
    sgstCreditOnIgst: number;
    utgstCreditOnUtgst: number;
    utgstCreditOnIgst: number;
    cessCreditOnCess: number;
    totalItcUtilized: number;
  };
  netTaxPayableBeforeCash: TaxBucket;
  cashPaidRecorded: TaxBucket;
  remainingCashPayable: TaxBucket;
  closingItcCarryForward: TaxBucket;
  totals: {
    outputTotal: number;
    rcmCashTotal: number;
    availableItcTotal: number;
    utilizedItcTotal: number;
    cashRequiredBeforeChallan: number;
    cashPaidTotal: number;
    remainingCashDue: number;
    carryForwardItcTotal: number;
  };
  disclaimer: string;
}

function normalizeBucket(b?: Partial<TaxBucket>): TaxBucket {
  return {
    igst: Math.max(0, round2(Number(b?.igst || 0))),
    cgst: Math.max(0, round2(Number(b?.cgst || 0))),
    sgst: Math.max(0, round2(Number(b?.sgst || 0))),
    utgst: Math.max(0, round2(Number(b?.utgst || 0))),
    cess: Math.max(0, round2(Number(b?.cess || 0))),
  };
}

function sumBucket(b: TaxBucket): number {
  return round2(safeAdd(b.igst, b.cgst, b.sgst, b.utgst, b.cess));
}

/**
 * Authoritative internal GST Liability & ITC Utilization Calculator
 * implementing Sec 49 / Sec 49A / Sec 49B & Rule 88A CGST Rules:
 *   1. IGST credit MUST be exhausted completely before utilizing CGST or SGST/UTGST credit.
 *   2. IGST credit pays IGST first, then CGST and/or SGST/UTGST in configurable order.
 *   3. CGST credit pays CGST first, then IGST (NEVER SGST/UTGST).
 *   4. SGST/UTGST credit pays SGST/UTGST first, then IGST (NEVER CGST).
 *   5. Cess credit pays Cess ONLY.
 *   6. RCM outward tax liability must be discharged strictly in cash (no ITC set-off).
 */
export function calculateGstSetOff(input: GstSetOffInput): GstSetOffResult {
  const openLiab = normalizeBucket(input.openingLiability);
  const currLiab = normalizeBucket(input.currentOutputLiability);
  const rcmLiab = normalizeBucket(input.rcmOutputLiability);
  const openItc = normalizeBucket(input.openingItcCredit);
  const currItc = normalizeBucket(input.eligibleItcAvailable);
  const cashPaid = normalizeBucket(input.challanCashPaid);

  const nonRcmLiab: TaxBucket = {
    igst: round2(safeAdd(openLiab.igst, currLiab.igst)),
    cgst: round2(safeAdd(openLiab.cgst, currLiab.cgst)),
    sgst: round2(safeAdd(openLiab.sgst, currLiab.sgst)),
    utgst: round2(safeAdd(openLiab.utgst, currLiab.utgst)),
    cess: round2(safeAdd(openLiab.cess, currLiab.cess)),
  };

  const totalItc: TaxBucket = {
    igst: round2(safeAdd(openItc.igst, currItc.igst)),
    cgst: round2(safeAdd(openItc.cgst, currItc.cgst)),
    sgst: round2(safeAdd(openItc.sgst, currItc.sgst)),
    utgst: round2(safeAdd(openItc.utgst, currItc.utgst)),
    cess: round2(safeAdd(openItc.cess, currItc.cess)),
  };

  // Working balances
  let remIgstLiab = nonRcmLiab.igst;
  let remCgstLiab = nonRcmLiab.cgst;
  let remSgstLiab = nonRcmLiab.sgst;
  let remUtgstLiab = nonRcmLiab.utgst;
  let remCessLiab = nonRcmLiab.cess;

  let remIgstItc = totalItc.igst;
  let remCgstItc = totalItc.cgst;
  let remSgstItc = totalItc.sgst;
  let remUtgstItc = totalItc.utgst;
  let remCessItc = totalItc.cess;

  // Step 1: Utilize IGST ITC on IGST
  const igstCreditOnIgst = round2(Math.min(remIgstItc, remIgstLiab));
  remIgstItc = safeSub(remIgstItc, igstCreditOnIgst);
  remIgstLiab = safeSub(remIgstLiab, igstCreditOnIgst);

  // Step 1b: Exhaust remaining IGST ITC on CGST & SGST/UTGST (Rule 88A)
  let igstCreditOnCgst = 0;
  let igstCreditOnSgst = 0;
  let igstCreditOnUtgst = 0;

  if (remIgstItc > 0) {
    const order = input.igstCrossOrder || 'cgst_then_sgst';
    if (order === 'sgst_then_cgst') {
      igstCreditOnSgst = round2(Math.min(remIgstItc, remSgstLiab));
      remIgstItc = safeSub(remIgstItc, igstCreditOnSgst);
      remSgstLiab = safeSub(remSgstLiab, igstCreditOnSgst);

      igstCreditOnUtgst = round2(Math.min(remIgstItc, remUtgstLiab));
      remIgstItc = safeSub(remIgstItc, igstCreditOnUtgst);
      remUtgstLiab = safeSub(remUtgstLiab, igstCreditOnUtgst);

      igstCreditOnCgst = round2(Math.min(remIgstItc, remCgstLiab));
      remIgstItc = safeSub(remIgstItc, igstCreditOnCgst);
      remCgstLiab = safeSub(remCgstLiab, igstCreditOnCgst);
    } else {
      igstCreditOnCgst = round2(Math.min(remIgstItc, remCgstLiab));
      remIgstItc = safeSub(remIgstItc, igstCreditOnCgst);
      remCgstLiab = safeSub(remCgstLiab, igstCreditOnCgst);

      igstCreditOnSgst = round2(Math.min(remIgstItc, remSgstLiab));
      remIgstItc = safeSub(remIgstItc, igstCreditOnSgst);
      remSgstLiab = safeSub(remSgstLiab, igstCreditOnSgst);

      igstCreditOnUtgst = round2(Math.min(remIgstItc, remUtgstLiab));
      remIgstItc = safeSub(remIgstItc, igstCreditOnUtgst);
      remUtgstLiab = safeSub(remUtgstLiab, igstCreditOnUtgst);
    }
  }

  // Step 2: Utilize CGST ITC -> CGST first, then remaining IGST (only if IGST ITC was 0)
  const cgstCreditOnCgst = round2(Math.min(remCgstItc, remCgstLiab));
  remCgstItc = safeSub(remCgstItc, cgstCreditOnCgst);
  remCgstLiab = safeSub(remCgstLiab, cgstCreditOnCgst);

  let cgstCreditOnIgst = 0;
  if (remIgstItc <= 0 && remCgstItc > 0 && remIgstLiab > 0) {
    cgstCreditOnIgst = round2(Math.min(remCgstItc, remIgstLiab));
    remCgstItc = safeSub(remCgstItc, cgstCreditOnIgst);
    remIgstLiab = safeSub(remIgstLiab, cgstCreditOnIgst);
  }

  // Step 3: Utilize SGST & UTGST ITC -> own head first, then IGST (only if IGST ITC was 0)
  const sgstCreditOnSgst = round2(Math.min(remSgstItc, remSgstLiab));
  remSgstItc = safeSub(remSgstItc, sgstCreditOnSgst);
  remSgstLiab = safeSub(remSgstLiab, sgstCreditOnSgst);

  let sgstCreditOnIgst = 0;
  if (remIgstItc <= 0 && remSgstItc > 0 && remIgstLiab > 0) {
    sgstCreditOnIgst = round2(Math.min(remSgstItc, remIgstLiab));
    remSgstItc = safeSub(remSgstItc, sgstCreditOnIgst);
    remIgstLiab = safeSub(remIgstLiab, sgstCreditOnIgst);
  }

  const utgstCreditOnUtgst = round2(Math.min(remUtgstItc, remUtgstLiab));
  remUtgstItc = safeSub(remUtgstItc, utgstCreditOnUtgst);
  remUtgstLiab = safeSub(remUtgstLiab, utgstCreditOnUtgst);

  let utgstCreditOnIgst = 0;
  if (remIgstItc <= 0 && remUtgstItc > 0 && remIgstLiab > 0) {
    utgstCreditOnIgst = round2(Math.min(remUtgstItc, remIgstLiab));
    remUtgstItc = safeSub(remUtgstItc, utgstCreditOnIgst);
    remIgstLiab = safeSub(remIgstLiab, utgstCreditOnIgst);
  }

  // Step 4: Utilize Cess ITC -> Cess ONLY
  const cessCreditOnCess = round2(Math.min(remCessItc, remCessLiab));
  remCessItc = safeSub(remCessItc, cessCreditOnCess);
  remCessLiab = safeSub(remCessLiab, cessCreditOnCess);

  const totalItcUtilized = round2(
    safeAdd(
      igstCreditOnIgst,
      igstCreditOnCgst,
      igstCreditOnSgst,
      igstCreditOnUtgst,
      cgstCreditOnCgst,
      cgstCreditOnIgst,
      sgstCreditOnSgst,
      sgstCreditOnIgst,
      utgstCreditOnUtgst,
      utgstCreditOnIgst,
      cessCreditOnCess
    )
  );

  // Add mandatory Cash-only RCM liabilities
  const netTaxPayableBeforeCash: TaxBucket = {
    igst: round2(safeAdd(remIgstLiab, rcmLiab.igst)),
    cgst: round2(safeAdd(remCgstLiab, rcmLiab.cgst)),
    sgst: round2(safeAdd(remSgstLiab, rcmLiab.sgst)),
    utgst: round2(safeAdd(remUtgstLiab, rcmLiab.utgst)),
    cess: round2(safeAdd(remCessLiab, rcmLiab.cess)),
  };

  const remainingCashPayable: TaxBucket = {
    igst: Math.max(0, round2(safeSub(netTaxPayableBeforeCash.igst, cashPaid.igst))),
    cgst: Math.max(0, round2(safeSub(netTaxPayableBeforeCash.cgst, cashPaid.cgst))),
    sgst: Math.max(0, round2(safeSub(netTaxPayableBeforeCash.sgst, cashPaid.sgst))),
    utgst: Math.max(0, round2(safeSub(netTaxPayableBeforeCash.utgst, cashPaid.utgst))),
    cess: Math.max(0, round2(safeSub(netTaxPayableBeforeCash.cess, cashPaid.cess))),
  };

  const totalOutputLiability: TaxBucket = {
    igst: round2(safeAdd(nonRcmLiab.igst, rcmLiab.igst)),
    cgst: round2(safeAdd(nonRcmLiab.cgst, rcmLiab.cgst)),
    sgst: round2(safeAdd(nonRcmLiab.sgst, rcmLiab.sgst)),
    utgst: round2(safeAdd(nonRcmLiab.utgst, rcmLiab.utgst)),
    cess: round2(safeAdd(nonRcmLiab.cess, rcmLiab.cess)),
  };

  const closingItcCarryForward: TaxBucket = {
    igst: round2(remIgstItc),
    cgst: round2(remCgstItc),
    sgst: round2(remSgstItc),
    utgst: round2(remUtgstItc),
    cess: round2(remCessItc),
  };

  return {
    totalOutputLiability,
    rcmCashOnlyLiability: rcmLiab,
    totalAvailableItc: totalItc,
    itcUtilized: {
      igstCreditOnIgst,
      igstCreditOnCgst,
      igstCreditOnSgst,
      igstCreditOnUtgst,
      cgstCreditOnCgst,
      cgstCreditOnIgst,
      sgstCreditOnSgst,
      sgstCreditOnIgst,
      utgstCreditOnUtgst,
      utgstCreditOnIgst,
      cessCreditOnCess,
      totalItcUtilized,
    },
    netTaxPayableBeforeCash,
    cashPaidRecorded: cashPaid,
    remainingCashPayable,
    closingItcCarryForward,
    totals: {
      outputTotal: sumBucket(totalOutputLiability),
      rcmCashTotal: sumBucket(rcmLiab),
      availableItcTotal: sumBucket(totalItc),
      utilizedItcTotal: totalItcUtilized,
      cashRequiredBeforeChallan: sumBucket(netTaxPayableBeforeCash),
      cashPaidTotal: sumBucket(cashPaid),
      remainingCashDue: sumBucket(remainingCashPayable),
      carryForwardItcTotal: sumBucket(closingItcCarryForward),
    },
    disclaimer:
      'Internal application bookkeeping calculation per CGST Sec 49/Rule 88A. Not fetched from or synced with government GSTN Electronic Credit/Cash Ledgers.',
  };
}

export interface GstLedgerReconciliationResult {
  outputTaxPerSummary: TaxBucket;
  outputTaxPerJournals: TaxBucket & { rcmLiability: number; total: number };
  inputItcPerSummary: TaxBucket;
  inputItcPerJournals: TaxBucket & { rcmItc: number; total: number };
  outputVariance: number;
  inputVariance: number;
  isReconciled: boolean;
}

/**
 * Reconciles GST return summary tax buckets against posted double-entry GST ledger accounts
 * (Output: 2210 CGST, 2220 SGST, 2225 UTGST, 2230 IGST, 2240 Cess, 2250 RCM;
 *  Input: 1510 CGST, 1520 SGST, 1525 UTGST, 1530 IGST, 1540 Cess, 1550 RCM ITC).
 */
export function reconcileGstLedgersWithJournals(params: {
  accounts: Account[];
  journalEntries: JournalEntry[];
  outputSummary: Partial<TaxBucket>;
  inputSummary: Partial<TaxBucket>;
  dateFrom?: string;
  dateTo?: string;
}): GstLedgerReconciliationResult {
  const outputSum = normalizeBucket(params.outputSummary);
  const inputSum = normalizeBucket(params.inputSummary);

  const codeByAccountId = new Map<string, string>();
  for (const acc of params.accounts) {
    codeByAccountId.set(acc.id, acc.code);
  }

  const netCr = new Map<string, number>(); // credit - debit for 22xx liabilities
  const netDr = new Map<string, number>(); // debit - credit for 15xx ITC assets

  for (const entry of params.journalEntries) {
    if (entry.status !== 'posted') continue;
    if (params.dateFrom && entry.date < params.dateFrom) continue;
    if (params.dateTo && entry.date > params.dateTo) continue;
    for (const line of entry.lines) {
      const code = line.accountCode || codeByAccountId.get(line.accountId) || '';
      if (code.startsWith('22')) {
        netCr.set(code, round2(safeAdd(netCr.get(code) || 0, safeSub(line.credit, line.debit))));
      } else if (code.startsWith('15')) {
        netDr.set(code, round2(safeAdd(netDr.get(code) || 0, safeSub(line.debit, line.credit))));
      }
    }
  }

  const outputJournals = {
    cgst: round2(netCr.get('2210') || 0),
    sgst: round2(netCr.get('2220') || 0),
    utgst: round2(netCr.get('2225') || 0),
    igst: round2(netCr.get('2230') || 0),
    cess: round2(netCr.get('2240') || 0),
    rcmLiability: round2(netCr.get('2250') || 0),
    total: 0,
  };
  outputJournals.total = round2(
    safeAdd(
      outputJournals.cgst,
      outputJournals.sgst,
      outputJournals.utgst,
      outputJournals.igst,
      outputJournals.cess,
      outputJournals.rcmLiability
    )
  );

  const inputJournals = {
    cgst: round2(netDr.get('1510') || 0),
    sgst: round2(netDr.get('1520') || 0),
    utgst: round2(netDr.get('1525') || 0),
    igst: round2(netDr.get('1530') || 0),
    cess: round2(netDr.get('1540') || 0),
    rcmItc: round2(netDr.get('1550') || 0),
    total: 0,
  };
  inputJournals.total = round2(
    safeAdd(
      inputJournals.cgst,
      inputJournals.sgst,
      inputJournals.utgst,
      inputJournals.igst,
      inputJournals.cess,
      inputJournals.rcmItc
    )
  );

  const outputVariance = round2(Math.abs(safeSub(sumBucket(outputSum), outputJournals.total)));
  const inputVariance = round2(Math.abs(safeSub(sumBucket(inputSum), inputJournals.total)));

  return {
    outputTaxPerSummary: outputSum,
    outputTaxPerJournals: outputJournals,
    inputItcPerSummary: inputSum,
    inputItcPerJournals: inputJournals,
    outputVariance,
    inputVariance,
    isReconciled: outputVariance <= 0.1 && inputVariance <= 0.1,
  };
}
