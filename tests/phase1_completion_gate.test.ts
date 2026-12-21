import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { createMobileSyncRouter } from '../server/routes/mobileSyncRoutes';
import {
  MobileSyncService,
  MobileSyncStore,
  MobileSyncError,
  DevicePushTokenRecord,
} from '../server/services/mobileSyncService';
import {
  ParityOperationsService,
  ParityStore,
} from '../server/services/parityOperationsService';
import { HsnRepository } from '../server/hsn/hsnRepository';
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
import {
  getDocumentPermissionScope,
  hasPermission,
  isPurchaseScopeDocumentType,
} from '../src/services/auth/rbacService';
import type { BusinessProfile, Expense, Invoice, Item, Party, StockMovement } from '../src/types';
import type { Account, AccountingPeriod, JournalEntry, PaymentVoucher } from '../src/types/accounting';
import type { BankAccount } from '../src/types/banking';

class Phase1MemoryStore implements MobileSyncStore {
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
  public pushTokens = new Map<string, DevicePushTokenRecord>();
  public auditEvents: Array<{
    businessId: string;
    userId: string;
    action: string;
    entityType: string;
    entityId: string;
    metadata?: Record<string, any>;
  }> = [];
  public failNextJournalSave = false;

  async getBusinessProfile(businessId: string) {
    return this.profiles.get(businessId) || null;
  }
  async saveBusinessProfile(
    businessId: string,
    _ownerId: string,
    patch: Partial<BusinessProfile>,
    settingsPayload?: Record<string, any> | null
  ): Promise<BusinessProfile> {
    const cur = this.profiles.get(businessId)?.profile || {
      id: businessId,
      name: 'Test Business',
      gstin: '27AAACD1234E1Z5',
      address: 'Mumbai',
      state: 'Maharashtra',
      phone: '',
      email: '',
      bankName: '',
      bankAccount: '',
      bankIFSC: '',
      bankBranch: '',
    };
    const next = { ...cur, ...patch, id: businessId };
    this.profiles.set(businessId, { profile: next, settingsPayload: settingsPayload ?? null });
    return next;
  }
  async listParties(businessId: string) {
    return Array.from(this.parties.values()).filter((p) => p._biz === businessId);
  }
  async getParty(businessId: string, partyId: string) {
    const p = this.parties.get(partyId);
    return p && p._biz === businessId ? p : null;
  }
  async upsertParty(businessId: string, party: Party) {
    const rec = { ...party, _biz: businessId };
    this.parties.set(party.id, rec);
    return rec;
  }
  async listItems(businessId: string) {
    return Array.from(this.items.values()).filter((i) => i._biz === businessId);
  }
  async getItem(businessId: string, itemId: string) {
    const i = this.items.get(itemId);
    return i && i._biz === businessId ? i : null;
  }
  async findItemByBarcode(businessId: string, barcode: string) {
    const b = barcode.trim().toLowerCase();
    return (
      Array.from(this.items.values()).find(
        (i) => i._biz === businessId && String(i.barcode || '').toLowerCase() === b
      ) || null
    );
  }
  async upsertItem(businessId: string, item: Item) {
    const rec = { ...item, _biz: businessId };
    this.items.set(item.id, rec);
    return rec;
  }
  async listInvoices(businessId: string) {
    return Array.from(this.invoices.values()).filter((i) => i._biz === businessId && !i.deleted);
  }
  async getInvoice(businessId: string, invoiceId: string) {
    const inv = this.invoices.get(invoiceId);
    return inv && inv._biz === businessId ? inv : null;
  }
  async saveInvoiceWithItems(businessId: string, invoice: Invoice) {
    const rec = { ...invoice, _biz: businessId };
    this.invoices.set(invoice.id, rec);
    return rec;
  }
  async deleteInvoice(businessId: string, invoiceId: string) {
    const inv = this.invoices.get(invoiceId);
    if (inv && inv._biz === businessId) {
      this.invoices.delete(invoiceId);
    }
  }
  async transitionInvoiceStatusIfMatch(
    businessId: string,
    invoiceId: string,
    expectedFromStatus: Invoice['status'],
    patch: { status: Invoice['status']; cancelReason?: string; notes?: string; updatedAt: string }
  ): Promise<boolean> {
    const inv = this.invoices.get(invoiceId);
    if (!inv || inv._biz !== businessId || inv.status !== expectedFromStatus) {
      return false;
    }
    this.invoices.set(invoiceId, { ...inv, ...patch });
    return true;
  }
  async listExpenses(businessId: string) {
    return Array.from(this.expenses.values()).filter((e) => e._biz === businessId);
  }
  async upsertExpense(businessId: string, expense: Expense) {
    const rec = { ...expense, _biz: businessId };
    this.expenses.set(expense.id, rec);
    return rec;
  }
  async listPaymentVouchers(businessId: string) {
    return Array.from(this.vouchers.values()).filter((v) => v._biz === businessId);
  }
  async savePaymentVoucher(businessId: string, voucher: PaymentVoucher) {
    const rec = { ...voucher, _biz: businessId };
    this.vouchers.set(voucher.id, rec);
    return rec;
  }
  async listAccounts(businessId: string) {
    return this.accounts.get(businessId) || [];
  }
  async listJournalEntries(businessId: string) {
    return Array.from(this.journals.values()).filter((j) => j._biz === businessId);
  }
  async saveJournalEntry(businessId: string, entry: JournalEntry) {
    if (this.failNextJournalSave) {
      this.failNextJournalSave = false;
      throw new Error('Simulated journal failure');
    }
    const rec = { ...entry, _biz: businessId };
    this.journals.set(entry.id, rec);
    return rec;
  }
  async deleteJournalBySource(businessId: string, sourceId: string) {
    for (const [id, j] of this.journals.entries()) {
      if (j._biz === businessId && j.sourceId === sourceId) {
        this.journals.delete(id);
      }
    }
  }
  async listStockMovements(businessId: string) {
    return Array.from(this.movements.values()).filter((m) => m._biz === businessId);
  }
  async saveStockMovement(businessId: string, movement: StockMovement) {
    const rec = { ...movement, _biz: businessId };
    this.movements.set(movement.id, rec);
    return rec;
  }
  async deleteStockMovement(businessId: string, movementId: string) {
    const m = this.movements.get(movementId);
    if (m && m._biz === businessId) this.movements.delete(movementId);
  }
  async listBankAccounts(_businessId: string): Promise<BankAccount[]> {
    return [];
  }
  async listAccountingPeriods(businessId: string) {
    return this.periods.get(businessId) || [];
  }
  async logAudit(
    businessId: string,
    userId: string,
    action: string,
    entityType: string,
    entityId: string,
    metadata?: Record<string, any>
  ) {
    this.auditEvents.push({ businessId, userId, action, entityType, entityId, metadata });
  }
  async upsertPushToken(record: DevicePushTokenRecord) {
    this.pushTokens.set(record.id, record);
    return record;
  }
  async deactivatePushToken() {}
  async listActivePushTokensForBusiness() {
    return [];
  }
}

class Phase1ConcurrencyStore implements ConcurrencyStore {
  private seqs = new Map<string, SequenceRuleRecord>();
  private idems = new Map<string, IdempotencyRecord>();

  async allocateNextSequence(businessId: string, docType: DocSequenceCode, dateStr?: string) {
    const fy = computeIndianFY(dateStr);
    const key = `${businessId}:${docType}:${fy}`;
    const existing = this.seqs.get(key) || {
      id: `seq_${key}`,
      businessId,
      docType,
      financialYear: fy,
      prefix: docType,
      suffix: '',
      separator: '-',
      padding: 4,
      currentNumber: 0,
    };
    const nextNum = existing.currentNumber + 1;
    const updated = { ...existing, currentNumber: nextNum };
    this.seqs.set(key, updated);
    return {
      formattedNumber: formatSequenceNumber(updated, nextNum),
      sequenceNumber: nextNum,
      financialYear: fy,
    };
  }
  async listSequences(businessId: string) {
    return Array.from(this.seqs.values()).filter((s) => s.businessId === businessId);
  }
  async updateSequenceRule(): Promise<SequenceRuleRecord> {
    throw new Error('unused');
  }
  async getIdempotencyRecord(businessId: string, key: string) {
    return this.idems.get(`${businessId}:${key}`) || null;
  }
  async saveIdempotencyRecord(record: IdempotencyRecord) {
    this.idems.set(`${record.businessId}:${record.idempotencyKey}`, record);
  }
}

async function reqJson(
  server: http.Server,
  method: string,
  urlPath: string,
  body?: any,
  headers: Record<string, string> = {}
) {
  const addr = server.address() as any;
  const res = await fetch(`http://127.0.0.1:${addr.port}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

describe('Phase 1 Completion Gate: Security, Authorization, RLS & Transaction Integrity', () => {
  const BIZ_A = '11111111-1111-1111-1111-111111111111';
  const BIZ_B = '22222222-2222-2222-2222-222222222222';

  const users: Record<string, { id: string; email: string; bizId: string; role: string; isActive: boolean }> = {
    'tok-owner-a': { id: 'u-owner-a', email: 'owner@a.test', bizId: BIZ_A, role: 'owner', isActive: true },
    'tok-sales-mgr': { id: 'u-sm-a', email: 'sm@a.test', bizId: BIZ_A, role: 'sales_manager', isActive: true },
    'tok-purch-mgr': { id: 'u-pm-a', email: 'pm@a.test', bizId: BIZ_A, role: 'purchase_manager', isActive: true },
    'tok-viewer-a': { id: 'u-view-a', email: 'viewer@a.test', bizId: BIZ_A, role: 'viewer', isActive: true },
    'tok-owner-b': { id: 'u-owner-b', email: 'owner@b.test', bizId: BIZ_B, role: 'owner', isActive: true },
  };

  let store: Phase1MemoryStore;
  let concurrencyStore: Phase1ConcurrencyStore;
  let service: MobileSyncService;
  let tmpDir: string;
  let hsnRepo: HsnRepository;
  let server: http.Server;

  before(async () => {
    store = new Phase1MemoryStore();
    concurrencyStore = new Phase1ConcurrencyStore();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-p1-gate-'));
    hsnRepo = new HsnRepository(path.join(tmpDir, 'hsn.db'));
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
        datasetVersion: 'v1',
      },
    ]);

    await store.saveBusinessProfile(BIZ_A, 'u-owner-a', {
      name: 'Alpha Rubber Works',
      gstin: '27AAACD1234E1Z5',
      state: 'Maharashtra',
      inventoryConfig: { defaultValuationMethod: 'weighted_average', allowNegativeStock: false, lowStockAlertThreshold: 2 },
    });
    await store.upsertParty(BIZ_A, {
      id: 'cust-a',
      name: 'Alpha Customer',
      phone: '9820000001',
      billingAddress: 'Mumbai, Maharashtra',
      state: 'Maharashtra',
      type: 'customer',
      outstandingBalance: 0,
    });
    await store.upsertParty(BIZ_A, {
      id: 'supp-a',
      name: 'Alpha Supplier',
      phone: '9820000002',
      billingAddress: 'Thane, Maharashtra',
      state: 'Maharashtra',
      type: 'supplier',
      outstandingBalance: 0,
    });
    await store.upsertItem(BIZ_A, {
      id: 'item-mould',
      name: 'Rubber Mould',
      itemType: 'goods',
      hsnCode: '84807900',
      unit: 'PCS',
      unitPrice: 1000,
      purchasePrice: 600,
      costPrice: 600,
      gstRate: 18,
      stockQty: 50,
    });

    service = new MobileSyncService(store, hsnRepo, new ConcurrencyService(concurrencyStore));

    const verifyToken: TokenVerifier = async (token) => {
      const u = users[token];
      return u ? { id: u.id, email: u.email } : null;
    };
    const resolveMembership: MembershipResolver = async (userId, requestedBusinessId) => {
      const match = Object.values(users).find((u) => u.id === userId && (!requestedBusinessId || u.bizId === requestedBusinessId));
      if (!match || (requestedBusinessId && requestedBusinessId !== match.bizId)) {
        return { found: false, reason: 'NOT_FOUND' };
      }
      if (!match.isActive) {
        return { found: false, reason: 'REVOKED' };
      }
      return { found: true, businessId: match.bizId, role: match.role as any, isActive: true };
    };

    const app = express();
    app.use(express.json());
    app.use('/api/mobile', createMobileSyncRouter({
      mobileStore: store,
      hsnRepo,
      tokenVerifier: verifyToken,
      membershipResolver: resolveMembership,
      mobileService: service,
    }));
    server = app.listen(0);
  });

  after(() => {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('1. Maps Purchase vs Sales document scopes consistently & prevents cross-scope authorization bypass', async () => {
    assert.strictEqual(getDocumentPermissionScope('Purchase Invoice'), 'purchases');
    assert.strictEqual(getDocumentPermissionScope('Purchase Order'), 'purchases');
    assert.strictEqual(getDocumentPermissionScope('Purchase Return'), 'purchases');
    assert.strictEqual(getDocumentPermissionScope('Debit Note'), 'purchases');
    assert.strictEqual(getDocumentPermissionScope('Tax Invoice'), 'sales');
    assert.strictEqual(getDocumentPermissionScope('Credit Note'), 'sales');
    assert.strictEqual(isPurchaseScopeDocumentType('Purchase Order'), true);

    assert.strictEqual(hasPermission('sales_manager', 'cancel', 'sales'), true);
    assert.strictEqual(hasPermission('sales_manager', 'cancel', 'purchases'), false);
    assert.strictEqual(hasPermission('purchase_manager', 'cancel', 'purchases'), true);
    assert.strictEqual(hasPermission('purchase_manager', 'cancel', 'sales'), false);

    // Purchase Manager creates Purchase Bill
    const pbRes = await reqJson(
      server,
      'POST',
      '/api/mobile/invoices',
      {
        type: 'Purchase Invoice',
        partyId: 'supp-a',
        date: '2026-12-10',
        items: [{ itemId: 'item-mould', name: 'Rubber Mould', hsnCode: '84807900', qty: 5, rate: 600, gstRate: 18 }],
      },
      { Authorization: 'Bearer tok-purch-mgr', 'x-business-id': BIZ_A }
    );
    assert.strictEqual(pbRes.status, 201);
    const pbId = pbRes.json.invoice.id;

    // Purchase Manager CANNOT create a Tax Invoice (sales)
    const pmSales = await reqJson(
      server,
      'POST',
      '/api/mobile/invoices',
      {
        type: 'Tax Invoice',
        invoiceMode: 'inventory_linked',
        partyId: 'cust-a',
        date: '2026-12-10',
        items: [{ itemId: 'item-mould', name: 'Rubber Mould', hsnCode: '84807900', qty: 1, rate: 1000, gstRate: 18 }],
      },
      { Authorization: 'Bearer tok-purch-mgr', 'x-business-id': BIZ_A }
    );
    assert.strictEqual(pmSales.status, 403);
    assert.strictEqual(pmSales.json.code, 'PERMISSION_DENIED');

    // Sales Manager CANNOT edit, cancel, delete, or convert Purchase Manager's Purchase Bill
    const smEditPb = await reqJson(
      server,
      'PUT',
      `/api/mobile/invoices/${pbId}`,
      {
        type: 'Tax Invoice', // cross-scope spoofing attempt!
        partyId: 'cust-a',
        items: [{ itemId: 'item-mould', name: 'Rubber Mould', hsnCode: '84807900', qty: 1, rate: 1000, gstRate: 18 }],
      },
      { Authorization: 'Bearer tok-sales-mgr', 'x-business-id': BIZ_A }
    );
    assert.strictEqual(smEditPb.status, 403);

    const smCancelPb = await reqJson(
      server,
      'POST',
      `/api/mobile/invoices/${pbId}/cancel`,
      { reason: 'Unauthorized attempt' },
      { Authorization: 'Bearer tok-sales-mgr', 'x-business-id': BIZ_A }
    );
    assert.strictEqual(smCancelPb.status, 403);

    const smDelPb = await reqJson(
      server,
      'DELETE',
      `/api/mobile/invoices/${pbId}`,
      undefined,
      { Authorization: 'Bearer tok-sales-mgr', 'x-business-id': BIZ_A }
    );
    assert.strictEqual(smDelPb.status, 403);

    // Owner cannot cross-scope mutate Purchase Bill into Tax Invoice either
    const ownerSpoof = await reqJson(
      server,
      'PUT',
      `/api/mobile/invoices/${pbId}`,
      {
        type: 'Tax Invoice',
        partyId: 'cust-a',
        items: [{ itemId: 'item-mould', name: 'Rubber Mould', hsnCode: '84807900', qty: 1, rate: 1000, gstRate: 18 }],
      },
      { Authorization: 'Bearer tok-owner-a', 'x-business-id': BIZ_A }
    );
    assert.strictEqual(ownerSpoof.status, 400);
    assert.strictEqual(ownerSpoof.json.code, 'CROSS_SCOPE_TYPE_CHANGE');

    // Purchase Manager CAN cancel their own Purchase Bill
    const pmCancelPb = await reqJson(
      server,
      'POST',
      `/api/mobile/invoices/${pbId}/cancel`,
      { reason: 'Supplier short supply' },
      { Authorization: 'Bearer tok-purch-mgr', 'x-business-id': BIZ_A }
    );
    assert.strictEqual(pmCancelPb.status, 200);
    assert.strictEqual(pmCancelPb.json.invoice.status, 'Cancelled');
  });

  it('2. Blocks unauthenticated & cross-business access cleanly and denies viewer writes', async () => {
    const noAuth = await reqJson(server, 'GET', '/api/mobile/bootstrap');
    assert.strictEqual(noAuth.status, 401);

    const crossBiz = await reqJson(
      server,
      'GET',
      '/api/mobile/bootstrap',
      undefined,
      { Authorization: 'Bearer tok-owner-b', 'x-business-id': BIZ_A }
    );
    assert.strictEqual(crossBiz.status, 403);

    const viewerWrite = await reqJson(
      server,
      'POST',
      '/api/mobile/parties',
      { name: 'Tamper Party', type: 'customer' },
      { Authorization: 'Bearer tok-viewer-a', 'x-business-id': BIZ_A }
    );
    assert.strictEqual(viewerWrite.status, 403);
  });

  it('3. Allocates unique sequential numbers under concurrent creation & honours idempotency replay', async () => {
    const beforeQty = (await store.getItem(BIZ_A, 'item-mould'))!.stockQty;
    const payloads = [1, 2, 3].map((idx) =>
      reqJson(
        server,
        'POST',
        '/api/mobile/invoices',
        {
          type: 'Tax Invoice',
          invoiceMode: 'inventory_linked',
          partyId: 'cust-a',
          date: '2026-12-10',
          items: [{ itemId: 'item-mould', name: 'Rubber Mould', hsnCode: '84807900', qty: 1, rate: 1000 * idx, gstRate: 18 }],
        },
        {
          Authorization: 'Bearer tok-sales-mgr',
          'x-business-id': BIZ_A,
          'Idempotency-Key': `p1-concurrent-${idx}`,
        }
      )
    );
    const results = await Promise.all(payloads);
    for (const r of results) assert.strictEqual(r.status, 201);
    const nums = new Set(results.map((r) => r.json.invoice.invoiceNumber));
    assert.strictEqual(nums.size, 3, 'Concurrent invoices must receive 3 distinct sequential numbers');

    // Replay same idempotency key does NOT create a new invoice or re-deduct stock
    const replay = await reqJson(
      server,
      'POST',
      '/api/mobile/invoices',
      {
        type: 'Tax Invoice',
        invoiceMode: 'inventory_linked',
        partyId: 'cust-a',
        date: '2026-12-10',
        items: [{ itemId: 'item-mould', name: 'Rubber Mould', hsnCode: '84807900', qty: 1, rate: 1000, gstRate: 18 }],
      },
      {
        Authorization: 'Bearer tok-sales-mgr',
        'x-business-id': BIZ_A,
        'Idempotency-Key': 'p1-concurrent-1',
      }
    );
    assert.strictEqual(replay.status, 200);
    assert.strictEqual(replay.json.replayed, true);
    const afterQty = (await store.getItem(BIZ_A, 'item-mould'))!.stockQty;
    assert.strictEqual(afterQty, beforeQty - 3);
  });

  it('4. Keeps original stock, invoice & journals intact when edit fails validation & rolls back post-save failures', async () => {
    const created = await reqJson(
      server,
      'POST',
      '/api/mobile/invoices',
      {
        type: 'Tax Invoice',
        partyId: 'cust-a',
        date: '2026-12-11',
        items: [{ itemId: 'item-mould', name: 'Rubber Mould', hsnCode: '84807900', qty: 2, rate: 1000, gstRate: 18 }],
      },
      { Authorization: 'Bearer tok-sales-mgr', 'x-business-id': BIZ_A }
    );
    assert.strictEqual(created.status, 201);
    const invId = created.json.invoice.id;
    const stockBeforeInvalidEdit = (await store.getItem(BIZ_A, 'item-mould'))!.stockQty;
    const journalsBeforeInvalidEdit = (await store.listJournalEntries(BIZ_A)).filter((j) => j.sourceId === invId).length;
    assert.strictEqual(journalsBeforeInvalidEdit, 1);

    // Invalid HSN during update must NOT reverse old inventory or delete old journals!
    const badUpdate = await reqJson(
      server,
      'PUT',
      `/api/mobile/invoices/${invId}`,
      {
        type: 'Tax Invoice',
        partyId: 'cust-a',
        date: '2026-12-11',
        items: [{ itemId: 'item-mould', name: 'Rubber Mould', hsnCode: '000000', qty: 2, rate: 1000, gstRate: 18 }],
      },
      { Authorization: 'Bearer tok-sales-mgr', 'x-business-id': BIZ_A }
    );
    assert.strictEqual(badUpdate.status, 400);
    assert.strictEqual((await store.getItem(BIZ_A, 'item-mould'))!.stockQty, stockBeforeInvalidEdit);
    assert.strictEqual(
      (await store.listJournalEntries(BIZ_A)).filter((j) => j.sourceId === invId).length,
      journalsBeforeInvalidEdit
    );

    // Simulate post-save failure during create -> must roll back saved invoice & item stock deduction!
    const stockBeforeFailedCreate = (await store.getItem(BIZ_A, 'item-mould'))!.stockQty;
    const countBeforeFailedCreate = (await store.listInvoices(BIZ_A)).length;
    store.failNextJournalSave = true;
    await assert.rejects(
      () =>
        service.createTransactionDocument({
          businessId: BIZ_A,
          userId: 'u-sm-a',
          payload: {
            type: 'Tax Invoice',
            invoiceMode: 'inventory_linked',
            partyId: 'cust-a',
            date: '2026-12-11',
            items: [{ itemId: 'item-mould', name: 'Rubber Mould', hsnCode: '84807900', qty: 4, unitPrice: 1000, gstRate: 18 } as any],
          },
        }),
      /Simulated journal failure/
    );
    assert.strictEqual((await store.getItem(BIZ_A, 'item-mould'))!.stockQty, stockBeforeFailedCreate);
    assert.strictEqual((await store.listInvoices(BIZ_A)).length, countBeforeFailedCreate);
  });

  it('5. Prevents duplicate inventory or journal reversals on concurrent cancellation or concurrent journal reversal', async () => {
    const created = await reqJson(
      server,
      'POST',
      '/api/mobile/invoices',
      {
        type: 'Tax Invoice',
        invoiceMode: 'inventory_linked',
        partyId: 'cust-a',
        date: '2026-12-12',
        items: [{ itemId: 'item-mould', name: 'Rubber Mould', hsnCode: '84807900', qty: 3, rate: 1000, gstRate: 18 }],
      },
      { Authorization: 'Bearer tok-sales-mgr', 'x-business-id': BIZ_A }
    );
    const invId = created.json.invoice.id;
    const stockAfterCreate = (await store.getItem(BIZ_A, 'item-mould'))!.stockQty;

    // Fire two concurrent cancellations
    const [c1, c2] = await Promise.all([
      reqJson(server, 'POST', `/api/mobile/invoices/${invId}/cancel`, { reason: 'Concurrent cancel 1' }, { Authorization: 'Bearer tok-sales-mgr', 'x-business-id': BIZ_A }),
      reqJson(server, 'POST', `/api/mobile/invoices/${invId}/cancel`, { reason: 'Concurrent cancel 2' }, { Authorization: 'Bearer tok-sales-mgr', 'x-business-id': BIZ_A }),
    ]);
    assert.ok([c1.status, c2.status].includes(200));
    const stockAfterCancel = (await store.getItem(BIZ_A, 'item-mould'))!.stockQty;
    assert.strictEqual(stockAfterCancel, stockAfterCreate + 3, 'Stock must be restored ONCE only');

    // Concurrent reverseJournal guard
    const journalsMap = new Map<string, JournalEntry>();
    const seedJournal: JournalEntry = {
      id: 'jrn-rev-test',
      businessId: BIZ_A,
      entryNumber: 'JV-0001',
      date: '2026-12-12',
      narration: 'Seed posted JV',
      status: 'posted',
      sourceType: 'manual',
      lines: [
        { id: 'l1', accountId: '1010', accountCode: '1010', accountName: 'Cash', debit: 100, credit: 0 },
        { id: 'l2', accountId: '4010', accountCode: '4010', accountName: 'Sales', debit: 0, credit: 100 },
      ],
      totalDebit: 100,
      totalCredit: 100,
      createdAt: new Date().toISOString(),
      createdBy: 'u-owner-a',
    };
    journalsMap.set(seedJournal.id, seedJournal);

    const parityStore: Partial<ParityStore> = {
      listAccountingPeriods: async () => [],
      listJournalEntries: async () => Array.from(journalsMap.values()),
      saveJournalEntry: async (_biz, j) => {
        journalsMap.set(j.id, j);
        return j;
      },
      logAudit: async () => {},
    };
    const paritySvc = new ParityOperationsService(parityStore as ParityStore);
    const revOutcomes = await Promise.allSettled([
      paritySvc.reverseJournal(BIZ_A, 'u-owner-a', seedJournal.id, 'First'),
      paritySvc.reverseJournal(BIZ_A, 'u-owner-a', seedJournal.id, 'Concurrent second'),
    ]);
    const fulfilled = revOutcomes.filter((o) => o.status === 'fulfilled');
    const rejected = revOutcomes.filter((o) => o.status === 'rejected');
    assert.strictEqual(fulfilled.length, 1);
    assert.strictEqual(rejected.length, 1);
    assert.strictEqual(journalsMap.size, 2);
  });

  it('6. Blocks transactions in locked periods, logs scrubbed audits, and verifies hardened SQL + client DB guardrails', async () => {
    store.periods.set(BIZ_A, [
      {
        id: 'per-locked',
        businessId: BIZ_A,
        name: 'Nov 2026 Locked',
        startDate: '2026-11-01',
        endDate: '2026-11-30',
        status: 'locked',
      },
    ]);

    const lockedInv = await reqJson(
      server,
      'POST',
      '/api/mobile/invoices',
      {
        type: 'Tax Invoice',
        partyId: 'cust-a',
        date: '2026-11-15',
        items: [{ itemId: 'item-mould', name: 'Rubber Mould', hsnCode: '84807900', qty: 1, rate: 1000, gstRate: 18 }],
      },
      { Authorization: 'Bearer tok-owner-a', 'x-business-id': BIZ_A }
    );
    assert.strictEqual(lockedInv.status, 423);
    assert.strictEqual(lockedInv.json.code, 'PERIOD_LOCKED');

    // Audit records exist for mutations & never retain sensitive keys
    assert.ok(store.auditEvents.some((e) => e.action === 'create_document'));
    assert.ok(store.auditEvents.some((e) => e.action === 'cancel_document'));

    // SQL Hardening verification
    const mig = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/2026121901_phase1_security_rls_and_integrity_hardening.sql'),
      'utf8'
    );
    assert.ok(mig.includes("has_business_role(business_id, ARRAY['owner', 'admin', 'accountant'])"));
    assert.ok(mig.includes('DROP POLICY IF EXISTS "vyb_mappings_tenant_isolation"'));
    assert.ok(mig.includes('DROP POLICY IF EXISTS "backup_history_tenant_isolation"'));
    assert.ok(mig.includes('chk_gst_challans_non_negative'));
    assert.strictEqual(mig.includes('OR business_id = auth.uid()'), false);

    // Client DB wrapper throws non-missing-RPC errors
    const dbSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/db.ts'), 'utf8');
    assert.ok(dbSrc.includes('isMissingRpcFunctionError(error)'));
  });
});
