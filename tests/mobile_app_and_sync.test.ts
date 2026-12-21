import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApp } from '../server';
import { HsnRepository } from '../server/hsn/hsnRepository';
import { MembershipResolver, TokenVerifier } from '../server/auth/authMiddleware';
import {
  ConcurrencyError,
  ConcurrencyService,
  ConcurrencyStore,
  DocSequenceCode,
  IdempotencyRecord,
  SequenceRuleRecord,
  computeIndianFY,
  formatSequenceNumber,
} from '../server/services/concurrencyService';
import {
  DevicePushTokenRecord,
  MobileSyncService,
  MobileSyncStore,
} from '../server/services/mobileSyncService';
import {
  buildUpiPaymentUri,
  hasConfiguredBankDetails,
  resolveEffectiveBusinessProfile,
} from '../packages/business-rules/upi';
import {
  validateTeamInviteInput,
  isValidGstin,
  isValidEmail,
  validateInvoiceDraftInput,
} from '../packages/validation';
import { hasPermission, ROLE_METADATA } from '../packages/permissions';
import type {
  BusinessProfile,
  Expense,
  Invoice,
  Item,
  Party,
  StockMovement,
} from '../src/types';
import type { Account, JournalEntry, PaymentVoucher } from '../src/types/accounting';
import type { BankAccount } from '../src/types/banking';
import type { BusinessRole } from '../src/types/workspace';

class InMemoryConcurrencyStore implements ConcurrencyStore {
  public sequences = new Map<string, SequenceRuleRecord>();
  public idempotencies = new Map<string, IdempotencyRecord>();
  private lockQueue: Promise<any> = Promise.resolve();

  private withMutex<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lockQueue.then(fn, fn);
    this.lockQueue = run.catch(() => {});
    return run;
  }

  async allocateNextSequence(businessId: string, docType: DocSequenceCode, dateStr?: string) {
    return this.withMutex(async () => {
      await new Promise((r) => setTimeout(r, 1));
      const fy = computeIndianFY(dateStr);
      const key = `${businessId}::${docType}::${fy}`;
      let rule = this.sequences.get(key);
      if (!rule) {
        rule = {
          id: `seq_${docType}_${fy}`,
          businessId,
          docType,
          financialYear: fy,
          prefix: docType,
          suffix: '',
          separator: '-',
          padding: 4,
          currentNumber: 0,
        };
      }
      const next = rule.currentNumber + 1;
      rule = { ...rule, currentNumber: next };
      this.sequences.set(key, rule);
      return {
        formattedNumber: formatSequenceNumber(rule, next),
        sequenceNumber: next,
        financialYear: fy,
      };
    });
  }

  async listSequences(businessId: string) {
    return Array.from(this.sequences.values()).filter((s) => s.businessId === businessId);
  }

  async updateSequenceRule(
    businessId: string,
    docType: DocSequenceCode,
    financialYear: string,
    patch: Partial<Pick<SequenceRuleRecord, 'prefix' | 'suffix' | 'separator' | 'padding'>>
  ): Promise<SequenceRuleRecord> {
    const key = `${businessId}::${docType}::${financialYear}`;
    const existing = this.sequences.get(key) || {
      id: `seq_${docType}_${financialYear}`,
      businessId,
      docType,
      financialYear,
      prefix: docType,
      suffix: '',
      separator: '-',
      padding: 4,
      currentNumber: 0,
    };
    const next = { ...existing, ...patch };
    this.sequences.set(key, next);
    return next;
  }

  async getIdempotencyRecord(businessId: string, key: string): Promise<IdempotencyRecord | null> {
    return this.idempotencies.get(`${businessId}::${key}`) || null;
  }

  async saveIdempotencyRecord(record: IdempotencyRecord): Promise<void> {
    this.idempotencies.set(`${record.businessId}::${record.idempotencyKey}`, record);
  }
}

class InMemoryMobileSyncStore implements MobileSyncStore {
  public profiles = new Map<string, { profile: BusinessProfile; settingsPayload: Record<string, any> | null }>();
  public parties = new Map<string, Party>();
  public items = new Map<string, Item>();
  public invoices = new Map<string, Invoice>();
  public expenses = new Map<string, Expense>();
  public vouchers = new Map<string, PaymentVoucher>();
  public accounts = new Map<string, Account>();
  public journals = new Map<string, JournalEntry>();
  public movements = new Map<string, StockMovement>();
  public banks = new Map<string, BankAccount>();
  public pushTokens = new Map<string, DevicePushTokenRecord>();

  async getBusinessProfile(businessId: string) {
    return this.profiles.get(businessId) || null;
  }

  async saveBusinessProfile(
    businessId: string,
    _ownerId: string,
    patch: Partial<BusinessProfile>,
    settingsPayload?: Record<string, any> | null
  ): Promise<BusinessProfile> {
    const current = this.profiles.get(businessId) || {
      profile: {
        id: businessId,
        name: 'Business',
        gstin: '',
        address: '',
        state: 'Maharashtra',
        phone: '',
        email: '',
        bankName: '',
        bankAccount: '',
        bankIFSC: '',
        bankBranch: '',
      },
      settingsPayload: null,
    };
    const nextProfile: BusinessProfile = { ...current.profile, ...patch, id: businessId };
    this.profiles.set(businessId, {
      profile: nextProfile,
      settingsPayload: settingsPayload !== undefined ? settingsPayload : current.settingsPayload,
    });
    return nextProfile;
  }

  async listParties(businessId: string) {
    return Array.from(this.parties.values()).filter((p: any) => p._biz === businessId);
  }
  async getParty(businessId: string, partyId: string) {
    const p: any = this.parties.get(partyId);
    return p && p._biz === businessId ? p : null;
  }
  async upsertParty(businessId: string, party: Party) {
    const saved: any = { ...party, _biz: businessId };
    this.parties.set(party.id, saved);
    return saved;
  }
  async deleteParty(businessId: string, partyId: string) {
    const p: any = this.parties.get(partyId);
    if (p && p._biz === businessId) this.parties.delete(partyId);
  }

  async listItems(businessId: string) {
    return Array.from(this.items.values()).filter((i: any) => i._biz === businessId);
  }
  async getItem(businessId: string, itemId: string) {
    const i: any = this.items.get(itemId);
    return i && i._biz === businessId ? i : null;
  }
  async findItemByBarcode(businessId: string, barcode: string) {
    const needle = barcode.trim().toLowerCase();
    return (
      Array.from(this.items.values()).find(
        (i: any) =>
          i._biz === businessId &&
          (String(i.barcode || '').trim().toLowerCase() === needle ||
            String(i.sku || '').trim().toLowerCase() === needle)
      ) || null
    );
  }
  async upsertItem(businessId: string, item: Item) {
    const saved: any = { ...item, _biz: businessId };
    this.items.set(item.id, saved);
    return saved;
  }
  async deleteItem(businessId: string, itemId: string) {
    const i: any = this.items.get(itemId);
    if (i && i._biz === businessId) this.items.delete(itemId);
  }

  async listInvoices(businessId: string) {
    return Array.from(this.invoices.values()).filter((i: any) => i._biz === businessId);
  }
  async getInvoice(businessId: string, invoiceId: string) {
    const inv: any = this.invoices.get(invoiceId);
    return inv && inv._biz === businessId ? inv : null;
  }
  async saveInvoiceWithItems(businessId: string, invoice: Invoice) {
    const saved: any = { ...invoice, _biz: businessId };
    this.invoices.set(invoice.id, saved);
    return saved;
  }
  async deleteInvoice(businessId: string, invoiceId: string) {
    const inv: any = this.invoices.get(invoiceId);
    if (inv && inv._biz === businessId) this.invoices.delete(invoiceId);
  }

  async listExpenses(businessId: string) {
    return Array.from(this.expenses.values()).filter((e: any) => e._biz === businessId);
  }
  async upsertExpense(businessId: string, expense: Expense) {
    const saved: any = { ...expense, _biz: businessId };
    this.expenses.set(expense.id, saved);
    return saved;
  }
  async deleteExpense(businessId: string, expenseId: string) {
    const e: any = this.expenses.get(expenseId);
    if (e && e._biz === businessId) this.expenses.delete(expenseId);
  }

  async listPaymentVouchers(businessId: string) {
    return Array.from(this.vouchers.values()).filter((v: any) => v._biz === businessId);
  }
  async savePaymentVoucher(businessId: string, voucher: PaymentVoucher) {
    const saved: any = { ...voucher, _biz: businessId };
    this.vouchers.set(voucher.id, saved);
    return saved;
  }
  async deletePaymentVoucher(businessId: string, voucherId: string) {
    const v: any = this.vouchers.get(voucherId);
    if (v && v._biz === businessId) this.vouchers.delete(voucherId);
  }

  async listAccounts(businessId: string) {
    return Array.from(this.accounts.values()).filter((a: any) => a._biz === businessId);
  }
  async listJournalEntries(businessId: string) {
    return Array.from(this.journals.values()).filter((j: any) => j._biz === businessId);
  }
  async listStockMovements(businessId: string) {
    return Array.from(this.movements.values()).filter((m: any) => m._biz === businessId);
  }
  async saveStockMovement(businessId: string, movement: StockMovement) {
    const saved: any = { ...movement, _biz: businessId };
    this.movements.set(movement.id, saved);
    return saved;
  }
  async listBankAccounts(businessId: string) {
    return Array.from(this.banks.values()).filter((b: any) => b._biz === businessId);
  }

  async upsertPushToken(record: DevicePushTokenRecord) {
    const saved = { ...record, id: record.id || `dpt_${Date.now()}` };
    this.pushTokens.set(`${record.userId}::${record.expoPushToken}`, saved);
    return saved;
  }
  async deactivatePushToken(userId: string, expoPushToken: string) {
    const key = `${userId}::${expoPushToken}`;
    const existing = this.pushTokens.get(key);
    if (existing) {
      this.pushTokens.set(key, { ...existing, isActive: false });
    }
  }
  async listActivePushTokensForBusiness(businessId: string) {
    return Array.from(this.pushTokens.values()).filter(
      (t) => t.businessId === businessId && t.isActive
    );
  }

  async createSignedDocumentUpload(_businessId: string, storagePath: string) {
    return {
      signedUrl: `https://storage.example.test/signed-upload/${storagePath}`,
      token: 'mock-upload-token',
      path: storagePath,
    };
  }
  async createSignedDocumentDownload(_businessId: string, storagePath: string) {
    return `https://storage.example.test/signed-download/${storagePath}?token=shortlived`;
  }
}

async function apiCall(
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

describe('Bazaar-Guru Mobile (M1-M8) — Cross-Device Sync, RBAC, HSN, Concurrency & Security', () => {
  const BIZ_A = '11111111-1111-4111-8111-111111111111';
  const BIZ_B = '22222222-2222-4222-8222-222222222222';

  const USERS: Record<string, { id: string; email: string; bizId: string; role: BusinessRole; isActive: boolean }> = {
    'tok-owner-a': { id: 'u-owner-a', email: 'owner-a@bazaarguru.test', bizId: BIZ_A, role: 'owner', isActive: true },
    'tok-viewer-a': { id: 'u-viewer-a', email: 'viewer-a@bazaarguru.test', bizId: BIZ_A, role: 'viewer', isActive: true },
    'tok-revoked-a': { id: 'u-revoked-a', email: 'revoked@bazaarguru.test', bizId: BIZ_A, role: 'accountant', isActive: false },
    'tok-owner-b': { id: 'u-owner-b', email: 'owner-b@bazaarguru.test', bizId: BIZ_B, role: 'owner', isActive: true },
  };

  let mobileStore: InMemoryMobileSyncStore;
  let concurrencyStore: InMemoryConcurrencyStore;
  let mobileService: MobileSyncService;
  let hsnTmpDir: string;
  let server: http.Server;

  before(async () => {
    mobileStore = new InMemoryMobileSyncStore();
    concurrencyStore = new InMemoryConcurrencyStore();
    hsnTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-mobile-hsn-'));
    const hsnRepo = new HsnRepository(path.join(hsnTmpDir, 'hsn_mobile_test.db'));
    hsnRepo.upsertBatch([
      {
        code: '84807900',
        codeType: 'HSN',
        chapter: '84',
        heading: '8480',
        subheading: '848079',
        tariffItem: '84807900',
        description: 'Moulding boxes for metal foundry; other moulds for rubber or plastics',
        parentCode: '848079',
        effectiveFrom: '2017-07-01',
        effectiveTo: null,
        isActive: true,
        source: 'HSN_MSTR',
        datasetVersion: 'HSN_SAC_v1',
      },
      {
        code: '998314',
        codeType: 'SAC',
        chapter: '99',
        heading: '9983',
        subheading: '998314',
        tariffItem: null,
        description: 'IT design and development services',
        parentCode: '9983',
        effectiveFrom: '2017-07-01',
        effectiveTo: null,
        isActive: true,
        source: 'SAC_MSTR',
        datasetVersion: 'HSN_SAC_v1',
      },
    ]);

    await mobileStore.saveBusinessProfile(BIZ_A, 'u-owner-a', {
      name: 'DK India Rubber Works',
      gstin: '27AAACD1234E1Z5',
      address: 'Vasai East, Palghar',
      state: 'Maharashtra',
      phone: '9820000001',
      email: 'billing@dkindia.test',
      bankName: 'State Bank of India',
      bankAccount: '123456789012',
      bankIFSC: 'SBIN0001234',
      bankBranch: 'Vasai East',
      upiId: 'dkindia@sbi',
      inventoryConfig: {
        defaultValuationMethod: 'weighted_average',
        allowNegativeStock: false,
        lowStockAlertThreshold: 5,
      },
    });

    await mobileStore.upsertParty(BIZ_A, {
      id: 'party-mh-1',
      name: 'Acrosil Products Pvt Ltd',
      phone: '9820000011',
      gstin: '27AAACA9999B1Z2',
      billingAddress: 'Malad East, Mumbai',
      state: 'Maharashtra',
      outstandingBalance: 0,
      type: 'customer',
    });

    await mobileStore.upsertParty(BIZ_A, {
      id: 'party-ka-1',
      name: 'Bengaluru Mold Tech',
      phone: '9880000022',
      gstin: '29AAACB8888C1Z9',
      billingAddress: 'Peenya Industrial Area, Bengaluru',
      state: 'Karnataka',
      outstandingBalance: 0,
      type: 'customer',
    });

    await mobileStore.upsertParty(BIZ_B, {
      id: 'party-b-secret',
      name: 'Confidential Tenant B Buyer',
      phone: '9999999999',
      billingAddress: 'Delhi',
      state: 'Delhi',
      outstandingBalance: 50000,
      type: 'customer',
    });

    mobileService = new MobileSyncService(
      mobileStore,
      hsnRepo,
      new ConcurrencyService(concurrencyStore)
    );

    const tokenVerifier: TokenVerifier = async (token) => {
      const u = USERS[token];
      return u ? { id: u.id, email: u.email } : null;
    };

    const membershipResolver: MembershipResolver = async (userId, requestedBusinessId) => {
      const match = Object.values(USERS).find((u) => u.id === userId && u.bizId === requestedBusinessId);
      if (!match) {
        return { found: false, reason: 'NOT_FOUND' };
      }
      if (!match.isActive) {
        return { found: false, reason: 'REVOKED' };
      }
      return {
        found: true,
        businessId: match.bizId,
        role: match.role,
        isActive: true,
      };
    };

    const app = createApp({
      hsnRepo,
      tokenVerifier,
      membershipResolver,
      concurrencyStore,
      mobileStore,
      mobileService,
    });

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
  });

  after(async () => {
    (server as any)?.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (hsnTmpDir && fs.existsSync(hsnTmpDir)) {
      fs.rmSync(hsnTmpDir, { recursive: true, force: true });
    }
  });

  it('rejects unauthenticated requests, cross-tenant x-business-id access, and revoked members', async () => {
    const unauth = await apiCall(server, 'GET', '/api/mobile/bootstrap');
    assert.strictEqual(unauth.status, 401);

    const crossTenant = await apiCall(server, 'GET', '/api/mobile/bootstrap', undefined, {
      Authorization: 'Bearer tok-owner-a',
      'x-business-id': BIZ_B,
    });
    assert.strictEqual(crossTenant.status, 403);

    const revoked = await apiCall(server, 'GET', '/api/mobile/bootstrap', undefined, {
      Authorization: 'Bearer tok-revoked-a',
      'x-business-id': BIZ_A,
    });
    assert.strictEqual(revoked.status, 403);
  });

  it('enforces viewer read-only RBAC on mobile mutations', async () => {
    const res = await apiCall(
      server,
      'POST',
      '/api/mobile/parties',
      { name: 'Unauthorized Party', phone: '9000000000', state: 'Maharashtra', type: 'customer' },
      { Authorization: 'Bearer tok-viewer-a', 'x-business-id': BIZ_A }
    );
    assert.strictEqual(res.status, 403);
  });

  it('validates HSN/SAC against authoritative workbook master and allows barcode lookup without deducting stock', async () => {
    // 1. Invalid HSN rejected cleanly
    const badHsn = await apiCall(
      server,
      'POST',
      '/api/mobile/items',
      { name: 'Bad Widget', itemType: 'goods', hsnCode: '99999999', unit: 'PCS', unitPrice: 100, gstRate: 18, stockQty: 20 },
      { Authorization: 'Bearer tok-owner-a', 'x-business-id': BIZ_A }
    );
    assert.strictEqual(badHsn.status, 400);
    assert.strictEqual(badHsn.json.code, 'INVALID_HSN_CODE');

    // 2. Valid 8-digit HSN 84807900 accepted & persisted with barcode
    const goodItem = await apiCall(
      server,
      'POST',
      '/api/mobile/items',
      {
        id: 'item-mold-8480',
        name: 'Injection Mold Cavity',
        itemType: 'goods',
        hsnCode: '84807900',
        sku: 'SKU-MOLD-01',
        barcode: '8901234567890',
        unit: 'NOS',
        unitPrice: 1000,
        gstRate: 18,
        stockQty: 10,
        reorderLevel: 3,
      },
      { Authorization: 'Bearer tok-owner-a', 'x-business-id': BIZ_A }
    );
    assert.strictEqual(goodItem.status, 201);
    assert.strictEqual(goodItem.json.item.hsnCode, '84807900');

    // 3. Barcode scan returns exact item without changing stockQty (still 10)
    const scanRes = await apiCall(
      server,
      'GET',
      '/api/mobile/items/barcode/8901234567890',
      undefined,
      { Authorization: 'Bearer tok-owner-a', 'x-business-id': BIZ_A }
    );
    assert.strictEqual(scanRes.status, 200);
    assert.strictEqual(scanRes.json.item.id, 'item-mold-8480');
    assert.strictEqual(scanRes.json.item.stockQty, 10);
  });

  it('creates intrastate CGST+SGST invoice, enforces idempotency key on retry, and blocks overselling', async () => {
    const headers = {
      Authorization: 'Bearer tok-owner-a',
      'x-business-id': BIZ_A,
      'idempotency-key': 'mob-inv-retry-1',
    };
    const payload = {
      type: 'Tax Invoice',
      invoiceMode: 'inventory_linked',
      partyId: 'party-mh-1',
      paymentMode: 'Credit',
      amountReceived: 0,
      items: [
        {
          itemId: 'item-mold-8480',
          name: 'Injection Mold Cavity',
          itemType: 'goods',
          hsnCode: '84807900',
          qty: 4,
          unit: 'NOS',
          rate: 1000,
          gstRate: 18,
        },
      ],
    };

    const first = await apiCall(server, 'POST', '/api/mobile/invoices', payload, headers);
    assert.strictEqual(first.status, 201);
    assert.strictEqual(first.json.replayed, false);
    assert.strictEqual(first.json.invoice.cgst, 360);
    assert.strictEqual(first.json.invoice.sgst, 360);
    assert.strictEqual(first.json.invoice.igst, 0);
    assert.strictEqual(first.json.invoice.grandTotal, 4720);

    // Retry with identical Idempotency-Key -> replayed, NO double deduction
    const retry = await apiCall(server, 'POST', '/api/mobile/invoices', payload, headers);
    assert.strictEqual(retry.status, 200);
    assert.strictEqual(retry.json.replayed, true);
    assert.strictEqual(retry.json.invoice.id, first.json.invoice.id);

    const itemAfter = await mobileStore.getItem(BIZ_A, 'item-mold-8480');
    assert.strictEqual(itemAfter?.stockQty, 6);

    // Record idempotent payment allocating full Rs 4720 -> balanceDue becomes 0 & status Paid
    const payHeaders = {
      Authorization: 'Bearer tok-owner-a',
      'x-business-id': BIZ_A,
      'idempotency-key': 'mob-pay-retry-1',
    };
    const payFirst = await apiCall(
      server,
      'POST',
      '/api/mobile/payments',
      {
        partyId: 'party-mh-1',
        type: 'payment_in',
        amount: 4720,
        paymentMode: 'UPI',
        invoiceId: first.json.invoice.id,
        referenceNumber: 'UTR-998877',
      },
      payHeaders
    );
    assert.strictEqual(payFirst.status, 201);
    assert.strictEqual(payFirst.json.replayed, false);
    const paidInv = await mobileStore.getInvoice(BIZ_A, first.json.invoice.id);
    assert.strictEqual(paidInv?.balanceDue, 0);
    assert.strictEqual(paidInv?.paymentStatus, 'Paid');

    const payRetry = await apiCall(
      server,
      'POST',
      '/api/mobile/payments',
      {
        partyId: 'party-mh-1',
        type: 'payment_in',
        amount: 4720,
        paymentMode: 'UPI',
        invoiceId: first.json.invoice.id,
        referenceNumber: 'UTR-998877',
      },
      payHeaders
    );
    assert.strictEqual(payRetry.status, 200);
    assert.strictEqual(payRetry.json.replayed, true);

    // Attempt to sell 8 when only 6 remain (allowNegativeStock: false) -> 409
    const oversell = await apiCall(
      server,
      'POST',
      '/api/mobile/invoices',
      {
        ...payload,
        items: [{ ...payload.items[0], qty: 8 }],
      },
      {
        Authorization: 'Bearer tok-owner-a',
        'x-business-id': BIZ_A,
        'idempotency-key': 'mob-inv-oversell',
      }
    );
    assert.strictEqual(oversell.status, 409);
    assert.strictEqual(oversell.json.code, 'INSUFFICIENT_STOCK');
  });

  it('allocates sequential invoice numbers concurrently without collisions & computes interstate IGST', async () => {
    const [r1, r2] = await Promise.all([
      apiCall(
        server,
        'POST',
        '/api/mobile/invoices',
        {
          type: 'Tax Invoice',
          partyId: 'party-ka-1',
          paymentMode: 'Credit',
          items: [
            { itemId: 'item-mold-8480', name: 'Mold', itemType: 'goods', hsnCode: '84807900', qty: 1, unit: 'NOS', rate: 500, gstRate: 18 },
          ],
        },
        { Authorization: 'Bearer tok-owner-a', 'x-business-id': BIZ_A, 'idempotency-key': 'par-1' }
      ),
      apiCall(
        server,
        'POST',
        '/api/mobile/invoices',
        {
          type: 'Tax Invoice',
          partyId: 'party-ka-1',
          paymentMode: 'Credit',
          items: [
            { itemId: 'item-mold-8480', name: 'Mold', itemType: 'goods', hsnCode: '84807900', qty: 1, unit: 'NOS', rate: 500, gstRate: 18 },
          ],
        },
        { Authorization: 'Bearer tok-owner-a', 'x-business-id': BIZ_A, 'idempotency-key': 'par-2' }
      ),
    ]);

    assert.strictEqual(r1.status, 201);
    assert.strictEqual(r2.status, 201);
    assert.notStrictEqual(r1.json.invoice.invoiceNumber, r2.json.invoice.invoiceNumber);
    assert.strictEqual(r1.json.invoice.igst, 90);
    assert.strictEqual(r1.json.invoice.cgst, 0);
  });

  it('detects stale version conflicts on invoice cancel and reverses inventory stock on valid cancel', async () => {
    const created = await apiCall(
      server,
      'POST',
      '/api/mobile/invoices',
      {
        type: 'Tax Invoice',
        invoiceMode: 'inventory_linked',
        partyId: 'party-mh-1',
        paymentMode: 'Credit',
        items: [
          { itemId: 'item-mold-8480', name: 'Mold', itemType: 'goods', hsnCode: '84807900', qty: 2, unit: 'NOS', rate: 200, gstRate: 18 },
        ],
      },
      { Authorization: 'Bearer tok-owner-a', 'x-business-id': BIZ_A, 'idempotency-key': 'cancel-test-1' }
    );
    assert.strictEqual(created.status, 201);
    const inv = created.json.invoice;
    const stockBeforeCancel = (await mobileStore.getItem(BIZ_A, 'item-mold-8480'))!.stockQty;

    // Stale expectedVersion -> 409 CONFLICT_STALE_VERSION
    const stale = await apiCall(
      server,
      'POST',
      `/api/mobile/invoices/${inv.id}/cancel`,
      { reason: 'Test', version: 999 },
      { Authorization: 'Bearer tok-owner-a', 'x-business-id': BIZ_A }
    );
    assert.strictEqual(stale.status, 409);

    // Valid cancel restores +2 units
    const cancelled = await apiCall(
      server,
      'POST',
      `/api/mobile/invoices/${inv.id}/cancel`,
      { reason: 'Customer cancelled', version: inv.version || 1 },
      { Authorization: 'Bearer tok-owner-a', 'x-business-id': BIZ_A }
    );
    assert.strictEqual(cancelled.status, 200);
    assert.strictEqual(cancelled.json.invoice.status, 'Cancelled');
    assert.strictEqual((await mobileStore.getItem(BIZ_A, 'item-mold-8480'))!.stockQty, stockBeforeCancel + 2);
  });

  it('registers privacy-safe push tokens, enforces signed document storage tenant boundaries, and generates UPI QR URIs', async () => {
    // Push token register & unregister
    const reg = await apiCall(
      server,
      'POST',
      '/api/mobile/push-tokens',
      { expoPushToken: 'ExponentPushToken[test1234567890]', platform: 'android', deviceName: 'Pixel 8' },
      { Authorization: 'Bearer tok-owner-a', 'x-business-id': BIZ_A }
    );
    assert.strictEqual(reg.status, 201);

    const safePush = mobileService.buildSafePushMessage({
      to: 'ExponentPushToken[test1234567890]',
      eventType: 'invoice_created',
      businessName: 'DK India Rubber Works',
      entityId: 'inv-1',
    });
    assert(!safePush.body.includes('₹') && !safePush.body.includes('Acrosil'), 'Notification text must not expose amounts or customer names');

    // Upload validation & cross-tenant download block
    const badMime = await apiCall(
      server,
      'POST',
      '/api/mobile/documents/upload-url',
      { fileName: 'payload.exe', mimeType: 'application/x-msdownload', fileSizeBytes: 1024 },
      { Authorization: 'Bearer tok-owner-a', 'x-business-id': BIZ_A }
    );
    assert.strictEqual(badMime.status, 400);

    const crossDownload = await apiCall(
      server,
      'POST',
      '/api/mobile/documents/sign-download',
      { storagePath: `${BIZ_B}/uploads/secret.pdf` },
      { Authorization: 'Bearer tok-owner-a', 'x-business-id': BIZ_A }
    );
    assert.strictEqual(crossDownload.status, 403);

    // Pure UPI QR URI & bank check
    const bizData = (await mobileStore.getBusinessProfile(BIZ_A))!;
    const eff = resolveEffectiveBusinessProfile(bizData.profile, []);
    assert.strictEqual(hasConfiguredBankDetails(eff), true);
    const upi = buildUpiPaymentUri(eff, {
      id: 'inv-x',
      invoiceNumber: 'INV-0001',
      grandTotal: 4720,
      balanceDue: 4720,
    } as any);
    assert(upi && upi.startsWith('upi://pay?pa=dkindia%40sbi'));

    // Pure shared validation & permission helpers
    assert.strictEqual(validateTeamInviteInput({ invitedName: 'Rohan', email: 'rohan@co.in', role: 'accountant' }), null);
    assert.strictEqual(isValidEmail('rohan@co.in'), true);
    assert.strictEqual(isValidGstin('27AAACD1234E1Z5'), true);
    assert.strictEqual(validateInvoiceDraftInput({ partyId: 'party-mh-1', itemsCount: 1 }), null);
    assert.strictEqual(hasPermission('viewer', 'edit', 'sales'), false);
    assert.ok(ROLE_METADATA.owner.label);
  });

  it('confirms mobile and shared packages contain ZERO server secrets or unencrypted AsyncStorage tokens', () => {
    const scanDirs = [
      path.resolve('apps/mobile'),
      path.resolve('packages'),
    ];
    const forbidden = [
      'SUPABASE_SECRET_KEY',
      'SUPABASE_SERVICE_ROLE_KEY',
      'BREVO_API_KEY',
      'sb_secret_',
      'xkeysib-',
      'postgresql://',
      '@react-native-async-storage/async-storage',
    ];

    const checkDir = (dir: string) => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === '.expo' || entry.name === '.expo-verify-dist' || entry.name === 'dist') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          checkDir(full);
        } else if (/\.(ts|tsx|js|jsx|json|env.*)$/i.test(entry.name)) {
          const content = fs.readFileSync(full, 'utf8');
          const nonCommentContent = entry.name.startsWith('.env')
            ? content
                .split(/\r?\n/)
                .filter((line) => !line.trim().startsWith('#'))
                .join('\n')
            : content;
          for (const pat of forbidden) {
            assert(!nonCommentContent.includes(pat), `Forbidden pattern "${pat}" found in ${full}`);
          }
        }
      }
    };

    for (const d of scanDirs) checkDir(d);
  });

  it('verifies full CRUD lifecycle across Parties, Items, Invoices, Payments, and Expenses', async () => {
    const authHeaders = { Authorization: 'Bearer tok-owner-a', 'x-business-id': BIZ_A };

    // 1. Party CRUD
    const pCreate = await apiCall(server, 'POST', '/api/mobile/parties', {
      name: 'CRUD Test Party',
      type: 'customer',
      state: 'Maharashtra',
    }, authHeaders);
    assert.strictEqual(pCreate.status, 201);
    const pId = pCreate.json.party.id;

    const pEdit = await apiCall(server, 'PUT', `/api/mobile/parties/${pId}`, {
      name: 'CRUD Test Party Updated',
      type: 'customer',
      version: pCreate.json.party.version,
    }, authHeaders);
    assert.strictEqual(pEdit.status, 200);
    assert.strictEqual(pEdit.json.party.name, 'CRUD Test Party Updated');

    // 2. Item CRUD
    const iCreate = await apiCall(server, 'POST', '/api/mobile/items', {
      name: 'CRUD Mould',
      itemType: 'goods',
      hsnCode: '84807900',
      unitPrice: 1000,
      gstRate: 18,
      stockQty: 20,
    }, authHeaders);
    assert.strictEqual(iCreate.status, 201);
    const iId = iCreate.json.item.id;

    const iEdit = await apiCall(server, 'PUT', `/api/mobile/items/${iId}`, {
      name: 'CRUD Mould v2',
      itemType: 'goods',
      hsnCode: '84807900',
      unitPrice: 1200,
      gstRate: 18,
      version: iCreate.json.item.version,
    }, authHeaders);
    assert.strictEqual(iEdit.status, 200);
    assert.strictEqual(iEdit.json.item.unitPrice, 1200);

    // 3. Invoice Create -> Update -> Delete + Reference Guards
    const invCreate = await apiCall(server, 'POST', '/api/mobile/invoices', {
      type: 'Tax Invoice',
      invoiceMode: 'inventory_linked',
      partyId: pId,
      date: '2026-12-15',
      paymentMode: 'Credit',
      amountReceived: 0,
      items: [{ itemId: iId, name: 'CRUD Mould v2', itemType: 'goods', hsnCode: '84807900', qty: 2, rate: 1200, gstRate: 18 }],
    }, authHeaders);
    assert.strictEqual(invCreate.status, 201);
    const invId = invCreate.json.invoice.id;
    assert.strictEqual((await mobileStore.getItem(BIZ_A, iId))?.stockQty, 18);

    // Referenced party & item cannot be deleted while active invoice exists
    const pBlocked = await apiCall(server, 'DELETE', `/api/mobile/parties/${pId}`, undefined, authHeaders);
    assert.strictEqual(pBlocked.status, 409);
    const iBlocked = await apiCall(server, 'DELETE', `/api/mobile/items/${iId}`, undefined, authHeaders);
    assert.strictEqual(iBlocked.status, 409);

    // Update invoice qty 2 -> 5 and check stock updates cleanly (20 - 5 = 15)
    const invEdit = await apiCall(server, 'PUT', `/api/mobile/invoices/${invId}`, {
      type: 'Tax Invoice',
      invoiceMode: 'inventory_linked',
      partyId: pId,
      date: '2026-12-15',
      paymentMode: 'Credit',
      amountReceived: 0,
      version: invCreate.json.invoice.version,
      items: [{ itemId: iId, name: 'CRUD Mould v2', itemType: 'goods', hsnCode: '84807900', qty: 5, rate: 1200, gstRate: 18 }],
    }, authHeaders);
    assert.strictEqual(invEdit.status, 200);
    assert.strictEqual((await mobileStore.getItem(BIZ_A, iId))?.stockQty, 15);

    // 4. Payment Create + Delete (reverses invoice balance cleanly)
    const payCreate = await apiCall(server, 'POST', '/api/mobile/payments', {
      partyId: pId,
      type: 'payment_in',
      amount: 1000,
      paymentMode: 'UPI',
      invoiceId: invId,
    }, authHeaders);
    assert.strictEqual(payCreate.status, 201);
    assert.strictEqual((await mobileStore.getInvoice(BIZ_A, invId))?.amountReceived, 1000);

    const payDel = await apiCall(server, 'DELETE', `/api/mobile/payments/${payCreate.json.voucher.id}`, undefined, authHeaders);
    assert.strictEqual(payDel.status, 200);
    assert.strictEqual((await mobileStore.getInvoice(BIZ_A, invId))?.amountReceived, 0);

    // Delete invoice reverses stock back to 20 and unblocks party & item delete
    const invDel = await apiCall(server, 'DELETE', `/api/mobile/invoices/${invId}`, undefined, authHeaders);
    assert.strictEqual(invDel.status, 200);
    assert.strictEqual((await mobileStore.getItem(BIZ_A, iId))?.stockQty, 20);

    const iDel = await apiCall(server, 'DELETE', `/api/mobile/items/${iId}`, undefined, authHeaders);
    assert.strictEqual(iDel.status, 200);
    const pDel = await apiCall(server, 'DELETE', `/api/mobile/parties/${pId}`, undefined, authHeaders);
    assert.strictEqual(pDel.status, 200);

    // 5. Expense CRUD
    const expCreate = await apiCall(server, 'POST', '/api/mobile/expenses', {
      category: 'Others',
      vendorName: 'Courier',
      description: 'Parcel dispatch',
      amount: 350,
      paymentMode: 'Cash',
    }, authHeaders);
    assert.strictEqual(expCreate.status, 201);
    const expEdit = await apiCall(server, 'PUT', `/api/mobile/expenses/${expCreate.json.expense.id}`, {
      category: 'Others',
      vendorName: 'Courier Express',
      description: 'Parcel dispatch v2',
      amount: 450,
      paymentMode: 'UPI',
    }, authHeaders);
    assert.strictEqual(expEdit.status, 200);
    assert.strictEqual(expEdit.json.expense.amount, 450);
    const expDel = await apiCall(server, 'DELETE', `/api/mobile/expenses/${expCreate.json.expense.id}`, undefined, authHeaders);
    assert.strictEqual(expDel.status, 200);
  });
});
