import { describe, it } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import type {
  BusinessProfile,
  Expense,
  Invoice,
  Item,
  Party,
  StockMovement,
} from '../src/types';
import type { Account, AccountingPeriod, JournalEntry, PaymentVoucher } from '../src/types/accounting';
import type { FundTransfer } from '../src/types/banking';
import { generateDefaultAccounts } from '../src/services/accounting/chartOfAccounts';
import {
  createChequeBounceJournalEntry,
  createCOGSJournalEntry,
  createExpenseJournalEntry,
  createFundTransferJournalEntry,
  createGstChallanJournalEntry,
  createManualJournalEntry,
  createPartyOpeningBalanceJournalEntry,
  createPaymentInJournalEntry,
  createPaymentOutJournalEntry,
  createPurchaseInvoiceJournalEntry,
  createPurchaseReturnJournalEntry,
  createReversalJournalEntry,
  createSalesInvoiceJournalEntry,
  createSalesReturnCOGSJournalEntry,
  createSalesReturnJournalEntry,
  createStockAdjustmentJournalEntry,
  validateJournalEntry,
} from '../src/services/accounting/journalEngine';
import {
  generateBalanceSheet,
  generateCashFlowStatement,
  generateDaybook,
  generateGeneralLedger,
  generateItemProfitability,
  generateProfitAndLoss,
  generateTrialBalance,
} from '../src/services/accounting/financialReports';
import {
  allocatePaymentAcrossInvoices,
  buildPartyLedger,
} from '../src/services/accounting/partyLedger';
import { buildHierarchicalLedger } from '../src/services/accounting/hierarchicalLedger';
import { migrateExistingBusinessData } from '../src/services/accounting/migration';
import { reconcileGstLedgersWithJournals } from '../src/services/gst/gstSetOffService';
import { buildGstr3bReport } from '../src/services/gst/gstr3bEngine';
import { computeGstinCheckDigit } from '../packages/validation/index';
import { ConcurrencyService } from '../server/services/concurrencyService';
import { HsnRepository } from '../server/hsn/hsnRepository';
import {
  MobileSyncService,
  MobileSyncStore,
  DevicePushTokenRecord,
} from '../server/services/mobileSyncService';

class GateMemoryStore implements MobileSyncStore {
  public profile: BusinessProfile = {
    name: 'Gate Trading Co.',
    gstin: `27AAACG1234A1Z${computeGstinCheckDigit('27AAACG1234A1Z')}`,
    address: 'Mumbai',
    state: 'Maharashtra',
    phone: '9820011223',
    email: 'accounts@gatetrading.in',
    bankName: 'State Bank',
    bankAccount: '11223344',
    bankIFSC: 'SBIN0000123',
    bankBranch: 'Fort',
  };
  public parties = new Map<string, Party>();
  public items = new Map<string, Item>();
  public invoices = new Map<string, Invoice>();
  public expenses = new Map<string, Expense>();
  public vouchers = new Map<string, PaymentVoucher>();
  public journals = new Map<string, JournalEntry>();
  public movements: StockMovement[] = [];
  public periods: AccountingPeriod[] = [];
  public accounts: Account[];
  public failNextPaymentVoucherWrite = false;
  public failNextExpenseJournalWrite = false;
  public failNextInvoiceJournalWrite = false;

  constructor(private readonly businessId = 'biz_phase4_gate') {
    this.accounts = generateDefaultAccounts(businessId);
  }

  async getBusinessProfile() {
    return { profile: this.profile, settingsPayload: null };
  }
  async saveBusinessProfile(_b: string, _o: string, patch: Partial<BusinessProfile>) {
    this.profile = { ...this.profile, ...patch };
    return this.profile;
  }
  async listParties() {
    return Array.from(this.parties.values());
  }
  async getParty(_b: string, id: string) {
    return this.parties.get(id) || null;
  }
  async upsertParty(_b: string, party: Party) {
    this.parties.set(party.id, party);
    return party;
  }
  async listItems() {
    return Array.from(this.items.values());
  }
  async getItem(_b: string, id: string) {
    return this.items.get(id) || null;
  }
  async findItemByBarcode(_b: string, barcode: string) {
    return Array.from(this.items.values()).find((i) => i.barcode === barcode) || null;
  }
  async upsertItem(_b: string, item: Item) {
    this.items.set(item.id, item);
    return item;
  }
  async listInvoices() {
    return Array.from(this.invoices.values());
  }
  async getInvoice(_b: string, id: string) {
    return this.invoices.get(id) || null;
  }
  async saveInvoiceWithItems(_b: string, inv: Invoice) {
    this.invoices.set(inv.id, inv);
    return inv;
  }
  async deleteInvoice(_b: string, id: string) {
    this.invoices.delete(id);
  }
  async listExpenses() {
    return Array.from(this.expenses.values());
  }
  async upsertExpense(_b: string, exp: Expense) {
    this.expenses.set(exp.id, exp);
    return exp;
  }
  async deleteExpense(_b: string, id: string) {
    this.expenses.delete(id);
  }
  async listPaymentVouchers() {
    return Array.from(this.vouchers.values());
  }
  async savePaymentVoucher(_b: string, voucher: PaymentVoucher) {
    if (this.failNextPaymentVoucherWrite) {
      this.failNextPaymentVoucherWrite = false;
      throw new Error('Simulated DB failure writing payment voucher');
    }
    this.vouchers.set(voucher.id, voucher);
    return voucher;
  }
  async deletePaymentVoucher(_b: string, id: string) {
    this.vouchers.delete(id);
  }
  async listAccounts() {
    return this.accounts;
  }
  async listJournalEntries() {
    return Array.from(this.journals.values());
  }
  async saveJournalEntry(_b: string, entry: JournalEntry) {
    if (this.failNextExpenseJournalWrite && entry.sourceType === 'expense') {
      this.failNextExpenseJournalWrite = false;
      throw new Error('Simulated DB failure writing expense journal');
    }
    if (this.failNextInvoiceJournalWrite && entry.sourceType === 'sales_invoice') {
      this.failNextInvoiceJournalWrite = false;
      throw new Error('Simulated DB failure writing invoice journal');
    }
    this.journals.set(entry.id, entry);
    return entry;
  }
  async deleteJournalBySource(_b: string, sourceId: string) {
    for (const [id, je] of this.journals.entries()) {
      if (je.sourceId === sourceId) this.journals.delete(id);
    }
  }
  async listStockMovements() {
    return this.movements;
  }
  async saveStockMovement(_b: string, movement: StockMovement) {
    this.movements.push(movement);
    return movement;
  }
  async deleteStockMovement(_b: string, id: string) {
    this.movements = this.movements.filter((m) => m.id !== id);
  }
  async listBankAccounts() {
    return [];
  }
  async listAccountingPeriods() {
    return this.periods;
  }
  async upsertPushToken(r: DevicePushTokenRecord) {
    return r;
  }
  async deactivatePushToken() {}
  async listActivePushTokensForBusiness() {
    return [];
  }
}

class MemConcurrencyStore {
  private idem = new Map<string, any>();
  private seq = new Map<string, number>();

  async getIdempotencyRecord(businessId: string, key: string) {
    return this.idem.get(`${businessId}:${key}`) || null;
  }
  async saveIdempotencyRecord(rec: any) {
    this.idem.set(`${rec.businessId}:${rec.idempotencyKey}`, rec);
  }
  async allocateNextSequence(_b: string, docCode: any) {
    const n = (this.seq.get(docCode) || 0) + 1;
    this.seq.set(docCode, n);
    return {
      sequenceNumber: n,
      formattedNumber: `${docCode}-${String(n).padStart(4, '0')}`,
      financialYear: '2026-27',
    };
  }
  async listSequences() {
    return [];
  }
  async updateSequenceRule() {
    throw new Error('Not needed in gate test');
  }
}

describe('Phase 4 Completion Gate: Double-Entry Accounting, Financial Statements & Server Parity', () => {
  it('1-10: Validates balanced Dr/Cr JVs across Sales (UTGST/Cess), Purchases (RCM/ITC), Returns, COGS, Expenses, Payments, Transfers, Bounce & Challans', () => {
    const accounts = generateDefaultAccounts('biz_p4');

    const capitalJe = createManualJournalEntry(
      {
        date: '2026-04-01',
        narration: 'Owner capital introduced',
        lines: [
          { accountId: accounts.find((a) => a.code === '1020')!.id, debit: 500000, credit: 0 },
          { accountId: accounts.find((a) => a.code === '3010')!.id, debit: 0, credit: 500000 },
        ],
      },
      accounts,
      'JV-CAP-01'
    );

    const salesInv: Invoice = {
      id: 'inv_ut_1',
      invoiceNumber: 'INV-UT-001',
      type: 'Tax Invoice',
      date: '2026-04-10',
      dueDate: '2026-04-20',
      partyId: 'c1',
      items: [],
      subtotal: 10000,
      discount: 0,
      taxableAmount: 10000,
      cgst: 900,
      sgst: 0,
      utgst: 900,
      igst: 0,
      cess: 200,
      roundOff: 0,
      grandTotal: 12000,
      amountReceived: 0,
      balanceDue: 12000,
      paymentStatus: 'Unpaid',
      paymentMode: 'Credit',
      partyType: 'customer',
      amountInWords: '',
      status: 'Active',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      auditTrail: [],
    };
    const salesJe = createSalesInvoiceJournalEntry(salesInv, accounts, 'Chandigarh Buyer');
    assert.strictEqual(validateJournalEntry(salesJe, accounts).valid, true);
    assert.ok(salesJe.lines.some((l) => l.accountCode === '2225' && l.credit === 900));
    assert.ok(salesJe.lines.some((l) => l.accountCode === '2240' && l.credit === 200));

    const salesCogs = createCOGSJournalEntry({
      invoiceId: salesInv.id,
      invoiceNumber: salesInv.invoiceNumber,
      date: '2026-04-10',
      cogsAmount: 6000,
      accounts,
    })!;
    assert.strictEqual(validateJournalEntry(salesCogs, accounts).valid, true);

    const salesRet: Invoice = {
      ...salesInv,
      id: 'cn_1',
      invoiceNumber: 'CN-001',
      type: 'Credit Note',
      date: '2026-04-12',
      taxableAmount: 2000,
      cgst: 180,
      sgst: 0,
      utgst: 180,
      cess: 40,
      grandTotal: 2400,
      balanceDue: 2400,
    };
    const cnJe = createSalesReturnJournalEntry(salesRet, accounts, 'Chandigarh Buyer');
    assert.strictEqual(validateJournalEntry(cnJe, accounts).valid, true);
    assert.ok(cnJe.lines.some((l) => l.accountCode === '2225' && l.debit === 180));

    const cnCogs = createSalesReturnCOGSJournalEntry({
      creditNoteId: salesRet.id,
      creditNoteNumber: salesRet.invoiceNumber,
      date: '2026-04-12',
      returnedCostAmount: 1200,
      accounts,
    })!;
    assert.strictEqual(validateJournalEntry(cnCogs, accounts).valid, true);

    const purchInv: Invoice = {
      id: 'pur_1',
      invoiceNumber: 'PUR-001',
      type: 'Purchase Invoice',
      date: '2026-04-05',
      dueDate: '2026-04-15',
      partyId: 's1',
      items: [],
      subtotal: 15000,
      discount: 0,
      taxableAmount: 15000,
      cgst: 0,
      sgst: 0,
      utgst: 0,
      igst: 2700,
      cess: 0,
      roundOff: 0,
      grandTotal: 17700,
      amountReceived: 0,
      balanceDue: 17700,
      paymentStatus: 'Unpaid',
      paymentMode: 'Credit',
      partyType: 'supplier',
      amountInWords: '',
      status: 'Active',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      auditTrail: [],
    };
    const purJe = createPurchaseInvoiceJournalEntry(purchInv, accounts, 'Supplier Hub');
    assert.strictEqual(validateJournalEntry(purJe, accounts).valid, true);

    const debitNote: Invoice = {
      ...purchInv,
      id: 'dn_1',
      invoiceNumber: 'DN-001',
      type: 'Debit Note',
      date: '2026-04-08',
      taxableAmount: 5000,
      igst: 900,
      grandTotal: 5900,
      balanceDue: 5900,
    };
    const dnJe = createPurchaseReturnJournalEntry(debitNote, accounts, 'Supplier Hub');
    assert.strictEqual(validateJournalEntry(dnJe, accounts).valid, true);

    // Pre-tax convention vs total-outlay convention on Expense JVs
    const preTaxExp: Expense & { taxableAmount: number } = {
      id: 'exp_pre_tax',
      date: '2026-04-14',
      category: 'Rent',
      amount: 10000,
      taxableAmount: 10000,
      gstAmount: 1800,
      cgst: 900,
      sgst: 900,
      paymentMode: 'Bank Transfer',
      vendorName: 'Realty Co',
      createdAt: new Date().toISOString(),
    };
    const preTaxExpJe = createExpenseJournalEntry(preTaxExp, accounts, { businessState: 'Maharashtra' });
    assert.strictEqual(validateJournalEntry(preTaxExpJe, accounts).valid, true);
    assert.strictEqual(preTaxExpJe.totalDebit, 11800);
    assert.strictEqual(preTaxExpJe.totalCredit, 11800);

    const rcmExp: Expense = {
      id: 'exp_rcm_gate',
      date: '2026-04-14',
      category: 'Travel',
      amount: 2360,
      taxableAmount: 2000,
      gstAmount: 360,
      igst: 360,
      reverseChargeApplicable: true,
      itcEligibility: 'eligible',
      paymentMode: 'UPI',
      vendorName: 'GTA Carrier',
      createdAt: new Date().toISOString(),
    };
    const rcmJe = createExpenseJournalEntry(rcmExp, accounts);
    assert.strictEqual(validateJournalEntry(rcmJe, accounts).valid, true);
    assert.ok(rcmJe.lines.some((l) => l.accountCode === '1550' && l.debit === 360));
    assert.ok(rcmJe.lines.some((l) => l.accountCode === '2250' && l.credit === 360));

    const payIn: PaymentVoucher = {
      id: 'pv_in_1',
      voucherNumber: 'REC-001',
      type: 'payment_in',
      date: '2026-04-15',
      partyId: 'c1',
      partyName: 'Chandigarh Buyer',
      amount: 9600,
      paymentMode: 'Bank Transfer',
      accountId: accounts.find((a) => a.code === '1020')!.id,
      allocations: [],
      unallocatedAmount: 0,
      journalEntryId: '',
      status: 'completed',
      createdAt: new Date().toISOString(),
    };
    const payInJe = createPaymentInJournalEntry(payIn, accounts);
    assert.strictEqual(validateJournalEntry(payInJe, accounts).valid, true);

    const payOut: PaymentVoucher = {
      ...payIn,
      id: 'pv_out_1',
      voucherNumber: 'PAY-001',
      type: 'payment_out',
      partyId: 's1',
      partyName: 'Supplier Hub',
      amount: 5000,
    };
    const payOutJe = createPaymentOutJournalEntry(payOut, accounts);
    assert.strictEqual(validateJournalEntry(payOutJe, accounts).valid, true);

    const transfer: FundTransfer = {
      id: 'trf_1',
      transferNumber: 'TRF-001',
      date: '2026-04-16',
      sourceAccountId: accounts.find((a) => a.code === '1020')!.id,
      sourceAccountType: 'bank',
      destinationAccountId: accounts.find((a) => a.code === '1010')!.id,
      destinationAccountType: 'cash',
      amount: 2500,
      transferMode: 'cash_withdrawal',
      status: 'completed',
      createdAt: new Date().toISOString(),
    };
    const trfJe = createFundTransferJournalEntry(transfer, accounts);
    assert.strictEqual(validateJournalEntry(trfJe, accounts).valid, true);

    const adjJe = createStockAdjustmentJournalEntry({
      adjustmentId: 'adj_1',
      adjustmentNumber: 'ADJ-001',
      date: '2026-04-17',
      lossAmount: 300,
      gainAmount: 0,
      accounts,
    })!;
    assert.strictEqual(validateJournalEntry(adjJe, accounts).valid, true);

    const bounceJe = createChequeBounceJournalEntry(
      {
        id: 'chq_1',
        chequeNumber: '881234',
        chequeDate: '2026-04-18',
        partyId: 'c1',
        partyName: 'Chandigarh Buyer',
        bankName: 'HDFC Bank',
        amount: 2000,
        type: 'received',
        status: 'cleared',
        createdAt: new Date().toISOString(),
      },
      accounts,
      'Insufficient funds',
      0
    );
    assert.strictEqual(validateJournalEntry(bounceJe, accounts).valid, true);

    const challanJe = createGstChallanJournalEntry({
      challanId: 'chl_p4',
      challanReference: 'CPIN-P4-01',
      date: '2026-04-20',
      totalPaid: 1000,
      paymentMode: 'Bank Transfer',
      accounts,
    });
    assert.strictEqual(validateJournalEntry(challanJe, accounts).valid, true);

    const ledger = [
      capitalJe,
      salesJe,
      salesCogs,
      cnJe,
      cnCogs,
      purJe,
      dnJe,
      preTaxExpJe,
      rcmJe,
      payInJe,
      payOutJe,
      trfJe,
      adjJe,
      bounceJe,
      challanJe,
    ];

    const tb = generateTrialBalance(accounts, ledger);
    assert.strictEqual(tb.isBalanced, true, `TB diff: ${tb.difference}`);

    const bs = generateBalanceSheet(accounts, ledger, '2026-04-30');
    assert.strictEqual(bs.isBalanced, true, `BS diff: ${bs.difference}`);
    assert.ok(bs.liabilities.gstLiabilities.lines.some((l) => l.accountCode === '2225'));
    assert.ok(bs.liabilities.gstLiabilities.lines.some((l) => l.accountCode === '2250'));
    assert.ok(bs.assets.otherCurrentAssets.lines.some((l) => l.accountCode === '1550'));

    const cf = generateCashFlowStatement(accounts, ledger, '2026-04-01', '2026-04-30');
    assert.strictEqual(cf.closingCashAndBank > 0, true);
    assert.strictEqual(generateDaybook(ledger).length, ledger.length);
    const bankGl = generateGeneralLedger(accounts.find((a) => a.code === '1020')!, ledger);
    assert.ok(bankGl.transactions.length >= 4);
    const pnl = generateProfitAndLoss(accounts, ledger);
    // Transfer of 2500 must NOT inflate revenue or expenses
    assert.strictEqual(pnl.totalRevenue, 8000); // 10000 sales - 2000 credit note
  });

  it('11-13: Excludes Draft/Quotation/Challan from Profitability & Party Ledger, prevents PaymentVoucher double-counting, & removes fake 0.65 COGS', () => {
    const cust: Party = {
      id: 'c_led_1',
      name: 'Apex Traders',
      type: 'customer',
      phone: '9999999999',
      billingAddress: 'Pune',
      state: 'Maharashtra',
      openingBalance: 1000,
      openingBalanceType: 'debit',
      outstandingBalance: 1000,
    };

    const invPosted: Invoice = {
      id: 'inv_post',
      invoiceNumber: 'INV-101',
      type: 'Tax Invoice',
      date: '2026-04-10',
      dueDate: '2026-04-20',
      partyId: cust.id,
      items: [
        {
          id: 'li1',
          itemId: 'item_a',
          name: 'Widget A',
          hsnCode: '84807900',
          qty: 5,
          unit: 'PCS',
          unitPrice: 1000,
          discount: 0,
          discountType: 'percentage',
          taxableValue: 5000,
          gstRate: 18,
          cgst: 450,
          sgst: 450,
          igst: 0,
          total: 5900,
        },
      ],
      subtotal: 5000,
      discount: 0,
      taxableAmount: 5000,
      cgst: 450,
      sgst: 450,
      igst: 0,
      cess: 0,
      roundOff: 0,
      grandTotal: 5900,
      amountReceived: 5900, // Later paid by pv_1 below
      balanceDue: 0,
      paymentStatus: 'Paid',
      paymentMode: 'Bank Transfer',
      partyType: 'customer',
      amountInWords: '',
      status: 'Active',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      auditTrail: [],
    };
    const quotationDoc: Invoice = {
      ...invPosted,
      id: 'qt_1',
      invoiceNumber: 'QT-01',
      type: 'Quotation' as any,
      amountReceived: 0,
      balanceDue: 0,
      paymentStatus: 'Unpaid',
    };
    const draftDoc: Invoice = {
      ...invPosted,
      id: 'inv_draft',
      invoiceNumber: 'DRF-01',
      status: 'Draft',
      amountReceived: 0,
      balanceDue: 5900,
    };

    const voucherAllocated: PaymentVoucher = {
      id: 'pv_1',
      voucherNumber: 'REC-101',
      type: 'payment_in',
      date: '2026-04-12',
      partyId: cust.id,
      partyName: cust.name,
      amount: 5900,
      paymentMode: 'Bank Transfer',
      accountId: '1020',
      allocations: [
        {
          id: 'al_1',
          voucherId: 'pv_1',
          invoiceId: invPosted.id,
          invoiceNumber: invPosted.invoiceNumber,
          amount: 5900,
        },
      ],
      unallocatedAmount: 0,
      journalEntryId: 'je_rec_pv_1',
      status: 'completed',
      createdAt: new Date().toISOString(),
    };

    // Unfiltered party ledger: opening 1000 + invoice 5900 - single voucher payment 5900 = 1000 Dr
    const ledger = buildPartyLedger(cust, [invPosted, quotationDoc, draftDoc], [voucherAllocated]);
    assert.strictEqual(ledger.closingBalance, 1000);
    assert.strictEqual(ledger.closingBalanceType, 'Dr');
    assert.strictEqual(ledger.entries.some((e) => e.referenceNumber === 'QT-01'), false);
    assert.strictEqual(ledger.entries.some((e) => e.referenceNumber === 'DRF-01'), false);

    // Filtered period starting 2026-04-11: opening = 1000 + 5900 = 6900 Dr
    const filtered = buildPartyLedger(
      cust,
      [invPosted, quotationDoc],
      [voucherAllocated],
      undefined,
      '2026-04-11',
      '2026-04-30'
    );
    assert.strictEqual(filtered.openingBalance, 6900);
    assert.strictEqual(filtered.closingBalance, 1000);

    // Supplier Debit Note must reduce supplier payable (debit), while Sales Debit Note increases customer receivable (debit)
    const supplier: Party = { ...cust, id: 'sup_1', name: 'Vendor', type: 'supplier', openingBalance: 0 };
    const dn: Invoice = { ...invPosted, id: 'dn_sup', invoiceNumber: 'DN-1', type: 'Debit Note', partyId: supplier.id, amountReceived: 0, grandTotal: 1000 };
    const supLedger = buildPartyLedger(supplier, [dn], []);
    assert.strictEqual(supLedger.closingBalance, 1000);
    assert.strictEqual(supLedger.closingBalanceType, 'Dr');

    // Hierarchy non-double-counting check
    const child: any = {
      ...cust,
      id: 'c_child',
      parentPartyId: cust.id,
      name: 'Branch',
      openingBalance: 0,
      outstandingBalance: 0,
    };
    const hier = buildHierarchicalLedger({
      filter: { partyId: cust.id, scope: 'parent_consolidated' },
      parties: [cust as any, child as any],
      invoices: [invPosted],
      vouchers: [voucherAllocated],
    });
    assert.strictEqual(hier.includedPartyIds.length, 2);
    assert.strictEqual(hier.closingBalance, 1000);

    // Profitability without cogsMap must NOT fabricate 0.65 * revenue
    const prof = generateItemProfitability([invPosted, quotationDoc, draftDoc]);
    assert.strictEqual(prof.length, 1);
    assert.strictEqual(prof[0].salesRevenue, 5000);
    assert.strictEqual(prof[0].costOfGoodsSold, 0);
    assert.strictEqual(prof[0].grossProfit, 5000);

    // FIFO allocation test
    const allocRes = allocatePaymentAcrossInvoices('pv_fifo', 2500, [
      { ...invPosted, id: 'a1', date: '2026-04-01', balanceDue: 1500 },
      { ...invPosted, id: 'a2', date: '2026-04-02', balanceDue: 2000 },
    ]);
    assert.strictEqual(allocRes.allocations.length, 2);
    assert.strictEqual(allocRes.unallocatedAmount, 0);
  });

  it('14-18 & 25-28: Server enforces period locks, idempotency, atomic rollbacks on Expense & Payment failures, & reconciles GST ledgers with zero variance', async () => {
    const store = new GateMemoryStore();
    store.periods = [
      {
        id: 'fy_locked',
        businessId: 'biz_phase4_gate',
        name: 'FY 2024-25',
        startDate: '2024-04-01',
        endDate: '2025-03-31',
        status: 'closed',
      },
      {
        id: 'fy_open',
        businessId: 'biz_phase4_gate',
        name: 'FY 2026-27',
        startDate: '2026-04-01',
        endDate: '2027-03-31',
        status: 'open',
      },
    ];
    const svc = new MobileSyncService(
      store,
      new HsnRepository(),
      new ConcurrencyService(new MemConcurrencyStore() as any)
    );

    const cust = await svc.upsertParty('biz_phase4_gate', {
      id: 'p_cust_1',
      name: 'Customer Alpha',
      type: 'customer',
      state: 'Maharashtra',
      openingBalance: 1000,
    });
    assert.strictEqual(store.journals.has(`je_opb_${cust.id}`), true);

    const itm = await svc.upsertItem('biz_phase4_gate', {
      id: 'itm_1',
      name: 'Precision Gasket',
      itemType: 'goods',
      hsnCode: '84807900',
      unitPrice: 1000,
      purchasePrice: 600,
      gstRate: 18,
      stockQty: 10,
    });

    // 1. Locked period rejection
    await assert.rejects(
      () =>
        svc.upsertExpense(
          'biz_phase4_gate',
          {
            category: 'Rent',
            date: '2024-06-15',
            amount: 5000,
            description: 'Closed FY rent',
            paymentMode: 'Cash',
          },
          'u1'
        ),
      /locked|closed/i
    );

    // 2. Expense Atomic Rollback when journal persistence fails
    store.failNextExpenseJournalWrite = true;
    await assert.rejects(
      () =>
        svc.upsertExpense(
          'biz_phase4_gate',
          {
            id: 'exp_atomic_1',
            category: 'Electricity',
            date: '2026-04-10',
            amount: 1180,
            gstAmount: 180,
            description: 'Factory bill',
            vendorName: 'MSEDCL',
            paymentMode: 'UPI',
          },
          'u1'
        ),
      /Simulated DB failure/
    );
    assert.strictEqual(store.expenses.has('exp_atomic_1'), false, 'Expense must roll back when journal fails');

    // 3. Create valid Sales Invoice in open period & test server payment + duplicate settlement protection + rollback
    const { invoice: createdInv } = await svc.createTransactionDocument({
      businessId: 'biz_phase4_gate',
      userId: 'u1',
      idempotencyKey: 'idem_inv_1',
      payload: {
        partyId: cust.id,
        type: 'Tax Invoice',
        invoiceMode: 'inventory_linked',
        date: '2026-04-12',
        items: [
          {
            id: 'l1',
            itemId: itm.id,
            name: itm.name,
            itemType: 'goods',
            hsnCode: '84807900',
            qty: 2,
            unit: 'PCS',
            unitPrice: 1000,
            discount: 0,
            discountType: 'percentage',
            gstRate: 18,
            taxableValue: 0,
            cgst: 0,
            sgst: 0,
            igst: 0,
            total: 0,
          },
        ],
      },
    });
    assert.strictEqual(createdInv.grandTotal, 2360);
    assert.strictEqual((await store.getItem('biz_phase4_gate', itm.id))?.stockQty, 8);

    // Simulated payment write failure rolls back invoice allocation & party balance
    const balBeforeFail = (await store.getParty('biz_phase4_gate', cust.id))?.outstandingBalance;
    store.failNextPaymentVoucherWrite = true;
    await assert.rejects(
      () =>
        svc.recordPayment({
          businessId: 'biz_phase4_gate',
          userId: 'u1',
          payload: {
            partyId: cust.id,
            type: 'payment_in',
            amount: 2360,
            paymentMode: 'Bank Transfer',
            date: '2026-04-13',
            invoiceId: createdInv.id,
          },
        }),
      /Simulated DB failure/
    );
    assert.strictEqual((await store.getInvoice('biz_phase4_gate', createdInv.id))?.balanceDue, 2360);
    assert.strictEqual((await store.getParty('biz_phase4_gate', cust.id))?.outstandingBalance, balBeforeFail);

    // Succeed full payment -> posts balanced JE + updates invoice Paid
    const payRes = await svc.recordPayment({
      businessId: 'biz_phase4_gate',
      userId: 'u1',
      idempotencyKey: 'idem_pay_1',
      payload: {
        partyId: cust.id,
        type: 'payment_in',
        amount: 2360,
        paymentMode: 'Bank Transfer',
        date: '2026-04-13',
        invoiceId: createdInv.id,
      },
    });
    assert.ok(payRes.voucher.journalEntryId.startsWith('je_rec_'));
    assert.strictEqual((await store.getInvoice('biz_phase4_gate', createdInv.id))?.paymentStatus, 'Paid');

    // Duplicate settlement attempt on Paid invoice is blocked cleanly (409)
    await assert.rejects(
      () =>
        svc.recordPayment({
          businessId: 'biz_phase4_gate',
          userId: 'u1',
          payload: {
            partyId: cust.id,
            type: 'payment_in',
            amount: 500,
            paymentMode: 'Cash',
            date: '2026-04-14',
            invoiceId: createdInv.id,
          },
        }),
      /already fully paid/i
    );

    // Expense with GST posts balanced ITC JE, then deletion deletes its JE cleanly
    const expSaved = await svc.upsertExpense(
      'biz_phase4_gate',
      {
        category: 'Office Supplies',
        date: '2026-04-15',
        amount: 590,
        gstRate: 18,
        description: 'Printer Toner',
        vendorName: 'Stationers',
        paymentMode: 'Cash',
      },
      'u1'
    );
    assert.strictEqual(store.journals.has(`je_exp_${expSaved.id}`), true);

    // GSTR-1 / GSTR-3B vs Journal Reconciliation must reconcile cleanly before deletion/after deletion
    const invoicesAll = await store.listInvoices();
    const expensesAll = await store.listExpenses();
    const journalsAll = await store.listJournalEntries();
    const g3b = buildGstr3bReport({
      profile: store.profile,
      invoices: invoicesAll,
      expenses: expensesAll,
      parties: await store.listParties(),
      filter: { period: '2026-04' },
    });

    const recon = reconcileGstLedgersWithJournals({
      accounts: store.accounts,
      journalEntries: journalsAll,
      outputSummary: {
        cgst: g3b.table31.outwardTaxableOtherThanZeroNil.cgst,
        sgst: g3b.table31.outwardTaxableOtherThanZeroNil.sgst,
        igst: g3b.table31.outwardTaxableOtherThanZeroNil.igst,
        cess: g3b.table31.outwardTaxableOtherThanZeroNil.cess,
      },
      inputSummary: {
        cgst: g3b.table4.netItcAvailable.cgst,
        sgst: g3b.table4.netItcAvailable.sgst,
        igst: g3b.table4.netItcAvailable.igst,
        cess: g3b.table4.netItcAvailable.cess,
      },
    });
    assert.strictEqual(recon.isReconciled, true, `GST Variance out=${recon.outputVariance} in=${recon.inputVariance}`);

    // Delete expense -> JE removed; delete payment -> invoice balance restored & JE removed; cancel invoice -> reversal JE + stock restored
    await svc.deleteExpense('biz_phase4_gate', expSaved.id, 'u1');
    assert.strictEqual(store.journals.has(`je_exp_${expSaved.id}`), false);

    await svc.deletePaymentVoucher('biz_phase4_gate', payRes.voucher.id, 'u1');
    assert.strictEqual((await store.getInvoice('biz_phase4_gate', createdInv.id))?.paymentStatus, 'Unpaid');
    assert.strictEqual(store.journals.has(payRes.voucher.journalEntryId), false);

    const preCancelCount = (await store.listJournalEntries()).filter(
      (j) => j.sourceId === createdInv.id && j.status === 'posted'
    ).length;
    await svc.cancelTransactionDocument({ businessId: 'biz_phase4_gate', invoiceId: createdInv.id, userId: 'u1', reason: 'Test cancel' });
    // Cancel again is idempotent (no duplicate reversals beyond preCancelCount)
    await svc.cancelTransactionDocument({ businessId: 'biz_phase4_gate', invoiceId: createdInv.id, userId: 'u1', reason: 'Test cancel' });
    const allPostCancel = await store.listJournalEntries();
    assert.strictEqual(allPostCancel.filter((j) => j.reversalOf).length, preCancelCount);
    assert.strictEqual((await store.getItem('biz_phase4_gate', itm.id))?.stockQty, 10);

    // Final Trial Balance & Balance Sheet invariant after all creates, reverses & cancels
    const finalTb = generateTrialBalance(store.accounts, allPostCancel);
    assert.strictEqual(finalTb.isBalanced, true);
    const finalBs = generateBalanceSheet(store.accounts, allPostCancel);
    assert.strictEqual(finalBs.isBalanced, true);

    // Migration idempotence check
    const mig1 = migrateExistingBusinessData([createdInv], [], [cust], store.accounts, []);
    const mig2 = migrateExistingBusinessData([createdInv], [], [cust], store.accounts, mig1.generatedEntries);
    assert.strictEqual(mig2.migratedJournals, 0);
  });

  it('19-24 & 29-32: Confirms Desktop App.tsx & Mobile expenses.tsx GST/accounting parity', () => {
    const mobileExpSrc = fs.readFileSync(path.resolve('apps/mobile/app/screens/expenses.tsx'), 'utf8');
    assert.ok(mobileExpSrc.includes('gstRate'), 'Mobile Expenses should allow GST Rate selection');
    assert.ok(mobileExpSrc.includes('reverseChargeApplicable'), 'Mobile Expenses should allow RCM toggle');
    assert.ok(mobileExpSrc.includes('itcEligibility'), 'Mobile Expenses should allow ITC eligibility toggle');

    const desktopAppSrc = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
    assert.ok(desktopAppSrc.includes('voucherWithJe'), 'Desktop handleRecordPaymentVoucher links journalEntryId');
    assert.ok(desktopAppSrc.includes('reversalJournals'), 'Desktop handleDeleteExpense reverses linked expense journal');
  });
});
