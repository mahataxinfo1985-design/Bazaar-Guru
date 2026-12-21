import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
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
import {
  BusinessInvitationRecord,
  BusinessMemberRecord,
  DeliveryStatus,
  InvitationMethod,
  InvitationStatus,
  TeamService,
  TeamServiceError,
  TeamStore,
} from '../server/services/teamService';
import { EmailProvider, InvitationEmailPayload, EmailDeliveryResult } from '../server/services/emailProvider';
import { getSupabaseAdmin } from '../server/lib/supabaseAdmin';
import { computeGstinCheckDigit } from '../packages/validation/index';
import { encryptInvBak, decryptInvBakAuto } from '../packages/backup-crypto/index';
import { calculateGstDocument as mobileCalcGst } from '../packages/business-rules/index';
import { calculateGstDocument as desktopCalcGst } from '../src/utils/gstEngine';
import { generateDefaultAccounts } from '../src/services/accounting/chartOfAccounts';
import { resolveMobileEnvironment } from '../apps/mobile/lib/env';
import type { BusinessProfile, Expense, Invoice, Item, Party } from '../src/types';
import type {
  CustomerBranch,
  CustomerGroup,
  CustomerGroupMember,
  HierarchicalParty,
  PartyContact,
  PartyGstRegistration,
} from '../src/types/hierarchy';
import type { BusinessRole } from '../src/types/workspace';

const BIZ_PRIMARY = '88888888-8888-4888-8888-888888888801';
const BIZ_ISOLATED_RESTORE = '88888888-8888-4888-8888-888888888802';
const BIZ_PERF = '88888888-8888-4888-8888-888888888803';

const OWNER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const INVITED_SALES_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const OUTSIDER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa9';

function validGstin(base14: string): string {
  return `${base14}${computeGstinCheckDigit(base14)}`;
}

class Phase8CustomerStore implements CustomerHierarchyStore {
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
    return (
      Array.from(this.gstRegs.values()).find(
        (r) => r.businessId === businessId && r.gstin.toUpperCase() === norm
      ) || null
    );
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

class Phase8TeamStore implements TeamStore {
  public businesses = new Map<string, { id: string; name: string; ownerId: string }>();
  public members: BusinessMemberRecord[] = [];
  public invitations: BusinessInvitationRecord[] = [];
  public audits: any[] = [];
  private lockQueue: Promise<any> = Promise.resolve();

  private withMutex<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lockQueue.then(fn, fn);
    this.lockQueue = run.catch(() => {});
    return run;
  }

  async getBusinessSummary(businessId: string) {
    return this.businesses.get(businessId) || null;
  }
  async listMembers(businessId: string) {
    return this.members.filter((m) => m.businessId === businessId);
  }
  async getMemberById(businessId: string, memberId: string) {
    return this.members.find((m) => m.businessId === businessId && m.id === memberId) || null;
  }
  async updateMemberRole(businessId: string, memberId: string, newRole: BusinessRole) {
    const m = await this.getMemberById(businessId, memberId);
    if (!m) throw new TeamServiceError(404, 'MEMBER_NOT_FOUND', 'Member not found');
    m.role = newRole;
    m.updatedAt = new Date().toISOString();
    return { ...m };
  }
  async revokeMember(businessId: string, memberId: string, actorId: string) {
    const m = await this.getMemberById(businessId, memberId);
    if (!m) throw new TeamServiceError(404, 'MEMBER_NOT_FOUND', 'Member not found');
    m.isActive = false;
    m.revokedAt = new Date().toISOString();
    m.revokedBy = actorId;
    return { ...m };
  }
  async listInvitations(businessId: string) {
    return this.invitations.filter((i) => i.businessId === businessId);
  }
  async getInvitationById(businessId: string, invitationId: string) {
    return this.invitations.find((i) => i.businessId === businessId && i.id === invitationId) || null;
  }
  async getInvitationByTokenHash(tokenHash: string) {
    return this.invitations.find((i) => i.tokenHash === tokenHash) || null;
  }
  async findPendingDuplicate(businessId: string, method: InvitationMethod, contactValue: string) {
    return (
      this.invitations.find(
        (i) =>
          i.businessId === businessId &&
          i.invitationMethod === method &&
          i.status === 'pending' &&
          i.invitedEmail?.toLowerCase() === contactValue.toLowerCase()
      ) || null
    );
  }
  async createInvitation(input: any): Promise<BusinessInvitationRecord> {
    const rec: BusinessInvitationRecord = {
      id: `inv_${crypto.randomUUID().slice(0, 8)}`,
      businessId: input.businessId,
      invitedBy: input.invitedBy,
      invitedName: input.invitedName,
      invitedEmail: input.invitedEmail,
      invitationMethod: input.invitationMethod,
      assignedRole: input.assignedRole,
      tokenHash: input.tokenHash,
      status: 'pending',
      deliveryStatus: 'pending',
      deliveryAttempts: 0,
      expiresAt: input.expiresAt,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.invitations.unshift(rec);
    return { ...rec };
  }
  async updateInvitationDelivery(
    invitationId: string,
    update: {
      deliveryStatus: DeliveryStatus;
      deliveryProvider?: string;
      deliveryError?: string | null;
      deliveryAttempts: number;
      lastSentAt?: string;
    }
  ) {
    const inv = this.invitations.find((i) => i.id === invitationId)!;
    inv.deliveryStatus = update.deliveryStatus;
    inv.deliveryProvider = update.deliveryProvider;
    inv.deliveryError = update.deliveryError;
    inv.deliveryAttempts = update.deliveryAttempts;
    if (update.lastSentAt) inv.lastSentAt = update.lastSentAt;
    return { ...inv };
  }
  async rotateInvitationToken(invitationId: string, newTokenHash: string, newExpiresAt: string) {
    const inv = this.invitations.find((i) => i.id === invitationId)!;
    inv.tokenHash = newTokenHash;
    inv.expiresAt = newExpiresAt;
    inv.status = 'pending';
    return { ...inv };
  }
  async markInvitationStatus(invitationId: string, status: InvitationStatus, extra?: { revokedBy?: string }) {
    const inv = this.invitations.find((i) => i.id === invitationId)!;
    inv.status = status;
    if (status === 'revoked') {
      inv.revokedAt = new Date().toISOString();
      inv.revokedBy = extra?.revokedBy;
    }
    return { ...inv };
  }
  async acceptInvitationAtomically(params: {
    tokenHash: string;
    userId: string;
    userEmail?: string;
    verifiedPhone?: string;
  }) {
    return this.withMutex(async () => {
      const inv = this.invitations.find((i) => i.tokenHash === params.tokenHash);
      if (!inv) throw new TeamServiceError(404, 'INVITATION_NOT_FOUND', 'Invitation not found.');
      if (inv.status !== 'pending') {
        throw new TeamServiceError(409, `INVITATION_${inv.status.toUpperCase()}`, `Invitation is ${inv.status}.`);
      }
      if (!params.userEmail || params.userEmail.trim().toLowerCase() !== inv.invitedEmail?.trim().toLowerCase()) {
        throw new TeamServiceError(403, 'IDENTITY_EMAIL_MISMATCH', 'Signed-in email does not match invite.');
      }
      inv.status = 'accepted';
      inv.acceptedAt = new Date().toISOString();
      inv.acceptedBy = params.userId;
      const existing = this.members.find(
        (m) => m.businessId === inv.businessId && m.userId === params.userId
      );
      if (existing) {
        existing.role = inv.assignedRole;
        existing.isActive = true;
        existing.revokedAt = undefined;
      } else {
        this.members.push({
          id: `mem_${crypto.randomUUID().slice(0, 8)}`,
          businessId: inv.businessId,
          userId: params.userId,
          email: params.userEmail,
          name: inv.invitedName || params.userEmail,
          role: inv.assignedRole,
          isActive: true,
          invitedBy: inv.invitedBy,
          createdAt: new Date().toISOString(),
        });
      }
      const b = this.businesses.get(inv.businessId);
      return {
        invitationId: inv.id,
        businessId: inv.businessId,
        businessName: b?.name || 'Workspace',
        assignedRole: inv.assignedRole,
      };
    });
  }
  async createPhoneChallenge(): Promise<any> {
    throw new Error('Disabled');
  }
  async getLatestActivePhoneChallenge() {
    return null;
  }
  async listRecentPhoneChallenges() {
    return [];
  }
  async updatePhoneChallenge() {}
  async hasVerifiedPhoneChallenge() {
    return false;
  }
  async recordAuditEvent(input: any) {
    this.audits.push({ ...input, createdAt: new Date().toISOString() });
  }
}

function createPhase8MobileStore(parityStore: InMemoryParityStore, customerStore: Phase8CustomerStore): MobileSyncStore {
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
        address: 'Industrial Estate Phase 2',
        state: p.state || 'Maharashtra',
        stateCode: '27',
        phone: '9822001100',
        email: 'accounts@phase8.test',
        bankName: 'HDFC Bank',
        bankAccount: '502000123456',
        bankIFSC: 'HDFC0000123',
        bankBranch: 'Andheri East',
        inventoryConfig: p.inventoryConfig,
      };
      profiles.set(bizId, bp);
      return { profile: bp, settingsPayload: null };
    },
    saveBusinessProfile: async (bizId, _ownerId, patch) => {
      const cur = profiles.get(bizId) || ({ id: bizId, name: 'Phase8 Enterprise' } as BusinessProfile);
      const invCfg = patch.inventoryConfig || cur.inventoryConfig || { allowNegativeStock: false, nearExpiryDays: 30, defaultValuationMethod: 'fifo' as const };
      const next: BusinessProfile = { ...cur, ...patch, id: bizId, inventoryConfig: invCfg };
      profiles.set(bizId, next);
      parityStore.profiles.set(bizId, {
        name: next.name,
        gstin: next.gstin,
        state: next.state,
        inventoryConfig: invCfg,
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
      if (!(await customerStore.getParty(b, party.id))) {
        await customerStore.createParty(b, {
          ...party,
          businessId: b,
          status: 'active',
          isActive: true,
        } as HierarchicalParty);
      }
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
    saveStockMovement: async (b, m) => {
      if (!m.warehouseId || m.warehouseId === 'wh_default') {
        const whs = await parityStore.listWarehouses(b);
        const def = whs.find((w) => w.isDefault) || whs[0];
        if (def) {
          return parityStore.saveStockMovement(b, { ...m, warehouseId: def.id });
        }
      }
      return parityStore.saveStockMovement(b, m);
    },
    listBankAccounts: (b) => parityStore.listBankAccounts(b),
    listWarehouses: (b) => parityStore.listWarehouses(b),
    listAccountingPeriods: (b) => parityStore.listAccountingPeriods(b),
    listBatches: (b) => parityStore.listBatches(b),
    upsertPushToken: async (r) => r,
    deactivatePushToken: async () => {},
    listActivePushTokensForBusiness: async () => [],
  };
}

describe('Phase 8 Final Regression, Parity, Security, Backup & Performance Suite', () => {
  const sellerGstin = validGstin('27AABCP8888Q1Z');
  const buyerGstin = validGstin('27AAACC1111A1Z');
  const kaSupGstin = validGstin('29AAACS2222B1Z');

  let server: http.Server;
  let baseUrl = '';
  let parityStore: InMemoryParityStore;
  let customerStore: Phase8CustomerStore;
  let teamStore: Phase8TeamStore;
  let mobileStore: MobileSyncStore;
  let gstStore: InMemoryGstComplianceStore;
  const sentEmails: InvitationEmailPayload[] = [];

  const users: Record<string, { id: string; email: string }> = {
    'tok-owner': { id: OWNER_ID, email: 'owner@phase8.test' },
    'tok-invitee': { id: INVITED_SALES_ID, email: 'sales.invitee@phase8.test' },
    'tok-outsider': { id: OUTSIDER_ID, email: 'outsider@other.test' },
  };

  async function api(
    method: string,
    routePath: string,
    token = 'tok-owner',
    body?: any,
    extraHeaders: Record<string, string> = {}
  ) {
    const res = await fetch(`${baseUrl}${routePath}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'x-business-id': BIZ_PRIMARY,
        'Content-Type': 'application/json',
        ...extraHeaders,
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
    customerStore = new Phase8CustomerStore();
    teamStore = new Phase8TeamStore();
    mobileStore = createPhase8MobileStore(parityStore, customerStore);
    gstStore = new InMemoryGstComplianceStore();
    const backupAdapter = new InMemoryBackupAdapter(parityStore);

    for (const [bid, name] of [
      [BIZ_PRIMARY, 'Phase8 Primary Mfg LLP'],
      [BIZ_ISOLATED_RESTORE, 'Phase8 Isolated Restore Sandbox'],
      [BIZ_PERF, 'Phase8 Benchmark 500x'],
    ]) {
      parityStore.profiles.set(bid, {
        name,
        gstin: sellerGstin,
        state: 'Maharashtra',
        inventoryConfig: { allowNegativeStock: false, nearExpiryDays: 30 },
      });
      parityStore.accounts.set(bid, generateDefaultAccounts(bid));
      teamStore.businesses.set(bid, { id: bid, name, ownerId: OWNER_ID });
      teamStore.members.push({
        id: `mem_owner_${bid.slice(-2)}`,
        businessId: bid,
        userId: OWNER_ID,
        email: 'owner@phase8.test',
        name: 'Primary Owner',
        role: 'owner',
        isActive: true,
        invitedBy: OWNER_ID,
        createdAt: new Date().toISOString(),
      });
    }

    const hsnRepo = new HsnRepository(':memory:');
    hsnRepo.upsertBatch([
      {
        code: '85044090',
        codeType: 'HSN',
        chapter: '85',
        heading: '8504',
        subheading: '850440',
        tariffItem: '85044090',
        description: 'Static converters & power modules',
        parentCode: '850440',
        effectiveFrom: '2017-07-01',
        effectiveTo: null,
        isActive: true,
        source: 'HSN_MSTR',
        datasetVersion: 'p8-test',
      },
      {
        code: '998314',
        codeType: 'SAC',
        chapter: '99',
        heading: '9983',
        subheading: '998314',
        tariffItem: null,
        description: 'IT design & implementation services',
        parentCode: '9983',
        effectiveFrom: '2017-07-01',
        effectiveTo: null,
        isActive: true,
        source: 'SAC_MSTR',
        datasetVersion: 'p8-test',
      },
    ]);

    const seqCounters = new Map<string, number>();
    const idemMap = new Map<string, any>();
    const concurrencyStore: ConcurrencyStore = {
      allocateNextSequence: async (bizId, docType, dateStr) => {
        const key = `${bizId}:${docType}`;
        const next = (seqCounters.get(key) || 0) + 1;
        seqCounters.set(key, next);
        return {
          formattedNumber: `${docType}-${String(next).padStart(4, '0')}`,
          sequenceNumber: next,
          financialYear: computeIndianFY(dateStr),
        };
      },
      listSequences: async () => [],
      updateSequenceRule: async (bizId, docType, fy, patch) => ({
        id: `seq_${docType}`,
        businessId: bizId,
        docType,
        financialYear: fy,
        prefix: patch.prefix || docType,
        suffix: '',
        separator: '-',
        padding: 4,
        currentNumber: seqCounters.get(`${bizId}:${docType}`) || 0,
      }),
      getIdempotencyRecord: async (b, k) => idemMap.get(`${b}:${k}`) || null,
      saveIdempotencyRecord: async (rec) => {
        idemMap.set(`${rec.businessId}:${rec.idempotencyKey}`, rec);
      },
    };

    const emailProvider: EmailProvider = {
      name: 'MockBrevoPhase8',
      isConfigured: () => true,
      sendInvitationEmail: async (payload: InvitationEmailPayload): Promise<EmailDeliveryResult> => {
        sentEmails.push(payload);
        return { ok: true, configured: true, provider: 'MockBrevoPhase8', messageId: `msg_${sentEmails.length}` };
      },
    };

    const concurrencyService = new ConcurrencyService(concurrencyStore);
    const mobileService = new MobileSyncService(mobileStore, hsnRepo, concurrencyService);
    const parityService = new ParityOperationsService(parityStore, concurrencyService);
    const backupService = new BackupRestoreServerService(backupAdapter, hsnRepo);
    const gstService = new GstComplianceService(gstStore, mobileStore);
    const teamService = new TeamService(teamStore, emailProvider);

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

    const membershipResolver: MembershipResolver = async (uid, bizId) => {
      const targetBiz = bizId || BIZ_PRIMARY;
      const member = teamStore.members.find(
        (m) => m.businessId === targetBiz && m.userId === uid && m.isActive
      );
      if (!member) return { found: false, reason: 'NOT_FOUND' };
      return { found: true, businessId: targetBiz, role: member.role, isActive: true };
    };

    const app = createApp({
      hsnRepo,
      tokenVerifier,
      membershipResolver,
      teamStore,
      emailProvider,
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

  it('8.1 Shared Desktop–Mobile GST & Accounting Business-Rule Engine produces identical numbers', () => {
    const scenarios = [
      {
        name: 'Intrastate CGST+SGST with discount + round-off',
        lines: [
          {
            id: '1',
            name: 'Converter',
            hsnCode: '85044090',
            qty: 3,
            unit: 'PCS',
            unitPrice: 1234.5,
            discount: 5,
            discountType: 'percentage' as const,
            gstRate: 18,
          },
        ],
        opts: {
          businessState: 'Maharashtra',
          partyState: 'Maharashtra',
          documentType: 'Tax Invoice' as const,
          invoiceDiscount: 50,
          applyRoundOff: true,
        },
      },
      {
        name: 'Union Territory UTGST (Chandigarh) + Cess',
        lines: [
          {
            id: '2',
            name: 'Lux Module',
            hsnCode: '85044090',
            qty: 2,
            unit: 'PCS',
            unitPrice: 5000,
            discount: 0,
            discountType: 'fixed' as const,
            gstRate: 28,
            cessRate: 1,
          },
        ],
        opts: {
          businessState: 'Chandigarh',
          partyState: 'Chandigarh',
          documentType: 'Tax Invoice' as const,
        },
      },
      {
        name: 'Interstate Reverse Charge Purchase',
        lines: [
          {
            id: '3',
            name: 'Consulting',
            hsnCode: '998314',
            qty: 1,
            unit: 'JOB',
            unitPrice: 10000,
            discount: 0,
            discountType: 'fixed' as const,
            gstRate: 18,
          },
        ],
        opts: {
          businessState: 'Maharashtra',
          partyState: 'Karnataka',
          documentType: 'Purchase Invoice' as const,
          reverseCharge: true,
        },
      },
    ];

    for (const sc of scenarios) {
      const desktopRes = desktopCalcGst(sc.lines, sc.opts);
      const mobileRes = mobileCalcGst(sc.lines, sc.opts);
      assert.deepEqual(mobileRes, desktopRes, `Mismatch in scenario: ${sc.name}`);
    }
  });

  it('8.2 End-to-End Business Workflows A–F (Setup -> Sales -> Purchase/Return -> Inventory Ops -> GST -> Balanced Books)', async () => {
    // --- Scenario A: Setup profile, banks, cash, godown, parties, goods + service items ---
    const profRes = await api('PUT', '/api/mobile/settings', 'tok-owner', {
      profile: {
        name: 'Phase8 Primary Mfg LLP',
        legalName: 'Phase8 Primary Mfg LLP',
        gstin: sellerGstin,
        state: 'Maharashtra',
        gstRegime: 'regular',
        defaultGstRate: 18,
        inventoryConfig: { allowNegativeStock: false, nearExpiryDays: 30 },
      },
    });
    assert.equal(profRes.status, 200);

    const bankRes = await api('POST', '/api/operations/banking/bank-accounts', 'tok-owner', {
      accountName: 'HDFC Current A/c',
      bankName: 'HDFC Bank',
      accountNumber: '502000123456',
      ifscCode: 'HDFC0000123',
      openingBalance: 100000,
    });
    assert.equal(bankRes.status, 201);

    const cashRes = await api('POST', '/api/operations/banking/cash-accounts', 'tok-owner', {
      accountName: 'Petty Cash Drawer',
      openingBalance: 15000,
    });
    assert.equal(cashRes.status, 201);

    const gdMain = await api('POST', '/api/operations/godowns', 'tok-owner', {
      name: 'Mumbai Main Warehouse',
      code: 'MUM-01',
      isDefault: true,
      state: 'Maharashtra',
    });
    const gdBranch = await api('POST', '/api/operations/godowns', 'tok-owner', {
      name: 'Pune Staging Godown',
      code: 'PUN-01',
      state: 'Maharashtra',
    });
    assert.equal(gdMain.status, 201);
    assert.equal(gdBranch.status, 201);

    const custRes = await api('POST', '/api/mobile/parties', 'tok-owner', {
      id: 'p8_cust',
      name: 'Western Infra Pvt Ltd',
      type: 'customer',
      gstin: buyerGstin,
      state: 'Maharashtra',
      phone: '9822112233',
    });
    const supRes = await api('POST', '/api/mobile/parties', 'tok-owner', {
      id: 'p8_sup',
      name: 'Karnataka Semiconductors',
      type: 'supplier',
      gstin: kaSupGstin,
      state: 'Karnataka',
      phone: '9845112233',
    });
    assert.equal(custRes.status, 201);
    assert.equal(supRes.status, 201);

    const goodsRes = await api('POST', '/api/mobile/items', 'tok-owner', {
      id: 'p8_item_conv',
      name: 'Static Converter 5kVA',
      itemType: 'goods',
      hsnCode: '85044090',
      unit: 'PCS',
      unitPrice: 2000,
      purchasePrice: 1200,
      gstRate: 18,
      stockQty: 40,
      warehouseId: gdMain.data.warehouse.id,
      reorderLevel: 5,
    });
    const svcRes = await api('POST', '/api/mobile/items', 'tok-owner', {
      id: 'p8_item_svc',
      name: 'Installation Commissioning',
      itemType: 'service',
      sacCode: '998314',
      unit: 'JOB',
      unitPrice: 1500,
      gstRate: 18,
    });
    assert.equal(goodsRes.status, 201);
    assert.equal(svcRes.status, 201);

    // --- Scenario B: Complete Sales Cycle (Invoice -> Stock decrement -> Partial & Final Payments -> Ledger -> Mobile Parity) ---
    const saleInvRes = await api('POST', '/api/mobile/invoices', 'tok-owner', {
      type: 'Tax Invoice',
      invoiceMode: 'inventory_linked',
      date: '2026-06-10',
      partyId: 'p8_cust',
      partyName: 'Western Infra Pvt Ltd',
      placeOfSupplyState: 'Maharashtra',
      paymentMode: 'Credit',
      amountReceived: 0,
      items: [
        {
          id: 'l_s1',
          itemId: 'p8_item_conv',
          name: 'Static Converter 5kVA',
          hsnCode: '85044090',
          qty: 5,
          unit: 'PCS',
          unitPrice: 2000,
          discount: 0,
          discountType: 'fixed',
          taxableValue: 10000,
          gstRate: 18,
          cgst: 900,
          sgst: 900,
          igst: 0,
          total: 11800,
        },
      ],
    });
    assert.equal(saleInvRes.status, 201);
    const saleInv = saleInvRes.data.invoice;
    assert.equal(saleInv.grandTotal, 11800);

    // Partial payment (6000) + Remaining payment (5800)
    const pay1 = await api('POST', '/api/mobile/payments', 'tok-owner', {
      partyId: 'p8_cust',
      type: 'payment_in',
      amount: 6000,
      paymentMode: 'Bank Transfer',
      date: '2026-06-12',
      invoiceId: saleInv.id,
    });
    const pay2 = await api('POST', '/api/mobile/payments', 'tok-owner', {
      partyId: 'p8_cust',
      type: 'payment_in',
      amount: 5800,
      paymentMode: 'UPI',
      date: '2026-06-13',
      invoiceId: saleInv.id,
    });
    assert.equal(pay1.status, 201);
    assert.equal(pay2.status, 201);

    const ledgerCust = await api('GET', '/api/accounting/hierarchy/ledger/p8_cust');
    assert.equal(ledgerCust.status, 200);
    assert.ok(ledgerCust.data.ledger.entries.length >= 2);

    // --- Scenario C: Purchase Cycle (Purchase -> Payment Out -> Purchase Return) ---
    const purchRes = await api('POST', '/api/mobile/invoices', 'tok-owner', {
      type: 'Purchase Invoice',
      invoiceMode: 'inventory_linked',
      date: '2026-06-14',
      partyId: 'p8_sup',
      partyName: 'Karnataka Semiconductors',
      referenceNumber: 'KS-9001',
      placeOfSupply: 'Maharashtra',
      paymentMode: 'Credit',
      amountReceived: 0,
      items: [
        {
          id: 'l_p1',
          itemId: 'p8_item_conv',
          name: 'Static Converter 5kVA',
          hsnCode: '85044090',
          qty: 10,
          unit: 'PCS',
          unitPrice: 1200,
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

    const paySup = await api('POST', '/api/mobile/payments', 'tok-owner', {
      partyId: 'p8_sup',
      type: 'payment_out',
      amount: 7000,
      paymentMode: 'NEFT',
      date: '2026-06-15',
      invoiceId: purchRes.data.invoice.id,
    });
    assert.equal(paySup.status, 201);

    const prRes = await api('POST', '/api/mobile/invoices', 'tok-owner', {
      type: 'Purchase Return',
      invoiceMode: 'inventory_linked',
      date: '2026-06-16',
      partyId: 'p8_sup',
      partyName: 'Karnataka Semiconductors',
      placeOfSupplyState: 'Maharashtra',
      paymentMode: 'Credit',
      amountReceived: 0,
      items: [
        {
          id: 'l_pr1',
          itemId: 'p8_item_conv',
          name: 'Static Converter 5kVA',
          hsnCode: '85044090',
          qty: 2,
          unit: 'PCS',
          unitPrice: 1200,
          discount: 0,
          discountType: 'fixed',
          taxableValue: 2400,
          gstRate: 18,
          cgst: 0,
          sgst: 0,
          igst: 432,
          total: 2832,
        },
      ],
    });
    assert.equal(prRes.status, 201);

    // --- Scenario D: Inventory Operations (Godown transfer + cancel + batch + stock adjust) ---
    const gdOverview = await api('GET', '/api/operations/godowns');
    assert.equal(gdOverview.status, 200);
    const sourceWarehouse =
      gdOverview.data.warehouses.find((w: any) =>
        (w.items || []).some((si: any) => si.itemId === 'p8_item_conv' && si.qty >= 2)
      ) || gdMain.data.warehouse;
    const destWarehouseId =
      sourceWarehouse.id === gdBranch.data.warehouse.id
        ? gdMain.data.warehouse.id
        : gdBranch.data.warehouse.id;

    const trfRes = await api('POST', '/api/operations/transfers', 'tok-owner', {
      sourceWarehouseId: sourceWarehouse.id,
      destinationWarehouseId: destWarehouseId,
      date: '2026-06-17',
      lines: [{ productId: 'p8_item_conv', quantity: 2 }],
    });
    assert.equal(trfRes.status, 201);

    const cancelTrf = await api(
      'POST',
      `/api/operations/transfers/${trfRes.data.transfer.id}/cancel`,
      'tok-owner',
      { reason: 'Phase8 reversal test' }
    );
    assert.equal(cancelTrf.status, 200);

    const batchRes = await api('POST', '/api/operations/batches', 'tok-owner', {
      productId: 'p8_item_conv',
      warehouseId: gdMain.data.warehouse.id,
      batchNumber: 'BATCH-P8-01',
      expiryDate: '2027-06-30',
      quantityReceived: 10,
      unitCost: 1200,
    });
    assert.equal(batchRes.status, 201);

    const adjRes = await api('POST', '/api/mobile/stock-adjustments', 'tok-owner', {
      itemId: 'p8_item_conv',
      type: 'adjustment_out',
      qty: 3,
      notes: 'Quality inspection sample',
    });
    assert.equal(adjRes.status, 201);
    // Starting 40 - 5 (sale) + 10 (purch) - 2 (PR) - 3 (adj) = 40
    assert.equal(adjRes.data.item.stockQty, 40);

    // --- Scenario E: GST Preparation (GSTR-1 + GSTR-2B recon + GSTR-3B) ---
    const gstr1 = await api('GET', '/api/gst/returns/preview/GSTR1?period=2026-06&financialYear=2026-27');
    assert.equal(gstr1.status, 200);

    const gstr2bRes = await api('POST', '/api/gst/gstr2b/import', 'tok-owner', {
      period: '2026-06',
      commit: true,
      fileName: 'gstr2b_062026.json',
      textContent: JSON.stringify({
        data: {
          rtnprd: '062026',
          docdata: {
            b2b: [
              {
                ctin: kaSupGstin,
                trdnm: 'Karnataka Semiconductors',
                inv: [
                  {
                    inum: 'KS-9001',
                    dt: '14-06-2026',
                    val: 14160,
                    pos: '27',
                    itms: [{ itm_det: { txval: 12000, iamt: 2160, camt: 0, samt: 0, csamt: 0 } }],
                  },
                ],
              },
            ],
          },
        },
      }),
    });
    assert.equal(gstr2bRes.status, 200);
    assert.equal(gstr2bRes.data.batch.matchedCount, 1);

    const gstr3b = await api('GET', '/api/gst/returns/preview/GSTR3B?period=2026-06&financialYear=2026-27');
    assert.equal(gstr3b.status, 200);
    assert.equal(gstr3b.data.data.table31.outwardTaxableOtherThanZeroNil.taxableValue, 10000);
    assert.equal(gstr3b.data.data.table4.netItcAvailable.igst, 1728); // 2160 - 432 PR

    // --- Scenario F: Expenses, Manual JV, Reversal & Balanced Financial Statements ---
    const expRes = await api('POST', '/api/mobile/expenses', 'tok-owner', {
      description: 'Factory Electricity June',
      category: 'Utilities',
      amount: 3540,
      gstAmount: 540,
      hsnSacCode: '998314',
      placeOfSupply: 'Maharashtra',
      paymentMode: 'Bank Transfer',
      date: '2026-06-18',
    });
    assert.equal(expRes.status, 201);

    const acctRes = await api('GET', '/api/operations/accounting/accounts');
    assert.equal(acctRes.status, 200);
    const accts: Array<{ id: string; code: string; name: string }> = acctRes.data.accounts;
    const expAcct = accts.find((a) => a.code === '6010' || a.code === '6050') || accts[0];
    const apAcct = accts.find((a) => a.code === '2010') || accts[1];

    const jvCreate = await api('POST', '/api/operations/accounting/journals', 'tok-owner', {
      date: '2026-06-19',
      narration: 'Accrual provision for audit fee',
      status: 'posted',
      lines: [
        { accountId: expAcct.id, accountCode: expAcct.code, accountName: expAcct.name, debit: 5000, credit: 0 },
        { accountId: apAcct.id, accountCode: apAcct.code, accountName: apAcct.name, debit: 0, credit: 5000 },
      ],
    });
    assert.equal(jvCreate.status, 201);
    const jvRev = await api(
      'POST',
      `/api/operations/accounting/journals/${jvCreate.data.journal.id}/reverse`,
      'tok-owner',
      { reason: 'Reversed accrual' }
    );
    assert.equal(jvRev.status, 200);

    const [tbRes, plRes, bsRes, bootRes] = await Promise.all([
      api('GET', '/api/operations/reports/trial?dateTo=2026-06-30'),
      api('GET', '/api/operations/reports/pnl?dateFrom=2026-06-01&dateTo=2026-06-30'),
      api('GET', '/api/operations/reports/balance_sheet?dateTo=2026-06-30'),
      api('GET', '/api/mobile/bootstrap'),
    ]);
    assert.equal(tbRes.status, 200);
    assert.equal(plRes.status, 200);
    assert.equal(bsRes.status, 200);
    assert.equal(bootRes.status, 200);
    assert.ok(Math.abs((tbRes.data.data.totalDebit || 0) - (tbRes.data.data.totalCredit || 0)) < 0.01);
    const mobileMatchedInv = bootRes.data.invoices.find((i: Invoice) => i.id === saleInv.id);
    assert.ok(mobileMatchedInv);
    assert.equal(mobileMatchedInv.balanceDue, 0);
  });

  it('8.3 Scenario G: Team Email Invite, RBAC Enforcement, Role Change & Access Revocation', async () => {
    const invRes = await api('POST', `/api/businesses/${BIZ_PRIMARY}/invitations`, 'tok-owner', {
      invitedName: 'Riya Sales',
      email: 'sales.invitee@phase8.test',
      assignedRole: 'sales_manager',
      invitationMethod: 'email',
    });
    assert.equal(invRes.status, 201);
    assert.equal(invRes.data.delivery.ok, true);
    assert.ok(sentEmails.length >= 1);

    const inviteUrl = sentEmails[sentEmails.length - 1].acceptUrl;
    const rawToken = new URL(inviteUrl).searchParams.get('invite')!;
    assert.ok(rawToken);

    const prevRes = await api('GET', `/api/invitations/${rawToken}/preview`, 'tok-invitee');
    assert.equal(prevRes.status, 200);
    assert.equal(prevRes.data.businessName, 'Phase8 Primary Mfg LLP');

    const accRes = await api('POST', `/api/invitations/${rawToken}/accept`, 'tok-invitee', {});
    assert.equal(accRes.status, 200);
    assert.equal(accRes.data.role, 'sales_manager');

    // Allowed action for sales_manager: create party
    const allowedRes = await api('POST', '/api/mobile/parties', 'tok-invitee', {
      name: 'Invitee Walk-in Buyer',
      type: 'customer',
      state: 'Maharashtra',
    });
    assert.equal(allowedRes.status, 201);

    // Blocked action for sales_manager: create bank account (requires banking create)
    const blockedRes = await api('POST', '/api/operations/banking/bank-accounts', 'tok-invitee', {
      accountName: 'Unauthorized Bank',
      bankName: 'Test Bank',
      openingBalance: 0,
    });
    assert.equal(blockedRes.status, 403);

    // Owner revokes invitee membership -> immediate 403 on next request
    const teamList = await api('GET', `/api/businesses/${BIZ_PRIMARY}/team`, 'tok-owner');
    const inviteeMember = teamList.data.members.find((m: any) => m.userId === INVITED_SALES_ID);
    assert.ok(inviteeMember);

    const revokeRes = await api(
      'DELETE',
      `/api/businesses/${BIZ_PRIMARY}/members/${inviteeMember.id}`,
      'tok-owner'
    );
    assert.equal(revokeRes.status, 200);

    const afterRevoke = await api('GET', '/api/mobile/bootstrap', 'tok-invitee');
    assert.equal(afterRevoke.status, 403);
  });

  it('8.4 Scenario H: Backup Export, AES Encryption, Restore into Isolated Test Business & Parity Match', async () => {
    const expRes = await api('POST', '/api/backup/full/export', 'tok-owner', { format: 'json' });
    assert.equal(expRes.status, 200);
    const primaryPayload = JSON.parse(Buffer.from(expRes.data.contentBase64, 'base64').toString('utf8'));

    const enc = await encryptInvBak(primaryPayload, 'Phase8RestorePass@2026');
    const actualSha = crypto.createHash('sha256').update(enc.encryptedBytes).digest('hex');
    assert.equal(actualSha, enc.sha256Hex);

    // Negative check: tampered ciphertext byte must be rejected by AEAD
    const tampered = Uint8Array.from(enc.encryptedBytes);
    tampered[tampered.length - 5] ^= 0xff;
    await assert.rejects(
      () => decryptInvBakAuto(tampered, { passphrase: 'Phase8RestorePass@2026' }),
      /decrypt|tamper|passphrase|key/i
    );

    const dec = await decryptInvBakAuto(enc.encryptedBytes, { passphrase: 'Phase8RestorePass@2026' });

    // Restore into isolated sandbox business (never touching BIZ_PRIMARY or production)
    const restoreRes = await fetch(`${baseUrl}/api/backup/full/restore`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer tok-owner',
        'x-business-id': BIZ_ISOLATED_RESTORE,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        mode: 'replace_all',
        confirmed: true,
        format: 'json',
        contentBase64: Buffer.from(JSON.stringify(dec.payload), 'utf8').toString('base64'),
      }),
    });
    assert.equal(restoreRes.status, 200);

    // Compare restored business counts against primary business
    const restoredBoot = await fetch(`${baseUrl}/api/mobile/bootstrap`, {
      headers: {
        Authorization: 'Bearer tok-owner',
        'x-business-id': BIZ_ISOLATED_RESTORE,
      },
    }).then((r) => r.json());

    assert.equal(restoredBoot.parties.length, (await parityStore.listParties(BIZ_PRIMARY)).length);
    assert.equal(restoredBoot.items.length, (await parityStore.listItems(BIZ_PRIMARY)).length);
    assert.equal(restoredBoot.invoices.length, (await parityStore.listInvoices(BIZ_PRIMARY)).length);
  });

  it('8.5 Failure, Concurrency, Idempotency, Cross-Tenant & Env Security Verification', async () => {
    // 1. Idempotency key deduplicates retries without subtracting stock twice
    const itemBefore = (await parityStore.listItems(BIZ_PRIMARY)).find((i) => i.id === 'p8_item_conv')!;
    const stockBefore = Number(itemBefore.stockQty || 0);

    const payload = {
      type: 'Tax Invoice',
      invoiceMode: 'inventory_linked',
      date: '2026-06-20',
      partyId: 'p8_cust',
      partyName: 'Western Infra Pvt Ltd',
      placeOfSupplyState: 'Maharashtra',
      paymentMode: 'Credit',
      amountReceived: 0,
      items: [
        {
          id: 'l_idem',
          itemId: 'p8_item_conv',
          name: 'Static Converter 5kVA',
          hsnCode: '85044090',
          qty: 2,
          unit: 'PCS',
          unitPrice: 2000,
          discount: 0,
          discountType: 'fixed',
          taxableValue: 4000,
          gstRate: 18,
          cgst: 360,
          sgst: 360,
          igst: 0,
          total: 4720,
        },
      ],
    };
    const [r1, r2] = [
      await api('POST', '/api/mobile/invoices', 'tok-owner', payload, { 'Idempotency-Key': 'p8-idem-inv-1' }),
      await api('POST', '/api/mobile/invoices', 'tok-owner', payload, { 'Idempotency-Key': 'p8-idem-inv-1' }),
    ];
    assert.equal(r1.status, 201);
    assert.equal(r2.status, 200);
    assert.equal(r1.data.invoice.id, r2.data.invoice.id);
    const itemAfterIdem = (await parityStore.listItems(BIZ_PRIMARY)).find((i) => i.id === 'p8_item_conv')!;
    assert.equal(itemAfterIdem.stockQty, stockBefore - 2);

    // 2. Concurrent invoice submissions yield strictly unique invoice numbers
    const concurrentReqs = Array.from({ length: 5 }, (_, idx) =>
      api('POST', '/api/mobile/invoices', 'tok-owner', {
        ...payload,
        items: [{ ...payload.items[0], id: `l_conc_${idx}`, qty: 1, taxableValue: 2000, cgst: 180, sgst: 180, total: 2360 }],
      })
    );
    const concResults = await Promise.all(concurrentReqs);
    concResults.forEach((res) => assert.equal(res.status, 201));
    const numbers = concResults.map((res) => res.data.invoice.invoiceNumber);
    assert.equal(new Set(numbers).size, 5, 'Concurrent sequence allocator must yield 5 distinct invoice numbers');

    // 3. Stock oversell fails atomically without modifying stock
    const preOversellStock = (await parityStore.listItems(BIZ_PRIMARY)).find((i) => i.id === 'p8_item_conv')!.stockQty;
    const oversell = await api('POST', '/api/mobile/invoices', 'tok-owner', {
      ...payload,
      items: [{ ...payload.items[0], id: 'l_over', qty: 99999, taxableValue: 99999 * 2000, cgst: 0, sgst: 0, total: 99999 * 2000 }],
    });
    assert.ok(oversell.status === 409 || oversell.status === 400);
    const postOversellStock = (await parityStore.listItems(BIZ_PRIMARY)).find((i) => i.id === 'p8_item_conv')!.stockQty;
    assert.equal(postOversellStock, preOversellStock);

    // 4. Cross-tenant isolation check
    const outsiderRes = await api('GET', '/api/mobile/bootstrap', 'tok-outsider');
    assert.equal(outsiderRes.status, 403);

    // 5. Server Supabase Admin fails cleanly without hardcoded secrets
    const prevUrl = process.env.SUPABASE_URL;
    const prevViteUrl = process.env.VITE_SUPABASE_URL;
    const prevSec = process.env.SUPABASE_SECRET_KEY;
    const prevSr = process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.SUPABASE_URL;
    delete process.env.VITE_SUPABASE_URL;
    delete process.env.SUPABASE_SECRET_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    try {
      assert.throws(() => getSupabaseAdmin(), /not configured/i);
    } finally {
      if (prevUrl !== undefined) process.env.SUPABASE_URL = prevUrl;
      if (prevViteUrl !== undefined) process.env.VITE_SUPABASE_URL = prevViteUrl;
      if (prevSec !== undefined) process.env.SUPABASE_SECRET_KEY = prevSec;
      if (prevSr !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = prevSr;
    }

    // 6. Mobile env isolation forbids staging->prod & prod->localhost/staging
    assert.throws(
      () =>
        resolveMobileEnvironment({
          EXPO_PUBLIC_ENV: 'staging',
          EXPO_PUBLIC_API_URL: 'https://bazaar-guru.onrender.com',
          EXPO_PUBLIC_SUPABASE_URL: 'https://staging.supabase.co',
          EXPO_PUBLIC_SUPABASE_ANON_KEY: 'anon',
        }),
      /cannot target the production API URL/i
    );
    assert.throws(
      () =>
        resolveMobileEnvironment({
          EXPO_PUBLIC_ENV: 'production',
          EXPO_PUBLIC_API_URL: 'http://localhost:3001',
          EXPO_PUBLIC_SUPABASE_URL: 'https://prod.supabase.co',
          EXPO_PUBLIC_SUPABASE_ANON_KEY: 'anon',
        }),
      /cannot target localhost or staging/i
    );

    // 7. Correlation ID + structured sanitized error response on malformed JSON
    const badJsonRes = await fetch(`${baseUrl}/api/mobile/parties`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer tok-owner',
        'x-business-id': BIZ_PRIMARY,
        'Content-Type': 'application/json',
        'x-request-id': 'req-p8-trace-001',
      },
      body: '{"name": broken-json',
    });
    assert.equal(badJsonRes.status, 400);
    assert.equal(badJsonRes.headers.get('x-request-id'), 'req-p8-trace-001');
    const badJsonBody = await badJsonRes.json();
    assert.equal(badJsonBody.code, 'INVALID_JSON');
    assert.equal(badJsonBody.requestId, 'req-p8-trace-001');
  });

  it('8.6 Performance Benchmark on 200 Parties, 200 Items & 500 Invoices', async () => {
    const bulkParties: Party[] = Array.from({ length: 200 }, (_, i) => ({
      id: `perf_p_${i}`,
      name: `Perf Customer ${i}`,
      type: 'customer',
      state: 'Maharashtra',
      gstin: buyerGstin,
      phone: '9822000000',
      billingAddress: 'MIDC Andheri, Mumbai',
      openingBalance: 0,
      openingBalanceType: 'debit',
      outstandingBalance: 1180,
    }));
    const bulkItems: Item[] = Array.from({ length: 200 }, (_, i) => ({
      id: `perf_i_${i}`,
      name: `Perf Item ${i}`,
      itemType: 'goods',
      hsnCode: '85044090',
      unit: 'PCS',
      unitPrice: 1000,
      purchasePrice: 600,
      gstRate: 18,
      stockQty: 100,
    }));
    const bulkInvoices: Invoice[] = Array.from({ length: 500 }, (_, i) => ({
      id: `perf_inv_${i}`,
      invoiceNumber: `PERF-${String(i + 1).padStart(4, '0')}`,
      type: 'Tax Invoice',
      date: '2026-06-15',
      dueDate: '2026-07-15',
      partyId: bulkParties[i % 200].id,
      partyType: 'customer',
      placeOfSupplyCode: '27',
      placeOfSupplyState: 'Maharashtra',
      paymentMode: 'Credit',
      amountReceived: 0,
      balanceDue: 1180,
      paymentStatus: 'Unpaid',
      subtotal: 1000,
      discount: 0,
      taxableAmount: 1000,
      cgst: 90,
      sgst: 90,
      igst: 0,
      cess: 0,
      roundOff: 0,
      grandTotal: 1180,
      amountInWords: 'One Thousand One Hundred Eighty Rupees Only',
      status: 'Active',
      createdAt: '2026-06-15T10:00:00.000Z',
      updatedAt: '2026-06-15T10:00:00.000Z',
      auditTrail: [],
      items: [
        {
          id: `perf_line_${i}`,
          itemId: bulkItems[i % 200].id,
          name: bulkItems[i % 200].name,
          hsnCode: '85044090',
          qty: 1,
          unit: 'PCS',
          unitPrice: 1000,
          discount: 0,
          discountType: 'fixed',
          taxableValue: 1000,
          gstRate: 18,
          cgst: 90,
          sgst: 90,
          igst: 0,
          total: 1180,
        },
      ],
    }));

    parityStore.parties.set(BIZ_PERF, bulkParties);
    parityStore.items.set(BIZ_PERF, bulkItems);
    parityStore.invoices.set(BIZ_PERF, bulkInvoices);

    const timedGet = async (label: string, pathUrl: string) => {
      const t0 = performance.now();
      const res = await fetch(`${baseUrl}${pathUrl}`, {
        headers: { Authorization: 'Bearer tok-owner', 'x-business-id': BIZ_PERF },
      });
      const elapsed = performance.now() - t0;
      assert.equal(res.status, 200, `${label} failed`);
      await res.arrayBuffer();
      console.log(`  ⏱️ [Perf 500 inv / 200 parties / 200 items] ${label}: ${elapsed.toFixed(1)} ms`);
      assert.ok(elapsed < 2000, `${label} exceeded 2000ms budget (${elapsed.toFixed(1)} ms)`);
    };

    await timedGet('GET /api/mobile/bootstrap', '/api/mobile/bootstrap');
    await timedGet('GET /api/operations/reports/trial', '/api/operations/reports/trial?dateTo=2026-06-30');
    await timedGet('GET /api/gst/returns/preview/GSTR3B', '/api/gst/returns/preview/GSTR3B?period=2026-06&financialYear=2026-27');

    const tExport0 = performance.now();
    const expPerf = await fetch(`${baseUrl}/api/backup/full/export`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer tok-owner',
        'x-business-id': BIZ_PERF,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ format: 'json' }),
    });
    const exportMs = performance.now() - tExport0;
    assert.equal(expPerf.status, 200);
    console.log(`  ⏱️ [Perf 500 inv / 200 parties / 200 items] POST /api/backup/full/export: ${exportMs.toFixed(1)} ms`);
    assert.ok(exportMs < 2000);
  });
});
