import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createApp } from '../server';
import { MembershipResolver, TokenVerifier } from '../server/auth/authMiddleware';
import { HsnRepository } from '../server/hsn/hsnRepository';
import { MobileSyncService, MobileSyncStore } from '../server/services/mobileSyncService';
import { InMemoryParityStore, ParityOperationsService } from '../server/services/parityOperationsService';
import { InMemoryBackupAdapter, BackupRestoreServerService } from '../server/services/backupRestoreServerService';
import { GstComplianceService, InMemoryGstComplianceStore } from '../server/services/gstComplianceService';
import { CustomerHierarchyStore } from '../server/services/customerHierarchyService';
import { AccountingHierarchyStore } from '../server/routes/accountingHierarchyRoutes';
import { ClientPortalStore, PortalStorageAdapter } from '../server/services/clientPortalService';
import { BusinessDirectoryStore, UserBusinessSummary } from '../server/routes/businessRoutes';
import type { BusinessProfile, Expense, Invoice, Item, Party, StockMovement } from '../src/types';
import type { Account, AccountingPeriod, JournalEntry, PaymentVoucher } from '../src/types/accounting';
import type { BankAccount } from '../src/types/banking';
import type { CustomerBranch, CustomerGroup, CustomerGroupMember, HierarchicalParty, PartyContact, PartyGstRegistration } from '../src/types/hierarchy';
import type { BusinessRole } from '../src/types/workspace';
import type {
  ClientBusinessAccess,
  ClientDocumentRecord,
  DocumentRequestRecord,
  PortalCommentRecord,
  PortalNotificationRecord,
  PortalTaskRecord,
  StaffClientAssignment,
} from '../src/types/portal';

const BIZ_A = '11111111-1111-4111-8111-11111111111a';
const BIZ_B = '22222222-2222-4222-8222-22222222222b';

const USER_A_OWNER = 'aaaa0001-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const USER_A_VIEWER = 'aaaa0002-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const USER_A_SALES = 'aaaa0003-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
const USER_A_CASHIER = 'aaaa0004-aaaa-4aaa-8aaa-aaaaaaaaaaa4';
const USER_A_ACCT = 'aaaa0005-aaaa-4aaa-8aaa-aaaaaaaaaaa5';
const USER_B_OWNER = 'bbbb0001-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const USER_B_CLIENT = 'bbbb0002-bbbb-4bbb-8bbb-bbbbbbbbbbb2';

class Phase2SyncMemoryStore implements MobileSyncStore {
  public profiles = new Map<string, { profile: BusinessProfile; settingsPayload: Record<string, any> | null }>();
  public parties = new Map<string, Party & { _biz: string }>();
  public items = new Map<string, Item & { _biz: string }>();
  public invoices = new Map<string, Invoice & { _biz: string }>();
  public expenses = new Map<string, Expense & { _biz: string }>();
  public vouchers = new Map<string, PaymentVoucher & { _biz: string }>();
  public accounts = new Map<string, Account[]>();
  public journals = new Map<string, JournalEntry & { _biz: string }>();
  public movements = new Map<string, StockMovement & { _biz: string }>();
  public periods = new Map<string, AccountingPeriod[]>();
  public signedDownloadCalls: Array<{ businessId: string; storagePath: string }> = [];

  async getBusinessProfile(businessId: string) {
    return this.profiles.get(businessId) || null;
  }
  async saveBusinessProfile(businessId: string, _ownerId: string, patch: Partial<BusinessProfile>, settingsPayload?: any) {
    const cur = this.profiles.get(businessId)?.profile || {
      id: businessId, name: 'Test', gstin: '', address: '', state: 'Maharashtra', phone: '', email: '', bankName: '', bankAccount: '', bankIFSC: '', bankBranch: '',
    };
    const next = { ...cur, ...patch, id: businessId };
    this.profiles.set(businessId, { profile: next, settingsPayload: settingsPayload ?? null });
    return next;
  }
  async listParties(businessId: string) {
    return Array.from(this.parties.values()).filter((p) => p._biz === businessId).map(({ _biz: _b, ...p }) => p);
  }
  async getParty(businessId: string, partyId: string) {
    const p = this.parties.get(partyId);
    if (!p || p._biz !== businessId) return null;
    const { _biz: _b, ...rest } = p;
    return rest;
  }
  async upsertParty(businessId: string, party: Party) {
    const existing = this.parties.get(party.id);
    if (existing && existing._biz !== businessId) {
      throw new Error('SECURITY VIOLATION: upsertParty overwrote another business!');
    }
    this.parties.set(party.id, { ...party, _biz: businessId });
    return party;
  }
  async deleteParty(businessId: string, partyId: string) {
    const p = this.parties.get(partyId);
    if (p && p._biz === businessId) this.parties.delete(partyId);
  }
  async listItems(businessId: string) {
    return Array.from(this.items.values()).filter((i) => i._biz === businessId).map(({ _biz: _b, ...i }) => i);
  }
  async getItem(businessId: string, itemId: string) {
    const it = this.items.get(itemId);
    if (!it || it._biz !== businessId) return null;
    const { _biz: _b, ...rest } = it;
    return rest;
  }
  async findItemByBarcode(businessId: string, code: string) {
    return (await this.listItems(businessId)).find((i) => i.barcode === code || i.sku === code) || null;
  }
  async upsertItem(businessId: string, item: Item) {
    const existing = this.items.get(item.id);
    if (existing && existing._biz !== businessId) {
      throw new Error('SECURITY VIOLATION: upsertItem overwrote another business!');
    }
    this.items.set(item.id, { ...item, _biz: businessId });
    return item;
  }
  async deleteItem(businessId: string, itemId: string) {
    const it = this.items.get(itemId);
    if (it && it._biz === businessId) this.items.delete(itemId);
  }
  async listInvoices(businessId: string) {
    return Array.from(this.invoices.values()).filter((i) => i._biz === businessId).map(({ _biz: _b, ...i }) => i);
  }
  async getInvoice(businessId: string, invoiceId: string) {
    const inv = this.invoices.get(invoiceId);
    if (!inv || inv._biz !== businessId) return null;
    const { _biz: _b, ...rest } = inv;
    return rest;
  }
  async saveInvoiceWithItems(businessId: string, inv: Invoice) {
    const existing = this.invoices.get(inv.id);
    if (existing && existing._biz !== businessId) {
      throw new Error('SECURITY VIOLATION: saveInvoiceWithItems overwrote another business!');
    }
    this.invoices.set(inv.id, { ...inv, _biz: businessId });
    return inv;
  }
  async deleteInvoice(businessId: string, invoiceId: string) {
    const inv = this.invoices.get(invoiceId);
    if (inv && inv._biz === businessId) this.invoices.delete(invoiceId);
  }
  async listExpenses(businessId: string) {
    return Array.from(this.expenses.values()).filter((e) => e._biz === businessId).map(({ _biz: _b, ...e }) => e);
  }
  async upsertExpense(businessId: string, expense: Expense) {
    const existing = this.expenses.get(expense.id);
    if (existing && existing._biz !== businessId) {
      throw new Error('SECURITY VIOLATION: upsertExpense overwrote another business!');
    }
    this.expenses.set(expense.id, { ...expense, _biz: businessId });
    return expense;
  }
  async deleteExpense(businessId: string, expenseId: string) {
    const ex = this.expenses.get(expenseId);
    if (ex && ex._biz === businessId) this.expenses.delete(expenseId);
  }
  async listPaymentVouchers(businessId: string) {
    return Array.from(this.vouchers.values()).filter((v) => v._biz === businessId).map(({ _biz: _b, ...v }) => v);
  }
  async savePaymentVoucher(businessId: string, voucher: PaymentVoucher) {
    this.vouchers.set(voucher.id, { ...voucher, _biz: businessId });
    return voucher;
  }
  async deletePaymentVoucher(businessId: string, voucherId: string) {
    const v = this.vouchers.get(voucherId);
    if (v && v._biz === businessId) this.vouchers.delete(voucherId);
  }
  async listAccounts(businessId: string) {
    return this.accounts.get(businessId) || [];
  }
  async listJournalEntries(businessId: string) {
    return Array.from(this.journals.values()).filter((j) => j._biz === businessId).map(({ _biz: _b, ...j }) => j);
  }
  async saveJournalEntry(businessId: string, entry: JournalEntry) {
    this.journals.set(entry.id, { ...entry, _biz: businessId });
    return entry;
  }
  async deleteJournalBySource(businessId: string, sourceId: string) {
    for (const [k, v] of this.journals.entries()) {
      if (v._biz === businessId && v.sourceId === sourceId) this.journals.delete(k);
    }
  }
  async listStockMovements(businessId: string) {
    return Array.from(this.movements.values()).filter((m) => m._biz === businessId).map(({ _biz: _b, ...m }) => m);
  }
  async saveStockMovement(businessId: string, m: StockMovement) {
    this.movements.set(m.id, { ...m, _biz: businessId });
    return m;
  }
  async listAccountingPeriods(businessId: string) {
    return this.periods.get(businessId) || [];
  }
  async listBankAccounts(): Promise<BankAccount[]> { return []; }
  async upsertPushToken(rec: any) { return rec; }
  async deactivatePushToken() {}
  async listActivePushTokensForBusiness() { return []; }
  async createSignedDocumentUpload(businessId: string, storagePath: string) {
    return { signedUrl: `https://signed.local/upload/${storagePath}`, token: 'tok', path: storagePath };
  }
  async createSignedDocumentDownload(businessId: string, storagePath: string) {
    this.signedDownloadCalls.push({ businessId, storagePath });
    return `https://signed.local/download/${storagePath}`;
  }
  async insertAuditEvent() {}
}

class Phase2CustomerStore implements CustomerHierarchyStore, AccountingHierarchyStore {
  public parties = new Map<string, HierarchicalParty>();
  public groups = new Map<string, CustomerGroup>();
  public groupMembers: CustomerGroupMember[] = [];
  public branches = new Map<string, CustomerBranch>();
  public gstRegs = new Map<string, PartyGstRegistration>();
  public contacts = new Map<string, PartyContact>();
  constructor(private readonly syncStore: Phase2SyncMemoryStore) {}
  async listParties(businessId: string) {
    return Array.from(this.parties.values()).filter((p) => p.businessId === businessId);
  }
  async getParty(businessId: string, partyId: string) {
    const p = this.parties.get(partyId);
    return p && p.businessId === businessId ? { ...p } : null;
  }
  async createParty(businessId: string, party: HierarchicalParty) {
    const rec = { ...party, businessId };
    this.parties.set(rec.id, rec);
    return rec;
  }
  async updateParty(businessId: string, partyId: string, patch: Partial<HierarchicalParty>) {
    const cur = await this.getParty(businessId, partyId);
    if (!cur) throw new Error('Party not found');
    const next = { ...cur, ...patch, businessId };
    this.parties.set(partyId, next);
    return next;
  }
  async deleteParty(businessId: string, partyId: string) {
    const cur = await this.getParty(businessId, partyId);
    if (cur) this.parties.delete(partyId);
  }
  async countPartyInvoices(businessId: string, partyId: string) {
    return (await this.syncStore.listInvoices(businessId)).filter((i) => i.partyId === partyId).length;
  }
  async countBranchInvoices() { return 0; }
  async listGroups(businessId: string) { return Array.from(this.groups.values()).filter((g) => g.businessId === businessId); }
  async getGroup(businessId: string, groupId: string) {
    const g = this.groups.get(groupId);
    return g && g.businessId === businessId ? { ...g } : null;
  }
  async createGroup(businessId: string, group: CustomerGroup) {
    const rec = { ...group, businessId };
    this.groups.set(rec.id, rec);
    return rec;
  }
  async updateGroup(businessId: string, groupId: string, patch: Partial<CustomerGroup>) {
    const g = await this.getGroup(businessId, groupId);
    if (!g) throw new Error('Group not found');
    const next = { ...g, ...patch, businessId };
    this.groups.set(groupId, next);
    return next;
  }
  async listGroupMembers(businessId: string) { return this.groupMembers.filter((m) => m.businessId === businessId); }
  async addGroupMember(businessId: string, groupId: string, partyId: string) {
    const member: CustomerGroupMember = { id: `cgm_${groupId}_${partyId}`, businessId, groupId, partyId };
    this.groupMembers.push(member);
    return member;
  }
  async removeGroupMember(businessId: string, groupId: string, partyId: string) {
    this.groupMembers = this.groupMembers.filter((m) => !(m.businessId === businessId && m.groupId === groupId && m.partyId === partyId));
  }
  async listBranches(businessId: string, partyId?: string) {
    return Array.from(this.branches.values()).filter((b) => b.businessId === businessId && (!partyId || b.partyId === partyId));
  }
  async getBranch(businessId: string, branchId: string) {
    const b = this.branches.get(branchId);
    return b && b.businessId === businessId ? { ...b } : null;
  }
  async createBranch(businessId: string, branch: CustomerBranch) {
    const rec = { ...branch, businessId };
    this.branches.set(rec.id, rec);
    return rec;
  }
  async updateBranch(businessId: string, branchId: string, patch: Partial<CustomerBranch>) {
    const b = await this.getBranch(businessId, branchId);
    if (!b) throw new Error('Branch not found');
    const next = { ...b, ...patch, businessId };
    this.branches.set(branchId, next);
    return next;
  }
  async listGstRegistrations(businessId: string, partyId?: string) {
    return Array.from(this.gstRegs.values()).filter((r) => r.businessId === businessId && (!partyId || r.partyId === partyId));
  }
  async findGstRegistrationByGstin(businessId: string, gstin: string) {
    return Array.from(this.gstRegs.values()).find((r) => r.businessId === businessId && r.gstin === gstin) || null;
  }
  async getGstRegistration(businessId: string, regId: string) {
    const r = this.gstRegs.get(regId);
    return r && r.businessId === businessId ? { ...r } : null;
  }
  async createGstRegistration(businessId: string, reg: PartyGstRegistration) {
    const rec = { ...reg, businessId };
    this.gstRegs.set(rec.id, rec);
    return rec;
  }
  async updateGstRegistration(businessId: string, regId: string, patch: Partial<PartyGstRegistration>) {
    const r = await this.getGstRegistration(businessId, regId);
    if (!r) throw new Error('GST registration not found');
    const next = { ...r, ...patch, businessId };
    this.gstRegs.set(regId, next);
    return next;
  }
  async listContacts(businessId: string, partyId?: string) {
    return Array.from(this.contacts.values()).filter((c) => c.businessId === businessId && (!partyId || c.partyId === partyId));
  }
  async getContact(businessId: string, contactId: string) {
    const c = this.contacts.get(contactId);
    return c && c.businessId === businessId ? { ...c } : null;
  }
  async createContact(businessId: string, contact: PartyContact) {
    const rec = { ...contact, businessId };
    this.contacts.set(rec.id, rec);
    return rec;
  }
  async updateContact(businessId: string, contactId: string, patch: Partial<PartyContact>) {
    const c = await this.getContact(businessId, contactId);
    if (!c) throw new Error('Contact not found');
    const next = { ...c, ...patch, businessId };
    this.contacts.set(contactId, next);
    return next;
  }
  async listInvoices(businessId: string) { return this.syncStore.listInvoices(businessId); }
  async listPaymentVouchers(businessId: string) { return this.syncStore.listPaymentVouchers(businessId); }
  async listJournalEntries(businessId: string) { return this.syncStore.listJournalEntries(businessId); }
}

class Phase2PortalStore implements ClientPortalStore {
  public accesses: ClientBusinessAccess[] = [];
  public docs: ClientDocumentRecord[] = [];
  public notifications: PortalNotificationRecord[] = [];
  async getBusinessName(bizId: string) { return bizId === BIZ_A ? 'Biz A' : 'Biz B'; }
  async resolveUserIdByEmail() { return null; }
  async listClientAccessForUser(userId: string) { return this.accesses.filter((a) => a.userId === userId); }
  async listClientAccessForBusiness(bizId: string) { return this.accesses.filter((a) => a.businessId === bizId); }
  async getActiveClientAccess(userId: string, bizId: string) {
    return this.accesses.find((a) => a.userId === userId && a.businessId === bizId && a.accessStatus === 'active') || null;
  }
  async upsertClientAccess(r: ClientBusinessAccess) { this.accesses.push(r); return r; }
  async revokeClientAccess() { return null; }
  async listStaffAssignments(): Promise<StaffClientAssignment[]> { return []; }
  async upsertStaffAssignment(a: StaffClientAssignment) { return a; }
  async removeStaffAssignment() {}
  async listRequests(): Promise<DocumentRequestRecord[]> { return []; }
  async getRequest() { return null; }
  async createRequest(r: DocumentRequestRecord) { return r; }
  async updateRequest(_b: string, _id: string, p: any) { return p; }
  async listDocuments(bizId: string) { return this.docs.filter((d) => d.businessId === bizId); }
  async getDocument(bizId: string, docId: string) { return this.docs.find((d) => d.businessId === bizId && d.id === docId) || null; }
  async createDocument(r: ClientDocumentRecord) { this.docs.push(r); return r; }
  async updateDocument(_b: string, _id: string, p: any) { return p; }
  async listTasks(): Promise<PortalTaskRecord[]> { return []; }
  async getTask() { return null; }
  async createTask(t: PortalTaskRecord) { return t; }
  async updateTask(_b: string, _id: string, p: any) { return p; }
  async listComments(): Promise<PortalCommentRecord[]> { return []; }
  async createComment(c: PortalCommentRecord) { return c; }
  async listNotifications(uid: string, bizId?: string) {
    return this.notifications.filter((n) => n.recipientUserId === uid && (!bizId || n.businessId === bizId));
  }
  async createNotificationIfNew(r: PortalNotificationRecord) { this.notifications.push(r); return { created: true, notification: r }; }
  async markNotificationRead(uid: string, nid: string, bizId?: string) {
    const found = this.notifications.find((n) => n.recipientUserId === uid && n.id === nid && (!bizId || n.businessId === bizId));
    if (!found) return null;
    found.isRead = true;
    return found;
  }
}

class Phase2BusinessDirectoryStore implements BusinessDirectoryStore {
  async listUserBusinesses(userId: string): Promise<UserBusinessSummary[]> {
    if (userId.startsWith('aaaa')) {
      return [{ businessId: BIZ_A, name: 'Business A Corp', role: 'owner', isOwner: true, isActiveContext: true }];
    }
    return [{ businessId: BIZ_B, name: 'Business B Secret Corp', role: 'owner', isOwner: true, isActiveContext: true }];
  }
  async createBusiness(): Promise<UserBusinessSummary> { throw new Error('Unused'); }
  async switchActiveBusiness(): Promise<UserBusinessSummary | null> { return null; }
}

describe('Phase 2 Gate: Permissions Matrix & Strict Cross-Business Isolation', () => {
  let server: http.Server;
  let baseUrl = '';
  let syncStore: Phase2SyncMemoryStore;
  let parityStore: InMemoryParityStore;
  let custStore: Phase2CustomerStore;
  let gstStore: InMemoryGstComplianceStore;
  let backupAdapter: InMemoryBackupAdapter;
  let portalStore: Phase2PortalStore;

  const memberships: Record<string, { businessId: string; role: BusinessRole }> = {
    [USER_A_OWNER]: { businessId: BIZ_A, role: 'owner' },
    [USER_A_VIEWER]: { businessId: BIZ_A, role: 'viewer' },
    [USER_A_SALES]: { businessId: BIZ_A, role: 'sales_staff' },
    [USER_A_CASHIER]: { businessId: BIZ_A, role: 'cashier' },
    [USER_A_ACCT]: { businessId: BIZ_A, role: 'accountant' },
    [USER_B_OWNER]: { businessId: BIZ_B, role: 'owner' },
  };

  const verifier: TokenVerifier = async (tok) => {
    if (!tok || tok === 'invalid') return null;
    return { id: tok, email: `${tok}@test.in` };
  };

  const resolver: MembershipResolver = async (userId, requestedBusinessId) => {
    const m = memberships[userId];
    if (!m) return { found: false, reason: 'NOT_FOUND' };
    if (requestedBusinessId && requestedBusinessId !== m.businessId) {
      return { found: false, reason: 'NOT_FOUND' };
    }
    return { found: true, businessId: m.businessId, role: m.role, isActive: true };
  };

  async function req(
    token: string,
    method: string,
    urlPath: string,
    body?: any,
    extraHeaders: Record<string, string> = {}
  ) {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...extraHeaders,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  }

  before(async () => {
    syncStore = new Phase2SyncMemoryStore();
    parityStore = new InMemoryParityStore();
    custStore = new Phase2CustomerStore(syncStore);
    gstStore = new InMemoryGstComplianceStore();
    backupAdapter = new InMemoryBackupAdapter(parityStore);
    portalStore = new Phase2PortalStore();
    const hsnRepo = new HsnRepository();
    const storageAdapter: PortalStorageAdapter = {
      async uploadObject() {},
      async createSignedUrl(p) { return `https://portal.signed/${p.storagePath}`; },
    };

    const mobileService = new MobileSyncService(syncStore, hsnRepo);
    const parityService = new ParityOperationsService(parityStore);
    const gstService = new GstComplianceService(gstStore, syncStore, hsnRepo);
    const backupService = new BackupRestoreServerService(backupAdapter, hsnRepo);

    // Seed Business A + Business B isolated records
    await syncStore.saveBusinessProfile(BIZ_A, USER_A_OWNER, { name: 'Alpha Biz', state: 'Maharashtra' });
    await syncStore.saveBusinessProfile(BIZ_B, USER_B_OWNER, { name: 'Beta Secret Biz', state: 'Karnataka' });

    await syncStore.upsertParty(BIZ_A, {
      id: 'pty_a_1', name: 'Alpha Buyer', type: 'customer', phone: '9000000001',
      billingAddress: 'Mumbai', state: 'Maharashtra', gstin: '', openingBalance: 0, outstandingBalance: 0,
    });
    await syncStore.upsertParty(BIZ_B, {
      id: 'pty_b_secret', name: 'Beta Confidential Client', type: 'customer', phone: '9999999999',
      billingAddress: 'Bangalore', state: 'Karnataka', gstin: '', openingBalance: 0, outstandingBalance: 50000,
    });
    await custStore.createParty(BIZ_B, {
      id: 'pty_b_secret', businessId: BIZ_B, name: 'Beta Confidential Client', type: 'customer',
      phone: '9999999999', billingAddress: 'Bangalore', state: 'Karnataka', outstandingBalance: 50000,
      creditPolicy: 'child_independent', status: 'active', isActive: true,
    });
    await custStore.createGroup(BIZ_B, { id: 'grp_b_1', businessId: BIZ_B, name: 'Beta Group', status: 'active' });

    await syncStore.upsertItem(BIZ_A, {
      id: 'itm_a_1', name: 'Alpha Soap', itemType: 'goods', hsnCode: '34011190',
      unit: 'PCS', unitPrice: 100, gstRate: 18, stockQty: 20, mrp: 120, purchasePrice: 60,
    });
    await syncStore.upsertItem(BIZ_B, {
      id: 'itm_b_secret', name: 'Beta Formula Secret', itemType: 'goods', hsnCode: '34011190',
      unit: 'PCS', unitPrice: 999, gstRate: 18, stockQty: 500, mrp: 1200, purchasePrice: 500,
    });

    await syncStore.saveInvoiceWithItems(BIZ_B, {
      id: 'inv_b_secret', invoiceNumber: 'INV-B-999', type: 'Tax Invoice', date: '2026-12-01', dueDate: '2026-12-31',
      partyId: 'pty_b_secret', partyType: 'customer',
      items: [], subtotal: 50000, discount: 0, taxableAmount: 50000, cgst: 0, sgst: 0, igst: 9000, cess: 0, roundOff: 0,
      grandTotal: 59000, amountInWords: '', paymentMode: 'Credit', amountReceived: 0, balanceDue: 59000,
      paymentStatus: 'Unpaid', status: 'Active', createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(), auditTrail: [],
    });
    await syncStore.upsertExpense(BIZ_B, {
      id: 'exp_b_secret', businessId: BIZ_B, category: 'Rent', date: '2026-12-05', amount: 25000,
      paymentMode: 'Bank Transfer', vendorName: 'Beta Landlord', description: 'HQ Rent', createdAt: new Date().toISOString(),
    });
    await syncStore.savePaymentVoucher(BIZ_B, {
      id: 'pv_b_secret', voucherNumber: 'REC-B-1', type: 'payment_in', date: '2026-12-06',
      partyId: 'pty_b_secret', partyName: 'Beta Confidential Client', amount: 1000, paymentMode: 'Cash',
      accountId: '1010', allocations: [], unallocatedAmount: 1000, journalEntryId: 'je_b', createdAt: new Date().toISOString(), status: 'completed',
    });

    await parityStore.upsertWarehouse(BIZ_B, {
      id: 'wh_b_secret', businessId: BIZ_B, name: 'Beta Vault', code: 'BV1', isDefault: true, isActive: true,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
    await parityStore.upsertBankAccount(BIZ_B, {
      id: 'bnk_b_secret', businessId: BIZ_B, accountName: 'Beta Treasury', bankName: 'HDFC',
      accountNumber: '999900001111', accountType: 'current', openingBalance: 100000, currentBalance: 100000,
      isDefault: true, isActive: true, createdAt: new Date().toISOString(),
    });
    await parityStore.upsertCheque(BIZ_B, {
      id: 'chq_b_secret', businessId: BIZ_B, chequeNumber: '777888', chequeDate: '2026-12-05',
      amount: 5000, partyName: 'Beta Payee', type: 'issued', bankName: 'HDFC', status: 'issued',
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });

    await gstStore.saveChallan(BIZ_B, {
      id: 'chln_b_secret', businessId: BIZ_B, financialYear: '2026-27', periodKey: '122026',
      challanDate: '2026-12-10', cpin: 'CPIN-B', paymentMode: 'online', totalAmount: 1000,
      igstTax: 1000, cgstTax: 0, sgstTax: 0, utgstTax: 0, cessTax: 0,
      igstInterest: 0, cgstInterest: 0, sgstInterest: 0, igstLateFee: 0, cgstLateFee: 0, sgstLateFee: 0,
      igstPenalty: 0, cgstPenalty: 0, sgstPenalty: 0, status: 'prepared',
    } as any);

    portalStore.accesses.push({
      id: 'cba_b_1', businessId: BIZ_B, userId: USER_B_CLIENT, clientEmail: 'clientb@test.in',
      clientName: 'Client B', accessRole: 'client_viewer', accessStatus: 'active', grantedBy: USER_B_OWNER,
      createdAt: new Date().toISOString(),
    });
    portalStore.docs.push({
      id: 'cdoc_b_secret', businessId: BIZ_B, uploadedBy: USER_B_CLIENT, uploaderRole: 'client',
      bucketId: 'client-portal-documents', storagePath: `${BIZ_B}/general/secret.pdf`,
      fileName: 'secret.pdf', mimeType: 'application/pdf', fileSizeBytes: 128, sha256Checksum: 'abc',
      versionNumber: 1, status: 'uploaded', virusScanStatus: 'not_configured', createdAt: new Date().toISOString(),
    });

    parityStore.parties.set(BIZ_A, [{
      id: 'pty_a_1', name: 'Alpha Buyer', type: 'customer', phone: '9000000001',
      billingAddress: 'Mumbai', state: 'Maharashtra', gstin: '', openingBalance: 0, outstandingBalance: 0,
    }]);
    parityStore.parties.set(BIZ_B, [{
      id: 'pty_b_secret', name: 'Beta Confidential Client', type: 'customer', phone: '9999999999',
      billingAddress: 'Bangalore', state: 'Karnataka', gstin: '', openingBalance: 0, outstandingBalance: 50000,
    }]);

    const app = createApp({
      hsnRepo,
      tokenVerifier: verifier,
      membershipResolver: resolver,
      businessStore: new Phase2BusinessDirectoryStore(),
      mobileStore: syncStore,
      mobileService,
      parityStore,
      parityService,
      gstStore,
      gstService,
      backupAdapter,
      backupService,
      customerStore: custStore,
      accountingStore: custStore,
      portalStore,
      portalStorage: storageAdapter,
    });

    server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('1. Rejects tenant context spoofing across x-business-id header, query string, and body', async () => {
    const spoofHeader = await req(USER_A_OWNER, 'GET', '/api/mobile/bootstrap', undefined, { 'x-business-id': BIZ_B });
    assert.strictEqual(spoofHeader.status, 403);
    assert.strictEqual(spoofHeader.json.code, 'TENANT_FORBIDDEN');

    const spoofQuery = await req(USER_A_OWNER, 'GET', `/api/mobile/bootstrap?businessId=${BIZ_B}`);
    assert.strictEqual(spoofQuery.status, 403);
    assert.strictEqual(spoofQuery.json.code, 'TENANT_FORBIDDEN');

    const conflictQueryHeader = await req(USER_A_OWNER, 'GET', `/api/mobile/bootstrap?businessId=${BIZ_B}`, undefined, { 'x-business-id': BIZ_A });
    assert.strictEqual(conflictQueryHeader.status, 400);
    assert.strictEqual(conflictQueryHeader.json.code, 'BUSINESS_CONTEXT_CONFLICT');
  });

  it('2. Refuses cross-business customer ID reads, updates, deletes & hierarchy queries (Business B untouched)', async () => {
    assert.strictEqual((await req(USER_A_OWNER, 'GET', '/api/customers/pty_b_secret')).status, 404);
    assert.strictEqual((await req(USER_A_OWNER, 'PATCH', '/api/customers/pty_b_secret', { name: 'Hacked' })).status, 404);
    assert.strictEqual((await req(USER_A_OWNER, 'DELETE', '/api/customers/pty_b_secret?mode=delete')).status, 404);
    assert.strictEqual((await req(USER_A_OWNER, 'POST', '/api/customers/groups/grp_b_1/members', { partyId: 'pty_a_1' })).status, 404);

    assert.strictEqual((await req(USER_A_OWNER, 'PUT', '/api/mobile/parties/pty_b_secret', { name: 'Hijacked', type: 'customer' })).status, 404);
    assert.strictEqual((await req(USER_A_OWNER, 'DELETE', '/api/mobile/parties/pty_b_secret')).status, 404);

    assert.strictEqual((await req(USER_A_OWNER, 'GET', '/api/accounting/hierarchy/ledger/pty_b_secret')).status, 404);
    assert.strictEqual((await req(USER_A_OWNER, 'GET', '/api/accounting/hierarchy/outstanding/pty_b_secret')).status, 404);

    const bParty = await syncStore.getParty(BIZ_B, 'pty_b_secret');
    assert.strictEqual(bParty?.name, 'Beta Confidential Client');
  });

  it('3. Refuses cross-business invoice, item & expense ID tampering across endpoints', async () => {
    assert.strictEqual((await req(USER_A_OWNER, 'PUT', '/api/mobile/invoices/inv_b_secret', { notes: 'tamper' })).status, 404);
    assert.strictEqual((await req(USER_A_OWNER, 'POST', '/api/mobile/invoices/inv_b_secret/cancel', { reason: 'hijack' })).status, 404);
    assert.strictEqual((await req(USER_A_OWNER, 'DELETE', '/api/mobile/invoices/inv_b_secret')).status, 404);

    assert.strictEqual((await req(USER_A_OWNER, 'PUT', '/api/mobile/items/itm_b_secret', { name: 'Tampered', itemType: 'goods', hsnCode: '34011190' })).status, 404);
    assert.strictEqual((await req(USER_A_OWNER, 'DELETE', '/api/mobile/items/itm_b_secret')).status, 404);

    assert.strictEqual((await req(USER_A_OWNER, 'PUT', '/api/mobile/expenses/exp_b_secret', { description: 'Tampered', amount: 1 })).status, 404);
    assert.strictEqual((await req(USER_A_OWNER, 'DELETE', '/api/mobile/expenses/exp_b_secret')).status, 404);

    assert.strictEqual((await syncStore.getInvoice(BIZ_B, 'inv_b_secret'))?.status, 'Active');
    assert.strictEqual((await syncStore.getItem(BIZ_B, 'itm_b_secret'))?.name, 'Beta Formula Secret');
    assert.strictEqual((await syncStore.listExpenses(BIZ_B)).length, 1);
  });

  it('4. Refuses cross-business payment allocations, voucher deletes & banking/godown operations', async () => {
    // Business A tries to pay & allocate against Business B's invoiceId
    const crossAlloc = await req(USER_A_OWNER, 'POST', '/api/mobile/payments', {
      partyId: 'pty_a_1', type: 'payment_in', amount: 500, paymentMode: 'Cash', invoiceId: 'inv_b_secret',
    });
    assert.strictEqual(crossAlloc.status, 404);
    assert.strictEqual(crossAlloc.json.code, 'INVOICE_NOT_FOUND');

    assert.strictEqual((await req(USER_A_OWNER, 'DELETE', '/api/mobile/payments/pv_b_secret')).status, 404);
    assert.strictEqual((await req(USER_A_OWNER, 'GET', '/api/operations/banking/reconciliation/bnk_b_secret')).status, 404);
    assert.strictEqual((await req(USER_A_OWNER, 'POST', '/api/operations/banking/cheques/chq_b_secret/bounce', { reason: 'hijack' })).status, 404);
    assert.strictEqual((await req(USER_A_OWNER, 'GET', '/api/operations/godowns/wh_b_secret/history')).status, 404);
    assert.strictEqual((await syncStore.listPaymentVouchers(BIZ_B)).length, 1);
  });

  it('5. Blocks cross-business attachment signed downloads, traversal & client portal documents', async () => {
    const directForeign = await req(USER_A_OWNER, 'POST', '/api/mobile/documents/sign-download', {
      storagePath: `${BIZ_B}/uploads/secret.pdf`,
    });
    assert.strictEqual(directForeign.status, 403);
    assert.strictEqual(directForeign.json.code, 'STORAGE_FORBIDDEN');

    const dotDotTraversal = await req(USER_A_OWNER, 'POST', '/api/mobile/documents/sign-download', {
      storagePath: `${BIZ_A}/../${BIZ_B}/uploads/secret.pdf`,
    });
    assert.strictEqual(dotDotTraversal.status, 403);

    const encodedTraversal = await req(USER_A_OWNER, 'POST', '/api/mobile/documents/sign-download', {
      storagePath: `${BIZ_A}/%2e%2e/${BIZ_B}/uploads/secret.pdf`,
    });
    assert.strictEqual(encodedTraversal.status, 403);

    const backslashTraversal = await req(USER_A_OWNER, 'POST', '/api/mobile/documents/sign-download', {
      storagePath: `${BIZ_A}\\..\\${BIZ_B}\\uploads\\secret.pdf`,
    });
    assert.strictEqual(backslashTraversal.status, 403);

    const portalDocCross = await req(USER_A_OWNER, 'GET', `/api/portal/${BIZ_B}/documents/cdoc_b_secret/signed-url`);
    assert.strictEqual(portalDocCross.status, 403);
    assert.strictEqual(syncStore.signedDownloadCalls.length, 0);
  });

  it('6. Isolates reports, GST workbench deletions & business backups (no cross-tenant leakage or foreign delete)', async () => {
    assert.strictEqual((await req(USER_A_OWNER, 'DELETE', '/api/gst/challans/chln_b_secret')).status, 404);
    assert.strictEqual((await gstStore.listChallans(BIZ_B)).length, 1);

    const exportA = await req(USER_A_OWNER, 'POST', '/api/backup/full/export', { format: 'json' });
    assert.strictEqual(exportA.status, 200);
    const exportedJson = exportA.json?.contentBase64
      ? Buffer.from(String(exportA.json.contentBase64), 'base64').toString('utf8')
      : JSON.stringify(exportA.json);
    assert.ok(exportedJson.includes('Alpha Buyer'));
    assert.ok(!exportedJson.includes('Beta Confidential Client'));
    assert.ok(!exportedJson.includes('pty_b_secret'));

    const backupCrossExport = await req(USER_A_OWNER, 'POST', '/api/backup/full/export', { format: 'json' }, { 'x-business-id': BIZ_B });
    assert.strictEqual(backupCrossExport.status, 403);

    const backupCrossRestore = await req(USER_A_OWNER, 'POST', '/api/backup/full/restore', { mode: 'replace_business' }, { 'x-business-id': BIZ_B });
    assert.strictEqual(backupCrossRestore.status, 403);

    const vybCrossInspect = await req(USER_A_OWNER, 'POST', '/api/backup/vyb/inspect', { contentBase64: '' }, { 'x-business-id': BIZ_B });
    assert.strictEqual(vybCrossInspect.status, 403);
  });

  it('7. Enforces fine-grained RBAC role permissions across viewer, sales_staff, cashier & accountant', async () => {
    // Viewer: read allowed on sales/reports, blocked on ALL mutations, exports, settings & backups
    assert.strictEqual((await req(USER_A_VIEWER, 'GET', '/api/mobile/bootstrap')).status, 200);
    assert.strictEqual((await req(USER_A_VIEWER, 'GET', '/api/operations/reports/pnl')).status, 200);
    assert.strictEqual((await req(USER_A_VIEWER, 'POST', '/api/customers', { name: 'Blocked' })).status, 403);
    assert.strictEqual((await req(USER_A_VIEWER, 'POST', '/api/mobile/invoices', { type: 'Tax Invoice' })).status, 403);
    assert.strictEqual((await req(USER_A_VIEWER, 'POST', '/api/mobile/payments', { amount: 10 })).status, 403);
    assert.strictEqual((await req(USER_A_VIEWER, 'PUT', '/api/workspace/snapshot', { data: {} })).status, 403);
    assert.strictEqual((await req(USER_A_VIEWER, 'POST', '/api/backup/full/export', { format: 'json' })).status, 403);
    assert.strictEqual((await req(USER_A_VIEWER, 'POST', '/api/backup/full/restore', {})).status, 403);

    // Sales Staff: blocked from Purchase Invoice, cancel sales, payments, journals, settings & backups
    assert.strictEqual((await req(USER_A_SALES, 'POST', '/api/mobile/invoices', { type: 'Purchase Invoice' })).status, 403);
    assert.strictEqual((await req(USER_A_SALES, 'POST', '/api/mobile/payments', { amount: 10 })).status, 403);
    assert.strictEqual((await req(USER_A_SALES, 'POST', '/api/operations/accounting/journals', {})).status, 403);
    assert.strictEqual((await req(USER_A_SALES, 'POST', '/api/backup/full/restore', {})).status, 403);

    // Cashier: blocked from manual journals, GST master overrides, reports export & backup restore
    assert.strictEqual((await req(USER_A_CASHIER, 'POST', '/api/operations/accounting/journals', {})).status, 403);
    assert.strictEqual((await req(USER_A_CASHIER, 'POST', '/api/gst/challans', {})).status, 403);
    assert.strictEqual((await req(USER_A_CASHIER, 'GET', '/api/gst/dashboard')).status, 403);
    assert.strictEqual((await req(USER_A_CASHIER, 'POST', '/api/backup/full/restore', {})).status, 403);

    // Accountant: allowed GST challans, accounting journals, report export, backup history/export; blocked from manage_settings restore
    assert.strictEqual((await req(USER_A_ACCT, 'GET', '/api/gst/dashboard')).status, 200);
    assert.strictEqual((await req(USER_A_ACCT, 'GET', '/api/backup/history')).status, 200);
    assert.strictEqual((await req(USER_A_ACCT, 'POST', '/api/backup/full/export', { format: 'json' })).status, 200);
    assert.strictEqual((await req(USER_A_ACCT, 'POST', '/api/backup/full/restore', {})).status, 403);
    assert.strictEqual((await req(USER_A_ACCT, 'PUT', '/api/mobile/settings', { profile: { name: 'X' } })).status, 403);
  });

  it('8. Verifies Phase 2 SQL RLS hardening migration for storage UUID guard & viewer portal isolation', () => {
    const sql = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/2026122102_phase2_permissions_and_rls_hardening.sql'),
      'utf8'
    );
    assert.ok(sql.includes('bg_storage_select_private'));
    assert.ok(sql.includes("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"));
    assert.ok(sql.includes('dreq_staff_write_policy'));
    assert.ok(sql.includes('ptsk_staff_write_policy'));
    assert.ok(sql.includes('cdoc_insert_policy'));
    assert.ok(sql.includes('pcmt_insert_policy'));
    assert.ok(sql.includes("public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'sales_manager', 'purchase_manager'])"));
  });
});
