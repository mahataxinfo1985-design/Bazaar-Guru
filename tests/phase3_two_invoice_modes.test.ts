import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMobileSyncRouter } from '../server/routes/mobileSyncRoutes';
import {
  MobileSyncService,
  MobileSyncStore,
  DevicePushTokenRecord,
} from '../server/services/mobileSyncService';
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
  computeGodownStockQty,
  getInvoiceModeLabel,
  resolveNewInvoiceMode,
  shouldAffectInventoryForDocument,
} from '../src/services/inventory/invoiceModeService';
import { processSalesReturn } from '../src/services/workflows/returnService';
import { generateDefaultAccounts } from '../src/services/accounting/chartOfAccounts';
import { HsnRepository } from '../server/hsn/hsnRepository';
import { BusinessProfile, Expense, Invoice, Item, Party, StockMovement } from '../src/types';
import { Account, AccountingPeriod, JournalEntry, PaymentVoucher } from '../src/types/accounting';
import { BankAccount } from '../src/types/banking';
import { InventoryValuationLayer, ProductBatch, Warehouse } from '../src/types/inventory';

class Phase3MemoryStore implements MobileSyncStore {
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
  layers = new Map<string, InventoryValuationLayer[]>();
  banks = new Map<string, BankAccount[]>();
  periods = new Map<string, AccountingPeriod[]>();
  batches = new Map<string, ProductBatch[]>();
  pushTokens: DevicePushTokenRecord[] = [];
  auditEvents: any[] = [];

  async getBusinessProfile(businessId: string) {
    const profile = this.profiles.get(businessId);
    return profile ? { profile, settingsPayload: null } : null;
  }

  async saveBusinessProfile(businessId: string, _ownerId: string, patch: Partial<BusinessProfile>) {
    const cur = this.profiles.get(businessId)!;
    const next = { ...cur, ...patch };
    this.profiles.set(businessId, next);
    return next;
  }

  async listParties(businessId: string) {
    return [...(this.parties.get(businessId) || [])];
  }
  async getParty(businessId: string, partyId: string) {
    return (this.parties.get(businessId) || []).find((p) => p.id === partyId) || null;
  }
  async upsertParty(businessId: string, party: Party) {
    const list = this.parties.get(businessId) || [];
    const idx = list.findIndex((p) => p.id === party.id);
    if (idx >= 0) list[idx] = party;
    else list.push(party);
    this.parties.set(businessId, list);
    return party;
  }

  async listWarehouses(businessId: string) {
    return [...(this.warehouses.get(businessId) || [])];
  }

  async listItems(businessId: string) {
    return [...(this.items.get(businessId) || [])];
  }
  async getItem(businessId: string, itemId: string) {
    return (this.items.get(businessId) || []).find((i) => i.id === itemId) || null;
  }
  async findItemByBarcode(businessId: string, barcode: string) {
    return (
      (this.items.get(businessId) || []).find(
        (i) => i.barcode === barcode || i.sku === barcode
      ) || null
    );
  }
  async upsertItem(businessId: string, item: Item) {
    const list = this.items.get(businessId) || [];
    const idx = list.findIndex((i) => i.id === item.id);
    if (idx >= 0) list[idx] = item;
    else list.push(item);
    this.items.set(businessId, list);
    return item;
  }

  async listInvoices(businessId: string) {
    return [...(this.invoices.get(businessId) || [])];
  }
  async getInvoice(businessId: string, invoiceId: string) {
    return (this.invoices.get(businessId) || []).find((i) => i.id === invoiceId) || null;
  }
  async saveInvoiceWithItems(businessId: string, invoice: Invoice) {
    const list = this.invoices.get(businessId) || [];
    const idx = list.findIndex((i) => i.id === invoice.id);
    if (idx >= 0) list[idx] = invoice;
    else list.push(invoice);
    this.invoices.set(businessId, list);
    return invoice;
  }
  async deleteInvoice(businessId: string, invoiceId: string) {
    this.invoices.set(
      businessId,
      (this.invoices.get(businessId) || []).filter((i) => i.id !== invoiceId)
    );
  }

  async listExpenses(businessId: string) {
    return [...(this.expenses.get(businessId) || [])];
  }
  async upsertExpense(businessId: string, expense: Expense) {
    const list = this.expenses.get(businessId) || [];
    list.push(expense);
    this.expenses.set(businessId, list);
    return expense;
  }

  async listPaymentVouchers(businessId: string) {
    return [...(this.vouchers.get(businessId) || [])];
  }
  async savePaymentVoucher(businessId: string, voucher: PaymentVoucher) {
    const list = this.vouchers.get(businessId) || [];
    const idx = list.findIndex((v) => v.id === voucher.id);
    if (idx >= 0) list[idx] = voucher;
    else list.push(voucher);
    this.vouchers.set(businessId, list);
    return voucher;
  }

  async listAccounts(businessId: string) {
    return [...(this.accounts.get(businessId) || [])];
  }
  async listJournalEntries(businessId: string) {
    return [...(this.journals.get(businessId) || [])];
  }
  async saveJournalEntry(businessId: string, entry: JournalEntry) {
    const list = this.journals.get(businessId) || [];
    const idx = list.findIndex((j) => j.id === entry.id);
    if (idx >= 0) list[idx] = entry;
    else list.push(entry);
    this.journals.set(businessId, list);
    return entry;
  }
  async deleteJournalBySource(businessId: string, sourceId: string) {
    this.journals.set(
      businessId,
      (this.journals.get(businessId) || []).filter((j) => j.sourceId !== sourceId)
    );
  }

  async listStockMovements(businessId: string) {
    return [...(this.movements.get(businessId) || [])];
  }
  async saveStockMovement(businessId: string, movement: StockMovement) {
    const list = this.movements.get(businessId) || [];
    list.push(movement);
    this.movements.set(businessId, list);
    return movement;
  }
  async deleteStockMovement(businessId: string, movementId: string) {
    this.movements.set(
      businessId,
      (this.movements.get(businessId) || []).filter((m) => m.id !== movementId)
    );
  }

  async listInventoryLayers(businessId: string) {
    return [...(this.layers.get(businessId) || [])];
  }
  async saveInventoryLayer(businessId: string, layer: InventoryValuationLayer) {
    const list = this.layers.get(businessId) || [];
    const idx = list.findIndex((l) => l.id === layer.id);
    if (idx >= 0) list[idx] = layer;
    else list.push(layer);
    this.layers.set(businessId, list);
    return layer;
  }

  async listBankAccounts(businessId: string) {
    return [...(this.banks.get(businessId) || [])];
  }
  async listAccountingPeriods(businessId: string) {
    return [...(this.periods.get(businessId) || [])];
  }
  async listBatches(businessId: string) {
    return [...(this.batches.get(businessId) || [])];
  }
  async upsertPushToken(rec: DevicePushTokenRecord) {
    this.pushTokens.push(rec);
    return rec;
  }
  async deactivatePushToken() {}
  async listActivePushTokensForBusiness() {
    return [];
  }
  async logAudit(businessId: string, userId: string, action: string, entityType: string, entityId: string, metadata?: any) {
    this.auditEvents.push({ businessId, userId, action, entityType, entityId, metadata });
  }
}

class Phase3ConcurrencyStore implements ConcurrencyStore {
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

async function reqJson(server: http.Server, method: string, pathUrl: string, body?: any, headers: Record<string, string> = {}) {
  const addr = server.address() as any;
  const res = await fetch(`http://127.0.0.1:${addr.port}${pathUrl}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

describe('Phase 3: Two Invoice Modes (Non-Inventory default vs Inventory-Linked with Godown)', () => {
  const BIZ = 'biz_p3_modes_001';
  const WH_MAIN = 'wh_p3_main';
  const WH_SEC = 'wh_p3_sec';
  const store = new Phase3MemoryStore();
  const concurrencyStore = new Phase3ConcurrencyStore();
  let server: http.Server;
  let hsnRepo: HsnRepository;
  let tmpDir: string;

  const authHeaders = { Authorization: 'Bearer tok-owner-p3', 'x-business-id': BIZ };

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-modes-'));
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
      {
        code: '998314',
        codeType: 'SAC',
        chapter: '99',
        heading: '9983',
        subheading: '99831',
        tariffItem: '998314',
        description: 'IT design and consulting services',
        parentCode: '9983',
        effectiveFrom: '2017-07-01',
        effectiveTo: null,
        isActive: true,
        source: 'SAC_MSTR',
        datasetVersion: 'v1',
      },
    ]);

    store.profiles.set(BIZ, {
      id: BIZ,
      name: 'Precision Polymers Pvt Ltd',
      gstin: '27AADCP1234F1Z5',
      address: 'MIDC Chakan',
      state: 'Maharashtra',
      phone: '9900001111',
      email: 'ops@precision.example',
      bankName: 'HDFC',
      bankAccount: '123456',
      bankIFSC: 'HDFC0000001',
      bankBranch: 'Pune',
      inventoryConfig: {
        defaultValuationMethod: 'fifo',
        allowNegativeStock: false,
        lowStockAlertThreshold: 2,
      },
    });
    store.warehouses.set(BIZ, [
      { id: WH_MAIN, name: 'Main Godown', code: 'MAIN', address: 'Chakan', isDefault: true, isActive: true, createdAt: '2026-01-01T00:00:00Z' },
      { id: WH_SEC, name: 'Bhiwandi Hub', code: 'BHI', address: 'Bhiwandi', isDefault: false, isActive: true, createdAt: '2026-01-01T00:00:00Z' },
    ]);
    store.accounts.set(BIZ, generateDefaultAccounts(BIZ));
    store.parties.set(BIZ, [
      { id: 'cust_p3', name: 'Apex Traders', phone: '9888888888', billingAddress: 'Mumbai', state: 'Maharashtra', type: 'customer', openingBalance: 0, outstandingBalance: 0 },
      { id: 'supp_p3', name: 'SteelSource India', phone: '9777777777', billingAddress: 'Pune', state: 'Maharashtra', type: 'supplier', openingBalance: 0, outstandingBalance: 0 },
    ]);
    store.items.set(BIZ, [
      {
        id: 'item_zero',
        name: 'Zero-Stock Tooling Block',
        itemType: 'goods',
        trackStock: true, // catalog flag MUST NOT trigger stock checks on non-inventory invoice!
        hsnCode: '84807900',
        unit: 'PCS',
        unitPrice: 2000,
        purchasePrice: 1200,
        costPrice: 1200,
        gstRate: 18,
        stockQty: 0,
        warehouseId: WH_MAIN,
        createdAt: '2026-01-01T00:00:00Z',
      },
      {
        id: 'item_stocked',
        name: 'Standard Die Block',
        itemType: 'goods',
        trackStock: true,
        hsnCode: '84807900',
        unit: 'PCS',
        unitPrice: 1500,
        purchasePrice: 900,
        costPrice: 900,
        gstRate: 18,
        stockQty: 10,
        warehouseId: WH_MAIN,
        createdAt: '2026-01-01T00:00:00Z',
      },
    ]);
    store.layers.set(BIZ, [
      {
        id: 'layer_seed_1',
        productId: 'item_stocked',
        warehouseId: WH_MAIN,
        purchaseDate: '2026-01-05',
        referenceType: 'opening',
        originalQuantity: 10,
        remainingQuantity: 10,
        unitCost: 900,
        totalCost: 9000,
        createdAt: '2026-01-05T00:00:00Z',
      },
    ]);

    const service = new MobileSyncService(store, hsnRepo, new ConcurrencyService(concurrencyStore));
    const app = express();
    app.use(express.json());
    const tokenVerifier: TokenVerifier = async (token) =>
      token === 'tok-owner-p3' ? { id: 'u_owner_p3', email: 'owner@precision.example' } : null;
    const membershipResolver: MembershipResolver = async (userId, reqBiz) =>
      userId === 'u_owner_p3' && (!reqBiz || reqBiz === BIZ)
        ? { found: true, businessId: BIZ, role: 'owner', isActive: true }
        : { found: false, reason: 'NOT_FOUND' };

    app.use(
      '/api/mobile',
      createMobileSyncRouter({
        mobileStore: store,
        hsnRepo,
        tokenVerifier,
        membershipResolver,
        mobileService: service,
      })
    );
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('1. Shared helper enforces Non-Inventory default and never infers mode from item flags', () => {
    assert.equal(resolveNewInvoiceMode(undefined), 'non_inventory');
    assert.equal(resolveNewInvoiceMode('non_inventory'), 'non_inventory');
    assert.equal(resolveNewInvoiceMode('inventory_linked'), 'inventory_linked');
    assert.equal(getInvoiceModeLabel('non_inventory'), 'Non-Inventory Invoice');
    assert.equal(getInvoiceModeLabel('inventory_linked'), 'Inventory-Linked Invoice');

    assert.equal(
      shouldAffectInventoryForDocument({ id: 'i1', invoiceMode: 'non_inventory', type: 'Tax Invoice', status: 'Active' }),
      false
    );
    assert.equal(
      shouldAffectInventoryForDocument({ id: 'i2', invoiceMode: 'inventory_linked', type: 'Tax Invoice', status: 'Active' }),
      true
    );
    assert.equal(
      shouldAffectInventoryForDocument({ id: 'i3', invoiceMode: 'inventory_linked', type: 'Tax Invoice', status: 'Draft' }),
      false
    );
  });

  it('2. Non-Inventory Invoice allows 0-stock & custom items without stock check, creates GST + Sales Journal (no COGS), and cancel/return leaves stock untouched', async () => {
    const res = await reqJson(
      server,
      'POST',
      '/api/mobile/invoices',
      {
        type: 'Tax Invoice',
        // invoiceMode omitted -> defaults explicitly to 'non_inventory' even with trackStock: true goods!
        partyId: 'cust_p3',
        date: '2026-12-10',
        paymentMode: 'Credit',
        items: [
          {
            itemId: 'item_zero',
            name: 'Zero-Stock Tooling Block',
            itemType: 'goods',
            hsnCode: '84807900',
            qty: 3,
            rate: 2000,
            gstRate: 18,
          },
          {
            itemId: '',
            name: 'Custom On-Site Installation',
            itemType: 'service',
            sacCode: '998314',
            qty: 1,
            rate: 1000,
            gstRate: 18,
          },
        ],
      },
      { ...authHeaders, 'Idempotency-Key': 'p3-non-inv-1' }
    );

    assert.equal(res.status, 201);
    const inv = res.json.invoice as Invoice;
    assert.equal(inv.invoiceMode, 'non_inventory');
    assert.equal(inv.warehouseId, undefined);
    assert.equal(inv.taxableAmount, 7000);
    assert.equal(inv.cgst, 630);
    assert.equal(inv.sgst, 630);
    assert.equal(inv.grandTotal, 8260);

    // Zero stock change, zero stock movements, zero COGS journal
    assert.equal((await store.getItem(BIZ, 'item_zero'))?.stockQty, 0);
    const moves = (await store.listStockMovements(BIZ)).filter((m) => m.referenceId === inv.id);
    assert.equal(moves.length, 0);

    const journals = (await store.listJournalEntries(BIZ)).filter((j) => j.sourceId === inv.id);
    assert.equal(journals.length, 1, 'Non-inventory invoice must only post Sales journal (no COGS journal)');
    assert.equal(journals[0].sourceType, 'sales_invoice');
    assert.equal(journals[0].totalDebit, 8260);
    assert.equal(journals[0].totalCredit, 8260);

    // Sales return against non-inventory invoice via returnService must NOT create stock movements
    const origNonInv: Invoice = { ...inv };
    const retResult = await processSalesReturn(
      origNonInv,
      'CN-P3-NONINV-1',
      [{ itemId: 'item_zero', name: 'Zero-Stock Tooling Block', returnQty: 1, unitPrice: 2000, gstRate: 18, reason: 'other' }],
      WH_MAIN,
      'Apex Traders',
      { allInvoices: [origNonInv] }
    );
    assert.equal(retResult.stockMovementIds.length, 0, 'Non-inventory sales return must not restock');

    // Cancel non-inventory invoice leaves stock at 0 and posts exactly 1 reversal journal
    const cancelRes = await reqJson(
      server,
      'POST',
      `/api/mobile/invoices/${inv.id}/cancel`,
      { reason: 'Test non-inventory cancel', version: inv.version },
      authHeaders
    );
    assert.equal(cancelRes.status, 200);
    assert.equal((await store.getItem(BIZ, 'item_zero'))?.stockQty, 0);
    assert.equal((await store.listStockMovements(BIZ)).filter((m) => m.referenceId === inv.id).length, 0);
    const journalsAfterCancel = (await store.listJournalEntries(BIZ)).filter((j) => j.sourceId === inv.id);
    assert.equal(journalsAfterCancel.length, 2, '1 sales journal + 1 reversal journal only');
  });

  it('3. Inventory-Linked Invoice validates stock by godown, deducts stock, records movements + COGS journal, and prevents duplicate journals on edit/cancel', async () => {
    // Attempt oversell from Bhiwandi Hub (has 0 units while Main Godown has 10) -> blocked!
    const wrongGodown = await reqJson(
      server,
      'POST',
      '/api/mobile/invoices',
      {
        type: 'Tax Invoice',
        invoiceMode: 'inventory_linked',
        warehouseId: WH_SEC,
        partyId: 'cust_p3',
        date: '2026-12-11',
        paymentMode: 'Credit',
        items: [
          { itemId: 'item_stocked', name: 'Standard Die Block', itemType: 'goods', hsnCode: '84807900', qty: 2, rate: 1500, gstRate: 18 },
        ],
      },
      { ...authHeaders, 'Idempotency-Key': 'p3-inv-wrong-wh' }
    );
    assert.equal(wrongGodown.status, 409);
    assert.equal(wrongGodown.json.code, 'INSUFFICIENT_STOCK');
    assert.match(wrongGodown.json.error, /Bhiwandi Hub/);

    // Post Inventory-Linked Invoice from Main Godown (qty 4 out of 10)
    const createRes = await reqJson(
      server,
      'POST',
      '/api/mobile/invoices',
      {
        type: 'Tax Invoice',
        invoiceMode: 'inventory_linked',
        warehouseId: WH_MAIN,
        partyId: 'cust_p3',
        date: '2026-12-11',
        paymentMode: 'Credit',
        items: [
          { itemId: 'item_stocked', name: 'Standard Die Block', itemType: 'goods', hsnCode: '84807900', qty: 4, rate: 1500, gstRate: 18 },
        ],
      },
      { ...authHeaders, 'Idempotency-Key': 'p3-inv-main-1' }
    );
    assert.equal(createRes.status, 201);
    const inv = createRes.json.invoice as Invoice;
    assert.equal(inv.invoiceMode, 'inventory_linked');
    assert.equal(inv.warehouseId, WH_MAIN);
    assert.equal(inv.warehouseName, 'Main Godown');

    // Verify godown stock, global stockQty, FIFO layer consumption, movement & Sales+COGS journals
    assert.equal((await store.getItem(BIZ, 'item_stocked'))?.stockQty, 6);
    const moves = (await store.listStockMovements(BIZ)).filter((m) => m.referenceId === inv.id);
    assert.equal(moves.length, 1);
    assert.equal(moves[0].warehouseId, WH_MAIN);
    assert.equal(moves[0].quantityOut, 4);
    assert.equal(moves[0].totalCost, 3600); // 4 * 900 FIFO cost
    assert.equal(
      computeGodownStockQty({
        item: (await store.getItem(BIZ, 'item_stocked'))!,
        warehouseId: WH_MAIN,
        stockMovements: await store.listStockMovements(BIZ),
        warehouses: await store.listWarehouses(BIZ),
      }),
      6
    );
    assert.equal(
      computeGodownStockQty({
        item: (await store.getItem(BIZ, 'item_stocked'))!,
        warehouseId: WH_SEC,
        stockMovements: await store.listStockMovements(BIZ),
        warehouses: await store.listWarehouses(BIZ),
      }),
      0
    );

    const journals = (await store.listJournalEntries(BIZ)).filter((j) => j.sourceId === inv.id);
    assert.equal(journals.length, 2, 'Must post Sales Journal + COGS Journal');
    const cogsJ = journals.find((j) => j.sourceType === 'cogs');
    assert.ok(cogsJ);
    assert.equal(cogsJ.totalDebit, 3600);
    assert.equal(cogsJ.totalCredit, 3600);

    // Edit invoice qty 4 -> 5 -> no duplicate Sales/COGS journals, net stock is 5
    const editRes = await reqJson(
      server,
      'PUT',
      `/api/mobile/invoices/${inv.id}`,
      {
        type: 'Tax Invoice',
        invoiceMode: 'inventory_linked',
        warehouseId: WH_MAIN,
        partyId: 'cust_p3',
        date: '2026-12-11',
        paymentMode: 'Credit',
        version: inv.version,
        items: [
          { itemId: 'item_stocked', name: 'Standard Die Block', itemType: 'goods', hsnCode: '84807900', qty: 5, rate: 1500, gstRate: 18 },
        ],
      },
      authHeaders
    );
    assert.equal(editRes.status, 200);
    assert.equal((await store.getItem(BIZ, 'item_stocked'))?.stockQty, 5);
    const journalsAfterEdit = (await store.listJournalEntries(BIZ)).filter((j) => j.sourceId === inv.id);
    assert.equal(journalsAfterEdit.filter((j) => j.sourceType === 'sales_invoice').length, 1);
    assert.equal(journalsAfterEdit.filter((j) => j.sourceType === 'cogs').length, 1);

    // Purchase Bill (Inventory-Linked) adds +3 into Bhiwandi Hub!
    const purRes = await reqJson(
      server,
      'POST',
      '/api/mobile/invoices',
      {
        type: 'Purchase Invoice',
        invoiceMode: 'inventory_linked',
        warehouseId: WH_SEC,
        partyId: 'supp_p3',
        date: '2026-12-12',
        paymentMode: 'Credit',
        items: [
          { itemId: 'item_stocked', name: 'Standard Die Block', itemType: 'goods', hsnCode: '84807900', qty: 3, rate: 950, gstRate: 18 },
        ],
      },
      { ...authHeaders, 'Idempotency-Key': 'p3-pur-sec-1' }
    );
    assert.equal(purRes.status, 201);
    assert.equal((await store.getItem(BIZ, 'item_stocked'))?.stockQty, 8);
    assert.equal(
      computeGodownStockQty({
        item: (await store.getItem(BIZ, 'item_stocked'))!,
        warehouseId: WH_SEC,
        stockMovements: await store.listStockMovements(BIZ),
        warehouses: await store.listWarehouses(BIZ),
      }),
      3
    );

    // Cancel edited invoice restores 5 units & reverses both Sales and COGS journals once
    const cancelRes = await reqJson(
      server,
      'POST',
      `/api/mobile/invoices/${inv.id}/cancel`,
      { reason: 'Order withdrawn', version: editRes.json.invoice.version },
      authHeaders
    );
    assert.equal(cancelRes.status, 200);
    assert.equal((await store.getItem(BIZ, 'item_stocked'))?.stockQty, 13);
    // Double cancel is idempotent (no duplicate reversal)
    const cancelAgain = await reqJson(
      server,
      'POST',
      `/api/mobile/invoices/${inv.id}/cancel`,
      { reason: 'Order withdrawn again', version: editRes.json.invoice.version },
      authHeaders
    );
    assert.equal(cancelAgain.status, 200);
    assert.equal((await store.getItem(BIZ, 'item_stocked'))?.stockQty, 13);

    // Bootstrap exposes warehouses list cleanly for Mobile
    const boot = await reqJson(server, 'GET', '/api/mobile/bootstrap', undefined, authHeaders);
    assert.equal(boot.status, 200);
    assert.equal(boot.json.warehouses.length, 2);
  });
});
