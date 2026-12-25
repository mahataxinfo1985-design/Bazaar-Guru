import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
import {
  validateReturnEligibility,
  processSalesReturn,
  processPurchaseReturn,
} from '../src/services/workflows/returnService';
import { generateDefaultAccounts } from '../src/services/accounting/chartOfAccounts';
import { HsnRepository } from '../server/hsn/hsnRepository';
import { clearMemoryStores, idbPut } from '../src/services/storage/idb';
import { BusinessProfile, Expense, Invoice, Item, Party, StockMovement } from '../src/types';
import { Account, AccountingPeriod, JournalEntry, PaymentVoucher } from '../src/types/accounting';
import { BankAccount } from '../src/types/banking';
import { InventoryValuationLayer, ProductBatch, Warehouse } from '../src/types/inventory';

class Phase8MemoryStore implements MobileSyncStore {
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
  async listParties(businessId: string) { return [...(this.parties.get(businessId) || [])]; }
  async getParty(businessId: string, id: string) { return (this.parties.get(businessId) || []).find((p) => p.id === id) || null; }
  async upsertParty(businessId: string, party: Party) {
    const list = this.parties.get(businessId) || [];
    this.parties.set(businessId, [party, ...list.filter((p) => p.id !== party.id)]);
    return party;
  }
  async listItems(businessId: string) { return [...(this.items.get(businessId) || [])]; }
  async getItem(businessId: string, id: string) { return (this.items.get(businessId) || []).find((i) => i.id === id) || null; }
  async findItemByBarcode(businessId: string, barcode: string) {
    return (this.items.get(businessId) || []).find((i) => (i as any).barcode === barcode) || null;
  }
  async upsertItem(businessId: string, item: Item) {
    const list = this.items.get(businessId) || [];
    this.items.set(businessId, [item, ...list.filter((i) => i.id !== item.id)]);
    return item;
  }
  async listWarehouses(businessId: string) { return [...(this.warehouses.get(businessId) || [])]; }
  async listInvoices(businessId: string) { return [...(this.invoices.get(businessId) || [])]; }
  async getInvoice(businessId: string, id: string) { return (this.invoices.get(businessId) || []).find((i) => i.id === id) || null; }
  async saveInvoiceWithItems(businessId: string, invoice: Invoice) {
    const list = this.invoices.get(businessId) || [];
    this.invoices.set(businessId, [invoice, ...list.filter((i) => i.id !== invoice.id)]);
    return invoice;
  }
  async softDeleteInvoice(businessId: string, id: string) {
    const list = this.invoices.get(businessId) || [];
    this.invoices.set(businessId, list.map((i) => (i.id === id ? { ...i, deleted: true } : i)));
  }
  async deleteInvoice(businessId: string, id: string) {
    const list = this.invoices.get(businessId) || [];
    this.invoices.set(businessId, list.filter((i) => i.id !== id));
  }
  async listExpenses(businessId: string) { return [...(this.expenses.get(businessId) || [])]; }
  async upsertExpense(businessId: string, expense: Expense) {
    const list = this.expenses.get(businessId) || [];
    this.expenses.set(businessId, [expense, ...list.filter((e) => e.id !== expense.id)]);
    return expense;
  }
  async deleteExpense(businessId: string, id: string) {
    this.expenses.set(businessId, (this.expenses.get(businessId) || []).filter((e) => e.id !== id));
  }
  async listPaymentVouchers(businessId: string) { return [...(this.vouchers.get(businessId) || [])]; }
  async savePaymentVoucher(businessId: string, voucher: PaymentVoucher) {
    const list = this.vouchers.get(businessId) || [];
    this.vouchers.set(businessId, [voucher, ...list.filter((v) => v.id !== voucher.id)]);
    return voucher;
  }
  async listAccounts(businessId: string) { return [...(this.accounts.get(businessId) || [])]; }
  async listJournalEntries(businessId: string) { return [...(this.journals.get(businessId) || [])]; }
  async saveJournalEntry(businessId: string, entry: JournalEntry) {
    const list = this.journals.get(businessId) || [];
    this.journals.set(businessId, [entry, ...list.filter((j) => j.id !== entry.id)]);
    return entry;
  }
  async deleteJournalBySource(businessId: string, sourceId: string) {
    this.journals.set(businessId, (this.journals.get(businessId) || []).filter((j) => j.sourceId !== sourceId));
  }
  async listStockMovements(businessId: string) { return [...(this.movements.get(businessId) || [])]; }
  async saveStockMovement(businessId: string, movement: StockMovement) {
    const list = this.movements.get(businessId) || [];
    this.movements.set(businessId, [movement, ...list.filter((m) => m.id !== movement.id)]);
    return movement;
  }
  async deleteStockMovement(businessId: string, id: string) {
    this.movements.set(businessId, (this.movements.get(businessId) || []).filter((m) => m.id !== id));
  }
  async listInventoryLayers(businessId: string) { return [...(this.layers.get(businessId) || [])]; }
  async saveInventoryLayer(businessId: string, layer: InventoryValuationLayer) {
    const list = this.layers.get(businessId) || [];
    this.layers.set(businessId, [layer, ...list.filter((l) => l.id !== layer.id)]);
    return layer;
  }
  async listBankAccounts(businessId: string) { return [...(this.banks.get(businessId) || [])]; }
  async listAccountingPeriods(businessId: string) { return [...(this.periods.get(businessId) || [])]; }
  async listBatches(businessId: string) { return [...(this.batches.get(businessId) || [])]; }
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

class Phase8ConcurrencyStore implements ConcurrencyStore {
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

function makeLine(qty: number, unitPrice = 500, gstRate = 18): any {
  const taxableValue = qty * unitPrice;
  const halfTax = (taxableValue * gstRate) / 200;
  return {
    id: `li_${qty}_${unitPrice}`,
    itemId: 'item_valve',
    name: 'Brass Ball Valve 1"',
    hsnCode: '84818090',
    qty,
    unit: 'PCS',
    unitPrice,
    rate: unitPrice,
    discount: 0,
    discountType: 'percentage',
    taxableValue,
    gstRate,
    cgst: halfTax,
    sgst: halfTax,
    igst: 0,
    total: taxableValue + halfTax * 2,
  };
}

describe('Phase 8 Gate: Sales & Purchase Registers, Drafts, Duplicate, Returns & Cancellation', () => {
  const BIZ = 'biz_p8_gate';
  const USER = 'u_p8_owner';
  let tmpDir: string;
  let store: Phase8MemoryStore;
  let service: MobileSyncService;
  let hsnRepo: HsnRepository;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-p8-gate-'));
    store = new Phase8MemoryStore();
    const concurrency = new ConcurrencyService(new Phase8ConcurrencyStore());
    hsnRepo = new HsnRepository(path.join(tmpDir, 'hsn.db'));
    hsnRepo.upsertBatch([
      {
        code: '84818090',
        codeType: 'HSN',
        chapter: '84',
        heading: '8481',
        subheading: '848180',
        tariffItem: '84818090',
        description: 'Industrial brass valves',
        parentCode: '848180',
        effectiveFrom: '2017-07-01',
        effectiveTo: null,
        isActive: true,
        source: 'HSN_MSTR',
        datasetVersion: 'test',
      },
    ]);

    store.profiles.set(BIZ, {
      id: BIZ,
      name: 'Phase 8 Engineering Co',
      gstin: '27AABCP8888E1Z5',
      address: 'Pune',
      state: 'Maharashtra',
      phone: '9820000001',
      email: 'p8@test.in',
      bankName: '',
      bankAccount: '',
      bankIFSC: '',
      bankBranch: '',
      inventoryConfig: { allowNegativeStock: false, defaultValuationMethod: 'weighted_average' } as any,
    });
    store.warehouses.set(BIZ, [
      {
        id: 'wh_main',
        businessId: BIZ,
        name: 'Main Godown',
        code: 'MAIN',
        address: 'Pune',
        isDefault: true,
        isActive: true,
        createdAt: '2026-04-01T00:00:00Z',
      },
    ]);
    store.accounts.set(BIZ, generateDefaultAccounts(BIZ));
    store.parties.set(BIZ, [
      {
        id: 'cust_1',
        businessId: BIZ,
        name: 'Om Industrial Buyers',
        phone: '9811100001',
        gstin: '27AAACO1111B1Z2',
        state: 'Maharashtra',
        billingAddress: 'Pune',
        outstandingBalance: 0,
        type: 'customer',
      } as any,
      {
        id: 'sup_1',
        businessId: BIZ,
        name: 'Shree Brass Suppliers',
        phone: '9822200002',
        gstin: '27AAACS2222C1Z9',
        state: 'Maharashtra',
        billingAddress: 'Nashik',
        outstandingBalance: 0,
        type: 'supplier',
      } as any,
    ]);
    store.items.set(BIZ, [
      {
        id: 'item_valve',
        name: 'Brass Ball Valve 1"',
        hsnCode: '84818090',
        unit: 'PCS',
        unitPrice: 500,
        purchasePrice: 300,
        costPrice: 300,
        gstRate: 18,
        stockQty: 20,
      } as any,
    ]);

    service = new MobileSyncService(store, hsnRepo, concurrency);
  });

  after(() => {
    if (tmpDir && fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('1. Sales Register & Purchase Register expose required 7 columns, compact GST split, and separate Accept/Post vs Return actions', () => {
    const salesSrc = fs.readFileSync(
      path.resolve('src/features/sales/SalesRegisterView.tsx'),
      'utf8'
    );
    assert.ok(salesSrc.includes('Invoice Number'));
    assert.ok(salesSrc.includes('Customer'));
    assert.ok(salesSrc.includes('Date'));
    assert.ok(salesSrc.includes('Taxable Value'));
    assert.ok(salesSrc.includes('GST / Grand Total'));
    assert.ok(salesSrc.includes('Status'));
    assert.ok(salesSrc.includes('Actions'));
    const salesThead = salesSrc.match(/<thead>[\s\S]*?<\/thead>/)?.[0] || '';
    assert.ok(!salesThead.includes('Due Date'), 'Due Date must be removed from Sales Register table header');
    assert.ok(!salesThead.includes('Balance Due'), 'Balance Due must be removed from Sales Register table header');
    assert.ok(salesSrc.includes('formatCompactTaxSplit'));
    assert.ok(salesSrc.includes('Sales Return (Credit Note)'));
    assert.ok(salesSrc.includes('Accept / Post invoice'));
    assert.ok(salesSrc.includes('Duplicate as draft'));

    const purchaseSrc = fs.readFileSync(
      path.resolve('src/features/purchases/PurchaseRegisterView.tsx'),
      'utf8'
    );
    const purThead = purchaseSrc.match(/<thead>[\s\S]*?<\/thead>/)?.[0] || '';
    assert.ok(purThead.includes('Bill Number'));
    assert.ok(purThead.includes('GST / Grand Total'));
    assert.ok(!purThead.includes('Balance Due'), 'Balance Due must be removed from Purchase Register table header');
    assert.ok(purchaseSrc.includes('Accept / Post bill'));
    assert.ok(purchaseSrc.includes('Purchase Return (Debit Note)'));
    assert.ok(purchaseSrc.includes('Duplicate as draft'));
  });

  it('2. Draft -> Edit Draft -> Post -> Partial Returns -> Over-Return Blocked -> Cancel (Inventory-Linked vs Non-Inventory)', async () => {
    // A. Create Sales Draft (inventory_linked) -> NO stock change, NO journal
    const draftRes = await service.createTransactionDocument({
      businessId: BIZ,
      userId: USER,
      payload: {
        type: 'Tax Invoice',
        invoiceMode: 'inventory_linked',
        warehouseId: 'wh_main',
        partyId: 'cust_1',
        date: '2026-04-10',
        status: 'Draft',
        items: [makeLine(5)],
      },
    });
    assert.equal(draftRes.invoice.status, 'Draft');
    assert.equal((await store.getItem(BIZ, 'item_valve'))!.stockQty, 20);
    assert.equal((await store.listJournalEntries(BIZ)).length, 0);

    // B. Edit Draft qty 5 -> 10 -> still NO stock change, NO journal
    const editedDraft = await service.updateTransactionDocument({
      businessId: BIZ,
      invoiceId: draftRes.invoice.id,
      userId: USER,
      payload: {
        partyId: 'cust_1',
        date: '2026-04-10',
        status: 'Draft',
        version: draftRes.invoice.version,
        items: [makeLine(10)],
      },
    });
    assert.equal(editedDraft.grandTotal, 5900);
    assert.equal((await store.getItem(BIZ, 'item_valve'))!.stockQty, 20);
    assert.equal((await store.listJournalEntries(BIZ)).length, 0);

    // C. Cannot return a Draft invoice
    await assert.rejects(
      () =>
        service.createTransactionDocument({
          businessId: BIZ,
          userId: USER,
          payload: {
            type: 'Credit Note',
            originalInvoiceId: editedDraft.id,
            partyId: 'cust_1',
            date: '2026-04-11',
            items: [makeLine(1)],
          },
        }),
      /Draft/
    );

    // D. Post Draft -> Active -> deducts 10 units (20 -> 10) and creates sales + COGS journals
    const postedInv = await service.updateTransactionDocument({
      businessId: BIZ,
      invoiceId: editedDraft.id,
      userId: USER,
      payload: {
        partyId: 'cust_1',
        date: '2026-04-10',
        status: 'Active',
        version: editedDraft.version,
        items: [makeLine(10)],
      },
    });
    assert.equal(postedInv.status, 'Active');
    assert.equal((await store.getItem(BIZ, 'item_valve'))!.stockQty, 10);
    const invJournals = (await store.listJournalEntries(BIZ)).filter((j) => j.sourceId === postedInv.id);
    assert.ok(invJournals.length >= 1 && invJournals.every((j) => j.totalDebit === j.totalCredit));

    // E. Partial Sales Return (Credit Note) qty 6 -> restocks 6 (10 -> 16)
    const cn1 = await service.createTransactionDocument({
      businessId: BIZ,
      userId: USER,
      payload: {
        type: 'Credit Note',
        originalInvoiceId: postedInv.id,
        partyId: 'cust_1',
        date: '2026-04-12',
        items: [makeLine(6)],
      },
    });
    assert.equal(cn1.invoice.invoiceMode, 'inventory_linked');
    assert.equal(cn1.invoice.originalInvoiceId, postedInv.id);
    assert.equal((await store.getItem(BIZ, 'item_valve'))!.stockQty, 16);

    // F. Over-Return BLOCKED (only 4 left, requesting 5!)
    await assert.rejects(
      () =>
        service.createTransactionDocument({
          businessId: BIZ,
          userId: USER,
          payload: {
            type: 'Credit Note',
            originalInvoiceId: postedInv.id,
            partyId: 'cust_1',
            date: '2026-04-13',
            items: [makeLine(5)],
          },
        }),
      /Over-return blocked/
    );
    assert.equal((await store.getItem(BIZ, 'item_valve'))!.stockQty, 16);

    // G. Non-Inventory Invoice -> Return Credit Note does NOT touch stock
    const nonInv = await service.createTransactionDocument({
      businessId: BIZ,
      userId: USER,
      payload: {
        type: 'Tax Invoice',
        invoiceMode: 'non_inventory',
        partyId: 'cust_1',
        date: '2026-04-14',
        items: [makeLine(4)],
      },
    });
    assert.equal((await store.getItem(BIZ, 'item_valve'))!.stockQty, 16);

    const nonInvCn = await service.createTransactionDocument({
      businessId: BIZ,
      userId: USER,
      payload: {
        type: 'Credit Note',
        originalInvoiceId: nonInv.invoice.id,
        // Deliberately try to pass inventory_linked — backend MUST lock return mode to original non_inventory!
        invoiceMode: 'inventory_linked',
        partyId: 'cust_1',
        date: '2026-04-15',
        items: [makeLine(2)],
      },
    });
    assert.equal(nonInvCn.invoice.invoiceMode, 'non_inventory');
    assert.equal((await store.getItem(BIZ, 'item_valve'))!.stockQty, 16);

    // H. Cancel Non-Inventory invoice -> reversal journal created, stock untouched, cannot return cancelled doc
    const cancelled = await service.cancelTransactionDocument({
      businessId: BIZ,
      invoiceId: nonInv.invoice.id,
      userId: USER,
      reason: 'Customer order withdrawn',
    });
    assert.equal(cancelled.status, 'Cancelled');
    assert.equal((await store.getItem(BIZ, 'item_valve'))!.stockQty, 16);
    const revJournals = (await store.listJournalEntries(BIZ)).filter((j) => j.reversalOf);
    assert.ok(revJournals.length >= 1 && revJournals.every((j) => j.totalDebit === j.totalCredit));

    await assert.rejects(
      () =>
        service.createTransactionDocument({
          businessId: BIZ,
          userId: USER,
          payload: {
            type: 'Credit Note',
            originalInvoiceId: cancelled.id,
            partyId: 'cust_1',
            date: '2026-04-16',
            items: [makeLine(1)],
          },
        }),
      /Cancelled/
    );
  });

  it('3. Purchase Return (Debit Note) moves stock only when inventory-linked, blocks over-return, and local returnService reconciles partyBalanceDelta', async () => {
    clearMemoryStores();
    const accounts = generateDefaultAccounts(BIZ);
    for (const acc of accounts) {
      await idbPut('accounts', acc);
    }

    const origBill: Invoice = {
      id: 'pur_orig_1',
      invoiceNumber: 'PB-26-0001',
      type: 'Purchase Invoice',
      invoiceMode: 'non_inventory',
      date: '2026-04-10',
      dueDate: '2026-04-25',
      partyId: 'sup_1',
      partyType: 'supplier',
      items: [makeLine(10, 300, 18)],
      subtotal: 3000,
      discount: 0,
      taxableAmount: 3000,
      cgst: 270,
      sgst: 270,
      igst: 0,
      cess: 0,
      roundOff: 0,
      grandTotal: 3540,
      amountInWords: 'Three Thousand Five Hundred Forty Only',
      paymentMode: 'Credit',
      amountReceived: 0,
      balanceDue: 3540,
      paymentStatus: 'Unpaid',
      status: 'Active',
      createdAt: '2026-04-10T10:00:00Z',
      updatedAt: '2026-04-10T10:00:00Z',
      auditTrail: [],
    };

    const res = await processPurchaseReturn(
      origBill,
      'DN-26-0001',
      [{ itemId: 'item_valve', name: 'Brass Ball Valve 1"', returnQty: 4, unitPrice: 300, gstRate: 18, reason: 'defective_goods' }],
      'wh_main',
      'Shree Brass Suppliers',
      {
        allInvoices: [origBill],
        stockMovements: [],
        businessProfile: { state: 'Maharashtra', gstin: '27AABCP8888E1Z5' },
        party: { state: 'Maharashtra', gstin: '27AAACS2222C1Z9' },
      }
    );
    assert.equal(res.returnDocType, 'debit_note');
    assert.equal(res.totalReturned, 1416); // 4 * 300 * 1.18
    assert.equal(res.partyBalanceDelta, 1416); // reduces negative supplier payable
    assert.equal(res.stockMovementIds.length, 0, 'Non-inventory purchase return MUST NOT move stock');
    assert.equal(res.journalEntry.totalDebit, res.journalEntry.totalCredit);

    // Second return attempting 7 units (> 6 remaining) MUST fail validation
    const checkOver = await validateReturnEligibility(
      origBill,
      [{ itemId: 'item_valve', name: 'Brass Ball Valve 1"', returnQty: 7, unitPrice: 300, gstRate: 18, reason: 'damaged_in_transit' }],
      [origBill, res.returnDocument]
    );
    assert.equal(checkOver.isEligible, false);
    assert.match(checkOver.errors[0], /Eligible quantity is 6/);

    // Sales return validation check against a Credit Note itself MUST fail
    const cnCheck = await validateReturnEligibility(
      { ...origBill, id: 'cn_self', type: 'Credit Note', partyType: 'customer' },
      [{ itemId: 'item_valve', name: 'Brass Ball Valve 1"', returnQty: 1, unitPrice: 300, gstRate: 18, reason: 'other' }],
      []
    );
    assert.equal(cnCheck.isEligible, false);
    assert.match(cnCheck.errors[0], /cannot be returned/);

    // processSalesReturn returns negative partyBalanceDelta reducing customer receivable
    const origSale: Invoice = {
      ...origBill,
      id: 'sale_orig_1',
      invoiceNumber: 'INV-26-0001',
      type: 'Tax Invoice',
      partyId: 'cust_1',
      partyType: 'customer',
    };
    const sr = await processSalesReturn(
      origSale,
      'CN-26-0001',
      [{ itemId: 'item_valve', name: 'Brass Ball Valve 1"', returnQty: 2, unitPrice: 300, gstRate: 18, reason: 'quality_issue' }],
      'wh_main',
      'Om Industrial Buyers',
      {
        allInvoices: [origSale],
        stockMovements: [],
        businessProfile: { state: 'Maharashtra', gstin: '27AABCP8888E1Z5' },
        party: { state: 'Maharashtra', gstin: '27AAACO1111B1Z2' },
      }
    );
    assert.equal(sr.returnDocType, 'credit_note');
    assert.equal(sr.partyBalanceDelta, -708);
    assert.equal(sr.stockMovementIds.length, 0);
    assert.equal(sr.journalEntry.totalDebit, sr.journalEntry.totalCredit);
  });
});
