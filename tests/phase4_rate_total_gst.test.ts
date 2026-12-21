import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  calculateGstDocument,
  calculationResultFromStoredInvoice,
  shouldRecalculateDocument,
} from '../src/utils/gstEngine';
import { createMobileSyncRouter } from '../server/routes/mobileSyncRoutes';
import { MobileSyncService, MobileSyncStore, DevicePushTokenRecord } from '../server/services/mobileSyncService';
import {
  ConcurrencyService,
  ConcurrencyStore,
  DocSequenceCode,
  IdempotencyRecord,
  SequenceRuleRecord,
  computeIndianFY,
  formatSequenceNumber,
} from '../server/services/concurrencyService';
import { MembershipResolver, TokenVerifier } from '../server/auth/authMiddleware';
import { HsnRepository } from '../server/hsn/hsnRepository';
import { generateDefaultAccounts } from '../src/services/accounting/chartOfAccounts';
import { BusinessProfile, Expense, Invoice, Item, Party, StockMovement } from '../src/types';
import { Account, AccountingPeriod, JournalEntry, PaymentVoucher } from '../src/types/accounting';
import { BankAccount } from '../src/types/banking';
import { Warehouse } from '../src/types/inventory';

class Phase4RateGstStore implements MobileSyncStore {
  profiles = new Map<string, BusinessProfile>();
  parties = new Map<string, Party[]>();
  items = new Map<string, Item[]>();
  warehouses = new Map<string, Warehouse[]>();
  invoices = new Map<string, Invoice[]>();
  expenses = new Map<string, Expense[]>();
  vouchers = new Map<string, PaymentVoucher[]>();
  accounts = new Map<string, Account[]>();
  journals = new Map<string, JournalEntry[]>();
  movements = new Map<string, StockMovement[]>();
  banks = new Map<string, BankAccount[]>();
  periods = new Map<string, AccountingPeriod[]>();

  async getBusinessProfile(businessId: string) {
    const profile = this.profiles.get(businessId);
    return profile ? { profile, settingsPayload: null } : null;
  }
  async saveBusinessProfile(businessId: string, _ownerId: string, patch: Partial<BusinessProfile>) {
    const next = { ...this.profiles.get(businessId)!, ...patch };
    this.profiles.set(businessId, next);
    return next;
  }
  async listParties(businessId: string) { return [...(this.parties.get(businessId) || [])]; }
  async getParty(businessId: string, partyId: string) { return (this.parties.get(businessId) || []).find((p) => p.id === partyId) || null; }
  async upsertParty(businessId: string, party: Party) {
    const list = this.parties.get(businessId) || [];
    const idx = list.findIndex((p) => p.id === party.id);
    if (idx >= 0) list[idx] = party; else list.push(party);
    this.parties.set(businessId, list);
    return party;
  }
  async listWarehouses(businessId: string) { return [...(this.warehouses.get(businessId) || [])]; }
  async listItems(businessId: string) { return [...(this.items.get(businessId) || [])]; }
  async getItem(businessId: string, itemId: string) { return (this.items.get(businessId) || []).find((i) => i.id === itemId) || null; }
  async findItemByBarcode() { return null; }
  async upsertItem(businessId: string, item: Item) {
    const list = this.items.get(businessId) || [];
    const idx = list.findIndex((i) => i.id === item.id);
    if (idx >= 0) list[idx] = item; else list.push(item);
    this.items.set(businessId, list);
    return item;
  }
  async listInvoices(businessId: string) { return [...(this.invoices.get(businessId) || [])]; }
  async getInvoice(businessId: string, invoiceId: string) { return (this.invoices.get(businessId) || []).find((i) => i.id === invoiceId) || null; }
  async saveInvoiceWithItems(businessId: string, invoice: Invoice) {
    const list = this.invoices.get(businessId) || [];
    const idx = list.findIndex((i) => i.id === invoice.id);
    if (idx >= 0) list[idx] = invoice; else list.push(invoice);
    this.invoices.set(businessId, list);
    return invoice;
  }
  async listExpenses(businessId: string) { return [...(this.expenses.get(businessId) || [])]; }
  async upsertExpense(businessId: string, expense: Expense) { return expense; }
  async listPaymentVouchers(businessId: string) { return [...(this.vouchers.get(businessId) || [])]; }
  async savePaymentVoucher(businessId: string, voucher: PaymentVoucher) { return voucher; }
  async listAccounts(businessId: string) { return [...(this.accounts.get(businessId) || [])]; }
  async listJournalEntries(businessId: string) { return [...(this.journals.get(businessId) || [])]; }
  async saveJournalEntry(businessId: string, entry: JournalEntry) {
    const list = this.journals.get(businessId) || [];
    const idx = list.findIndex((j) => j.id === entry.id);
    if (idx >= 0) list[idx] = entry; else list.push(entry);
    this.journals.set(businessId, list);
    return entry;
  }
  async deleteJournalBySource(businessId: string, sourceId: string) {
    this.journals.set(businessId, (this.journals.get(businessId) || []).filter((j) => j.sourceId !== sourceId));
  }
  async listStockMovements(businessId: string) { return [...(this.movements.get(businessId) || [])]; }
  async saveStockMovement(businessId: string, movement: StockMovement) {
    const list = this.movements.get(businessId) || [];
    list.push(movement);
    this.movements.set(businessId, list);
    return movement;
  }
  async listBankAccounts() { return []; }
  async upsertPushToken(rec: DevicePushTokenRecord) { return rec; }
  async deactivatePushToken() {}
  async listActivePushTokensForBusiness() { return []; }
}

class Phase4ConcurrencyStore implements ConcurrencyStore {
  private seqs = new Map<string, SequenceRuleRecord>();
  private idems = new Map<string, IdempotencyRecord>();
  async allocateNextSequence(businessId: string, docType: DocSequenceCode, dateStr?: string) {
    const fy = computeIndianFY(dateStr);
    const key = `${businessId}:${docType}:${fy}`;
    const existing = this.seqs.get(key) || {
      id: `seq_${key}`, businessId, docType, financialYear: fy, prefix: docType, suffix: '', separator: '-', padding: 4, currentNumber: 0,
    };
    const nextNum = existing.currentNumber + 1;
    const updated = { ...existing, currentNumber: nextNum };
    this.seqs.set(key, updated);
    return { formattedNumber: formatSequenceNumber(updated, nextNum), sequenceNumber: nextNum, financialYear: fy };
  }
  async listSequences(businessId: string) { return Array.from(this.seqs.values()).filter((s) => s.businessId === businessId); }
  async updateSequenceRule(): Promise<SequenceRuleRecord> { throw new Error('unused'); }
  async getIdempotencyRecord(businessId: string, key: string) { return this.idems.get(`${businessId}:${key}`) || null; }
  async saveIdempotencyRecord(record: IdempotencyRecord) { this.idems.set(`${record.businessId}:${record.idempotencyKey}`, record); }
}

async function reqJson(server: http.Server, method: string, pathUrl: string, body?: any, headers: Record<string, string> = {}) {
  const addr = server.address() as any;
  const res = await fetch(`http://127.0.0.1:${addr.port}${pathUrl}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

describe('Phase 4: Rate, Line Total & GST Edge Cases (Desktop + Mobile + Backend Parity)', () => {
  const BIZ = 'biz_p4_gst_ka';
  const store = new Phase4RateGstStore();
  let server: http.Server;
  let tmpDir: string;

  const authHeaders = { Authorization: 'Bearer tok-p4', 'x-business-id': BIZ };

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p4-rate-'));
    const hsnRepo = new HsnRepository(path.join(tmpDir, 'hsn.db'));
    hsnRepo.upsertBatch([
      { code: '84807900', codeType: 'HSN', chapter: '84', heading: '8480', subheading: '848079', tariffItem: '84807900', description: 'Moulds', parentCode: '848079', effectiveFrom: '2017-07-01', effectiveTo: null, isActive: true, source: 'HSN_MSTR', datasetVersion: 'v1' },
      { code: '998314', codeType: 'SAC', chapter: '99', heading: '9983', subheading: '99831', tariffItem: '998314', description: 'Consulting', parentCode: '9983', effectiveFrom: '2017-07-01', effectiveTo: null, isActive: true, source: 'SAC_MSTR', datasetVersion: 'v1' },
    ]);

    // Seller is in KARNATAKA (29), NOT Maharashtra — tests must prove no "outside Maharashtra" assumption!
    store.profiles.set(BIZ, {
      id: BIZ,
      name: 'Bengaluru Toolings LLP',
      gstin: '29AAACB1234K1Z2',
      address: 'Peenya Industrial Area',
      state: 'Karnataka',
      phone: '9800000000',
      email: 'accounts@blru.example',
      bankName: 'ICICI',
      bankAccount: '998877',
      bankIFSC: 'ICIC0000001',
      bankBranch: 'Peenya',
    });
    store.accounts.set(BIZ, generateDefaultAccounts(BIZ));
    store.parties.set(BIZ, [
      { id: 'cust_ka', name: 'Mysuru Systems', phone: '9811111111', billingAddress: 'Mysuru', state: 'Karnataka', gstin: '29AAACM1111A1Z1', type: 'customer', openingBalance: 0, outstandingBalance: 0 },
      { id: 'cust_mh', name: 'Pune Polymers', phone: '9822222222', billingAddress: 'Pune', state: 'Maharashtra', gstin: '27AAACP2222B1Z2', type: 'customer', openingBalance: 0, outstandingBalance: 0 },
      { id: 'supp_gj', name: 'Ahmedabad Steels', phone: '9833333333', billingAddress: 'Ahmedabad', state: 'Gujarat', gstin: '24AAACA3333C1Z3', type: 'supplier', openingBalance: 0, outstandingBalance: 0 },
      { id: 'supp_ka', name: 'Tumkur Castings', phone: '9844444444', billingAddress: 'Tumkur', state: 'Karnataka', gstin: '29AAACT4444D1Z4', type: 'supplier', openingBalance: 0, outstandingBalance: 0 },
    ]);

    const service = new MobileSyncService(store, hsnRepo, new ConcurrencyService(new Phase4ConcurrencyStore()));
    const app = express();
    app.use(express.json());
    const tokenVerifier: TokenVerifier = async (token) => (token === 'tok-p4' ? { id: 'u_p4', email: 'u@blru.example' } : null);
    const membershipResolver: MembershipResolver = async () => ({ found: true, businessId: BIZ, role: 'owner', isActive: true });
    app.use('/api/mobile', createMobileSyncRouter({ mobileStore: store, hsnRepo, tokenVerifier, membershipResolver, mobileService: service }));
    await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()); });
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('1. Quantity + Line Total (Tax-Exclusive): 10 qty, Rs 5,000 taxable, 18% -> rate 500, GST 900, total 5,900', () => {
    const res = calculateGstDocument(
      [
        {
          id: 'l_spec',
          name: 'CNC Job Work',
          itemType: 'service',
          hsnCode: '',
          sacCode: '998314',
          qty: 10,
          unit: 'NOS',
          entryMode: 'line_total',
          enteredLineTotal: 5000,
          unitPrice: 9999, // ignored because entryMode === 'line_total' — zero update loop!
          discount: 0,
          discountType: 'percentage',
          gstRate: 18,
          taxInclusive: false,
        },
      ],
      { supplierState: 'Karnataka', supplierGstin: '29AAACB1234K1Z2', businessState: 'Karnataka', partyState: 'Karnataka' }
    );
    assert.equal(res.items[0].entryMode, 'line_total');
    assert.equal(res.items[0].enteredLineTotal, 5000);
    assert.equal(res.items[0].unitPrice, 500);
    assert.equal(res.taxableAmount, 5000);
    assert.equal(res.cgst, 450);
    assert.equal(res.sgst, 450);
    assert.equal(res.totalTax, 900);
    assert.equal(res.grandTotal, 5900);
  });

  it('2. Quantity + Line Total (Tax-Inclusive & non-terminating qty): 10 qty, Rs 5,900 incl., 18% -> taxable 5,000, GST 900, rate 590, total 5,900', () => {
    const incl = calculateGstDocument(
      [
        {
          id: 'l_inc',
          name: 'Mould Component',
          hsnCode: '84807900',
          qty: 10,
          unit: 'PCS',
          entryMode: 'line_total',
          enteredLineTotal: 5900,
          unitPrice: 0,
          discount: 0,
          discountType: 'percentage',
          gstRate: 18,
          taxInclusive: true,
        },
      ],
      { supplierState: 'Karnataka', supplierGstin: '29AAACB1234K1Z2', businessState: 'Karnataka', partyState: 'Maharashtra' }
    );
    assert.equal(incl.isInterstate, true);
    assert.equal(incl.items[0].unitPrice, 590); // tax-inclusive per-unit rate
    assert.equal(incl.taxableAmount, 5000);
    assert.equal(incl.igst, 900);
    assert.equal(incl.grandTotal, 5900);

    // Repeating decimal: 3 qty, 1,000 taxable exclusive, 18% -> taxable stays exact 1,000 (not 999.99)
    const rep = calculateGstDocument(
      [
        {
          id: 'l_rep',
          name: 'Fabrication Lot',
          hsnCode: '84807900',
          qty: 3,
          unit: 'PCS',
          entryMode: 'line_total',
          enteredLineTotal: 1000,
          unitPrice: 0,
          discount: 0,
          discountType: 'percentage',
          gstRate: 18,
          taxInclusive: false,
        },
      ],
      { supplierState: 'Karnataka', businessState: 'Karnataka', partyState: 'Karnataka' }
    );
    assert.equal(rep.items[0].unitPrice, 333.33);
    assert.equal(rep.taxableAmount, 1000);
    assert.equal(rep.cgst, 90);
    assert.equal(rep.sgst, 90);
    assert.equal(rep.grandTotal, 1180);
  });

  it('3. Tax-Inclusive Line Total with Fixed + Percentage Cess and Discount back-calculates cleanly', () => {
    // 10 qty * 500 taxable = 5000 taxable + 18% GST (900) + 10% Cess (500) + Rs 20/unit Cess (200) = 6600 inclusive
    const res = calculateGstDocument(
      [
        {
          id: 'l_cess',
          name: 'Demerit Goods',
          hsnCode: '84807900',
          qty: 10,
          unit: 'PCS',
          entryMode: 'line_total',
          enteredLineTotal: 6600,
          unitPrice: 0,
          discount: 0,
          discountType: 'percentage',
          gstRate: 18,
          cessRate: 10,
          cessFixedPerUnit: 20,
          taxInclusive: true,
        },
      ],
      { supplierState: 'Chandigarh', businessState: 'Chandigarh', partyState: 'Chandigarh' }
    );
    assert.equal(res.isUtgst, true);
    assert.equal(res.taxableAmount, 5000);
    assert.equal(res.cgst, 450);
    assert.equal(res.utgst, 450);
    assert.equal(res.sgst, 0);
    assert.equal(res.cess, 700);
    assert.equal(res.grandTotal, 6600);
  });

  it('4. Jurisdiction derives strictly from supplier GST registration, place of supply & transaction type (not "outside Maharashtra")', async () => {
    // A. Karnataka seller -> Maharashtra customer, counter delivery in Karnataka (explicit POS = Karnataka) -> Intrastate CGST+SGST!
    const counterSale = await reqJson(
      server,
      'POST',
      '/api/mobile/invoices',
      {
        type: 'Tax Invoice',
        partyId: 'cust_mh',
        placeOfSupply: 'Karnataka',
        date: '2026-12-10',
        items: [
          {
            name: 'Consulting Job',
            itemType: 'service',
            sacCode: '998314',
            qty: 10,
            entryMode: 'line_total',
            enteredLineTotal: 5000,
            gstRate: 18,
          },
        ],
      },
      { ...authHeaders, 'Idempotency-Key': 'p4-counter-ka' }
    );
    assert.equal(counterSale.status, 201);
    assert.equal(counterSale.json.invoice.items[0].unitPrice, 500);
    assert.equal(counterSale.json.invoice.taxableAmount, 5000);
    assert.equal(counterSale.json.invoice.cgst, 450);
    assert.equal(counterSale.json.invoice.sgst, 450);
    assert.equal(counterSale.json.invoice.igst, 0);
    assert.equal(counterSale.json.invoice.grandTotal, 5900);

    // B. Purchase Bill from Gujarat supplier (24) to Karnataka buyer (29) -> IGST!
    const purInter = await reqJson(
      server,
      'POST',
      '/api/mobile/invoices',
      {
        type: 'Purchase Invoice',
        partyId: 'supp_gj',
        date: '2026-12-11',
        items: [{ name: 'Alloy Rod', itemType: 'goods', hsnCode: '84807900', qty: 10, entryMode: 'line_total', enteredLineTotal: 5000, gstRate: 18 }],
      },
      { ...authHeaders, 'Idempotency-Key': 'p4-pur-gj' }
    );
    assert.equal(purInter.status, 201);
    assert.equal(purInter.json.invoice.igst, 900);
    assert.equal(purInter.json.invoice.cgst, 0);

    // C. Purchase Bill from Karnataka supplier (29) to Karnataka buyer (29) -> CGST+SGST!
    const purIntra = await reqJson(
      server,
      'POST',
      '/api/mobile/invoices',
      {
        type: 'Purchase Invoice',
        partyId: 'supp_ka',
        date: '2026-12-11',
        items: [{ name: 'Casting', itemType: 'goods', hsnCode: '84807900', qty: 10, entryMode: 'line_total', enteredLineTotal: 5000, gstRate: 18 }],
      },
      { ...authHeaders, 'Idempotency-Key': 'p4-pur-ka' }
    );
    assert.equal(purIntra.status, 201);
    assert.equal(purIntra.json.invoice.cgst, 450);
    assert.equal(purIntra.json.invoice.sgst, 450);
    assert.equal(purIntra.json.invoice.igst, 0);

    // D. Import Invoice -> always Interstate (IGST), never CGST+SGST even if states match!
    const imp = calculateGstDocument(
      [{ id: 'imp_1', name: 'Imported Mould', hsnCode: '84807900', qty: 1, unit: 'NOS', unitPrice: 10000, discount: 0, discountType: 'fixed', gstRate: 18 }],
      { supplierState: 'Karnataka', businessState: 'Karnataka', partyState: 'Karnataka', documentType: 'Import Invoice' }
    );
    assert.equal(imp.isInterstate, true);
    assert.equal(imp.igst, 1800);
    assert.equal(imp.cgst, 0);
  });

  it('5. Recalculates drafts only and never recalculates posted invoices', async () => {
    const draftInv: Invoice = {
      id: 'inv_draft_check',
      invoiceNumber: 'DRF-01',
      type: 'Tax Invoice',
      date: '2026-12-10',
      dueDate: '2026-12-10',
      partyId: 'cust_ka',
      partyType: 'customer',
      items: [],
      subtotal: 1000,
      discount: 0,
      taxableAmount: 1000,
      cgst: 90,
      sgst: 90,
      igst: 0,
      cess: 0,
      roundOff: 0,
      grandTotal: 1180,
      amountInWords: 'Rupees One Thousand One Hundred and Eighty Only',
      paymentMode: 'Credit',
      amountReceived: 0,
      balanceDue: 1180,
      paymentStatus: 'Unpaid',
      status: 'Draft',
      createdAt: '2026-12-10T00:00:00Z',
      updatedAt: '2026-12-10T00:00:00Z',
      auditTrail: [],
    };
    assert.equal(shouldRecalculateDocument(draftInv), true);

    const postedInv: Invoice = { ...draftInv, id: 'inv_posted_check', status: 'Active', subtotal: 5000, taxableAmount: 5000, cgst: 450, sgst: 450, grandTotal: 5900 };
    assert.equal(shouldRecalculateDocument(postedInv), false);

    // Stored historical figures must be returned verbatim without recomputation
    const preserved = calculationResultFromStoredInvoice(postedInv);
    assert.equal(preserved.taxableAmount, 5000);
    assert.equal(preserved.cgst, 450);
    assert.equal(preserved.sgst, 450);
    assert.equal(preserved.grandTotal, 5900);

    // Updating metadata on a posted invoice via PUT preserves historical tax figures verbatim
    const seededPosted: Invoice = {
      ...postedInv,
      invoiceMode: 'non_inventory',
      items: [
        {
          id: 'l_hist',
          itemId: '',
          name: 'Legacy Historical Line',
          itemType: 'service',
          hsnCode: '',
          sacCode: '998314',
          qty: 1,
          unit: 'NOS',
          entryMode: 'rate',
          unitPrice: 5000,
          discount: 0,
          discountType: 'percentage',
          taxableValue: 5000,
          gstRate: 18,
          cgst: 400, // historical legacy stored value (must NOT be recalculated when lines unchanged!)
          sgst: 400,
          igst: 0,
          total: 5800,
        },
      ],
      cgst: 400,
      sgst: 400,
      grandTotal: 5800,
      balanceDue: 5800,
      version: 1,
    };
    await store.saveInvoiceWithItems(BIZ, seededPosted);

    const metaUpdate = await reqJson(
      server,
      'PUT',
      `/api/mobile/invoices/${seededPosted.id}`,
      {
        type: 'Tax Invoice',
        partyId: 'cust_ka',
        notes: 'Updated courier reference only',
        version: 1,
        items: seededPosted.items,
      },
      authHeaders
    );
    assert.equal(metaUpdate.status, 200);
    assert.equal(metaUpdate.json.invoice.cgst, 400, 'Posted invoice stored CGST must remain locked');
    assert.equal(metaUpdate.json.invoice.sgst, 400, 'Posted invoice stored SGST must remain locked');
    assert.equal(metaUpdate.json.invoice.grandTotal, 5800, 'Posted invoice grandTotal must remain locked');
  });
});
