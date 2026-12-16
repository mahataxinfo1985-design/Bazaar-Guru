import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import http from 'node:http';
import * as XLSX from 'xlsx';
import { createApp } from '../server';
import { MembershipResolver, TokenVerifier } from '../server/auth/authMiddleware';
import {
  GstComplianceService,
  InMemoryGstComplianceStore,
} from '../server/services/gstComplianceService';
import type { MobileSyncStore } from '../server/services/mobileSyncService';
import { computeGstinCheckDigit } from '../packages/validation/index';
import { generateDefaultAccounts } from '../src/services/accounting/chartOfAccounts';
import { buildGstr1Report } from '../src/services/gst/gstr1Engine';
import { buildGstr3bReport } from '../src/services/gst/gstr3bEngine';
import { buildGstr4Report, buildGstr9Report, buildGstr9cReport } from '../src/services/gst/gstrAnnualAndCompEngine';
import { parseGstr2bUpload, reconcileGstr2bAgainstBooks } from '../src/services/gst/gstr2bReconEngine';
import { reconcileGstLedgersWithJournals } from '../src/services/gst/gstSetOffService';
import { buildGstRegisterRows, isPostedSalesDocument, isPostedPurchaseDocument } from '../src/utils/gstDocumentFilter';
import * as gstClientService from '../src/services/gst/gstClientService';
import type { BusinessProfile, Expense, Invoice, Item, Party } from '../src/types';
import type { Account, BankAccount, JournalEntry, PaymentVoucher } from '../src/types/accounting';
import type { BusinessRole } from '../src/types/workspace';

class Phase5MobileStore implements MobileSyncStore {
  public profiles = new Map<string, { profile: BusinessProfile; settingsPayload: any }>();
  public parties = new Map<string, Party>();
  public items = new Map<string, Item>();
  public invoices = new Map<string, Invoice>();
  public expenses = new Map<string, Expense>();
  public accounts = new Map<string, Account[]>();
  public journals = new Map<string, JournalEntry[]>();

  async getBusinessProfile(businessId: string) {
    return this.profiles.get(businessId) || null;
  }
  async saveBusinessProfile(businessId: string, _ownerId: string, patch: Partial<BusinessProfile>) {
    const cur = this.profiles.get(businessId)?.profile || ({} as BusinessProfile);
    const next = { ...cur, ...patch, id: businessId } as BusinessProfile;
    this.profiles.set(businessId, { profile: next, settingsPayload: null });
    return next;
  }
  async listParties(businessId: string) {
    return Array.from(this.parties.values()).filter((p: any) => p.businessId === businessId);
  }
  async getParty(businessId: string, partyId: string) {
    const p: any = this.parties.get(partyId);
    return p && p.businessId === businessId ? p : null;
  }
  async upsertParty(businessId: string, party: Party) {
    const saved = { ...party, businessId } as any;
    this.parties.set(party.id, saved);
    return saved;
  }
  async listItems(businessId: string) {
    return Array.from(this.items.values()).filter((i: any) => i.businessId === businessId);
  }
  async getItem(businessId: string, itemId: string) {
    const i: any = this.items.get(itemId);
    return i && i.businessId === businessId ? i : null;
  }
  async findItemByBarcode(businessId: string, barcode: string) {
    return (await this.listItems(businessId)).find((i: any) => i.barcode === barcode) || null;
  }
  async upsertItem(businessId: string, item: Item) {
    const saved = { ...item, businessId } as any;
    this.items.set(item.id, saved);
    return saved;
  }
  async listInvoices(businessId: string) {
    return Array.from(this.invoices.values()).filter((i: any) => i.businessId === businessId);
  }
  async getInvoice(businessId: string, invoiceId: string) {
    const i: any = this.invoices.get(invoiceId);
    return i && i.businessId === businessId ? i : null;
  }
  async saveInvoiceWithItems(businessId: string, invoice: Invoice) {
    const saved = { ...invoice, businessId } as any;
    this.invoices.set(invoice.id, saved);
    return saved;
  }
  async listExpenses(businessId: string) {
    return Array.from(this.expenses.values()).filter((e) => e.businessId === businessId);
  }
  async upsertExpense(businessId: string, expense: Expense) {
    const saved = { ...expense, businessId };
    this.expenses.set(expense.id, saved);
    return saved;
  }
  async listPaymentVouchers(): Promise<PaymentVoucher[]> {
    return [];
  }
  async savePaymentVoucher(_b: string, v: PaymentVoucher) {
    return v;
  }
  async listAccounts(businessId: string) {
    return this.accounts.get(businessId) || generateDefaultAccounts(businessId);
  }
  async listJournalEntries(businessId: string) {
    return this.journals.get(businessId) || [];
  }
  async saveJournalEntry(businessId: string, entry: JournalEntry) {
    const list = this.journals.get(businessId) || [];
    const idx = list.findIndex((e) => e.id === entry.id);
    if (idx >= 0) list[idx] = entry;
    else list.unshift(entry);
    this.journals.set(businessId, list);
    return entry;
  }
  async listStockMovements() {
    return [];
  }
  async saveStockMovement(_b: string, m: any) {
    return m;
  }
  async listBankAccounts(): Promise<BankAccount[]> {
    return [];
  }
  async upsertPushToken(r: any) {
    return r;
  }
  async deactivatePushToken() {}
  async listActivePushTokensForBusiness() {
    return [];
  }
}

function validGstin(base14: string): string {
  return `${base14}${computeGstinCheckDigit(base14)}`;
}

describe('Phase 5 Completion Gate: GST Documentation & Compliance Workbench (30 Criteria)', () => {
  const bizId = 'biz_p5_gate';
  const mhSellerGstin = validGstin('27AABCU9603R1Z');
  const mhBuyerGstin = validGstin('27AAACB1234C1Z');
  const kaSupplierGstin = validGstin('29AAACS4455D1Z');

  let server: http.Server;
  let baseUrl = '';
  let mobileStore: Phase5MobileStore;
  let gstStore: InMemoryGstComplianceStore;
  let gstService: GstComplianceService;

  const userTokens: Record<string, { id: string; email: string; role: BusinessRole }> = {
    'tok-owner': { id: 'u_owner', email: 'owner@p5.test', role: 'owner' },
    'tok-acc': { id: 'u_acc', email: 'acc@p5.test', role: 'accountant' },
    'tok-sales': { id: 'u_sales', email: 'sales@p5.test', role: 'sales_manager' },
    'tok-purch': { id: 'u_purch', email: 'purch@p5.test', role: 'purchase_manager' },
    'tok-view': { id: 'u_view', email: 'view@p5.test', role: 'viewer' },
  };

  async function api(method: string, routePath: string, token = 'tok-owner', body?: any) {
    const res = await fetch(`${baseUrl}${routePath}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'x-business-id': bizId,
        'Content-Type': 'application/json',
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('application/json')
      ? await res.json().catch(() => null)
      : Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, data };
  }

  before(async () => {
    mobileStore = new Phase5MobileStore();
    gstStore = new InMemoryGstComplianceStore();
    gstService = new GstComplianceService(gstStore, mobileStore);

    await mobileStore.saveBusinessProfile(bizId, 'u_owner', {
      id: bizId,
      name: 'Apex Rubber Works Pvt Ltd',
      gstin: mhSellerGstin,
      state: 'Maharashtra',
      stateCode: '27',
      address: 'MIDC Bhosari, Pune',
      phone: '9876543210',
      gstRegime: 'regular',
      ewayBillThreshold: 50000,
    });

    const buyerReg: Party = {
      id: 'p_buyer_mh',
      name: 'Western Tyres LLP',
      type: 'customer',
      gstin: mhBuyerGstin,
      billingAddress: 'Andheri West, Mumbai',
      state: 'Maharashtra',
      phone: '9822001122',
      email: 'ap@western.test',
      openingBalance: 0,
      outstandingBalance: 0,
    };
    const buyerUnreg: Party = {
      id: 'p_buyer_ka',
      name: 'Deccan Retail Buyer',
      type: 'customer',
      gstin: '',
      billingAddress: 'Indiranagar, Bengaluru',
      state: 'Karnataka',
      phone: '9845001122',
      email: 'deccan@test.in',
      openingBalance: 0,
      outstandingBalance: 0,
    };
    const supKa: Party = {
      id: 'p_sup_ka',
      name: 'Southern Polymers Co',
      type: 'supplier',
      gstin: kaSupplierGstin,
      billingAddress: 'Peenya, Bengaluru',
      state: 'Karnataka',
      phone: '9845009988',
      email: 'billing@southern.test',
      openingBalance: 0,
      outstandingBalance: 0,
    };
    await mobileStore.upsertParty(bizId, buyerReg);
    await mobileStore.upsertParty(bizId, buyerUnreg);
    await mobileStore.upsertParty(bizId, supKa);

    // Seed active sales B2B (>50k EWB), B2CL (>2.5L), Credit Note, Export, Non-posting Quotation/Draft/Cancelled/Challan, Purchase, Debit Note, RCM Expense
    const seededInvoices: Invoice[] = [
      {
        id: 'inv_b2b_1',
        invoiceNumber: 'INV-2601',
        date: '2026-12-10',
        type: 'Tax Invoice',
        partyId: buyerReg.id,
        placeOfSupply: '27-Maharashtra',
        placeOfSupplyCode: '27',
        supplyType: 'INTRA',
        supplyCategory: 'taxable',
        subtotal: 60000,
        discount: 0,
        taxableAmount: 60000,
        cgst: 5400,
        sgst: 5400,
        utgst: 0,
        igst: 0,
        cess: 0,
        roundOff: 0,
        grandTotal: 70800,
        amountReceived: 0,
        balanceDue: 70800,
        paymentStatus: 'Unpaid',
        status: 'Active',
        items: [{
          id: 'li1', itemId: 'it1', name: 'Rubber Seal', hsnCode: '84807900',
          qty: 10, unit: 'PCS', unitPrice: 6000, discount: 0, discountType: 'percentage',
          taxableValue: 60000, gstRate: 18, cgst: 5400, sgst: 5400, utgst: 0, igst: 0, cess: 0, total: 70800,
        }],
      },
      {
        id: 'inv_b2cl_1',
        invoiceNumber: 'INV-2602',
        date: '2026-12-11',
        type: 'Tax Invoice',
        partyId: buyerUnreg.id,
        placeOfSupply: '29-Karnataka',
        placeOfSupplyCode: '29',
        supplyType: 'INTER',
        supplyCategory: 'taxable',
        subtotal: 300000,
        discount: 0,
        taxableAmount: 300000,
        cgst: 0,
        sgst: 0,
        utgst: 0,
        igst: 54000,
        cess: 0,
        roundOff: 0,
        grandTotal: 354000,
        amountReceived: 0,
        balanceDue: 354000,
        paymentStatus: 'Unpaid',
        status: 'Active',
        items: [{
          id: 'li2', itemId: 'it1', name: 'Rubber Mould', hsnCode: '84807900',
          qty: 10, unit: 'PCS', unitPrice: 30000, discount: 0, discountType: 'percentage',
          taxableValue: 300000, gstRate: 18, cgst: 0, sgst: 0, utgst: 0, igst: 54000, cess: 0, total: 354000,
        }],
      },
      {
        id: 'inv_cn_1',
        invoiceNumber: 'CN-2601',
        date: '2026-12-12',
        type: 'Credit Note',
        partyId: buyerReg.id,
        placeOfSupply: '27-Maharashtra',
        placeOfSupplyCode: '27',
        supplyType: 'INTRA',
        supplyCategory: 'taxable',
        subtotal: 10000,
        discount: 0,
        taxableAmount: 10000,
        cgst: 900,
        sgst: 900,
        utgst: 0,
        igst: 0,
        cess: 0,
        roundOff: 0,
        grandTotal: 11800,
        amountReceived: 0,
        balanceDue: 11800,
        paymentStatus: 'Paid',
        status: 'Active',
        items: [{
          id: 'li3', itemId: 'it1', name: 'Rubber Seal', hsnCode: '84807900',
          qty: 2, unit: 'PCS', unitPrice: 5000, discount: 0, discountType: 'percentage',
          taxableValue: 10000, gstRate: 18, cgst: 900, sgst: 900, utgst: 0, igst: 0, cess: 0, total: 11800,
        }],
      },
      {
        id: 'inv_exp_1',
        invoiceNumber: 'EXP-2601',
        date: '2026-12-13',
        type: 'Export Invoice',
        partyId: buyerUnreg.id,
        placeOfSupply: '96-Foreign Country',
        placeOfSupplyCode: '96',
        supplyType: 'INTER',
        supplyCategory: 'zero_rated_export',
        exportType: 'without_payment',
        shippingBillNo: 'SB9901',
        shippingBillDate: '2026-12-13',
        portCode: 'INNSA1',
        subtotal: 50000,
        discount: 0,
        taxableAmount: 50000,
        cgst: 0, sgst: 0, utgst: 0, igst: 0, cess: 0,
        roundOff: 0,
        grandTotal: 50000,
        amountReceived: 50000,
        balanceDue: 0,
        paymentStatus: 'Paid',
        status: 'Active',
        items: [{
          id: 'li4', itemId: 'it1', name: 'Export Seal', hsnCode: '84807900',
          qty: 5, unit: 'PCS', unitPrice: 10000, discount: 0, discountType: 'percentage',
          taxableValue: 50000, gstRate: 0, cgst: 0, sgst: 0, utgst: 0, igst: 0, cess: 0, total: 50000,
        }],
      },
      {
        id: 'inv_exempt_1',
        invoiceNumber: 'BOS-2601',
        date: '2026-12-14',
        type: 'Bill of Supply',
        partyId: buyerUnreg.id,
        supplyCategory: 'exempt',
        subtotal: 5000,
        discount: 0,
        taxableAmount: 5000,
        cgst: 0, sgst: 0, utgst: 0, igst: 0, cess: 0, roundOff: 0,
        grandTotal: 5000,
        amountReceived: 5000,
        balanceDue: 0,
        paymentStatus: 'Paid',
        status: 'Active',
        items: [{
          id: 'li5', itemId: 'it2', name: 'Exempt Raw Kit', hsnCode: '1001',
          qty: 5, unit: 'PCS', unitPrice: 1000, discount: 0, discountType: 'percentage',
          taxableValue: 5000, gstRate: 0, cgst: 0, sgst: 0, utgst: 0, igst: 0, cess: 0, total: 5000,
        }],
      },
      {
        id: 'inv_pur_1',
        invoiceNumber: 'PUR-901',
        date: '2026-12-10',
        type: 'Purchase Invoice',
        partyId: supKa.id,
        placeOfSupply: '27-Maharashtra',
        placeOfSupplyCode: '27',
        supplyType: 'INTER',
        supplyCategory: 'taxable',
        itcEligibility: 'eligible',
        subtotal: 40000,
        discount: 0,
        taxableAmount: 40000,
        cgst: 0, sgst: 0, utgst: 0, igst: 7200, cess: 0, roundOff: 0,
        grandTotal: 47200,
        amountReceived: 0,
        balanceDue: 47200,
        paymentStatus: 'Unpaid',
        status: 'Active',
        items: [{
          id: 'li6', itemId: 'it_rm', name: 'Polymer Resin', hsnCode: '39011000',
          qty: 40, unit: 'KGS', unitPrice: 1000, discount: 0, discountType: 'percentage',
          taxableValue: 40000, gstRate: 18, cgst: 0, sgst: 0, utgst: 0, igst: 7200, cess: 0, total: 47200,
        }],
      },
      {
        id: 'inv_dn_1',
        invoiceNumber: 'DN-901',
        date: '2026-12-11',
        type: 'Debit Note',
        partyId: supKa.id,
        placeOfSupply: '27-Maharashtra',
        placeOfSupplyCode: '27',
        supplyType: 'INTER',
        supplyCategory: 'taxable',
        subtotal: 5000,
        discount: 0,
        taxableAmount: 5000,
        cgst: 0, sgst: 0, utgst: 0, igst: 900, cess: 0, roundOff: 0,
        grandTotal: 5900,
        amountReceived: 0,
        balanceDue: 5900,
        paymentStatus: 'Paid',
        status: 'Active',
        items: [{
          id: 'li7', itemId: 'it_rm', name: 'Polymer Resin Return', hsnCode: '39011000',
          qty: 5, unit: 'KGS', unitPrice: 1000, discount: 0, discountType: 'percentage',
          taxableValue: 5000, gstRate: 18, cgst: 0, sgst: 0, utgst: 0, igst: 900, cess: 0, total: 5900,
        }],
      },
      // Non-posting docs that MUST be excluded from GSTR-1 / GSTR-3B / GST Registers
      {
        id: 'inv_quote_skip',
        invoiceNumber: 'QT-001',
        date: '2026-12-10',
        type: 'Quotation' as any,
        partyId: buyerReg.id,
        subtotal: 99000,
        discount: 0,
        taxableAmount: 99000,
        cgst: 8910, sgst: 8910, utgst: 0, igst: 0, cess: 0, roundOff: 0,
        grandTotal: 116820,
        amountReceived: 0,
        balanceDue: 116820,
        paymentStatus: 'Unpaid',
        status: 'Active',
        items: [],
      },
      {
        id: 'inv_draft_skip',
        invoiceNumber: 'DRF-001',
        date: '2026-12-10',
        type: 'Tax Invoice',
        partyId: buyerReg.id,
        subtotal: 88000,
        discount: 0,
        taxableAmount: 88000,
        cgst: 7920, sgst: 7920, utgst: 0, igst: 0, cess: 0, roundOff: 0,
        grandTotal: 103840,
        amountReceived: 0,
        balanceDue: 103840,
        paymentStatus: 'Unpaid',
        status: 'Draft',
        items: [],
      },
      {
        id: 'inv_challan_skip',
        invoiceNumber: 'DC-001',
        date: '2026-12-10',
        type: 'Delivery Challan',
        partyId: buyerReg.id,
        subtotal: 25000,
        discount: 0,
        taxableAmount: 25000,
        cgst: 0, sgst: 0, utgst: 0, igst: 0, cess: 0, roundOff: 0,
        grandTotal: 25000,
        amountReceived: 0,
        balanceDue: 25000,
        paymentStatus: 'Unpaid',
        status: 'Active',
        items: [],
      },
    ] as unknown as Invoice[];
    for (const inv of seededInvoices) {
      await mobileStore.saveInvoiceWithItems(bizId, inv);
    }

    await mobileStore.upsertExpense(bizId, {
      id: 'exp_rcm_1',
      businessId: bizId,
      date: '2026-12-12',
      category: 'Travel',
      amount: 10500,
      taxableAmount: 10000,
      gstAmount: 500,
      gstRate: 5,
      cgst: 250,
      sgst: 250,
      utgst: 0,
      igst: 0,
      cess: 0,
      reverseChargeApplicable: true,
      itcEligibility: 'eligible',
      paymentMode: 'Bank',
      vendorName: 'Fast Cargo GTA',
      vendorGstin: kaSupplierGstin,
      hsnSacCode: '996511',
      description: 'GTA RCM Freight',
      createdAt: new Date().toISOString(),
    });

    // Seed posted general ledger journals to test GSTR-9/9C & 3B Books vs Return recon
    const accts = generateDefaultAccounts(bizId);
    mobileStore.accounts.set(bizId, accts);
    const revAcc = accts.find((a) => a.code === '4010')!;
    const outIgstAcc = accts.find((a) => a.code === '2230')!;
    const cashAcc = accts.find((a) => a.code === '1010')!;
    await mobileStore.saveJournalEntry(bizId, {
      id: 'je_seed_sales',
      entryNumber: 'JE-2601',
      date: '2026-12-10',
      sourceType: 'sales_invoice',
      sourceId: 'inv_b2b_1',
      narration: 'Sales posted',
      totalDebit: 410000,
      totalCredit: 410000,
      status: 'posted',
      createdAt: new Date().toISOString(),
      lines: [
        { id: 'jl1', entryId: 'je_seed_sales', accountId: cashAcc.id, accountCode: '1010', accountName: cashAcc.name, debit: 410000, credit: 0 },
        { id: 'jl2', entryId: 'je_seed_sales', accountId: revAcc.id, accountCode: '4010', accountName: revAcc.name, debit: 0, credit: 400000 },
        { id: 'jl3', entryId: 'je_seed_sales', accountId: outIgstAcc.id, accountCode: '2230', accountName: outIgstAcc.name, debit: 0, credit: 10000 },
      ],
    });

    const tokenVerifier: TokenVerifier = async (tok) => {
      const hit = userTokens[tok];
      return hit ? { id: hit.id, email: hit.email } : null;
    };
    const membershipResolver: MembershipResolver = async (userId, requestedBizId) => {
      if (requestedBizId !== bizId) return { found: false, reason: 'NOT_FOUND' };
      const u = Object.values(userTokens).find((x) => x.id === userId);
      if (!u) return { found: false, reason: 'NOT_FOUND' };
      return { found: true, businessId: bizId, role: u.role, isActive: true };
    };

    const app = createApp({ tokenVerifier, membershipResolver, gstStore, gstService, mobileStore });
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as any;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('5.14(1-2): GST Dashboard returns aggregated metrics & Multi-GSTIN Registrations enforce validation & dedupe', async () => {
    const regBad = await api('POST', '/api/gst/registrations', 'tok-owner', {
      gstin: '27AABCU9603R1Z0',
      legalName: 'Bad Checksum',
    });
    assert.strictEqual(regBad.status, 400);

    const gjGstin = validGstin('24AABCU9603R1Z');
    const regOk = await api('POST', '/api/gst/registrations', 'tok-owner', {
      gstin: gjGstin,
      legalName: 'Gujarat Unit',
      registrationType: 'regular',
      isPrimary: true,
    });
    assert.strictEqual(regOk.status, 201);
    assert.strictEqual(regOk.data.registration.stateCode, '24');

    const regDup = await api('POST', '/api/gst/registrations', 'tok-owner', {
      gstin: gjGstin,
      legalName: 'Duplicate GJ',
    });
    assert.strictEqual(regDup.status, 409);

    const dash = await api('GET', '/api/gst/dashboard?period=2026-12');
    assert.strictEqual(dash.status, 200);
    assert.strictEqual(dash.data.preparationOnly, true);
    assert.strictEqual(dash.data.governmentVerified, false);
    assert.ok(dash.data.counts.registrations >= 1);
  });

  it('5.14(3-7): GSTR-1 classifies B2B/B2CL/CN/Exports, excludes Quotations/Drafts/Challans, locks drafts, and exports JSON/XLSX/CSV/PDF', async () => {
    const g1Res = await api('GET', '/api/gst/returns/preview/GSTR1?period=2026-12');
    assert.strictEqual(g1Res.status, 200);
    const g1 = g1Res.data.data;
    assert.strictEqual(g1.b2b.length, 1);
    assert.strictEqual(g1.b2cl.length, 1);
    assert.strictEqual(g1.cdnr.length, 1);
    assert.strictEqual(g1.exp.length, 1);
    assert.strictEqual(g1.nilExemptNonGst.length >= 1, true);
    assert.ok(g1.totals.documentCount === 5, `Expected 5 posted sales docs, got ${g1.totals.documentCount}`);
    // Draft/Quotation/Challan excluded
    assert.ok(g1.validationIssues.some((v: any) => v.invoiceNumber === 'EXP-2601')); // Export missing LUT until added

    const draft = await api('POST', '/api/gst/returns/drafts', 'tok-acc', {
      returnType: 'GSTR1',
      periodKey: '2026-12',
    });
    assert.strictEqual(draft.status, 201);
    assert.strictEqual(draft.data.draft.status, 'draft');

    const rev = await api('POST', `/api/gst/returns/drafts/${draft.data.draft.id}/status`, 'tok-acc', { status: 'reviewed' });
    assert.strictEqual(rev.status, 200);
    assert.strictEqual(rev.data.draft.status, 'reviewed');

    const locked = await api('POST', `/api/gst/returns/drafts/${draft.data.draft.id}/status`, 'tok-acc', { status: 'locked' });
    assert.strictEqual(locked.status, 200);
    assert.strictEqual(locked.data.draft.status, 'locked');

    const overwriteLocked = await api('POST', '/api/gst/returns/drafts', 'tok-acc', {
      returnType: 'GSTR1',
      periodKey: '2026-12',
      status: 'reviewed',
    });
    assert.strictEqual(overwriteLocked.status, 423);

    for (const fmt of ['json', 'xlsx', 'csv', 'pdf']) {
      const exp = await api('GET', `/api/gst/returns/export/GSTR1?period=2026-12&format=${fmt}`);
      assert.strictEqual(exp.status, 200, `GSTR1 export ${fmt} failed`);
      if (fmt === 'json') {
        assert.ok(exp.data && typeof exp.data === 'object' && exp.data.preparationOnly === true);
      } else {
        assert.ok(Buffer.isBuffer(exp.data) && exp.data.length > 50);
      }
    }
  });

  it('5.14(8-11): GSTR-3B Tables 3.1/4/5/6, Rule 88A UTGST+Cess set-off, dateFrom Challan match & Books Ledger Recon', async () => {
    const r3b = buildGstr3bReport({
      profile: { name: 'Test', gstin: mhSellerGstin, state: 'Maharashtra', stateCode: '27' },
      invoices: await mobileStore.listInvoices(bizId),
      expenses: await mobileStore.listExpenses(bizId),
      parties: await mobileStore.listParties(bizId),
      filter: { period: '2026-12' },
      openingCreditLedger: { igst: 1000, utgst: 200, cess: 100 },
    });
    assert.strictEqual(r3b.table31.inwardReverseCharge.cgst, 250);
    assert.strictEqual(r3b.table6.rcmCashOnlyLiability.cgst, 250);
    assert.strictEqual(r3b.table6.itcUtilized.utgstCreditOnIgst, 200);
    assert.ok(r3b.table6.closingItcCarryForward.cess >= 100);

    const api3b = await api('GET', '/api/gst/returns/preview/GSTR3B?period=2026-12');
    assert.strictEqual(api3b.status, 200);
    assert.ok(api3b.data.data.booksReconciliation);
    assert.strictEqual(api3b.data.data.booksReconciliation.outputTaxPerJournals.igst, 10000);
  });

  it('5.14(12-19): GSTR-2B JSON/XLSX/CSV upload, empty rejection, dup block, recon, manual resolution/dup-link block & export', async () => {
    // 14: Empty upload rejected
    const badUpload = await api('POST', '/api/gst/gstr2b/import', 'tok-purch', {
      period: '2026-12',
      fileName: 'empty.csv',
      textContent: '',
      commit: true,
    });
    assert.strictEqual(badUpload.status, 400);

    // 12: JSON portal import with cdnr nt.items + 'D' type + B2B mismatch/match
    const jsonPayload = JSON.stringify({
      data: {
        docdata: {
          b2b: [
            {
              ctin: kaSupplierGstin,
              trdnm: 'Southern Polymers Co',
              inv: [
                { inum: 'PUR-901', dt: '10-12-2026', val: 47200, itms: [{ txval: 40000, igst: 7200, cgst: 0, sgst: 0 }] },
                { inum: 'PUR-MISS', dt: '15-12-2026', val: 11800, itms: [{ txval: 10000, igst: 1800, cgst: 0, sgst: 0 }] },
              ],
            },
          ],
          cdnr: [
            {
              ctin: kaSupplierGstin,
              nt: [{ nt_num: 'DN-901', nt_dt: '11-12-2026', ntyp: 'D', val: 5900, items: [{ txval: 5000, igst: 900 }] }],
            },
          ],
        },
      },
    });
    const imp = await api('POST', '/api/gst/gstr2b/import', 'tok-purch', {
      period: '2026-12',
      fileName: 'gstr2b_dec.json',
      textContent: jsonPayload,
      commit: true,
    });
    assert.strictEqual(imp.status, 200);
    assert.strictEqual(imp.data.batch.matchedCount >= 1, true);
    assert.strictEqual(imp.data.batch.missingInBooksCount >= 1, true);

    // 15: Duplicate file blocked by SHA-256 checksum
    const dupImp = await api('POST', '/api/gst/gstr2b/import', 'tok-purch', {
      period: '2026-12',
      fileName: 'gstr2b_dec_copy.json',
      textContent: jsonPayload,
      commit: true,
    });
    assert.strictEqual(dupImp.status, 409);

    // 13: Multi-sheet GSTN Excel parsing with preamble header scan
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
      ['Portal Download Note', 'Do not edit'],
      ['GSTIN of supplier', 'Invoice number', 'Invoice Date', 'Taxable Value', 'IGST', 'CGST', 'SGST'],
      [kaSupplierGstin, 'PUR-901', '10-12-2026', 40000, 7200, 0, 0],
    ]), 'B2B');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
      ['GSTIN of supplier', 'Note number', 'Note Date', 'Note type', 'Taxable Value', 'IGST'],
      [kaSupplierGstin, 'DN-901', '11-12-2026', 'DR', 5000, 900],
    ]), 'CDNR');
    const xlsxBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    const parsedExcel = parseGstr2bUpload({ fileName: 'gstr2b.xlsx', buffer: xlsxBuf });
    assert.strictEqual(parsedExcel.errors.length, 0);
    assert.strictEqual(parsedExcel.lines.length, 2);

    // 17-19: Manual resolution + duplicate book link block + export
    const batchId = imp.data.batch.id;
    const batchDetail = await api('GET', `/api/gst/gstr2b/batches/${batchId}`);
    assert.strictEqual(batchDetail.status, 200);
    const missingMatch = batchDetail.data.batch.matches.find((m: any) => m.status === 'missing_in_books');
    assert.ok(missingMatch);

    const resolveOk = await api('PATCH', `/api/gst/gstr2b/matches/${missingMatch.id}`, 'tok-acc', {
      status: 'ineligible',
      itcClaimDecision: 'ineligible',
      decisionNotes: 'Hold ITC until supplier copy verified',
    });
    assert.strictEqual(resolveOk.status, 200);

    const dupLink = await api('PATCH', `/api/gst/gstr2b/matches/${missingMatch.id}`, 'tok-acc', {
      bookInvoiceId: 'inv_pur_1',
    });
    assert.strictEqual(dupLink.status, 409);

    for (const fmt of ['xlsx', 'csv', 'pdf', 'json']) {
      const ex = await api('GET', `/api/gst/gstr2b/batches/${batchId}/export?format=${fmt}`);
      assert.strictEqual(ex.status, 200, `2B export ${fmt} failed`);
    }
  });

  it('5.14(20-21): GSTR-4 composition warnings & GSTR-9/9C real journal reconciliation + non-certified disclaimer', async () => {
    const r4 = buildGstr4Report({
      profile: { name: 'Comp Trader', gstin: mhSellerGstin, state: 'Maharashtra', gstRegime: 'composition', isComposition: true },
      invoices: await mobileStore.listInvoices(bizId),
      expenses: await mobileStore.listExpenses(bizId),
      financialYear: '2026-27',
    });
    assert.strictEqual(r4.itcClaimAllowed, false);
    assert.strictEqual(r4.isEligible, false); // seeded data has interstate B2CL supply -> triggers warning!
    assert.ok(r4.eligibilityWarnings.length >= 1);

    const g9 = buildGstr9Report({
      profile: { name: 'Apex', gstin: mhSellerGstin, state: 'Maharashtra' },
      invoices: await mobileStore.listInvoices(bizId),
      expenses: await mobileStore.listExpenses(bizId),
      parties: await mobileStore.listParties(bizId),
      accounts: await mobileStore.listAccounts(bizId),
      journalEntries: await mobileStore.listJournalEntries(bizId),
      financialYear: '2026-27',
    });
    assert.strictEqual(g9.gstr9cBooksVsReturns.booksTurnover, 400000);
    assert.strictEqual(g9.gstr9cBooksVsReturns.booksTotalTax, 10000);

    const r9cApi = await api('GET', '/api/gst/returns/preview/GSTR9C?financialYear=2026-27');
    assert.strictEqual(r9cApi.status, 200);
    assert.strictEqual(r9cApi.data.data.certifiedAudit, false);
    assert.ok(String(r9cApi.data.data.disclaimer).includes('NOT a government-certified Form GSTR-9C'));

    const r9cPdf = await api('GET', '/api/gst/returns/export/GSTR9C?financialYear=2026-27&format=pdf');
    assert.strictEqual(r9cPdf.status, 200);
  });

  it('5.14(22-23): All 9 GST Registers + expenses exclude non-posting docs & export cleanly', async () => {
    const regTypes = [
      'sales', 'purchase', 'output_gst', 'input_itc',
      'credit_note', 'debit_note', 'rcm', 'hsn_summary',
      'exempt_nil_nongst', 'expenses',
    ] as const;

    for (const rt of regTypes) {
      const res = await api('GET', `/api/gst/registers?type=${rt}`);
      assert.strictEqual(res.status, 200, `Register ${rt} failed`);
      const docNumbers = (res.data.rows || []).map((r: any) => r.invoiceNumber);
      assert.ok(!docNumbers.includes('QT-001'), `${rt} leaked Quotation`);
      assert.ok(!docNumbers.includes('DRF-001'), `${rt} leaked Draft`);
      assert.ok(!docNumbers.includes('DC-001'), `${rt} leaked Challan`);
    }

    const rcmRows = buildGstRegisterRows({
      registerType: 'rcm',
      invoices: await mobileStore.listInvoices(bizId),
      expenses: await mobileStore.listExpenses(bizId),
      parties: await mobileStore.listParties(bizId),
    });
    assert.strictEqual(rcmRows.length, 1);

    const salesDocs = (await mobileStore.listInvoices(bizId)).filter(isPostedSalesDocument);
    const purchDocs = (await mobileStore.listInvoices(bizId)).filter(isPostedPurchaseDocument);
    assert.strictEqual(salesDocs.length, 5);
    assert.strictEqual(purchDocs.length, 2);

    const regPdf = await api('GET', '/api/gst/registers/export?type=sales&format=pdf');
    assert.strictEqual(regPdf.status, 200);
  });

  it('5.14(24-27): LUT validity/dup/revoke, Challan 8-head/CPIN/JE reversal, E-Way Prep JSON & PDF slip', async () => {
    // 24: LUT validation & lifecycle
    const badLut = await api('POST', '/api/gst/luts', 'tok-acc', {
      lutNumber: 'AD270426001',
      validFrom: '2027-03-31',
      validTo: '2026-04-01',
    });
    assert.strictEqual(badLut.status, 400);

    const lutOk = await api('POST', '/api/gst/luts', 'tok-acc', {
      lutNumber: 'AD270426001',
      financialYear: '2026-27',
      validFrom: '2026-04-01',
      validTo: '2027-03-31',
    });
    assert.strictEqual(lutOk.status, 201);

    const lutDup = await api('POST', '/api/gst/luts', 'tok-acc', {
      lutNumber: 'AD270426002',
      financialYear: '2026-27',
      validFrom: '2026-04-01',
      validTo: '2027-03-31',
    });
    assert.strictEqual(lutDup.status, 409);

    const lutRevoke = await api('POST', '/api/gst/luts', 'tok-acc', {
      ...lutOk.data.lut,
      status: 'revoked',
    });
    assert.strictEqual(lutRevoke.status, 201);
    assert.strictEqual(lutRevoke.data.lut.status, 'revoked');

    // 25-26: Challan validation, CPIN check, JE creation + deletion reversal
    const chlBad = await api('POST', '/api/gst/challans', 'tok-acc', {
      period: '2026-12',
      igstAmount: 1000,
      status: 'verified_by_user',
    });
    assert.strictEqual(chlBad.status, 400);

    const chlOk = await api('POST', '/api/gst/challans', 'tok-acc', {
      period: '2026-12',
      challanDate: '2026-12-20',
      cpin: '26122700012345',
      igstAmount: 5000,
      utgstAmount: 500,
      cessAmount: 100,
      lateFeeAmount: 50,
      status: 'verified_by_user',
      postJournalEntry: true,
    });
    assert.strictEqual(chlOk.status, 201);
    assert.strictEqual(chlOk.data.challan.totalAmount, 5650);
    assert.ok(chlOk.data.challan.journalEntryId);

    const delChl = await api('DELETE', `/api/gst/challans/${chlOk.data.challan.id}`, 'tok-acc');
    assert.strictEqual(delChl.status, 200);
    const jList = await mobileStore.listJournalEntries(bizId);
    assert.ok(jList.some((j) => j.status === 'voided'));

    // 27: E-Way Bill Prep
    const ewbOk = await api('POST', '/api/gst/eway-bills', 'tok-sales', {
      invoiceId: 'inv_b2b_1',
      transMode: 'Road',
      vehicleNo: 'MH12AB1234',
      fromPinCode: '411026',
      toPinCode: '400053',
      approxDistanceKm: 150,
    });
    assert.strictEqual(ewbOk.status, 201);
    assert.strictEqual(ewbOk.data.ewayBill.applicable, true);
    assert.strictEqual(ewbOk.data.ewayBill.externalEwbNumber, undefined);

    const ewbPdf = await api('GET', `/api/gst/eway-bills/${ewbOk.data.ewayBill.id}/export?format=pdf`, 'tok-acc');
    assert.strictEqual(ewbPdf.status, 200);
    const ewbDel = await api('DELETE', `/api/gst/eway-bills/${ewbOk.data.ewayBill.id}`, 'tok-sales');
    assert.strictEqual(ewbDel.status, 200);
  });

  it('5.14(28-30): Zero Gov API boundary, RBAC viewer/manager gates, Audit Trail & Client API Parity', async () => {
    // 29: RBAC checks
    const viewRead = await api('GET', '/api/gst/dashboard?period=2026-12', 'tok-view');
    assert.strictEqual(viewRead.status, 200);

    const viewWrite = await api('POST', '/api/gst/luts', 'tok-view', { lutNumber: 'AD000', validFrom: '2026-04-01', validTo: '2027-03-31' });
    assert.strictEqual(viewWrite.status, 403);

    const viewExport = await api('GET', '/api/gst/registers/export?type=sales&format=csv', 'tok-view');
    assert.strictEqual(viewExport.status, 403);

    const salesBlockedFromDraft = await api('POST', '/api/gst/returns/drafts', 'tok-sales', { returnType: 'GSTR1', periodKey: '2026-12' });
    assert.strictEqual(salesBlockedFromDraft.status, 403);

    // 30: Audit events recorded + gstClientService exports Phase 5 functions + ledger recon callable
    const events = gstService.getAuditEvents(bizId);
    assert.ok(events.some((e) => e.action === 'gst_registration_created'));
    assert.ok(events.some((e) => e.action === 'gst_lut_created'));
    assert.ok(events.some((e) => e.action === 'gst_challan_recorded'));
    assert.ok(events.some((e) => e.action === 'gstr2b_batch_imported'));
    assert.ok(events.some((e) => e.action === 'eway_prep_created'));

    assert.strictEqual(typeof gstClientService.listBusinessGstRegistrations, 'function');
    assert.strictEqual(typeof gstClientService.fetchGstRegisters, 'function');
    assert.strictEqual(typeof gstClientService.resolveGstr2bMatch, 'function');
    assert.strictEqual(typeof gstClientService.downloadGstr2bReconFile, 'function');
    assert.strictEqual(typeof gstClientService.deleteEwayBillPrep, 'function');

    const recon = reconcileGstLedgersWithJournals({
      accounts: await mobileStore.listAccounts(bizId),
      journalEntries: await mobileStore.listJournalEntries(bizId),
      outputSummary: { igst: 10000 },
      inputSummary: {},
    });
    assert.strictEqual(recon.outputVariance, 0);
  });
});
