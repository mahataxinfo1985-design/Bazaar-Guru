import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';
import { createApp } from '../server';
import { MembershipResolver, TokenVerifier } from '../server/auth/authMiddleware';
import { InMemoryParityStore, ParityOperationsService } from '../server/services/parityOperationsService';
import { InMemoryBackupAdapter, BackupRestoreServerService } from '../server/services/backupRestoreServerService';
import { ConcurrencyService, ConcurrencyStore, computeIndianFY } from '../server/services/concurrencyService';
import { MobileSyncService, MobileSyncStore } from '../server/services/mobileSyncService';
import { GstComplianceService, InMemoryGstComplianceStore } from '../server/services/gstComplianceService';
import { CustomerHierarchyStore } from '../server/services/customerHierarchyService';
import { AccountingHierarchyStore } from '../server/routes/accountingHierarchyRoutes';
import { HsnRepository } from '../server/hsn/hsnRepository';
import { parseAndImportVybArchive } from '../server/vyb/adapters/adapterRegistry';
import { decryptInvBakAuto, encryptInvBak } from '../packages/backup-crypto/index';
import { computeGstinCheckDigit } from '../packages/validation/index';
import { generateDefaultAccounts } from '../src/services/accounting/chartOfAccounts';
import { calculateGstDocument } from '../packages/business-rules/index';
import type { BusinessProfile, Expense, Invoice, Item, Party } from '../src/types';
import type { BankAccount, JournalEntry, PaymentVoucher } from '../src/types/accounting';
import type {
  CustomerBranch,
  CustomerGroup,
  CustomerGroupMember,
  HierarchicalParty,
  PartyContact,
  PartyGstRegistration,
} from '../src/types/hierarchy';
import type { BusinessRole } from '../src/types/workspace';

const BIZ_ID = '66666666-6666-4666-8666-666666666666';
const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const SALES_ID = '22222222-2222-4222-8222-222222222222';
const VIEWER_ID = '33333333-3333-4333-8333-333333333333';

function validGstin(base14: string): string {
  return `${base14}${computeGstinCheckDigit(base14)}`;
}

class Phase6CustomerStore implements CustomerHierarchyStore {
  public parties = new Map<string, HierarchicalParty>();
  public groups = new Map<string, CustomerGroup>();
  public groupMembers: CustomerGroupMember[] = [];
  public branches = new Map<string, CustomerBranch>();
  public gstRegs = new Map<string, PartyGstRegistration>();
  public contacts = new Map<string, PartyContact>();

  async listParties(businessId: string) {
    return Array.from(this.parties.values()).filter((p) => p.businessId === businessId);
  }
  async getParty(businessId: string, partyId: string) {
    const p = this.parties.get(partyId);
    return p && p.businessId === businessId ? { ...p } : null;
  }
  async createParty(businessId: string, party: HierarchicalParty) {
    const saved = { ...party, businessId };
    this.parties.set(saved.id, saved);
    return { ...saved };
  }
  async updateParty(businessId: string, partyId: string, patch: Partial<HierarchicalParty>) {
    const cur = await this.getParty(businessId, partyId);
    if (!cur) throw new Error('Party not found');
    const next = { ...cur, ...patch, businessId };
    this.parties.set(partyId, next);
    return { ...next };
  }
  async deleteParty(businessId: string, partyId: string) {
    const cur = await this.getParty(businessId, partyId);
    if (cur) this.parties.delete(partyId);
  }
  async countPartyInvoices() {
    return 0;
  }
  async countBranchInvoices() {
    return 0;
  }
  async listGroups(businessId: string) {
    return Array.from(this.groups.values()).filter((g) => g.businessId === businessId);
  }
  async getGroup(businessId: string, groupId: string) {
    const g = this.groups.get(groupId);
    return g && g.businessId === businessId ? { ...g } : null;
  }
  async createGroup(businessId: string, group: CustomerGroup) {
    const saved = { ...group, businessId };
    this.groups.set(saved.id, saved);
    return { ...saved };
  }
  async updateGroup(businessId: string, groupId: string, patch: Partial<CustomerGroup>) {
    const cur = await this.getGroup(businessId, groupId);
    if (!cur) throw new Error('Group not found');
    const next = { ...cur, ...patch, businessId };
    this.groups.set(groupId, next);
    return { ...next };
  }
  async listGroupMembers(businessId: string) {
    return this.groupMembers.filter((m) => m.businessId === businessId);
  }
  async addGroupMember(businessId: string, groupId: string, partyId: string) {
    const rec: CustomerGroupMember = { id: `cgm_${this.groupMembers.length + 1}`, businessId, groupId, partyId };
    this.groupMembers.push(rec);
    return rec;
  }
  async removeGroupMember(businessId: string, groupId: string, partyId: string) {
    this.groupMembers = this.groupMembers.filter(
      (m) => !(m.businessId === businessId && m.groupId === groupId && m.partyId === partyId)
    );
  }
  async listBranches(businessId: string, partyId?: string) {
    return Array.from(this.branches.values()).filter(
      (b) => b.businessId === businessId && (!partyId || b.partyId === partyId)
    );
  }
  async getBranch(businessId: string, branchId: string) {
    const b = this.branches.get(branchId);
    return b && b.businessId === businessId ? { ...b } : null;
  }
  async createBranch(businessId: string, branch: CustomerBranch) {
    const saved = { ...branch, businessId };
    this.branches.set(saved.id, saved);
    return { ...saved };
  }
  async updateBranch(businessId: string, branchId: string, patch: Partial<CustomerBranch>) {
    const cur = await this.getBranch(businessId, branchId);
    if (!cur) throw new Error('Branch not found');
    const next = { ...cur, ...patch, businessId };
    this.branches.set(branchId, next);
    return { ...next };
  }
  async listGstRegistrations(businessId: string, partyId?: string) {
    return Array.from(this.gstRegs.values()).filter(
      (r) => r.businessId === businessId && (!partyId || r.partyId === partyId)
    );
  }
  async findGstRegistrationByGstin(businessId: string, gstin: string) {
    const norm = gstin.trim().toUpperCase();
    return Array.from(this.gstRegs.values()).find((r) => r.businessId === businessId && r.gstin.toUpperCase() === norm) || null;
  }
  async getGstRegistration(businessId: string, regId: string) {
    const r = this.gstRegs.get(regId);
    return r && r.businessId === businessId ? { ...r } : null;
  }
  async createGstRegistration(businessId: string, reg: PartyGstRegistration) {
    const saved = { ...reg, businessId };
    this.gstRegs.set(saved.id, saved);
    return { ...saved };
  }
  async updateGstRegistration(businessId: string, regId: string, patch: Partial<PartyGstRegistration>) {
    const cur = await this.getGstRegistration(businessId, regId);
    if (!cur) throw new Error('Reg not found');
    const next = { ...cur, ...patch, businessId };
    this.gstRegs.set(regId, next);
    return { ...next };
  }
  async listContacts(businessId: string, partyId?: string) {
    return Array.from(this.contacts.values()).filter(
      (c) => c.businessId === businessId && (!partyId || c.partyId === partyId)
    );
  }
  async getContact(businessId: string, contactId: string) {
    const c = this.contacts.get(contactId);
    return c && c.businessId === businessId ? { ...c } : null;
  }
  async createContact(businessId: string, contact: PartyContact) {
    const saved = { ...contact, businessId };
    this.contacts.set(saved.id, saved);
    return { ...saved };
  }
  async updateContact(businessId: string, contactId: string, patch: Partial<PartyContact>) {
    const cur = await this.getContact(businessId, contactId);
    if (!cur) throw new Error('Contact not found');
    const next = { ...cur, ...patch, businessId };
    this.contacts.set(contactId, next);
    return { ...next };
  }
}

function buildMobileStore(parityStore: InMemoryParityStore): MobileSyncStore {
  const profiles = new Map<string, BusinessProfile>();
  return {
    getBusinessProfile: async (bizId) => {
      const existing = profiles.get(bizId);
      if (existing) return { profile: existing, settingsPayload: null };
      const p = await parityStore.getBusinessProfile(bizId);
      if (!p) return null;
      const bp: BusinessProfile = {
        id: bizId,
        name: p.name,
        legalName: p.name,
        gstin: p.gstin || '',
        address: 'MIDC Pune',
        state: p.state || 'Maharashtra',
        stateCode: '27',
        phone: '9876543210',
        email: '',
        bankName: 'SBI',
        bankAccount: '123456',
        bankIFSC: 'SBIN0000123',
        bankBranch: 'Pune',
        inventoryConfig: p.inventoryConfig,
      };
      profiles.set(bizId, bp);
      return { profile: bp, settingsPayload: null };
    },
    saveBusinessProfile: async (bizId, _ownerId, patch) => {
      const cur = profiles.get(bizId) || ({ id: bizId, name: 'My Business' } as BusinessProfile);
      const next: BusinessProfile = { ...cur, ...patch, id: bizId };
      profiles.set(bizId, next);
      parityStore.profiles.set(bizId, {
        name: next.name,
        gstin: next.gstin,
        state: next.state,
        inventoryConfig: next.inventoryConfig || { allowNegativeStock: false, nearExpiryDays: 30 },
      });
      return next;
    },
    listParties: (b) => parityStore.listParties(b),
    getParty: async (b, id) => (await parityStore.listParties(b)).find((p) => p.id === id) || null,
    upsertParty: async (b, party) => {
      const list = [...(parityStore.parties.get(b) || [])];
      const idx = list.findIndex((p) => p.id === party.id);
      if (idx >= 0) list[idx] = party;
      else list.unshift(party);
      parityStore.parties.set(b, list);
      return party;
    },
    listItems: (b) => parityStore.listItems(b),
    getItem: async (b, id) => (await parityStore.listItems(b)).find((i) => i.id === id) || null,
    findItemByBarcode: async (b, code) =>
      (await parityStore.listItems(b)).find((i) => i.barcode === code || i.sku === code) || null,
    upsertItem: (b, i) => parityStore.upsertItem(b, i),
    listInvoices: (b) => parityStore.listInvoices(b),
    getInvoice: async (b, id) => (await parityStore.listInvoices(b)).find((i) => i.id === id) || null,
    saveInvoiceWithItems: (b, inv) => parityStore.saveInvoice(b, inv),
    listExpenses: (b) => parityStore.listExpenses(b),
    upsertExpense: async (b, exp) => {
      const list = [...(parityStore.expenses.get(b) || [])];
      const idx = list.findIndex((e) => e.id === exp.id);
      if (idx >= 0) list[idx] = exp;
      else list.unshift(exp);
      parityStore.expenses.set(b, list);
      return exp;
    },
    listPaymentVouchers: (b) => parityStore.listPaymentVouchers(b),
    savePaymentVoucher: (b, v) => parityStore.savePaymentVoucher(b, v),
    listAccounts: async (b) => {
      const list = await parityStore.listAccounts(b);
      if (list.length > 0) return list;
      const defaults = generateDefaultAccounts(b);
      parityStore.accounts.set(b, defaults);
      return defaults;
    },
    listJournalEntries: (b) => parityStore.listJournalEntries(b),
    saveJournalEntry: (b, entry) => parityStore.saveJournalEntry(b, entry),
    listStockMovements: (b) => parityStore.listStockMovements(b),
    saveStockMovement: (b, m) => parityStore.saveStockMovement(b, m),
    listBankAccounts: (b) => parityStore.listBankAccounts(b),
    listAccountingPeriods: (b) => parityStore.listAccountingPeriods(b),
    listBatches: (b) => parityStore.listBatches(b),
    upsertPushToken: async (r) => r,
    deactivatePushToken: async () => {},
    listActivePushTokensForBusiness: async () => [],
  };
}

describe('Phase 6 Completion Gate: Desktop–Mobile Parity & Cross-Platform Workflows (A–E)', () => {
  const sellerGstin = validGstin('27AABCU9603R1Z');
  const buyerGstin = validGstin('27AAACB1234C1Z');
  const kaSupplierGstin = validGstin('29AAACS4455D1Z');

  let server: http.Server;
  let baseUrl = '';
  let parityStore: InMemoryParityStore;
  let customerStore: Phase6CustomerStore;
  let mobileStore: MobileSyncStore;
  let gstStore: InMemoryGstComplianceStore;

  const users: Record<string, { id: string; email: string; role: BusinessRole }> = {
    'tok-owner': { id: OWNER_ID, email: 'owner@p6.test', role: 'owner' },
    'tok-sales': { id: SALES_ID, email: 'sales@p6.test', role: 'sales_manager' },
    'tok-view': { id: VIEWER_ID, email: 'viewer@p6.test', role: 'viewer' },
  };

  async function api(method: string, routePath: string, token = 'tok-owner', body?: any) {
    const res = await fetch(`${baseUrl}${routePath}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'x-business-id': BIZ_ID,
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
    parityStore = new InMemoryParityStore();
    customerStore = new Phase6CustomerStore();
    mobileStore = buildMobileStore(parityStore);
    gstStore = new InMemoryGstComplianceStore();
    const backupAdapter = new InMemoryBackupAdapter(parityStore);

    parityStore.profiles.set(BIZ_ID, {
      name: 'DK India Rubber Works',
      gstin: sellerGstin,
      state: 'Maharashtra',
      inventoryConfig: { allowNegativeStock: false, nearExpiryDays: 30 },
    });

    const parentCustomer: HierarchicalParty = {
      id: 'party_cust_mh',
      businessId: BIZ_ID,
      name: 'Western Tyres LLP',
      type: 'customer',
      gstin: buyerGstin,
      billingAddress: 'Andheri West, Mumbai',
      state: 'Maharashtra',
      phone: '9822001122',
      email: 'ap@western.test',
      openingBalance: 0,
      openingBalanceType: 'debit',
      outstandingBalance: 0,
      status: 'active',
      isActive: true,
    };
    const kaSupplier: HierarchicalParty = {
      id: 'party_sup_ka',
      businessId: BIZ_ID,
      name: 'Bengaluru Polymers Pvt Ltd',
      type: 'supplier',
      gstin: kaSupplierGstin,
      billingAddress: 'Peenya, Bengaluru',
      state: 'Karnataka',
      phone: '9845001122',
      email: 'billing@bpoly.test',
      openingBalance: 0,
      openingBalanceType: 'credit',
      outstandingBalance: 0,
      status: 'active',
      isActive: true,
    };
    await customerStore.createParty(BIZ_ID, parentCustomer);
    await customerStore.createParty(BIZ_ID, kaSupplier);
    parityStore.parties.set(BIZ_ID, [parentCustomer as unknown as Party, kaSupplier as unknown as Party]);
    parityStore.accounts.set(BIZ_ID, generateDefaultAccounts(BIZ_ID));

    const itemRubber: Item = {
      id: 'item_mould',
      name: 'Precision Rubber Mould',
      itemType: 'goods',
      hsnCode: '84807900',
      unit: 'PCS',
      unitPrice: 1000,
      purchasePrice: 600,
      costPrice: 600,
      gstRate: 18,
      cess: 0,
      stockQty: 50,
      reorderLevel: 5,
    };
    await parityStore.upsertItem(BIZ_ID, itemRubber);

    const hsnRepo = new HsnRepository(':memory:');
    hsnRepo.upsertBatch([
      {
        code: '84807900',
        codeType: 'HSN',
        chapter: '84',
        heading: '8480',
        subheading: '848079',
        tariffItem: '84807900',
        description: 'Moulds for rubber or plastics',
        parentCode: '848079',
        effectiveFrom: '2017-07-01',
        effectiveTo: null,
        isActive: true,
        source: 'HSN_MSTR',
        datasetVersion: 'p6-test',
      },
      {
        code: '998314',
        codeType: 'SAC',
        chapter: '99',
        heading: '9983',
        subheading: '998314',
        tariffItem: null,
        description: 'IT design and consulting services',
        parentCode: '9983',
        effectiveFrom: '2017-07-01',
        effectiveTo: null,
        isActive: true,
        source: 'SAC_MSTR',
        datasetVersion: 'p6-test',
      },
    ]);

    let seqNo = 0;
    const idemMap = new Map<string, any>();
    const concurrencyStore: ConcurrencyStore = {
      allocateNextSequence: async (_b, docType, dateStr) => {
        seqNo += 1;
        const fy = computeIndianFY(dateStr);
        return {
          formattedNumber: `${docType}-${String(seqNo).padStart(4, '0')}`,
          sequenceNumber: seqNo,
          financialYear: fy,
        };
      },
      listSequences: async () => [],
      updateSequenceRule: async (_b, docType, fy, patch) => ({
        id: `seq_${docType}`,
        businessId: BIZ_ID,
        docType,
        financialYear: fy,
        prefix: patch.prefix || docType,
        suffix: '',
        separator: '-',
        padding: 4,
        currentNumber: seqNo,
      }),
      getIdempotencyRecord: async (b, k) => idemMap.get(`${b}:${k}`) || null,
      saveIdempotencyRecord: async (rec) => {
        idemMap.set(`${rec.businessId}:${rec.idempotencyKey}`, rec);
      },
    };

    const concurrencyService = new ConcurrencyService(concurrencyStore);
    const mobileService = new MobileSyncService(mobileStore, hsnRepo, concurrencyService);
    const parityService = new ParityOperationsService(parityStore, concurrencyService);
    const backupService = new BackupRestoreServerService(backupAdapter, hsnRepo);
    const gstService = new GstComplianceService(gstStore, mobileStore);

    const accountingStore: AccountingHierarchyStore = {
      listParties: (b) => customerStore.listParties(b),
      listBranches: (b) => customerStore.listBranches(b),
      listGroups: (b) => customerStore.listGroups(b),
      listGroupMembers: (b) => customerStore.listGroupMembers(b),
      listInvoices: (b) => parityStore.listInvoices(b),
      listPaymentVouchers: (b) => parityStore.listPaymentVouchers(b),
      listJournalEntries: (b) => parityStore.listJournalEntries(b),
    };

    const tokenVerifier: TokenVerifier = async (tok) =>
      users[tok] ? { id: users[tok].id, email: users[tok].email } : null;
    const membershipResolver: MembershipResolver = async (uid, biz) => {
      if ((biz || BIZ_ID) !== BIZ_ID) return { found: false, reason: 'NOT_FOUND' };
      const u = Object.values(users).find((x) => x.id === uid);
      if (!u) return { found: false, reason: 'NOT_FOUND' };
      return { found: true, businessId: BIZ_ID, role: u.role, isActive: true };
    };

    const app = createApp({
      hsnRepo,
      tokenVerifier,
      membershipResolver,
      parityStore,
      parityService,
      backupAdapter,
      backupService,
      mobileStore,
      mobileService,
      gstStore,
      gstService,
      customerStore,
      accountingStore,
    });

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as any;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('6.1 Profile, Party (dualRole/PAN/creditLimit), Expense (PoS/HSN/partial ITC) & Item field parity', async () => {
    const profRes = await api('PUT', '/api/mobile/settings', 'tok-owner', {
      profile: {
        name: 'DK India Rubber Works',
        legalName: 'DK India Rubber Works LLP',
        gstin: sellerGstin,
        state: 'Maharashtra',
        gstRegime: 'regular',
        defaultGstRate: 18,
        taxInclusiveDefault: false,
        ewayBillThreshold: 50000,
        logoUrl: 'data:image/png;base64,iVBORw0KGgo=',
        signatureUrl: 'data:image/png;base64,iVBORw0KGgo=',
      },
    });
    assert.equal(profRes.status, 200);
    assert.equal(profRes.data.profile.legalName, 'DK India Rubber Works LLP');
    assert.equal(profRes.data.profile.ewayBillThreshold, 50000);

    const partyRes = await api('POST', '/api/mobile/parties', 'tok-owner', {
      name: 'Dual Trade Co',
      type: 'customer',
      dualRole: true,
      pan: 'AABCU9603R',
      creditLimit: 75000,
      creditPeriodDays: 30,
      state: 'Maharashtra',
      phone: '9911223344',
    });
    assert.equal(partyRes.status, 201);
    assert.equal(partyRes.data.party.dualRole, true);
    assert.equal(partyRes.data.party.creditLimit, 75000);

    const expRes = await api('POST', '/api/mobile/expenses', 'tok-owner', {
      description: 'Plant Tooling Maintenance',
      category: 'Repairs & Maintenance',
      amount: 11800,
      gstAmount: 1800,
      cess: 100,
      hsnSacCode: '84807900',
      placeOfSupply: 'Maharashtra',
      vendorState: 'Maharashtra',
      itcEligibility: 'partial',
      paymentMode: 'Card',
      date: '2026-05-10',
    });
    assert.equal(expRes.status, 201);
    assert.equal(expRes.data.expense.itcEligibility, 'partial');
    assert.equal(expRes.data.expense.taxableAmount, 9900); // 11800 - 1800 - 100
    assert.equal(expRes.data.expense.placeOfSupply, 'Maharashtra');

    const itemRes = await api('POST', '/api/mobile/items', 'tok-owner', {
      name: 'Heavy O-Ring Kit',
      itemType: 'goods',
      hsnCode: '84807900',
      unit: 'BOX',
      unitPrice: 2500,
      purchasePrice: 1400,
      gstRate: 18,
      cess: 2,
      stockQty: 20,
      reorderLevel: 5,
      sku: 'ORING-01',
      barcode: '8901234567890',
    });
    assert.equal(itemRes.status, 201);
    assert.equal(itemRes.data.item.unit, 'BOX');
    assert.equal(itemRes.data.item.purchasePrice, 1400);
  });

  it('6.2 Customer Hierarchy CRUD + Sales Manager Party Ledger 200 OK (no 403) + Narration fallback', async () => {
    const branchRes = await api('POST', '/api/customers/party_cust_mh/branches', 'tok-owner', {
      branchName: 'Mumbai Depot',
      branchCode: 'BOM-01',
      address: 'Bhiwandi',
      state: 'Maharashtra',
      city: 'Thane',
      pincode: '421302',
    });
    assert.equal(branchRes.status, 201);
    assert.ok(branchRes.data.branch.id);

    const regRes = await api('POST', '/api/customers/party_cust_mh/gst-registrations', 'tok-owner', {
      gstin: validGstin('27AAACB1234C2Z'),
      branchId: branchRes.data.branch.id,
      legalName: 'Western Tyres LLP',
    });
    assert.equal(regRes.status, 201);

    const contactRes = await api('POST', '/api/customers/party_cust_mh/contacts', 'tok-owner', {
      contactName: 'Rohan Mehta',
      phone: '9820112233',
      designation: 'Finance Lead',
    });
    assert.equal(contactRes.status, 201);

    const grpRes = await api('POST', '/api/customers/groups', 'tok-owner', { name: 'OEM Distributors' });
    assert.equal(grpRes.status, 201);
    const assignRes = await api('POST', `/api/customers/groups/${grpRes.data.group.id}/members`, 'tok-owner', {
      partyId: 'party_cust_mh',
    });
    assert.equal(assignRes.status, 201);

    // Verify sales_manager is allowed to inspect customer ledger!
    const ledgerRes = await api('GET', '/api/accounting/hierarchy/ledger/party_cust_mh', 'tok-sales');
    assert.equal(ledgerRes.status, 200);
    assert.ok(Array.isArray(ledgerRes.data.ledger.entries));
  });

  it('6.3 Workflows A, B, C, D: Sales -> Purchase/RCM -> GSTR-2B Recon -> Returns -> Reports & Parity', async () => {
    // WORKFLOW A: Sales Tax Invoice (10 qty * 1000 - 100 discount = 9900 taxable + 18% GST = 11682)
    const saleRes = await api('POST', '/api/mobile/invoices', 'tok-owner', {
      type: 'Tax Invoice',
      date: '2026-05-12',
      partyId: 'party_cust_mh',
      partyName: 'Western Tyres LLP',
      placeOfSupplyState: 'Maharashtra',
      paymentMode: 'Credit',
      amountReceived: 0,
      items: [
        {
          id: 'l1',
          itemId: 'item_mould',
          name: 'Precision Rubber Mould',
          hsnCode: '84807900',
          qty: 10,
          unit: 'PCS',
          unitPrice: 1000,
          discount: 100,
          discountType: 'fixed',
          taxableValue: 9900,
          gstRate: 18,
          cgst: 891,
          sgst: 891,
          igst: 0,
          total: 11682,
        },
      ],
    });
    assert.equal(saleRes.status, 201);
    assert.ok(saleRes.data.invoice.invoiceNumber.startsWith('INV-'));

    // Sales Credit Note (Return of 1 qty => taxable 990 + 18% GST = 1168.2)
    const cnRes = await api('POST', '/api/mobile/invoices', 'tok-owner', {
      type: 'Credit Note',
      date: '2026-05-14',
      partyId: 'party_cust_mh',
      partyName: 'Western Tyres LLP',
      placeOfSupplyState: 'Maharashtra',
      paymentMode: 'Credit',
      amountReceived: 0,
      items: [
        {
          id: 'lcn1',
          itemId: 'item_mould',
          name: 'Precision Rubber Mould',
          hsnCode: '84807900',
          qty: 1,
          unit: 'PCS',
          unitPrice: 990,
          discount: 0,
          discountType: 'fixed',
          taxableValue: 990,
          gstRate: 18,
          cgst: 89.1,
          sgst: 89.1,
          igst: 0,
          total: 1168.2,
        },
      ],
    });
    assert.equal(cnRes.status, 201);

    // WORKFLOW B: Inter-State Purchase Invoice + Purchase Return (Workflow D)
    const purchRes = await api('POST', '/api/mobile/invoices', 'tok-owner', {
      type: 'Purchase Invoice',
      date: '2026-05-15',
      partyId: 'party_sup_ka',
      partyName: 'Bengaluru Polymers Pvt Ltd',
      referenceNumber: 'BP-INV-501',
      placeOfSupply: 'Maharashtra',
      paymentMode: 'Credit',
      amountReceived: 0,
      items: [
        {
          id: 'lp1',
          itemId: 'item_mould',
          name: 'Precision Rubber Mould',
          hsnCode: '84807900',
          qty: 20,
          unit: 'PCS',
          unitPrice: 600,
          discount: 0,
          discountType: 'fixed',
          taxableValue: 12000,
          gstRate: 18,
          cgst: 0,
          sgst: 0,
          igst: 2160,
          total: 14160,
        },
      ],
    });
    assert.equal(purchRes.status, 201);

    const prRes = await api('POST', '/api/mobile/invoices', 'tok-owner', {
      type: 'Purchase Return',
      date: '2026-05-16',
      partyId: 'party_sup_ka',
      partyName: 'Bengaluru Polymers Pvt Ltd',
      placeOfSupplyState: 'Maharashtra',
      paymentMode: 'Credit',
      amountReceived: 0,
      items: [
        {
          id: 'lpr1',
          itemId: 'item_mould',
          name: 'Precision Rubber Mould',
          hsnCode: '84807900',
          qty: 2,
          unit: 'PCS',
          unitPrice: 600,
          discount: 0,
          discountType: 'fixed',
          taxableValue: 1200,
          gstRate: 18,
          cgst: 0,
          sgst: 0,
          igst: 216,
          total: 1416,
        },
      ],
    });
    assert.equal(prRes.status, 201);

    // Verify Financial Reports exact schema fields consumed by Mobile `accounting-reports.tsx`
    const [bsRes, cfRes, tbRes, profRes] = await Promise.all([
      api('GET', '/api/operations/reports/balance_sheet?dateTo=2026-05-31'),
      api('GET', '/api/operations/reports/cash_flow?dateFrom=2026-05-01&dateTo=2026-05-31'),
      api('GET', '/api/operations/reports/trial?dateTo=2026-05-31'),
      api('GET', '/api/operations/reports/profitability?dateFrom=2026-05-01&dateTo=2026-05-31'),
    ]);
    assert.equal(bsRes.status, 200);
    assert.ok(bsRes.data.data.assets.cashAndBank !== undefined);
    assert.ok(bsRes.data.data.assets.accountsReceivable !== undefined);
    assert.ok(bsRes.data.data.assets.inventory !== undefined);
    assert.ok(bsRes.data.data.equity.totalEquity !== undefined);

    assert.equal(cfRes.status, 200);
    assert.ok(cfRes.data.data.openingCashAndBank !== undefined);
    assert.ok(cfRes.data.data.netCashChange !== undefined);
    assert.ok(cfRes.data.data.operatingActivities?.netCashFlow !== undefined);
    assert.ok(cfRes.data.data.closingCashAndBank !== undefined);

    assert.equal(tbRes.status, 200);
    assert.ok(Array.isArray(tbRes.data.data.rows));
    if (tbRes.data.data.rows.length > 0) {
      assert.ok(typeof tbRes.data.data.rows[0].debit === 'number');
      assert.ok(typeof tbRes.data.data.rows[0].credit === 'number');
    }

    assert.equal(profRes.status, 200);
    if (Array.isArray(profRes.data.data) && profRes.data.data.length > 0) {
      assert.ok(typeof profRes.data.data[0].grossMarginPercentage === 'number');
    }

    // Export Balance Sheet Excel binary (POST /api/operations/reports/:category/export)
    const xlsxRes = await api('POST', '/api/operations/reports/balance_sheet/export', 'tok-owner', {
      format: 'xlsx',
      filters: { dateTo: '2026-05-31' },
    });
    assert.equal(xlsxRes.status, 200);
    assert.ok(xlsxRes.data.contentBase64 && Buffer.from(xlsxRes.data.contentBase64, 'base64').length > 100);

    // WORKFLOW C: GSTR-2B Upload, Auto-Match & Export
    const gstr2bPayload = {
      data: {
        rtnprd: '052026',
        docdata: {
          b2b: [
            {
              ctin: kaSupplierGstin,
              trdnm: 'Bengaluru Polymers Pvt Ltd',
              inv: [
                {
                  inum: 'BP-INV-501',
                  dt: '15-05-2026',
                  val: 14160,
                  pos: '27',
                  itms: [{ itm_det: { txval: 12000, iamt: 2160, camt: 0, samt: 0, csamt: 0 } }],
                },
              ],
            },
          ],
        },
      },
    };
    const import2b = await api('POST', '/api/gst/gstr2b/import', 'tok-owner', {
      period: '2026-05',
      commit: true,
      fileName: 'gstr2b_052026.json',
      textContent: JSON.stringify(gstr2bPayload),
    });
    assert.equal(import2b.status, 200);
    assert.equal(import2b.data.batch.matchedCount, 1);

    const gstr2bXlsx = await api('GET', `/api/gst/gstr2b/batches/${import2b.data.batch.id}/export?format=xlsx`);
    assert.equal(gstr2bXlsx.status, 200);
    assert.ok(Buffer.isBuffer(gstr2bXlsx.data));

    // Confirm GSTR-3B reflects Sales - CN net liability & Purchase - PR net ITC
    const preview3b = await api('GET', '/api/gst/returns/preview/GSTR3B?period=2026-05&financialYear=2026-27');
    assert.equal(preview3b.status, 200);
    assert.equal(preview3b.data.data.table31.outwardTaxableOtherThanZeroNil.taxableValue, 8910); // 9900 - 990
    assert.equal(preview3b.data.data.table4.itcAvailable.allOtherItc.igst, 2160);
    assert.equal(preview3b.data.data.table4.itcReversed.purchaseReturnsAndReversals.igst, 216);
    assert.equal(preview3b.data.data.table4.netItcAvailable.igst, 1944); // 2160 - 216
  });

  it('6.4 Workflow E: Encrypted .invbak + .sha256 & Genuine .vyb Round-Trip with Zero Secret Leakage', async () => {
    const expPlainRes = await api('POST', '/api/backup/full/export', 'tok-owner', { format: 'json' });
    assert.equal(expPlainRes.status, 200);
    const jsonPayload = JSON.parse(Buffer.from(expPlainRes.data.contentBase64, 'base64').toString('utf8'));
    const rawStr = JSON.stringify(jsonPayload);
    assert.ok(!rawStr.includes('SUPABASE_SERVICE_ROLE_KEY') && !rawStr.includes('eyJhbGci'));

    // Encrypt with strong passphrase via shared @backup-crypto module (identical to Desktop & Mobile)
    const encResult = await encryptInvBak(jsonPayload, 'StrongPass@2026!');
    assert.ok(encResult.encryptedBytes.length > 64);
    assert.match(encResult.sha256Hex, /^[a-f0-9]{64}$/);
    const actualSha = crypto.createHash('sha256').update(encResult.encryptedBytes).digest('hex');
    assert.equal(actualSha, encResult.sha256Hex);

    const decResult = await decryptInvBakAuto(encResult.encryptedBytes, { passphrase: 'StrongPass@2026!' });
    assert.equal(decResult.payload.metadata.businessName, 'DK India Rubber Works');
    assert.ok(decResult.payload.data.invoices.length >= 4);

    // Restore round-trip in replace_all mode (confirmed: true required)
    const restoreRes = await api('POST', '/api/backup/full/restore', 'tok-owner', {
      mode: 'replace_all',
      confirmed: true,
      format: 'json',
      contentBase64: Buffer.from(JSON.stringify(decResult.payload), 'utf8').toString('base64'),
    });
    assert.equal(restoreRes.status, 200);
    assert.equal(restoreRes.data.success, true);

    // Genuine .vyb SQLite ZIP export + import round-trip
    const vybExp = await api('POST', '/api/backup/vyb/export', 'tok-owner', {
      data: jsonPayload.data,
      businessName: 'DK India Rubber Works',
    });
    assert.equal(vybExp.status, 200);
    assert.ok(Buffer.isBuffer(vybExp.data) && vybExp.data.subarray(0, 2).toString('utf8') === 'PK');
    const parsedVyb = await parseAndImportVybArchive(vybExp.data, BIZ_ID);
    assert.ok(parsedVyb.backupPayload.data.parties.length >= 2);
    assert.ok(parsedVyb.backupPayload.data.items.length >= 1);
  });

  it('6.5 Shared Calculator, Static Parity Gates & Migration Completeness Verification', () => {
    // Check calculateGstDocument works identically with invoiceDiscount prop (used by both Desktop & Mobile)
    const calc = calculateGstDocument(
      [
        {
          id: 'i1',
          name: 'Item',
          hsnCode: '84807900',
          qty: 2,
          unit: 'PCS',
          unitPrice: 1000,
          discount: 0,
          discountType: 'fixed',
          gstRate: 18,
        },
      ],
      {
        businessState: 'Maharashtra',
        partyState: 'Maharashtra',
        documentType: 'Tax Invoice',
        invoiceDiscount: 200,
      }
    );
    assert.equal(calc.taxableAmount, 1800);
    assert.equal(calc.cgst, 162);
    assert.equal(calc.sgst, 162);
    assert.equal(calc.grandTotal, 2124);

    // Verify Mobile settings screen removed legacy incompatible export button
    const mobileSettings = fs.readFileSync(
      path.resolve('apps/mobile/app/screens/settings.tsx'),
      'utf8'
    );
    assert.ok(!mobileSettings.includes('bazaar-guru-mobile-export-v1'));
    assert.ok(mobileSettings.includes('/screens/backup-manager'));
    assert.ok(mobileSettings.includes('ImagePicker'));

    // Verify api-client uses /signed-url & includes Phase 5/6 parity endpoints
    const apiClientSrc = fs.readFileSync(path.resolve('packages/api-client/index.ts'), 'utf8');
    assert.ok(!apiClientSrc.includes('/staff/documents/${encodeURIComponent(documentId)}/download'));
    assert.ok(apiClientSrc.includes('/signed-url'));
    assert.ok(apiClientSrc.includes('downloadGstBinary'));
    assert.ok(apiClientSrc.includes('listGstRegistrations'));

    // Verify Phase 6 additive migration exists cleanly without destructive statements
    const migSql = fs.readFileSync(
      path.resolve('supabase/migrations/2026122002_phase6_atomic_restore_and_parity.sql'),
      'utf8'
    );
    assert.ok(migSql.includes('restore_business_backup_atomic_v2'));
    assert.ok(migSql.includes('taxable_amount'));
    assert.ok(!/\bDROP TABLE\b|\bTRUNCATE\b/i.test(migSql));

    // Also confirm Mobile accounting-reports.tsx has no stale broken property names
    const mobReports = fs.readFileSync(
      path.resolve('apps/mobile/app/screens/accounting-reports.tsx'),
      'utf8'
    );
    assert.ok(!mobReports.includes('assets.currentAssets'));
    assert.ok(!mobReports.includes('liabilities.equity'));
    assert.ok(mobReports.includes('grossMarginPercentage'));
  });
});
