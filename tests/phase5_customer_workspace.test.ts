import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import http from 'node:http';
import { createApp } from '../server';
import { MembershipResolver, TokenVerifier } from '../server/auth/authMiddleware';
import { CustomerHierarchyStore } from '../server/services/customerHierarchyService';
import { AccountingHierarchyStore } from '../server/routes/accountingHierarchyRoutes';
import { buildHierarchicalLedger } from '../src/services/accounting/hierarchicalLedger';
import {
  CustomerBranch,
  CustomerGroup,
  CustomerGroupMember,
  HierarchicalParty,
  PartyContact,
  PartyGstRegistration,
} from '../src/types/hierarchy';
import { Invoice } from '../src/types';
import { JournalEntry, PaymentVoucher } from '../src/types/accounting';
import { ChequeRecord } from '../src/types/banking';
import { BusinessRole } from '../src/types/workspace';

class Phase5WorkspaceTestStore implements CustomerHierarchyStore, AccountingHierarchyStore {
  public parties = new Map<string, HierarchicalParty>();
  public groups = new Map<string, CustomerGroup>();
  public groupMembers: CustomerGroupMember[] = [];
  public branches = new Map<string, CustomerBranch>();
  public gstRegs = new Map<string, PartyGstRegistration>();
  public contacts = new Map<string, PartyContact>();
  public invoices: Invoice[] = [];
  public vouchers: PaymentVoucher[] = [];
  public journals: JournalEntry[] = [];
  public cheques: ChequeRecord[] = [];

  async listParties(businessId: string): Promise<HierarchicalParty[]> {
    return Array.from(this.parties.values()).filter((p) => p.businessId === businessId);
  }
  async getParty(businessId: string, partyId: string): Promise<HierarchicalParty | null> {
    const p = this.parties.get(partyId);
    return p && p.businessId === businessId ? { ...p } : null;
  }
  async createParty(businessId: string, party: HierarchicalParty): Promise<HierarchicalParty> {
    const saved = { ...party, businessId };
    this.parties.set(saved.id, saved);
    return { ...saved };
  }
  async updateParty(
    businessId: string,
    partyId: string,
    patch: Partial<HierarchicalParty>
  ): Promise<HierarchicalParty> {
    const cur = await this.getParty(businessId, partyId);
    if (!cur) throw new Error('Party not found');
    const updated = { ...cur, ...patch, businessId };
    this.parties.set(partyId, updated);
    return { ...updated };
  }
  async deleteParty(businessId: string, partyId: string): Promise<void> {
    const cur = await this.getParty(businessId, partyId);
    if (cur) this.parties.delete(partyId);
  }
  async countPartyInvoices(businessId: string, partyId: string): Promise<number> {
    return this.invoices.filter((i) => (i as any).businessId === businessId && i.partyId === partyId).length;
  }
  async countBranchInvoices(businessId: string, branchId: string): Promise<number> {
    return this.invoices.filter((i) => (i as any).businessId === businessId && i.branchId === branchId).length;
  }

  async listGroups(businessId: string): Promise<CustomerGroup[]> {
    return Array.from(this.groups.values()).filter((g) => g.businessId === businessId);
  }
  async getGroup(businessId: string, groupId: string): Promise<CustomerGroup | null> {
    const g = this.groups.get(groupId);
    return g && g.businessId === businessId ? { ...g } : null;
  }
  async createGroup(businessId: string, group: CustomerGroup): Promise<CustomerGroup> {
    const saved = { ...group, businessId };
    this.groups.set(saved.id, saved);
    return { ...saved };
  }
  async updateGroup(businessId: string, groupId: string, patch: Partial<CustomerGroup>): Promise<CustomerGroup> {
    const g = await this.getGroup(businessId, groupId);
    if (!g) throw new Error('Group not found');
    const updated = { ...g, ...patch, businessId };
    this.groups.set(groupId, updated);
    return { ...updated };
  }
  async listGroupMembers(businessId: string): Promise<CustomerGroupMember[]> {
    return this.groupMembers.filter((m) => m.businessId === businessId);
  }
  async addGroupMember(businessId: string, groupId: string, partyId: string): Promise<CustomerGroupMember> {
    const m: CustomerGroupMember = { id: `cgm_${Date.now()}`, businessId, groupId, partyId };
    this.groupMembers.push(m);
    return m;
  }
  async removeGroupMember(businessId: string, groupId: string, partyId: string): Promise<void> {
    this.groupMembers = this.groupMembers.filter(
      (m) => !(m.businessId === businessId && m.groupId === groupId && m.partyId === partyId)
    );
  }

  async listBranches(businessId: string, partyId?: string): Promise<CustomerBranch[]> {
    return Array.from(this.branches.values()).filter(
      (b) => b.businessId === businessId && (!partyId || b.partyId === partyId)
    );
  }
  async getBranch(businessId: string, branchId: string): Promise<CustomerBranch | null> {
    const b = this.branches.get(branchId);
    return b && b.businessId === businessId ? { ...b } : null;
  }
  async createBranch(businessId: string, branch: CustomerBranch): Promise<CustomerBranch> {
    const saved = { ...branch, businessId };
    this.branches.set(saved.id, saved);
    return { ...saved };
  }
  async updateBranch(businessId: string, branchId: string, patch: Partial<CustomerBranch>): Promise<CustomerBranch> {
    const b = await this.getBranch(businessId, branchId);
    if (!b) throw new Error('Branch not found');
    const updated = { ...b, ...patch, businessId };
    this.branches.set(branchId, updated);
    return { ...updated };
  }

  async listGstRegistrations(businessId: string, partyId?: string): Promise<PartyGstRegistration[]> {
    return Array.from(this.gstRegs.values()).filter(
      (r) => r.businessId === businessId && (!partyId || r.partyId === partyId)
    );
  }
  async findGstRegistrationByGstin(businessId: string, gstin: string): Promise<PartyGstRegistration | null> {
    return (
      Array.from(this.gstRegs.values()).find(
        (r) => r.businessId === businessId && r.gstin.toUpperCase() === gstin.toUpperCase()
      ) || null
    );
  }
  async getGstRegistration(businessId: string, regId: string): Promise<PartyGstRegistration | null> {
    const r = this.gstRegs.get(regId);
    return r && r.businessId === businessId ? { ...r } : null;
  }
  async createGstRegistration(businessId: string, reg: PartyGstRegistration): Promise<PartyGstRegistration> {
    const saved = { ...reg, businessId };
    this.gstRegs.set(saved.id, saved);
    return { ...saved };
  }
  async updateGstRegistration(
    businessId: string,
    regId: string,
    patch: Partial<PartyGstRegistration>
  ): Promise<PartyGstRegistration> {
    const r = await this.getGstRegistration(businessId, regId);
    if (!r) throw new Error('Reg not found');
    const updated = { ...r, ...patch, businessId };
    this.gstRegs.set(regId, updated);
    return { ...updated };
  }

  async listContacts(businessId: string, partyId?: string): Promise<PartyContact[]> {
    return Array.from(this.contacts.values()).filter(
      (c) => c.businessId === businessId && (!partyId || c.partyId === partyId)
    );
  }
  async getContact(businessId: string, contactId: string): Promise<PartyContact | null> {
    const c = this.contacts.get(contactId);
    return c && c.businessId === businessId ? { ...c } : null;
  }
  async createContact(businessId: string, contact: PartyContact): Promise<PartyContact> {
    const saved = { ...contact, businessId };
    this.contacts.set(saved.id, saved);
    return { ...saved };
  }
  async updateContact(businessId: string, contactId: string, patch: Partial<PartyContact>): Promise<PartyContact> {
    const c = await this.getContact(businessId, contactId);
    if (!c) throw new Error('Contact not found');
    const updated = { ...c, ...patch, businessId };
    this.contacts.set(contactId, updated);
    return { ...updated };
  }

  async listInvoices(businessId: string, partyId?: string): Promise<Invoice[]> {
    return this.invoices.filter(
      (i) => (i as any).businessId === businessId && (!partyId || i.partyId === partyId)
    );
  }
  async listPaymentVouchers(businessId: string, partyId?: string): Promise<PaymentVoucher[]> {
    return this.vouchers.filter(
      (v) => v.businessId === businessId && (!partyId || v.partyId === partyId)
    );
  }
  async listJournalEntries(businessId: string): Promise<JournalEntry[]> {
    return this.journals.filter((j) => j.businessId === businessId);
  }
  async listChequeRecords(businessId: string): Promise<ChequeRecord[]> {
    return this.cheques.filter((c: any) => !c.businessId || c.businessId === businessId);
  }
}

async function apiCall(
  server: http.Server,
  method: string,
  urlPath: string,
  body?: any,
  headers: Record<string, string> = {}
): Promise<{ status: number; json: any }> {
  const addr = server.address() as any;
  const res = await fetch(`http://127.0.0.1:${addr.port}${urlPath}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

describe('Phase 5: Customer Workspace, Strict ID Isolation & Dual-Role Reconciliation', () => {
  const BIZ_A = 'biz_p5_a';
  const BIZ_B = 'biz_p5_b';

  let server: http.Server;
  let store: Phase5WorkspaceTestStore;

  before(async () => {
    store = new Phase5WorkspaceTestStore();

    // Two distinct customers sharing the EXACT SAME commercial name ('Sharma Enterprises')
    await store.createParty(BIZ_A, {
      id: 'cust_a',
      businessId: BIZ_A,
      name: 'Sharma Enterprises',
      legalName: 'Sharma Enterprises Pvt Ltd',
      displayName: 'Sharma North',
      type: 'customer',
      dualRole: false,
      phone: '9820011111',
      billingAddress: 'Andheri East, Mumbai',
      state: 'Maharashtra',
      gstin: '27AABCS1429B1Z5',
      pan: 'AABCS1429B',
      openingBalance: 5000,
      openingBalanceType: 'debit',
      creditLimit: 50000,
      creditPeriodDays: 30,
      creditPolicy: 'child_independent',
      outstandingBalance: 16000,
      status: 'active',
    });

    await store.createParty(BIZ_A, {
      id: 'cust_b',
      businessId: BIZ_A,
      name: 'Sharma Enterprises', // Deliberate identical name to test zero name-leakage
      legalName: 'Sharma Traders LLP',
      displayName: 'Sharma South',
      type: 'customer',
      dualRole: true, // Dual-role counterparty: both customer and supplier!
      phone: '9820022222',
      billingAddress: 'Whitefield, Bengaluru',
      state: 'Karnataka',
      gstin: '29AADCS9999K1Z2',
      pan: 'AADCS9999K',
      openingBalance: 2000,
      openingBalanceType: 'debit',
      creditLimit: 40000,
      creditPeriodDays: 45,
      creditPolicy: 'child_independent',
      outstandingBalance: 5500,
      status: 'active',
    });

    // Branches for A and B
    await store.createBranch(BIZ_A, {
      id: 'br_a1',
      businessId: BIZ_A,
      partyId: 'cust_a',
      branchName: 'Andheri Warehouse',
      address: 'Plot 5, MIDC',
      state: 'Maharashtra',
      isDefault: true,
      isActive: true,
    });
    await store.createBranch(BIZ_A, {
      id: 'br_b1',
      businessId: BIZ_A,
      partyId: 'cust_b',
      branchName: 'BLR Depot',
      address: 'ITPL Road',
      state: 'Karnataka',
      isDefault: true,
      isActive: true,
    });

    await store.createGstRegistration(BIZ_A, {
      id: 'gst_a1',
      businessId: BIZ_A,
      partyId: 'cust_a',
      branchId: 'br_a1',
      gstin: '27AABCS1429B1Z5',
      registrationType: 'regular',
      stateCode: '27',
      status: 'active',
      isPrimary: true,
    });
    await store.createGstRegistration(BIZ_A, {
      id: 'gst_b1',
      businessId: BIZ_A,
      partyId: 'cust_b',
      branchId: 'br_b1',
      gstin: '29AADCS9999K1Z2',
      registrationType: 'regular',
      stateCode: '29',
      status: 'active',
      isPrimary: true,
    });

    // Customer A transactions:
    // Opening 5000 Dr + Inv A1 (11800, 1800 paid -> +10000) + Inv A2 branch br_a1 (5900, 0 paid) - Credit Note (900) - Receipt A (4000) = 16000 Dr
    store.invoices.push(
      {
        id: 'inv_a1',
        businessId: BIZ_A,
        invoiceNumber: 'INV-A-001',
        type: 'Tax Invoice',
        date: '2026-06-01',
        dueDate: '2026-07-01',
        partyId: 'cust_a',
        partyType: 'customer',
        gstRegistrationId: 'gst_a1',
        items: [],
        subtotal: 10000,
        discount: 0,
        taxableAmount: 10000,
        cgst: 900,
        sgst: 900,
        igst: 0,
        cess: 0,
        roundOff: 0,
        grandTotal: 11800,
        amountInWords: '',
        paymentMode: 'Credit',
        amountReceived: 1800,
        balanceDue: 10000,
        paymentStatus: 'Partial',
        status: 'Active',
        deleted: false,
        createdAt: '2026-06-01T10:00:00Z',
        updatedAt: '2026-06-01T10:00:00Z',
        auditTrail: [],
      } as any,
      {
        id: 'inv_a2',
        businessId: BIZ_A,
        invoiceNumber: 'INV-A-002',
        type: 'Tax Invoice',
        date: '2026-06-05',
        dueDate: '2026-07-05',
        partyId: 'cust_a',
        partyType: 'customer',
        branchId: 'br_a1',
        gstRegistrationId: 'gst_a1',
        items: [],
        subtotal: 5000,
        discount: 0,
        taxableAmount: 5000,
        cgst: 450,
        sgst: 450,
        igst: 0,
        cess: 0,
        roundOff: 0,
        grandTotal: 5900,
        amountInWords: '',
        paymentMode: 'Credit',
        amountReceived: 0,
        balanceDue: 5900,
        paymentStatus: 'Unpaid',
        status: 'Active',
        deleted: false,
        createdAt: '2026-06-05T10:00:00Z',
        updatedAt: '2026-06-05T10:00:00Z',
        auditTrail: [],
      } as any,
      {
        id: 'cn_a1',
        businessId: BIZ_A,
        invoiceNumber: 'CN-A-001',
        type: 'Credit Note',
        date: '2026-06-08',
        dueDate: '2026-06-08',
        partyId: 'cust_a',
        partyType: 'customer',
        items: [],
        subtotal: 900,
        discount: 0,
        taxableAmount: 900,
        cgst: 0,
        sgst: 0,
        igst: 0,
        cess: 0,
        roundOff: 0,
        grandTotal: 900,
        amountInWords: '',
        paymentMode: 'Credit',
        amountReceived: 0,
        balanceDue: 0,
        paymentStatus: 'Paid',
        status: 'Active',
        deleted: false,
        createdAt: '2026-06-08T10:00:00Z',
        updatedAt: '2026-06-08T10:00:00Z',
        auditTrail: [],
      } as any,
      // Customer B (dual-role): Sales +10000 - Purchase Bill -6000
      {
        id: 'inv_b1',
        businessId: BIZ_A,
        invoiceNumber: 'INV-B-001',
        type: 'Tax Invoice',
        date: '2026-06-02',
        dueDate: '2026-07-02',
        partyId: 'cust_b',
        partyType: 'customer',
        branchId: 'br_b1',
        gstRegistrationId: 'gst_b1',
        items: [],
        subtotal: 10000,
        discount: 0,
        taxableAmount: 10000,
        cgst: 0,
        sgst: 0,
        igst: 0,
        cess: 0,
        roundOff: 0,
        grandTotal: 10000,
        amountInWords: '',
        paymentMode: 'Credit',
        amountReceived: 0,
        balanceDue: 10000,
        paymentStatus: 'Unpaid',
        status: 'Active',
        deleted: false,
        createdAt: '2026-06-02T10:00:00Z',
        updatedAt: '2026-06-02T10:00:00Z',
        auditTrail: [],
      } as any,
      {
        id: 'pur_b1',
        businessId: BIZ_A,
        invoiceNumber: 'PUR-B-001',
        type: 'Purchase Invoice',
        date: '2026-06-04',
        dueDate: '2026-07-04',
        partyId: 'cust_b',
        partyType: 'supplier',
        branchId: 'br_b1',
        items: [],
        subtotal: 6000,
        discount: 0,
        taxableAmount: 6000,
        cgst: 0,
        sgst: 0,
        igst: 0,
        cess: 0,
        roundOff: 0,
        grandTotal: 6000,
        amountInWords: '',
        paymentMode: 'Credit',
        amountReceived: 0,
        balanceDue: 6000,
        paymentStatus: 'Unpaid',
        status: 'Active',
        deleted: false,
        createdAt: '2026-06-04T10:00:00Z',
        updatedAt: '2026-06-04T10:00:00Z',
        auditTrail: [],
      } as any
    );

    store.vouchers.push(
      {
        id: 'pv_a1',
        businessId: BIZ_A,
        voucherNumber: 'REC-A-001',
        type: 'payment_in',
        partyId: 'cust_a',
        partyName: 'Sharma Enterprises',
        date: '2026-06-10',
        paymentMode: 'UPI',
        amount: 4000,
        status: 'completed',
        createdAt: '2026-06-10T10:00:00Z',
      },
      {
        id: 'pv_b_in',
        businessId: BIZ_A,
        voucherNumber: 'REC-B-001',
        type: 'payment_in',
        partyId: 'cust_b',
        partyName: 'Sharma Enterprises',
        branchId: 'br_b1',
        date: '2026-06-11',
        paymentMode: 'Bank Transfer',
        amount: 3000,
        status: 'completed',
        createdAt: '2026-06-11T10:00:00Z',
      },
      {
        id: 'pv_b_out',
        businessId: BIZ_A,
        voucherNumber: 'PAY-B-001',
        type: 'payment_out',
        partyId: 'cust_b',
        partyName: 'Sharma Enterprises',
        branchId: 'br_b1',
        date: '2026-06-12',
        paymentMode: 'NEFT',
        amount: 2500,
        status: 'completed',
        createdAt: '2026-06-12T10:00:00Z',
      }
    );

    const tokenVerifier: TokenVerifier = async (token) => {
      if (token === 'owner-a') return { id: 'user-a', email: 'a@bazaarguru.in' };
      if (token === 'owner-b') return { id: 'user-b', email: 'b@bazaarguru.in' };
      return null;
    };
    const membershipResolver: MembershipResolver = async (userId, bizId) => {
      if (userId === 'user-a' && bizId === BIZ_A) {
        return { found: true, businessId: BIZ_A, role: 'owner' as BusinessRole, isActive: true };
      }
      if (userId === 'user-b' && bizId === BIZ_B) {
        return { found: true, businessId: BIZ_B, role: 'owner' as BusinessRole, isActive: true };
      }
      return { found: false, reason: 'NOT_FOUND' };
    };

    const app = createApp({
      hsnRepo: {} as any,
      tokenVerifier,
      membershipResolver,
      customerStore: store,
      accountingStore: store,
    });
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
  });

  after(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('Isolates Customer A from Customer B even with identical names, and rejects foreign branchId/gstRegistrationId', async () => {
    const authA = { Authorization: 'Bearer owner-a', 'x-business-id': BIZ_A };

    const wsA = await apiCall(server, 'GET', '/api/customers/cust_a/workspace', undefined, authA);
    assert.strictEqual(wsA.status, 200);
    assert.strictEqual(wsA.json.invoices.length, 3);
    assert.ok(wsA.json.invoices.every((i: any) => i.partyId === 'cust_a'));
    assert.strictEqual(wsA.json.paymentVouchers.length, 1);
    assert.strictEqual(wsA.json.paymentVouchers[0].id, 'pv_a1');

    // Branch switch for Customer A must return ONLY branch br_a1 documents
    const wsABranch = await apiCall(
      server,
      'GET',
      '/api/customers/cust_a/workspace?scope=branch&branchId=br_a1',
      undefined,
      authA
    );
    assert.strictEqual(wsABranch.status, 200);
    assert.strictEqual(wsABranch.json.invoices.length, 1);
    assert.strictEqual(wsABranch.json.invoices[0].id, 'inv_a2');
    assert.strictEqual(wsABranch.json.ledger.closingBalance, 5900);
    assert.strictEqual(wsABranch.json.ledger.closingBalanceType, 'Dr');

    // Foreign branch belonging to Customer B must be rejected with 403 BRANCH_PARTY_MISMATCH
    const tamperedBranchWs = await apiCall(
      server,
      'GET',
      '/api/customers/cust_a/workspace?branchId=br_b1',
      undefined,
      authA
    );
    assert.strictEqual(tamperedBranchWs.status, 403);
    assert.strictEqual(tamperedBranchWs.json.code, 'BRANCH_PARTY_MISMATCH');

    const tamperedGstWs = await apiCall(
      server,
      'GET',
      '/api/customers/cust_a/workspace?gstRegistrationId=gst_b1',
      undefined,
      authA
    );
    assert.strictEqual(tamperedGstWs.status, 403);
    assert.strictEqual(tamperedGstWs.json.code, 'GST_REG_PARTY_MISMATCH');

    const tamperedLedger = await apiCall(
      server,
      'GET',
      '/api/accounting/hierarchy/ledger/cust_a?scope=branch&branchId=br_b1',
      undefined,
      authA
    );
    assert.strictEqual(tamperedLedger.status, 403);
    assert.strictEqual(tamperedLedger.json.code, 'BRANCH_PARTY_MISMATCH');

    // Credit-check bugfix verification (previously checked req.params.partyId and always 404'd)
    const creditOk = await apiCall(
      server,
      'POST',
      '/api/accounting/hierarchy/credit-check',
      { partyId: 'cust_a', branchId: 'br_a1', amount: 1000 },
      authA
    );
    assert.strictEqual(creditOk.status, 200);
    assert.strictEqual(creditOk.json.allowed, true);
    assert.strictEqual(creditOk.json.currentOutstanding, 16000);

    const tamperedCredit = await apiCall(
      server,
      'POST',
      '/api/accounting/hierarchy/credit-check',
      { partyId: 'cust_a', branchId: 'br_b1', amount: 1000 },
      authA
    );
    assert.strictEqual(tamperedCredit.status, 403);
    assert.strictEqual(tamperedCredit.json.code, 'BRANCH_PARTY_MISMATCH');

    // Cross-business user blocked
    const crossBiz = await apiCall(
      server,
      'GET',
      '/api/customers/cust_a/workspace',
      undefined,
      { Authorization: 'Bearer owner-b', 'x-business-id': BIZ_A }
    );
    assert.strictEqual(crossBiz.status, 403);
  });

  it('Reconciles ledgers accurately for two test customers including dualRole party without duplicate records', async () => {
    const authA = { Authorization: 'Bearer owner-a', 'x-business-id': BIZ_A };

    // Customer A reconciliation: 5000 + 11800 - 1800 + 5900 - 900 - 4000 = 16000 Dr
    const wsA = await apiCall(server, 'GET', '/api/customers/cust_a/workspace', undefined, authA);
    assert.strictEqual(wsA.json.ledger.closingBalance, 16000);
    assert.strictEqual(wsA.json.ledger.closingBalanceType, 'Dr');
    assert.strictEqual(wsA.json.ledger.netReceivableSigned, 16000);

    // Customer B dualRole reconciliation: 2000 Dr + 10000 Sales (Dr) - 6000 Purchase (Cr) - 3000 Receipt (Cr) + 2500 PaymentOut (Dr) = 5500 Dr
    const wsB = await apiCall(server, 'GET', '/api/customers/cust_b/workspace', undefined, authA);
    assert.strictEqual(wsB.status, 200);
    assert.strictEqual(wsB.json.ledger.closingBalance, 5500);
    assert.strictEqual(wsB.json.ledger.closingBalanceType, 'Dr');
    assert.strictEqual(wsB.json.ledger.netReceivableSigned, 5500);

    // Direct hierarchical ledger agrees identically
    const directB = buildHierarchicalLedger({
      filter: { scope: 'entity', partyId: 'cust_b' },
      parties: await store.listParties(BIZ_A),
      branches: await store.listBranches(BIZ_A),
      invoices: store.invoices,
      vouchers: store.vouchers,
      journalEntries: [],
    });
    assert.strictEqual(directB.closingBalance, 5500);

    // Dual-role party appears under BOTH customer and supplier list filters without duplication
    const customersList = await apiCall(server, 'GET', '/api/customers?type=customer', undefined, authA);
    const suppliersList = await apiCall(server, 'GET', '/api/customers?type=supplier', undefined, authA);
    assert.ok(customersList.json.items.some((x: any) => x.party.id === 'cust_b'));
    assert.ok(suppliersList.json.items.some((x: any) => x.party.id === 'cust_b'));
  });

  it('Detects duplicate parties and name-linked/unlinked records non-destructively without merging', async () => {
    const authA = { Authorization: 'Bearer owner-a', 'x-business-id': BIZ_A };

    // Add a duplicate supplier + an unlinked walkin invoice inside BIZ_A
    await store.createParty(BIZ_A, {
      id: 'sup_dup_1',
      businessId: BIZ_A,
      name: 'Alpha Steel',
      type: 'supplier',
      dualRole: false,
      phone: '9911002233',
      billingAddress: 'Pune',
      state: 'Maharashtra',
      gstin: '27AAACA1111A1Z5',
      outstandingBalance: 0,
      status: 'active',
    });
    await store.createParty(BIZ_A, {
      id: 'cust_dup_1',
      businessId: BIZ_A,
      name: 'Alpha Steel',
      type: 'customer',
      dualRole: false,
      phone: '9911002233',
      billingAddress: 'Pune',
      state: 'Maharashtra',
      gstin: '27AAACA1111A1Z5',
      outstandingBalance: 0,
      status: 'active',
    });
    store.invoices.push({
      id: 'inv_unlinked',
      businessId: BIZ_A,
      invoiceNumber: 'INV-WALKIN-1',
      type: 'Tax Invoice',
      date: '2026-06-15',
      dueDate: '2026-06-15',
      partyId: 'walkin',
      partyName: 'Alpha Steel',
      partyType: 'customer',
      items: [],
      subtotal: 1000,
      discount: 0,
      taxableAmount: 1000,
      cgst: 0,
      sgst: 0,
      igst: 0,
      cess: 0,
      roundOff: 0,
      grandTotal: 1000,
      amountInWords: '',
      paymentMode: 'Cash',
      amountReceived: 1000,
      balanceDue: 0,
      paymentStatus: 'Paid',
      status: 'Active',
      deleted: false,
      createdAt: '2026-06-15T10:00:00Z',
      updatedAt: '2026-06-15T10:00:00Z',
      auditTrail: [],
    } as any);

    const repRes = await apiCall(server, 'GET', '/api/customers/duplicates-report', undefined, authA);
    assert.strictEqual(repRes.status, 200);
    const report = repRes.json.report;
    assert.strictEqual(report.autoMergedCount, 0);
    assert.ok(report.duplicatePartyGroups.some((g: any) => g.suggestedDualRole === true && g.requiresUserApproval === true));
    assert.ok(report.nameLinkedOrUnlinkedRecords.some((r: any) => r.recordId === 'inv_unlinked' && r.issueType === 'missing_or_placeholder_party_id'));

    // Confirm zero records were modified automatically
    assert.ok(store.parties.has('sup_dup_1'));
    assert.ok(store.parties.has('cust_dup_1'));
    assert.strictEqual(store.invoices.find((i) => i.id === 'inv_unlinked')?.partyId, 'walkin');
  });
});
