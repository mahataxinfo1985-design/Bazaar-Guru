import * as XLSX from 'xlsx';
import { BusinessProfile, Expense, Invoice, Party } from '../../types';
import { round2, safeAdd } from '../../utils/decimal';
import { resolveGstState } from './gstConstants';
import { calculateGstSetOff, GstSetOffResult, TaxBucket } from './gstSetOffService';
import { buildGstr1Report, Gstr1PeriodFilter, resolvePeriodDateRange } from './gstr1Engine';

export type GstTaxHeadAmounts = TaxBucket;

export interface Gstr3bChallanPaidInput {
  igst?: number;
  cgst?: number;
  sgst?: number;
  utgst?: number;
  cess?: number;
}

export interface Gstr3bReport {
  gstin: string;
  businessName: string;
  financialPeriod: string;
  dateFrom: string;
  dateTo: string;
  generatedAt: string;
  preparationOnly: true;
  governmentVerified: false;
  table31: {
    outwardTaxableOtherThanZeroNil: GstTaxHeadAmounts & { taxableValue: number }; // 3.1(a)
    outwardZeroRated: { taxableValue: number; igst: number; cess: number }; // 3.1(b)
    outwardNilExempt: { taxableValue: number }; // 3.1(c)
    inwardReverseCharge: GstTaxHeadAmounts & { taxableValue: number }; // 3.1(d)
    nonGstOutward: { taxableValue: number }; // 3.1(e)
  };
  table32: Array<{
    posCode: string;
    posName: string;
    supplyToUnregisteredTaxable: number;
    supplyToUnregisteredIgst: number;
  }>;
  table4: {
    itcAvailable: {
      importGoods: GstTaxHeadAmounts;
      importServices: GstTaxHeadAmounts;
      inwardRcm: GstTaxHeadAmounts;
      allOtherItc: GstTaxHeadAmounts;
      totalAvailable: GstTaxHeadAmounts;
    };
    itcReversed: {
      purchaseReturnsAndReversals: GstTaxHeadAmounts;
      totalReversed: GstTaxHeadAmounts;
    };
    netItcAvailable: GstTaxHeadAmounts;
    ineligibleItc: GstTaxHeadAmounts; // Section 17(5) / ineligible purchases & expenses
  };
  table5: {
    interStateExemptNilNonGst: number;
    intraStateExemptNilNonGst: number;
  };
  table6: GstSetOffResult & {
    challansRecorded: GstTaxHeadAmounts & { total: number };
    balanceCashPayableAfterChallans: GstTaxHeadAmounts & { total: number };
  };
  crossCheckWithGstr1: {
    gstr1TotalTaxable: number;
    gstr3bOutwardTaxable: number;
    taxableDifference: number;
    gstr1TotalTax: number;
    gstr3bOutwardTax: number;
    taxDifference: number;
    aligned: boolean;
  };
}

function emptyHeads(): GstTaxHeadAmounts {
  return { igst: 0, cgst: 0, sgst: 0, utgst: 0, cess: 0 };
}

function addHeads(a: GstTaxHeadAmounts, b: Partial<GstTaxHeadAmounts>, sign = 1): GstTaxHeadAmounts {
  return {
    igst: round2((a.igst || 0) + sign * Number(b.igst || 0)),
    cgst: round2((a.cgst || 0) + sign * Number(b.cgst || 0)),
    sgst: round2((a.sgst || 0) + sign * Number(b.sgst || 0)),
    utgst: round2((a.utgst || 0) + sign * Number(b.utgst || 0)),
    cess: round2((a.cess || 0) + sign * Number(b.cess || 0)),
  };
}

function resolveDocUtgstSplit(
  inv: Invoice,
  sellerStateCode?: string,
  partyState?: string,
  partyGstin?: string
): GstTaxHeadAmounts {
  const pos = resolveGstState(inv.placeOfSupplyCode || inv.placeOfSupply || partyState, partyGstin);
  const isInter = Number(inv.igst || 0) > 0 || inv.supplyType === 'INTER' || Boolean(sellerStateCode && pos && sellerStateCode !== pos.code);
  const isUt = !isInter && Boolean(pos?.isUtgstTerritory);
  const sgstVal = isInter || isUt ? 0 : Number(inv.sgst || 0);
  const utgstVal = isInter ? 0 : Number(inv.utgst ?? (isUt ? inv.sgst || 0 : 0));
  return {
    igst: round2(inv.igst || 0),
    cgst: round2(inv.cgst || 0),
    sgst: round2(sgstVal),
    utgst: round2(utgstVal),
    cess: round2(inv.cess || 0),
  };
}

/**
 * Generates offline GSTR-3B summary & Rule 88A tax set-off schedule.
 */
export function buildGstr3bReport(params: {
  profile: Partial<BusinessProfile>;
  invoices: Invoice[];
  expenses: Expense[];
  parties: Party[];
  filter?: Gstr1PeriodFilter;
  openingCreditLedger?: Partial<GstTaxHeadAmounts>;
  challansPaid?: Gstr3bChallanPaidInput;
}): Gstr3bReport {
  const { dateFrom, dateTo, financialPeriod } = resolvePeriodDateRange(params.filter || {});
  const sellerState = resolveGstState(params.profile.state, params.profile.gstin);
  const partyById = new Map((params.parties || []).map((p) => [p.id, p]));

  const inRange = (d?: string) => {
    const s = String(d || '').slice(0, 10);
    return Boolean(s && s >= dateFrom && s <= dateTo);
  };

  const activeDocs = (params.invoices || []).filter(
    (inv) => !inv.deleted && inv.status !== 'Draft' && inv.status !== 'Cancelled' && inRange(inv.date)
  );

  let out31a = { taxableValue: 0, ...emptyHeads() };
  let out31b = { taxableValue: 0, igst: 0, cess: 0 };
  let out31c = { taxableValue: 0 };
  let out31d = { taxableValue: 0, ...emptyHeads() };
  let out31e = { taxableValue: 0 };

  const table32Map = new Map<string, { posCode: string; posName: string; supplyToUnregisteredTaxable: number; supplyToUnregisteredIgst: number }>();

  let importGoodsItc = emptyHeads();
  let importServicesItc = emptyHeads();
  let inwardRcmItc = emptyHeads();
  let allOtherItc = emptyHeads();
  let reversedItc = emptyHeads();
  let ineligibleItc = emptyHeads();

  let interStateExemptInward = 0;
  let intraStateExemptInward = 0;

  for (const inv of activeDocs) {
    const party = partyById.get(inv.partyId);
    const partyGstin = inv.buyerSnapshot?.gstin || party?.gstin;
    const heads = resolveDocUtgstSplit(inv, sellerState?.code, party?.state, partyGstin);
    const taxable = round2(inv.taxableAmount || 0);

    // Outward supplies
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
      const cat = inv.supplyCategory || (inv.type === 'Bill of Supply' ? 'exempt' : inv.type === 'Non-GST Invoice' ? 'non_gst' : 'taxable');

      if (inv.type === 'Export Invoice' || inv.type === 'SEZ Invoice' || cat === 'zero_rated_export' || cat === 'sez_supply') {
        out31b.taxableValue = round2(out31b.taxableValue + sign * taxable);
        out31b.igst = round2(out31b.igst + sign * heads.igst);
        out31b.cess = round2(out31b.cess + sign * heads.cess);
      } else if (inv.type === 'Non-GST Invoice' || cat === 'non_gst') {
        out31e.taxableValue = round2(out31e.taxableValue + sign * taxable);
      } else if (inv.type === 'Bill of Supply' || cat === 'nil_rated' || cat === 'exempt') {
        out31c.taxableValue = round2(out31c.taxableValue + sign * taxable);
      } else {
        out31a.taxableValue = round2(out31a.taxableValue + sign * taxable);
        const isRcmOutward = Boolean(inv.isReverseCharge || inv.reverseChargeApplicable);
        // Under RCM on outward supplies, supplier does not pay tax (recipient pays), unless reported net
        if (!isRcmOutward) {
          out31a = { taxableValue: out31a.taxableValue, ...addHeads(out31a, heads, sign) };
        }
        // Table 3.2: Inter-state outward supplies to unregistered buyers
        if (!partyGstin && heads.igst > 0) {
          const pos = resolveGstState(inv.placeOfSupplyCode || inv.placeOfSupply || party?.state) || sellerState;
          const posCode = pos?.code || '97';
          const row32 = table32Map.get(posCode) || {
            posCode,
            posName: pos?.name || 'Other Territory',
            supplyToUnregisteredTaxable: 0,
            supplyToUnregisteredIgst: 0,
          };
          row32.supplyToUnregisteredTaxable = round2(row32.supplyToUnregisteredTaxable + sign * taxable);
          row32.supplyToUnregisteredIgst = round2(row32.supplyToUnregisteredIgst + sign * heads.igst);
          table32Map.set(posCode, row32);
        }
      }
      continue;
    }

    // Inward supplies (Purchases & Purchase Returns)
    const invTypeStr = inv.type as string;
    if (invTypeStr === 'Purchase' || invTypeStr === 'Purchase Invoice' || invTypeStr === 'Debit Note' || invTypeStr === 'Purchase Credit Note' || invTypeStr === 'Purchase Return') {
      const cat = inv.supplyCategory || 'taxable';
      const isInter = heads.igst > 0 || inv.supplyType === 'INTER';
      if (invTypeStr === 'Debit Note' || invTypeStr === 'Purchase Credit Note' || invTypeStr === 'Purchase Return') {
        // Purchase Return reduces ITC (Table 4(B))
        reversedItc = addHeads(reversedItc, heads, 1);
        continue;
      }

      if (cat === 'exempt' || cat === 'nil_rated' || cat === 'non_gst') {
        if (isInter) interStateExemptInward = round2(interStateExemptInward + taxable);
        else intraStateExemptInward = round2(intraStateExemptInward + taxable);
        continue;
      }

      const isRcm = Boolean(inv.isReverseCharge || inv.reverseChargeApplicable);
      if (isRcm) {
        out31d.taxableValue = round2(out31d.taxableValue + taxable);
        out31d = { taxableValue: out31d.taxableValue, ...addHeads(out31d, heads, 1) };
      }

      if (inv.itcEligibility === 'ineligible') {
        ineligibleItc = addHeads(ineligibleItc, heads, 1);
      } else if (isRcm) {
        inwardRcmItc = addHeads(inwardRcmItc, heads, 1);
      } else if (inv.billOfEntryNumber) {
        importGoodsItc = addHeads(importGoodsItc, heads, 1);
      } else {
        allOtherItc = addHeads(allOtherItc, heads, 1);
      }
    }
  }

  // Inward GST Expenses
  for (const exp of params.expenses || []) {
    if (!inRange(exp.date)) continue;
    const gstAmt = Number(exp.gstAmount || 0);
    const hasSplit =
      Number(exp.igst || 0) > 0 ||
      Number(exp.cgst || 0) > 0 ||
      Number(exp.sgst || 0) > 0 ||
      Number(exp.utgst || 0) > 0;
    if (gstAmt <= 0 && !hasSplit) continue;

    let expHeads: GstTaxHeadAmounts;
    if (hasSplit) {
      expHeads = {
        igst: round2(exp.igst || 0),
        cgst: round2(exp.cgst || 0),
        sgst: round2(exp.sgst || 0),
        utgst: round2(exp.utgst || 0),
        cess: round2(exp.cess || 0),
      };
    } else {
      const vState = resolveGstState(exp.vendorState, exp.vendorGstin);
      const isInter = Boolean(sellerState && vState && sellerState.code !== vState.code);
      const isUt = !isInter && Boolean(sellerState?.isUtgstTerritory);
      if (isInter) {
        expHeads = { igst: round2(gstAmt), cgst: 0, sgst: 0, utgst: 0, cess: 0 };
      } else {
        const half = round2(gstAmt / 2);
        const rem = round2(gstAmt - half);
        expHeads = { igst: 0, cgst: half, sgst: isUt ? 0 : rem, utgst: isUt ? rem : 0, cess: 0 };
      }
    }

    if (exp.reverseChargeApplicable) {
      const taxable = round2(exp.taxableAmount || (exp.amount - gstAmt));
      out31d.taxableValue = round2(out31d.taxableValue + taxable);
      out31d = { taxableValue: out31d.taxableValue, ...addHeads(out31d, expHeads, 1) };
      if (exp.itcEligibility === 'ineligible') {
        ineligibleItc = addHeads(ineligibleItc, expHeads, 1);
      } else {
        inwardRcmItc = addHeads(inwardRcmItc, expHeads, 1);
      }
    } else if (exp.itcEligibility === 'ineligible') {
      ineligibleItc = addHeads(ineligibleItc, expHeads, 1);
    } else {
      allOtherItc = addHeads(allOtherItc, expHeads, 1);
    }
  }

  const totalAvailable = addHeads(
    addHeads(addHeads(importGoodsItc, importServicesItc), inwardRcmItc),
    allOtherItc
  );
  const netItcAvailable: GstTaxHeadAmounts = {
    igst: Math.max(0, round2(totalAvailable.igst - reversedItc.igst)),
    cgst: Math.max(0, round2(totalAvailable.cgst - reversedItc.cgst)),
    sgst: Math.max(0, round2(totalAvailable.sgst - reversedItc.sgst)),
    utgst: Math.max(0, round2(totalAvailable.utgst - reversedItc.utgst)),
    cess: Math.max(0, round2(totalAvailable.cess - reversedItc.cess)),
  };

  const forwardLiability: GstTaxHeadAmounts = {
    igst: round2(Math.max(0, out31a.igst + out31b.igst)),
    cgst: round2(Math.max(0, out31a.cgst)),
    sgst: round2(Math.max(0, out31a.sgst)),
    utgst: round2(Math.max(0, out31a.utgst)),
    cess: round2(Math.max(0, out31a.cess + out31b.cess)),
  };

  const challans: GstTaxHeadAmounts = {
    igst: round2(params.challansPaid?.igst || 0),
    cgst: round2(params.challansPaid?.cgst || 0),
    sgst: round2(params.challansPaid?.sgst || 0),
    utgst: round2(params.challansPaid?.utgst || 0),
    cess: round2(params.challansPaid?.cess || 0),
  };
  const setOff = calculateGstSetOff({
    currentOutputLiability: forwardLiability,
    rcmOutputLiability: {
      igst: out31d.igst,
      cgst: out31d.cgst,
      sgst: out31d.sgst,
      utgst: out31d.utgst,
      cess: out31d.cess,
    },
    eligibleItcAvailable: netItcAvailable,
    openingItcCredit: params.openingCreditLedger,
    challanCashPaid: challans,
  });

  const challanTotal = safeAdd(challans.igst, challans.cgst, challans.sgst, challans.utgst, challans.cess);
  const balanceCash = setOff.remainingCashPayable;

  const gstr1 = buildGstr1Report({
    profile: params.profile,
    invoices: params.invoices,
    parties: params.parties,
    filter: params.filter,
  });
  const gstr3bOutwardTaxable = safeAdd(out31a.taxableValue, out31b.taxableValue, out31c.taxableValue, out31e.taxableValue);
  const gstr3bOutwardTax = safeAdd(
    out31a.igst,
    out31a.cgst,
    out31a.sgst,
    out31a.utgst,
    out31a.cess,
    out31b.igst,
    out31b.cess
  );
  const taxableDiff = round2(gstr1.totals.totalTaxableValue - gstr3bOutwardTaxable);
  const taxDiff = round2(gstr1.totals.totalTax - gstr3bOutwardTax);

  return {
    gstin: String(params.profile.gstin || '').toUpperCase(),
    businessName: String(params.profile.name || 'Business'),
    financialPeriod,
    dateFrom,
    dateTo,
    generatedAt: new Date().toISOString(),
    preparationOnly: true,
    governmentVerified: false,
    table31: {
      outwardTaxableOtherThanZeroNil: out31a,
      outwardZeroRated: out31b,
      outwardNilExempt: out31c,
      inwardReverseCharge: out31d,
      nonGstOutward: out31e,
    },
    table32: Array.from(table32Map.values()),
    table4: {
      itcAvailable: {
        importGoods: importGoodsItc,
        importServices: importServicesItc,
        inwardRcm: inwardRcmItc,
        allOtherItc,
        totalAvailable,
      },
      itcReversed: {
        purchaseReturnsAndReversals: reversedItc,
        totalReversed: reversedItc,
      },
      netItcAvailable,
      ineligibleItc,
    },
    table5: {
      interStateExemptNilNonGst: interStateExemptInward,
      intraStateExemptNilNonGst: intraStateExemptInward,
    },
    table6: {
      ...setOff,
      challansRecorded: { ...challans, total: challanTotal },
      balanceCashPayableAfterChallans: {
        ...balanceCash,
        total: safeAdd(balanceCash.igst, balanceCash.cgst, balanceCash.sgst, balanceCash.utgst, balanceCash.cess),
      },
    },
    crossCheckWithGstr1: {
      gstr1TotalTaxable: gstr1.totals.totalTaxableValue,
      gstr3bOutwardTaxable,
      taxableDifference: taxableDiff,
      gstr1TotalTax: gstr1.totals.totalTax,
      gstr3bOutwardTax,
      taxDifference: taxDiff,
      aligned: Math.abs(taxableDiff) <= 1 && Math.abs(taxDiff) <= 1,
    },
  };
}

export function buildGstr3bOfflineJson(report: Gstr3bReport) {
  return {
    schemaVersion: 'GSTR3B_OFFLINE_PREPARATION_V1',
    preparationOnly: true,
    governmentVerified: false,
    filingStatus: 'PREPARED_OFFLINE_NOT_FILED',
    gstin: report.gstin,
    ret_period: report.financialPeriod,
    sup_details: {
      osup_det: {
        txval: report.table31.outwardTaxableOtherThanZeroNil.taxableValue,
        iamt: report.table31.outwardTaxableOtherThanZeroNil.igst,
        camt: report.table31.outwardTaxableOtherThanZeroNil.cgst,
        samt: round2(report.table31.outwardTaxableOtherThanZeroNil.sgst + report.table31.outwardTaxableOtherThanZeroNil.utgst),
        csamt: report.table31.outwardTaxableOtherThanZeroNil.cess,
      },
      osup_zero: {
        txval: report.table31.outwardZeroRated.taxableValue,
        iamt: report.table31.outwardZeroRated.igst,
        csamt: report.table31.outwardZeroRated.cess,
      },
      osup_nil_exmp: { txval: report.table31.outwardNilExempt.taxableValue },
      isup_rev: {
        txval: report.table31.inwardReverseCharge.taxableValue,
        iamt: report.table31.inwardReverseCharge.igst,
        camt: report.table31.inwardReverseCharge.cgst,
        samt: round2(report.table31.inwardReverseCharge.sgst + report.table31.inwardReverseCharge.utgst),
        csamt: report.table31.inwardReverseCharge.cess,
      },
      osup_nongst: { txval: report.table31.nonGstOutward.taxableValue },
    },
    inter_sup: {
      unreg_details: report.table32.map((r) => ({
        pos: r.posCode,
        txval: r.supplyToUnregisteredTaxable,
        iamt: r.supplyToUnregisteredIgst,
      })),
    },
    itc_elg: {
      itc_avl: [
        { ty: 'IMPG', ...toPortalHeads(report.table4.itcAvailable.importGoods) },
        { ty: 'IMPS', ...toPortalHeads(report.table4.itcAvailable.importServices) },
        { ty: 'ISRC', ...toPortalHeads(report.table4.itcAvailable.inwardRcm) },
        { ty: 'OTH', ...toPortalHeads(report.table4.itcAvailable.allOtherItc) },
      ],
      itc_rev: [{ ty: 'OTH', ...toPortalHeads(report.table4.itcReversed.totalReversed) }],
      itc_net: toPortalHeads(report.table4.netItcAvailable),
      itc_inelg: [{ ty: 'RUL', ...toPortalHeads(report.table4.ineligibleItc) }],
    },
    inward_sup: {
      isup_details: [
        {
          ty: 'GST',
          inter: report.table5.interStateExemptNilNonGst,
          intra: report.table5.intraStateExemptNilNonGst,
        },
      ],
    },
  };
}

function toPortalHeads(h: GstTaxHeadAmounts) {
  return {
    iamt: h.igst,
    camt: h.cgst,
    samt: round2(h.sgst + h.utgst),
    csamt: h.cess,
  };
}

export function buildGstr3bWorkbookBuffer(report: Gstr3bReport): Buffer {
  const wb = XLSX.utils.book_new();
  const t31Rows = [
    { Section: '3.1(a) Outward Taxable', ...report.table31.outwardTaxableOtherThanZeroNil },
    { Section: '3.1(b) Outward Zero-Rated (Export/SEZ)', taxableValue: report.table31.outwardZeroRated.taxableValue, igst: report.table31.outwardZeroRated.igst, cgst: 0, sgst: 0, utgst: 0, cess: report.table31.outwardZeroRated.cess },
    { Section: '3.1(c) Nil Rated / Exempt', taxableValue: report.table31.outwardNilExempt.taxableValue, igst: 0, cgst: 0, sgst: 0, utgst: 0, cess: 0 },
    { Section: '3.1(d) Inward RCM', ...report.table31.inwardReverseCharge },
    { Section: '3.1(e) Non-GST Outward', taxableValue: report.table31.nonGstOutward.taxableValue, igst: 0, cgst: 0, sgst: 0, utgst: 0, cess: 0 },
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(t31Rows), 'Table_3_1');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      { Row: '4(A)(1) Import Goods', ...report.table4.itcAvailable.importGoods },
      { Row: '4(A)(3) Inward RCM', ...report.table4.itcAvailable.inwardRcm },
      { Row: '4(A)(5) All Other ITC', ...report.table4.itcAvailable.allOtherItc },
      { Row: '4(B) ITC Reversed', ...report.table4.itcReversed.totalReversed },
      { Row: '4(C) Net ITC Available', ...report.table4.netItcAvailable },
      { Row: '4(D) Ineligible ITC', ...report.table4.ineligibleItc },
    ]),
    'Table_4_ITC'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      { Metric: 'Total Output Liability', ...report.table6.totalOutputLiability },
      { Metric: 'RCM Cash Liability', ...report.table6.rcmCashOnlyLiability },
      { Metric: 'Total ITC Utilized', total: report.table6.itcUtilized.totalItcUtilized },
      { Metric: 'Net Cash Payable Before Challans', ...report.table6.netTaxPayableBeforeCash },
      { Metric: 'Closing Credit Ledger', ...report.table6.closingItcCarryForward },
      { Metric: 'Challans Recorded', ...report.table6.challansRecorded },
      { Metric: 'Balance Cash Due', ...report.table6.balanceCashPayableAfterChallans },
    ]),
    'Table_6_SetOff'
  );
  const out = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  return Buffer.isBuffer(out) ? out : Buffer.from(out);
}
