import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildGstr1Report,
  buildGstr1OfflineJson,
  resolveGstr1B2clThreshold,
} from '../src/services/gst/gstr1Engine';
import { buildGstr3bReport } from '../src/services/gst/gstr3bEngine';
import { reconcileGstr2bAgainstBooks } from '../src/services/gst/gstr2bReconEngine';
import { Invoice, Party } from '../src/types';

function makeInvoice(overrides: Partial<Invoice>): Invoice {
  const taxable = overrides.taxableAmount ?? 100000;
  const igst = overrides.igst ?? 0;
  const cgst = overrides.cgst ?? 0;
  const sgst = overrides.sgst ?? 0;
  const grandTotal = overrides.grandTotal ?? taxable + igst + cgst + sgst;
  return {
    id: overrides.id || 'inv_1',
    invoiceNumber: overrides.invoiceNumber || 'INV-1',
    type: overrides.type || 'Tax Invoice',
    date: overrides.date || '2026-04-10',
    dueDate: overrides.date || '2026-04-10',
    partyId: overrides.partyId || 'p_unreg',
    partyType: overrides.partyType || 'customer',
    items: overrides.items || [
      {
        id: `li_${overrides.id || '1'}`,
        name: 'Industrial Pump',
        hsnCode: '84138190',
        qty: 1,
        unit: 'NOS',
        unitPrice: taxable,
        discount: 0,
        discountType: 'percentage',
        taxableValue: taxable,
        gstRate: 18,
        cgst,
        sgst,
        igst,
        total: grandTotal,
      },
    ],
    subtotal: taxable,
    discount: 0,
    taxableAmount: taxable,
    cgst,
    sgst,
    igst,
    cess: 0,
    roundOff: 0,
    grandTotal,
    amountInWords: '',
    paymentMode: 'Bank Transfer',
    amountReceived: 0,
    balanceDue: grandTotal,
    paymentStatus: 'Unpaid',
    status: 'Active',
    createdAt: '2026-04-10T00:00:00Z',
    updatedAt: '2026-04-10T00:00:00Z',
    auditTrail: [],
    ...overrides,
  };
}

describe('Phase 11 Gate: GST Reports (CBIC 12/2024 B2CL, Phase 3 HSN Split, 3B Recon & No Auto-ITC)', () => {
  const profile = {
    name: 'Phase 11 GST Co',
    gstin: '27AABCP1111E1Z5',
    state: 'Maharashtra',
  };
  const parties: Party[] = [
    { id: 'p_reg', name: 'Reg Buyer KA', phone: '9800000001', gstin: '29AAACR1111A1Z2', state: 'Karnataka', billingAddress: 'BLR', outstandingBalance: 0, type: 'customer' },
    { id: 'p_unreg_ka', name: 'Unreg Buyer KA', phone: '9800000002', state: 'Karnataka', billingAddress: 'BLR', outstandingBalance: 0, type: 'customer' },
    { id: 'p_sup', name: 'MH Supplier', phone: '9800000003', gstin: '27AAACS2222B1Z8', state: 'Maharashtra', billingAddress: 'MUM', outstandingBalance: 0, type: 'supplier' },
  ];

  it('1. Applies CBIC Notification 12/2024 Rs. 1L B2CL threshold from 2024-08-01 while preserving Rs. 2.5L historically', () => {
    assert.equal(resolveGstr1B2clThreshold('2024-07-31'), 250000);
    assert.equal(resolveGstr1B2clThreshold('2024-08-01'), 100000);
    assert.equal(resolveGstr1B2clThreshold('2026-04-10'), 100000);

    const invPostB2cl = makeInvoice({
      id: 'inv_post_150k', invoiceNumber: 'INV-POST-150', date: '2026-04-10', partyId: 'p_unreg_ka',
      supplyType: 'INTER', placeOfSupplyCode: '29', taxableAmount: 127118.64, igst: 22881.36, grandTotal: 150000,
    });
    const invPostB2cs = makeInvoice({
      id: 'inv_post_90k', invoiceNumber: 'INV-POST-90', date: '2026-04-11', partyId: 'p_unreg_ka',
      supplyType: 'INTER', placeOfSupplyCode: '29', taxableAmount: 76271.19, igst: 13728.81, grandTotal: 90000,
    });
    const invB2b = makeInvoice({
      id: 'inv_b2b_1', invoiceNumber: 'INV-B2B-1', date: '2026-04-12', partyId: 'p_reg',
      supplyType: 'INTER', placeOfSupplyCode: '29', taxableAmount: 50000, igst: 9000, grandTotal: 59000,
    });

    const g1 = buildGstr1Report({
      profile,
      parties,
      invoices: [invPostB2cl, invPostB2cs, invB2b],
      filter: { period: '2026-04' },
    });

    assert.equal(g1.preparationOnly, true);
    assert.equal(g1.governmentVerified, false);
    assert.equal(g1.b2b.length, 1);
    assert.equal(g1.b2cl.length, 1, 'Interstate unregistered Rs 1.5L post Aug-2024 MUST go to Table 5 B2CL');
    assert.equal(g1.b2cl[0].invoiceId, 'inv_post_150k');
    assert.equal(g1.b2cs.length, 1, 'Interstate unregistered Rs 90k MUST remain in Table 7 B2CS');

    // Phase 3 Table 12 HSN B2B vs B2C bifurcation + sourceInvoiceIds traceability
    assert.equal((g1.hsnB2b || []).length, 1);
    assert.equal((g1.hsnB2c || []).length, 1);
    assert.deepEqual(g1.hsnB2b![0].sourceInvoiceIds, ['inv_b2b_1']);
    assert.deepEqual(g1.hsnB2c![0].sourceInvoiceIds?.sort(), ['inv_post_150k', 'inv_post_90k']);

    const json = buildGstr1OfflineJson(g1) as any;
    assert.equal(json.hsn.hsn_b2b.length, 1);
    assert.equal(json.hsn.hsn_b2c.length, 1);

    // Same Rs 1.5L invoice dated BEFORE 2024-08-01 stays in B2CS (legacy Rs 2.5L threshold)
    const invHist = makeInvoice({
      id: 'inv_hist_150k', invoiceNumber: 'INV-HIST-150', date: '2024-07-15', partyId: 'p_unreg_ka',
      supplyType: 'INTER', placeOfSupplyCode: '29', taxableAmount: 127118.64, igst: 22881.36, grandTotal: 150000,
    });
    const g1Hist = buildGstr1Report({
      profile,
      parties,
      invoices: [invHist],
      filter: { period: '2024-07' },
    });
    assert.equal(g1Hist.b2cl.length, 0);
    assert.equal(g1Hist.b2cs.length, 1);

    // GSTR-3B cross-checks outward figures directly against GSTR-1
    const g3b = buildGstr3bReport({
      profile,
      parties,
      expenses: [],
      invoices: [invPostB2cl, invPostB2cs, invB2b],
      filter: { period: '2026-04' },
    });
    assert.equal(g3b.preparationOnly, true);
    assert.equal(g3b.governmentVerified, false);
    assert.equal(g3b.crossCheckWithGstr1.aligned, true);
    assert.equal(g3b.crossCheckWithGstr1.taxableDifference, 0);
    assert.equal(g3b.crossCheckWithGstr1.taxDifference, 0);
  });

  it('2. GSTR-2B match never auto-grants ITC or mutates supplier invoices; GST_NOTES.md cites official sources', () => {
    const supBill = makeInvoice({
      id: 'pur_1', invoiceNumber: 'SUP-INV-10', type: 'Purchase Invoice', partyId: 'p_sup', partyType: 'supplier',
      date: '2026-04-05', taxableAmount: 10000, cgst: 900, sgst: 900, grandTotal: 11800,
    });
    const beforeSnapshot = JSON.stringify(supBill);

    const recon = reconcileGstr2bAgainstBooks({
      lines2b: [
        {
          lineNumber: 1,
          supplierGstin: '27AAACS2222B1Z8',
          supplierName: 'MH Supplier',
          docType: 'INV',
          invoiceNumber: 'SUP-INV-10',
          invoiceDate: '2026-04-05',
          reverseCharge: false,
          itcAvailableFlag: 'Y',
          taxableValue: 10000,
          igst: 0,
          cgst: 900,
          sgst: 900,
          cess: 0,
          totalTax: 1800,
        },
      ],
      invoices: [supBill],
      expenses: [],
      parties,
    });

    assert.equal(recon.preparationOnly, true);
    assert.equal(recon.autoGrantedItc, false);
    assert.equal(recon.editsSupplierInvoices, false);
    assert.equal(recon.summary.matched, 1);
    assert.equal(JSON.stringify(supBill), beforeSnapshot, 'GSTR-2B recon must never mutate supplier invoice');

    // Verify server persistence never auto-grants ITC decision = 'eligible'
    const srvSrc = fs.readFileSync(path.resolve('server/services/gstComplianceService.ts'), 'utf8');
    assert.ok(!srvSrc.includes("m.status === 'matched' ? 'eligible'"), 'Server must never auto-grant ITC on match');
    assert.ok(srvSrc.includes("itc_decision: m.itcClaimDecision || 'review_required'"));

    // Verify docs/GST_NOTES.md exists with required official citations
    const notes = fs.readFileSync(path.resolve('docs/GST_NOTES.md'), 'utf8');
    assert.ok(notes.includes('12/2024'));
    assert.ok(notes.includes('gst.gov.in'));
    assert.ok(notes.includes('Rule 88A'));
    assert.ok(notes.includes('hsn_b2b'));
    assert.ok(notes.includes('review_required'));
  });
});
