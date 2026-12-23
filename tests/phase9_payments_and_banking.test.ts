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
  InMemoryParityStore,
  ParityOperationsService,
} from '../server/services/parityOperationsService';
import {
  ConcurrencyService,
  ConcurrencyStore,
  DocSequenceCode,
  IdempotencyRecord,
  SequenceRuleRecord,
  computeIndianFY,
  formatSequenceNumber,
} from '../server/services/concurrencyService';
import { generateDefaultAccounts } from '../src/services/accounting/chartOfAccounts';
import { getPartyAccountingBalance } from '../src/services/accounting/accountingService';
import { generateCashBankBookReport } from '../src/services/banking/cashBankBookService';
import { HsnRepository } from '../server/hsn/hsnRepository';
import { BusinessProfile, Expense, Invoice, Item, Party, StockMovement } from '../src/types';
import { Account, AccountingPeriod, JournalEntry, PaymentVoucher } from '../src/types/accounting';
import { BankAccount } from '../src/types/banking';
import { InventoryValuationLayer, ProductBatch, Warehouse } from '../src/types/inventory';

class Phase9MobileStore implements MobileSyncStore {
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
  auditEvents: any[] = [];

  async getBusinessProfile(b: string) {
    const p = this.profiles.get(b);
    return p ? { profile: p, settingsPayload: null } : null;
  }
  async saveBusinessProfile(b: string, _o: string, patch: Partial<BusinessProfile>) {
    const next = { ...this.profiles.get(b)!, ...patch };
    this.profiles.set(b, next);
    return next;
  }
  async listParties(b: string) { return [...(this.parties.get(b) || [])]; }
  async getParty(b: string, id: string) { return (this.parties.get(b) || []).find((p) => p.id === id) || null; }
  async upsertParty(b: string, party: Party) {
    const list = this.parties.get(b) || [];
    this.parties.set(b, [party, ...list.filter((p) => p.id !== party.id)]);
    return party;
  }
  async listItems(b: string) { return [...(this.items.get(b) || [])]; }
  async getItem(b: string, id: string) { return (this.items.get(b) || []).find((i) => i.id === id) || null; }
  async findItemByBarcode() { return null; }
  async upsertItem(b: string, item: Item) {
    const list = this.items.get(b) || [];
    this.items.set(b, [item, ...list.filter((i) => i.id !== item.id)]);
    return item;
  }
  async listWarehouses(b: string) { return [...(this.warehouses.get(b) || [])]; }
  async listInvoices(b: string) { return [...(this.invoices.get(b) || [])]; }
  async getInvoice(b: string, id: string) { return (this.invoices.get(b) || []).find((i) => i.id === id) || null; }
  async saveInvoiceWithItems(b: string, invoice: Invoice) {
    const list = this.invoices.get(b) || [];
    this.invoices.set(b, [invoice, ...list.filter((i) => i.id !== invoice.id)]);
    return invoice;
  }
  async softDeleteInvoice() {}
  async deleteInvoice(b: string, id: string) {
    this.invoices.set(b, (this.invoices.get(b) || []).filter((i) => i.id !== id));
  }
  async listExpenses(b: string) { return [...(this.expenses.get(b) || [])]; }
  async upsertExpense(b: string, e: Expense) { return e; }
  async deleteExpense() {}
  async listPaymentVouchers(b: string) { return [...(this.vouchers.get(b) || [])]; }
  async savePaymentVoucher(b: string, v: PaymentVoucher) {
    const list = this.vouchers.get(b) || [];
    this.vouchers.set(b, [v, ...list.filter((x) => x.id !== v.id)]);
    return v;
  }
  async deletePaymentVoucher(b: string, id: string) {
    this.vouchers.set(b, (this.vouchers.get(b) || []).filter((v) => v.id !== id));
  }
  async listAccounts(b: string) { return [...(this.accounts.get(b) || [])]; }
  async listJournalEntries(b: string) { return [...(this.journals.get(b) || [])]; }
  async saveJournalEntry(b: string, entry: JournalEntry) {
    const list = this.journals.get(b) || [];
    this.journals.set(b, [entry, ...list.filter((j) => j.id !== entry.id)]);
    return entry;
  }
  async deleteJournalBySource(b: string, sourceId: string) {
    this.journals.set(b, (this.journals.get(b) || []).filter((j) => j.sourceId !== sourceId));
  }
  async listStockMovements(b: string) { return [...(this.movements.get(b) || [])]; }
  async saveStockMovement(b: string, m: StockMovement) { return m; }
  async deleteStockMovement() {}
  async listInventoryLayers(b: string) { return [...(this.layers.get(b) || [])]; }
  async saveInventoryLayer(b: string, l: InventoryValuationLayer) { return l; }
  async listBankAccounts(b: string) { return [...(this.banks.get(b) || [])]; }
  async listAccountingPeriods(b: string) { return [...(this.periods.get(b) || [])]; }
  async listBatches(b: string) { return [...(this.batches.get(b) || [])]; }
  async upsertPushToken(r: DevicePushTokenRecord) { return r; }
  async deactivatePushToken() {}
  async listActivePushTokensForBusiness() { return []; }
  async logAudit(businessId: string, userId: string, action: string, entityType: string, entityId: string, metadata?: any) {
    this.auditEvents.push({ businessId, userId, action, entityType, entityId, metadata });
  }
}

class Phase9ConcurrencyStore implements ConcurrencyStore {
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
    return { formattedNumber: formatSequenceNumber(updated, nextNum), sequenceNumber: nextNum, financialYear: fy };
  }
  async listSequences(businessId: string) { return Array.from(this.seqs.values()).filter((s) => s.businessId === businessId); }
  async updateSequenceRule(): Promise<SequenceRuleRecord> { throw new Error('unused'); }
  async getIdempotencyRecord(businessId: string, key: string) { return this.idems.get(`${businessId}:${key}`) || null; }
  async saveIdempotencyRecord(record: IdempotencyRecord) { this.idems.set(`${record.businessId}:${record.idempotencyKey}`, record); }
}

function makeLine(id: string, qty: number, unitPrice: number, gstRate = 18): any {
  const taxableValue = qty * unitPrice;
  const half = (taxableValue * gstRate) / 200;
  return {
    id,
    name: 'Industrial Pump Seal',
    hsnCode: '84818090',
    qty,
    unit: 'PCS',
    unitPrice,
    rate: unitPrice,
    discount: 0,
    discountType: 'percentage',
    taxableValue,
    gstRate,
    cgst: half,
    sgst: half,
    igst: 0,
    total: taxableValue + half * 2,
  };
}

describe('Phase 9 Gate: Payments, Multi-Invoice Allocations, Reversal, Cheque Bounce, Transfers & Bank Ledgers', () => {
  const BIZ_A = 'biz_p9_a';
  const BIZ_B = 'biz_p9_b';
  const USER = 'u_p9_owner';
  let tmpDir: string;
  let mobileStore: Phase9MobileStore;
  let mobileService: MobileSyncService;
  let parityStore: InMemoryParityStore;
  let parityService: ParityOperationsService;
  let hsnRepo: HsnRepository;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-p9-gate-'));
    hsnRepo = new HsnRepository(path.join(tmpDir, 'hsn.db'));
    hsnRepo.upsertBatch([
      {
        code: '84818090',
        codeType: 'HSN',
        chapter: '84',
        heading: '8481',
        subheading: '848180',
        tariffItem: '84818090',
        description: 'Pump seals',
        parentCode: '848180',
        effectiveFrom: '2017-07-01',
        effectiveTo: null,
        isActive: true,
        source: 'HSN_MSTR',
        datasetVersion: 'test',
      },
    ]);

    mobileStore = new Phase9MobileStore();
    for (const biz of [BIZ_A, BIZ_B]) {
      mobileStore.profiles.set(biz, {
        id: biz,
        name: `Phase 9 ${biz}`,
        gstin: '27AABCP9999E1Z5',
        address: 'Mumbai',
        state: 'Maharashtra',
        phone: '9820000009',
        email: `${biz}@test.in`,
        bankName: '',
        bankAccount: '',
        bankIFSC: '',
        bankBranch: '',
      });
      mobileStore.accounts.set(biz, generateDefaultAccounts(biz));
    }
    mobileStore.parties.set(BIZ_A, [
      { id: 'cust_a1', name: 'Zenith Auto Ltd', state: 'Maharashtra', phone: '9811111111', billingAddress: 'Pune', outstandingBalance: 0, type: 'customer' } as any,
      { id: 'sup_a1', name: 'Delta Alloys', state: 'Maharashtra', phone: '9822222222', billingAddress: 'Thane', outstandingBalance: 0, type: 'supplier' } as any,
    ]);
    mobileStore.parties.set(BIZ_B, [
      { id: 'cust_b1', name: 'Foreign Biz Buyer', state: 'Maharashtra', phone: '9833333333', billingAddress: 'Nagpur', outstandingBalance: 0, type: 'customer' } as any,
    ]);

    const sharedConc = new ConcurrencyService(new Phase9ConcurrencyStore());
    mobileService = new MobileSyncService(mobileStore, hsnRepo, sharedConc);

    parityStore = new InMemoryParityStore();
    parityService = new ParityOperationsService(parityStore, new ConcurrencyService(new Phase9ConcurrencyStore()));
  });

  after(() => {
    if (tmpDir && fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('1. Partial, advance & multi-invoice allocations + reversal reconcile party balances & GL ledger exactly', async () => {
    // Post two credit sales invoices for Zenith: ₹1,180 each (total receivable ₹2,360)
    const inv1 = (await mobileService.createTransactionDocument({
      businessId: BIZ_A,
      userId: USER,
      payload: { type: 'Tax Invoice', partyId: 'cust_a1', date: '2026-04-01', paymentMode: 'Credit', items: [makeLine('l1', 1, 1000, 18)] },
    })).invoice;
    const inv2 = (await mobileService.createTransactionDocument({
      businessId: BIZ_A,
      userId: USER,
      payload: { type: 'Tax Invoice', partyId: 'cust_a1', date: '2026-04-02', paymentMode: 'Credit', items: [makeLine('l2', 1, 1000, 18)] },
    })).invoice;
    const invB = (await mobileService.createTransactionDocument({
      businessId: BIZ_B,
      userId: USER,
      payload: { type: 'Tax Invoice', partyId: 'cust_b1', date: '2026-04-02', paymentMode: 'Credit', items: [makeLine('lb', 1, 1000, 18)] },
    })).invoice;

    // Seed party outstandingBalance from credit sales = 2360
    const custStart = (await mobileStore.getParty(BIZ_A, 'cust_a1'))!;
    await mobileStore.upsertParty(BIZ_A, { ...custStart, outstandingBalance: 2360 });

    // A. Negative payment amount blocked
    await assert.rejects(
      () => mobileService.recordPayment({
        businessId: BIZ_A, userId: USER,
        payload: { partyId: 'cust_a1', type: 'payment_in', amount: -100, paymentMode: 'NEFT', date: '2026-04-05' },
      }),
      /greater than zero/
    );

    // B. Negative allocation blocked
    await assert.rejects(
      () => mobileService.recordPayment({
        businessId: BIZ_A, userId: USER,
        payload: {
          partyId: 'cust_a1', type: 'payment_in', amount: 500, paymentMode: 'NEFT', date: '2026-04-05',
          allocations: [{ invoiceId: inv1.id, amount: -50 }],
        },
      }),
      /greater than zero/
    );

    // C. Cross-business allocation blocked (Business A trying to allocate Business B's invoice!)
    await assert.rejects(
      () => mobileService.recordPayment({
        businessId: BIZ_A, userId: USER,
        payload: {
          partyId: 'cust_a1', type: 'payment_in', amount: 500, paymentMode: 'NEFT', date: '2026-04-05',
          allocations: [{ invoiceId: invB.id, amount: 500 }],
        },
      }),
      /does not exist in this business/
    );

    // D. Excess allocation (> invoice balanceDue AND > voucher amount) blocked
    await assert.rejects(
      () => mobileService.recordPayment({
        businessId: BIZ_A, userId: USER,
        payload: {
          partyId: 'cust_a1', type: 'payment_in', amount: 1500, paymentMode: 'NEFT', date: '2026-04-05',
          allocations: [{ invoiceId: inv1.id, amount: 1300 }],
        },
      }),
      /Excess allocation blocked/
    );
    await assert.rejects(
      () => mobileService.recordPayment({
        businessId: BIZ_A, userId: USER,
        payload: {
          partyId: 'cust_a1', type: 'payment_in', amount: 1000, paymentMode: 'NEFT', date: '2026-04-05',
          allocations: [{ invoiceId: inv1.id, amount: 600 }, { invoiceId: inv2.id, amount: 600 }],
        },
      }),
      /Excess allocation blocked/
    );

    // E. Multi-invoice allocation: ₹1,500 received -> ₹1,180 settles inv1 (Paid), ₹320 partial on inv2 (Partial, due ₹860)
    const pay1 = (await mobileService.recordPayment({
      businessId: BIZ_A,
      userId: USER,
      payload: {
        partyId: 'cust_a1',
        type: 'payment_in',
        amount: 1500,
        paymentMode: 'NEFT',
        referenceNumber: 'UTR-9001',
        date: '2026-04-05',
        allocations: [
          { invoiceId: inv1.id, amount: 1180 },
          { invoiceId: inv2.id, amount: 320 },
        ],
      },
    })).voucher;
    assert.equal(pay1.unallocatedAmount, 0);
    assert.equal((await mobileStore.getInvoice(BIZ_A, inv1.id))!.paymentStatus, 'Paid');
    assert.equal((await mobileStore.getInvoice(BIZ_A, inv2.id))!.paymentStatus, 'Partial');
    assert.equal((await mobileStore.getInvoice(BIZ_A, inv2.id))!.balanceDue, 860);

    // F. Duplicate payment with same ref blocked!
    await assert.rejects(
      () => mobileService.recordPayment({
        businessId: BIZ_A,
        userId: USER,
        payload: {
          partyId: 'cust_a1', type: 'payment_in', amount: 1500, paymentMode: 'NEFT', referenceNumber: 'UTR-9001', date: '2026-04-05',
        },
      }),
      /Duplicate payment blocked/
    );

    // G. Advance payment (unallocated): ₹1,000 received with NO invoice allocation -> party balance becomes 2360 - 1500 - 1000 = -140 (Cr advance)
    const advPay = (await mobileService.recordPayment({
      businessId: BIZ_A,
      userId: USER,
      payload: {
        partyId: 'cust_a1', type: 'payment_in', amount: 1000, paymentMode: 'UPI', referenceNumber: 'UPI-ADV-1', date: '2026-04-06',
      },
    })).voucher;
    assert.equal(advPay.unallocatedAmount, 1000);
    assert.equal((await mobileStore.getParty(BIZ_A, 'cust_a1'))!.outstandingBalance, -140);

    // Check GL ledger reconciliation (customer A/R 1200): Dr 2360 - Cr 2500 = -140 (140 Cr)
    const accountsA = await mobileStore.listAccounts(BIZ_A);
    const glAfterAdv = getPartyAccountingBalance('cust_a1', 'customer', await mobileStore.listJournalEntries(BIZ_A), accountsA);
    assert.equal(glAfterAdv.balance, 140);
    assert.equal(glAfterAdv.balanceType, 'Cr');

    // H. Reverse the ₹1,500 multi-invoice receipt -> inv1 & inv2 return to Unpaid ₹1,180 each, party bal becomes +1360 (Dr), GL matches ₹1,360 Dr!
    const rev = await mobileService.reversePayment({
      businessId: BIZ_A, voucherId: pay1.id, userId: USER, reason: 'NEFT recalled by bank',
    });
    assert.equal(rev.voucher.status, 'cancelled');
    assert.ok(rev.reversalJournal && rev.reversalJournal.totalDebit === rev.reversalJournal.totalCredit);
    assert.equal((await mobileStore.getInvoice(BIZ_A, inv1.id))!.balanceDue, 1180);
    assert.equal((await mobileStore.getInvoice(BIZ_A, inv1.id))!.paymentStatus, 'Unpaid');
    assert.equal((await mobileStore.getInvoice(BIZ_A, inv2.id))!.balanceDue, 1180);
    assert.equal((await mobileStore.getParty(BIZ_A, 'cust_a1'))!.outstandingBalance, 1360);

    // Duplicate reversal call MUST NOT create a second reversal journal
    const rev2 = await mobileService.reversePayment({ businessId: BIZ_A, voucherId: pay1.id, userId: USER });
    assert.equal(rev2.reversalJournal, undefined);
    const allJournals = await mobileStore.listJournalEntries(BIZ_A);
    const glAfterRev = getPartyAccountingBalance('cust_a1', 'customer', allJournals, accountsA);
    assert.equal(glAfterRev.balance, 1360);
    assert.equal(glAfterRev.balanceType, 'Dr');

    // I. Wrong-direction allocation blocked (payment_out against a Sales Invoice)
    await assert.rejects(
      () => mobileService.recordPayment({
        businessId: BIZ_A, userId: USER,
        payload: {
          partyId: 'sup_a1', type: 'payment_out', amount: 500, paymentMode: 'Cash', date: '2026-04-07',
          allocations: [{ invoiceId: inv1.id, amount: 500 }],
        },
      }),
      /does not belong|Cannot allocate/
    );
  });

  it('2. Cheque bounce, fund transfers, CSV statement deduplication, reconciliation & separate bank ledger isolation', async () => {
    const BIZ = 'biz_p9_bank';
    const bank1 = await parityService.upsertBankAccount(BIZ, USER, {
      id: 'bank_hdfc', accountName: 'HDFC Current', bankName: 'HDFC Bank', accountNumber: '50100111222333', openingBalance: 100000, currentBalance: 100000,
    });
    await parityService.upsertBankAccount(BIZ, USER, {
      id: 'bank_icici', accountName: 'ICICI Ops', bankName: 'ICICI Bank', accountNumber: '00040555666777', openingBalance: 50000, currentBalance: 50000,
    });
    const cash1 = await parityService.upsertCashAccount(BIZ, USER, {
      id: 'cash_main', accountName: 'Main Cash', openingBalance: 10000, currentBalance: 10000,
    });

    // Self-transfer & insufficient funds blocked
    await assert.rejects(
      () => parityService.createFundTransfer(BIZ, USER, undefined, {
        sourceAccountId: bank1.id, sourceAccountType: 'bank',
        destinationAccountId: bank1.id, destinationAccountType: 'bank', amount: 1000,
      }),
      /same/
    );
    await assert.rejects(
      () => parityService.createFundTransfer(BIZ, USER, undefined, {
        sourceAccountId: cash1.id, sourceAccountType: 'cash',
        destinationAccountId: bank1.id, destinationAccountType: 'bank', amount: 999999,
      }),
      /Insufficient/
    );

    // Valid Bank -> Cash transfer ₹5,000
    const trf = await parityService.createFundTransfer(BIZ, USER, 'trf-idem-1', {
      sourceAccountId: bank1.id, sourceAccountType: 'bank',
      destinationAccountId: cash1.id, destinationAccountType: 'cash',
      amount: 5000, date: '2026-04-10', narration: 'Cash withdrawal',
    });
    assert.equal(trf.journal.totalDebit, trf.journal.totalCredit);
    assert.equal((await parityStore.listBankAccounts(BIZ)).find((b) => b.id === bank1.id)!.currentBalance, 95000);
    assert.equal((await parityStore.listCashAccounts(BIZ)).find((c) => c.id === cash1.id)!.currentBalance, 15000);

    // Cheque clear -> bounce with ₹250 bank charges -> double-bounce blocked
    const chq = await parityService.createCheque(BIZ, USER, {
      chequeNumber: 'CHQ-5501', chequeDate: '2026-04-11', amount: 10000,
      partyId: 'cust_x', partyName: 'Apex Co', type: 'received', bankName: 'HDFC Bank', bankAccountId: bank1.id,
    });
    await parityService.transitionCheque(BIZ, USER, chq.id, 'cleared', { clearingDate: '2026-04-12' });
    assert.equal((await parityStore.listBankAccounts(BIZ)).find((b) => b.id === bank1.id)!.currentBalance, 105000);

    const bounced = await parityService.bounceCheque(BIZ, USER, 'bnc-idem-1', chq.id, {
      reason: 'Insufficient funds', bankCharges: 250, bounceDate: '2026-04-13',
    });
    assert.equal(bounced.cheque.status, 'bounced');
    assert.equal(bounced.bounceJournal.totalDebit, bounced.bounceJournal.totalCredit);
    assert.equal((await parityStore.listBankAccounts(BIZ)).find((b) => b.id === bank1.id)!.currentBalance, 94750);

    await assert.rejects(
      () => parityService.bounceCheque(BIZ, USER, undefined, chq.id, { reason: 'Retry bounce' }),
      /already been bounced/
    );

    // CSV Bank Statement Import + Duplicate Checksum Deduplication
    const csv = [
      'Date,Description,Reference,Withdrawal,Deposit,Balance',
      '2026-04-10,Cash withdrawal,TRF-1,5000,0,95000',
    ].join('\n');
    const imp1 = await parityService.importBankStatementCSV(BIZ, USER, {
      bankAccountId: bank1.id, fileName: 'hdfc_apr.csv', csvContent: csv,
    });
    assert.equal(imp1.importedLines.length, 1);
    const imp2 = await parityService.importBankStatementCSV(BIZ, USER, {
      bankAccountId: bank1.id, fileName: 'hdfc_apr_dup.csv', csvContent: csv,
    });
    assert.equal(imp2.importedLines.length, 0);
    assert.equal(imp2.duplicateRowsSkipped, 1);

    const ws = await parityService.getReconciliationWorkspace(BIZ, bank1.id);
    assert.equal(ws.statementLines.length, 1);
    assert.ok(ws.bookTransactions.length >= 1);

    // Multi-bank ledger isolation: querying acc_hdfc MUST NOT include acc_icici rows even if both have accountCode '1020'!
    const isolatedJournals: JournalEntry[] = [
      {
        id: 'je_h', entryNumber: 'JE-1', date: '2026-04-10', sourceType: 'payment_in', sourceId: 's1',
        narration: 'HDFC receipt', totalDebit: 5000, totalCredit: 5000, status: 'posted', createdAt: '2026-04-10T00:00:00Z',
        lines: [
          { id: 'lh1', entryId: 'je_h', accountId: 'acc_bank_hdfc', accountCode: '1020', accountName: 'HDFC', debit: 5000, credit: 0 },
          { id: 'lh2', entryId: 'je_h', accountId: 'acc_1200', accountCode: '1200', accountName: 'AR', debit: 0, credit: 5000 },
        ],
      },
      {
        id: 'je_i', entryNumber: 'JE-2', date: '2026-04-11', sourceType: 'payment_in', sourceId: 's2',
        narration: 'ICICI receipt', totalDebit: 9000, totalCredit: 9000, status: 'posted', createdAt: '2026-04-11T00:00:00Z',
        lines: [
          { id: 'li1', entryId: 'je_i', accountId: 'acc_bank_icici', accountCode: '1020', accountName: 'ICICI', debit: 9000, credit: 0 },
          { id: 'li2', entryId: 'je_i', accountId: 'acc_1200', accountCode: '1200', accountName: 'AR', debit: 0, credit: 9000 },
        ],
      },
    ];
    const hdfcBook = generateCashBankBookReport({
      accountId: 'acc_bank_hdfc', accountName: 'HDFC', accountType: 'bank', journalEntries: isolatedJournals, openingBalance: 0,
    });
    assert.equal(hdfcBook.rows.length, 1, 'HDFC bank book must NOT include ICICI lines with same code 1020');
    assert.equal(hdfcBook.closingBalance, 5000);
  });
});
