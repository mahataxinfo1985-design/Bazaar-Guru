import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import * as XLSX from 'xlsx';
import { createApp } from '../server';
import { MembershipResolver, TokenVerifier } from '../server/auth/authMiddleware';
import {
  GstComplianceService,
  InMemoryGstComplianceStore,
} from '../server/services/gstComplianceService';
import { MobileSyncService, MobileSyncStore } from '../server/services/mobileSyncService';
import { HsnRepository } from '../server/hsn/hsnRepository';
import { calculateGstDocument, calculateCompositionTurnoverTax } from '../src/utils/gstEngine';
import { GST_STATE_CODES, resolveGstState } from '../src/services/gst/gstConstants';
import { resolveEffectiveRateForCode, SYSTEM_DEFAULT_GST_RATES } from '../src/services/gst/gstRateService';
import { calculateGstSetOff } from '../src/services/gst/gstSetOffService';
import { buildGstr1Report, buildGstr1OfflineJson, buildGstr1WorkbookBuffer } from '../src/services/gst/gstr1Engine';
import { buildGstr3bReport, buildGstr3bOfflineJson, buildGstr3bWorkbookBuffer } from '../src/services/gst/gstr3bEngine';
import { buildGstr4Report, buildGstr9Report } from '../src/services/gst/gstrAnnualAndCompEngine';
import { parseGstr2bUpload, reconcileGstr2bAgainstBooks } from '../src/services/gst/gstr2bReconEngine';
import { buildEwayBillOfflineJson, validateEwayBillPreparation } from '../src/services/gst/ewayBillPrepEngine';
import { computeGstinCheckDigit, validateGstinDetails, validateGstinStrict } from '../packages/validation/index';
import { generateDefaultAccounts } from '../src/services/accounting/chartOfAccounts';
import {
  createExpenseJournalEntry,
  createGstChallanJournalEntry,
  createPurchaseInvoiceJournalEntry,
  createSalesInvoiceJournalEntry,
  validateJournalEntry,
} from '../src/services/accounting/journalEngine';
import type { BusinessProfile, Expense, Invoice, Item, Party } from '../src/types';
import type { Account, BankAccount, JournalEntry, PaymentVoucher } from '../src/types/accounting';
import type { BusinessRole } from '../src/types/workspace';

class TestMobileStore implements MobileSyncStore {
  public profiles = new Map<string, { profile: BusinessProfile; settingsPayload: any }>();
  public parties = new Map<string, Party>();
  public items = new Map<string, Item>();
  public invoices = new Map<string, Invoice>();
  public expenses = new Map<string, Expense>();
  public vouchers = new Map<string, PaymentVoucher>();
  public accounts = new Map<string, Account[]>();
  public journals = new Map<string, JournalEntry[]>();
  public movements: any[] = [];
  public banks: BankAccount[] = [];

  async getBusinessProfile(businessId: string) {
    return this.profiles.get(businessId) || null;
  }
  async saveBusinessProfile(businessId: string, _ownerId: string, patch: Partial<BusinessProfile>) {
    const cur = this.profiles.get(businessId)?.profile || ({} as BusinessProfile);
    const next = { ...cur, ...patch, id: businessId } as BusinessProfile;
    this.profiles.set(businessId, { profile: next, settingsPayload: null });
    return next;
  }
  async listParties(businessId: string) {
    return Array.from(this.parties.values()).filter((p: any) => p.businessId === businessId);
  }
  async getParty(businessId: string, partyId: string) {
    const p: any = this.parties.get(partyId);
    return p && p.businessId === businessId ? p : null;
  }
  async upsertParty(businessId: string, party: Party) {
    const saved = { ...party, businessId } as any;
    this.parties.set(party.id, saved);
    return saved;
  }
  async listItems(businessId: string) {
    return Array.from(this.items.values()).filter((i: any) => i.businessId === businessId);
  }
  async getItem(businessId: string, itemId: string) {
    const i: any = this.items.get(itemId);
    return i && i.businessId === businessId ? i : null;
  }
  async findItemByBarcode(businessId: string, barcode: string) {
    return (await this.listItems(businessId)).find((i: any) => i.barcode === barcode) || null;
  }
  async upsertItem(businessId: string, item: Item) {
    const saved = { ...item, businessId } as any;
    this.items.set(item.id, saved);
    return saved;
  }
  async listInvoices(businessId: string) {
    return Array.from(this.invoices.values()).filter((i: any) => i.businessId === businessId);
  }
  async getInvoice(businessId: string, invoiceId: string) {
    const i: any = this.invoices.get(invoiceId);
    return i && i.businessId === businessId ? i : null;
  }
  async saveInvoiceWithItems(businessId: string, invoice: Invoice) {
    const saved = { ...invoice, businessId } as any;
    this.invoices.set(invoice.id, saved);
    return saved;
  }
  async listExpenses(businessId: string) {
    return Array.from(this.expenses.values()).filter((e) => e.businessId === businessId);
  }
  async upsertExpense(businessId: string, expense: Expense) {
    const saved = { ...expense, businessId };
    this.expenses.set(expense.id, saved);
    return saved;
  }
  async listPaymentVouchers() {
    return [];
  }
  async savePaymentVoucher(_b: string, v: PaymentVoucher) {
    return v;
  }
  async listAccounts(businessId: string) {
    return this.accounts.get(businessId) || generateDefaultAccounts(businessId);
  }
  async listJournalEntries(businessId: string) {
    return this.journals.get(businessId) || [];
  }
  async saveJournalEntry(businessId: string, entry: JournalEntry) {
    const list = this.journals.get(businessId) || [];
    const idx = list.findIndex((e) => e.id === entry.id);
    if (idx >= 0) list[idx] = entry;
    else list.unshift(entry);
    this.journals.set(businessId, list);
    return entry;
  }
  async listStockMovements() {
    return this.movements;
  }
  async saveStockMovement(_b: string, m: any) {
    this.movements.push(m);
    return m;
  }
  async listBankAccounts() {
    return this.banks;
  }
  async upsertPushToken(r: any) {
    return r;
  }
  async deactivatePushToken() {}
  async listActivePushTokensForBusiness() {
    return [];
  }
}

describe('Bazaar-Guru Complete Offline-First GST Compliance System', () => {
  describe('17.1 GSTIN Checksum, 37 States/UTGST, Rate Master & Tax Engine', () => {
    it('validates GSTIN format, 37 states + 97 Other Territory, and Mod-36 Luhn check digit strictly', () => {
      assert.strictEqual(GST_STATE_CODES.length, 37);
      const valid14 = '27AAACT1234A1Z';
      const checkDigit = computeGstinCheckDigit(valid14)!;
      assert.ok(checkDigit && checkDigit.length === 1);
      const validGstin = `${valid14}${checkDigit}`;

      const strictOk = validateGstinStrict(validGstin);
      assert.strictEqual(strictOk.valid, true);
      assert.strictEqual(strictOk.checksumValid, true);
      assert.strictEqual(strictOk.stateCode, '27');
      assert.strictEqual(strictOk.stateName, 'Maharashtra');
      assert.strictEqual(strictOk.governmentVerified, false);

      const badChar = checkDigit === 'Z' ? '0' : 'Z';
      const strictBad = validateGstinStrict(`${valid14}${badChar}`);
      assert.strictEqual(strictBad.valid, false);
      assert.strictEqual(strictBad.checksumValid, false);

      const ladakh = resolveGstState('38');
      assert.strictEqual(ladakh?.isUtgstTerritory, true);
      const mh = resolveGstState('27');
      assert.strictEqual(mh?.isUtgstTerritory, false);
    });

    it('computes UTGST in Chandigarh/Ladakh, Tax-Inclusive reverse calc, Fixed Cess & Zero-Tax Docs accurately', () => {
      const utCalc = calculateGstDocument(
        [
          {
            id: 'l1',
            name: 'Laptop',
            hsnCode: '8471',
            qty: 1,
            unit: 'PCS',
            unitPrice: 1230,
            discount: 0,
            discountType: 'percentage',
            gstRate: 18,
            taxInclusive: true,
            cessType: 'fixed_per_unit',
            cessFixedPerUnit: 50,
          },
        ],
        {
          businessState: 'Chandigarh',
          partyState: 'Chandigarh',
          documentType: 'Tax Invoice',
          roundOffTaxMode: 'total',
        }
      );

      assert.strictEqual(utCalc.isUtgst, true);
      assert.strictEqual(utCalc.taxableAmount, 1000);
      assert.strictEqual(utCalc.cgst, 90);
      assert.strictEqual(utCalc.sgst, 0);
      assert.strictEqual(utCalc.utgst, 90);
      assert.strictEqual(utCalc.cess, 50);
      assert.strictEqual(utCalc.grandTotal, 1230);

      // Bill of Supply / Composition must suppress line tax completely
      const compBill = calculateGstDocument(
        [
          {
            id: 'l2',
            name: 'Merchandise',
            hsnCode: '6109',
            qty: 2,
            unit: 'PCS',
            unitPrice: 500,
            discount: 0,
            discountType: 'percentage',
            gstRate: 12,
          },
        ],
        {
          businessState: 'Maharashtra',
          partyState: 'Maharashtra',
          documentType: 'Bill of Supply',
          businessRegime: 'composition',
        }
      );
      assert.strictEqual(compBill.cgst + compBill.sgst + compBill.igst, 0);
      assert.strictEqual(compBill.grandTotal, 1000);

      const compTax = calculateCompositionTurnoverTax({
        taxableTurnover: 100000,
        category: 'restaurant_5pct',
        sellerState: '04',
      });
      assert.strictEqual(compTax.totalCompositionTax, 5000);
      assert.strictEqual(compTax.cgst, 2500);
      assert.strictEqual(compTax.utgst, 2500);

      const customRate = resolveEffectiveRateForCode({
        hsnOrSacCode: '84807900',
        asOfDate: '2026-12-15',
        customRates: [
          {
            ...SYSTEM_DEFAULT_GST_RATES[6],
            id: 'custom_mould',
            businessId: 'biz_1',
            rateCode: 'CUSTOM_28',
            rateName: 'Special Mould Rate',
            gstRate: 28,
            applicableHsnSac: '8480',
            effectiveFrom: '2026-01-01',
            effectiveTo: null,
            isSystem: false,
          },
        ],
      });
      assert.strictEqual(customRate.gstRate, 28);
    });

    it('enforces Section 49 / Rule 88A ITC utilization priority & cash-only RCM discharge', () => {
      const res = calculateGstSetOff({
        currentOutputLiability: { igst: 200, cgst: 300, sgst: 300, utgst: 0, cess: 50 },
        rcmOutputLiability: { igst: 0, cgst: 100, sgst: 100, utgst: 0, cess: 0 },
        eligibleItcAvailable: { igst: 500, cgst: 150, sgst: 250, utgst: 0, cess: 20 },
      });
      // IGST 500 pays 200 IGST, then 300 CGST (exhausted!). Remaining SGST 300 paid by 250 SGST ITC -> 50 SGST cash + RCM 100 CGST + 100 SGST
      assert.strictEqual(res.itcUtilized.igstCreditOnIgst, 200);
      assert.strictEqual(res.itcUtilized.igstCreditOnCgst, 300);
      assert.strictEqual(res.netTaxPayableBeforeCash.cgst, 100); // RCM cash-only!
      assert.strictEqual(res.netTaxPayableBeforeCash.sgst, 150); // 50 balance + 100 RCM
      assert.strictEqual(res.closingItcCarryForward.cgst, 150); // CGST ITC preserved
      assert.strictEqual(res.netTaxPayableBeforeCash.cess, 30);
    });
  });

  describe('17.2 Accounting Double-Entry Integration (UTGST, RCM, Ineligible ITC, Mobile Auto-JE)', () => {
    it('creates strictly balanced JEs for Sales UTGST, RCM Purchase, Ineligible ITC, Expenses & Challans', () => {
      const accounts = generateDefaultAccounts('biz_acc');
      const saleUtInv: Invoice = {
        id: 'inv_ut_1',
        invoiceNumber: 'INV-UT-001',
        type: 'Tax Invoice',
        date: '2026-12-10',
        dueDate: '2026-12-20',
        partyId: 'p1',
        partyType: 'customer',
        items: [],
        subtotal: 1000,
        discount: 0,
        taxableAmount: 1000,
        cgst: 90,
        sgst: 0,
        utgst: 90,
        igst: 0,
        cess: 20,
        roundOff: 0,
        grandTotal: 1200,
        amountInWords: '',
        paymentMode: 'Credit',
        amountReceived: 0,
        balanceDue: 1200,
        paymentStatus: 'Unpaid',
        status: 'Active',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        auditTrail: [],
      };
      const saleJe = createSalesInvoiceJournalEntry(saleUtInv, accounts, 'Chandigarh Client');
      assert.strictEqual(validateJournalEntry(saleJe, accounts).valid, true);
      assert.ok(saleJe.lines.some((l) => l.accountCode === '2225' && l.credit === 90));
      assert.ok(saleJe.lines.some((l) => l.accountCode === '2240' && l.credit === 20));

      const rcmPurchase: Invoice = {
        ...saleUtInv,
        id: 'pur_rcm_1',
        invoiceNumber: 'PB-RCM-1',
        type: 'Purchase Invoice',
        partyType: 'supplier',
        isReverseCharge: true,
        reverseChargeApplicable: true,
        utgst: 0,
        sgst: 90,
        cess: 0,
        grandTotal: 1000, // Supplier only bills base when RCM!
        balanceDue: 1000,
      };
      const purJe = createPurchaseInvoiceJournalEntry(rcmPurchase, accounts, 'GTA Transporter');
      assert.strictEqual(validateJournalEntry(purJe, accounts).valid, true);
      assert.ok(purJe.lines.some((l) => l.accountCode === '2250' && l.credit === 180));
      assert.ok(purJe.lines.some((l) => l.accountCode === '1550' && l.debit === 180));

      const ineligExp: Expense = {
        id: 'exp_inel_1',
        date: '2026-12-11',
        category: 'Food',
        amount: 1180,
        gstAmount: 180,
        cgst: 90,
        sgst: 90,
        itcEligibility: 'ineligible',
        paymentMode: 'UPI',
        vendorName: 'Cafe',
        createdAt: new Date().toISOString(),
      };
      const expJe = createExpenseJournalEntry(ineligExp, accounts, { businessState: 'Maharashtra' });
      assert.strictEqual(validateJournalEntry(expJe, accounts).valid, true);
      // Ineligible ITC absorbed into expense line -> full 1180 debited, 0 ITC debit!
      assert.ok(expJe.lines.some((l) => l.debit === 1180));
      assert.strictEqual(expJe.lines.some((l) => l.accountCode === '1510'), false);

      const chlJe = createGstChallanJournalEntry({
        challanId: 'chl_1',
        challanReference: 'CPIN-9988',
        date: '2026-12-15',
        totalPaid: 5000,
        paymentMode: 'Bank',
        accounts,
      });
      assert.strictEqual(validateJournalEntry(chlJe, accounts).valid, true);
    });

    it('auto-posts balanced journal entries & calculates shared GST when mobile service creates an invoice', async () => {
      const store = new TestMobileStore();
      const bizId = 'biz_mobile_je';
      await store.saveBusinessProfile(bizId, 'u1', {
        name: 'Mobile Biz',
        gstin: '',
        state: 'Maharashtra',
        address: 'Mumbai',
        phone: '9999999999',
        email: 'a@b.com',
        bankName: '',
        bankAccount: '',
        bankIFSC: '',
        bankBranch: '',
      });
      await store.upsertParty(bizId, {
        id: 'party_inter',
        name: 'Delhi Buyer',
        phone: '9888888888',
        billingAddress: 'CP Delhi',
        state: 'Delhi',
        outstandingBalance: 0,
        type: 'customer',
      });
      await store.upsertItem(bizId, {
        id: 'item_mould',
        name: 'Rubber Mould',
        itemType: 'goods',
        hsnCode: '84807900',
        unit: 'PCS',
        unitPrice: 1000,
        gstRate: 18,
        stockQty: 20,
      });

      const hsnRepo = new HsnRepository();
      const mobileSvc = new MobileSyncService(store, hsnRepo);
      const { invoice } = await mobileSvc.createTransactionDocument({
        businessId: bizId,
        userId: 'u1',
        payload: {
          partyId: 'party_inter',
          type: 'Tax Invoice',
          date: '2026-12-15',
          items: [
            {
              id: 'line_1',
              itemId: 'item_mould',
              name: 'Rubber Mould',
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

      assert.strictEqual(invoice.igst, 360);
      assert.strictEqual(invoice.grandTotal, 2360);
      const journals = await store.listJournalEntries(bizId);
      assert.strictEqual(journals.length, 1);
      assert.strictEqual(journals[0].totalDebit, 2360);
      assert.strictEqual(journals[0].totalCredit, 2360);
    });
  });

  describe('17.3 & 17.4 Returns (GSTR-1/3B/4/9), GSTR-2B Reconciliation & Offline E-Way Prep', () => {
    const profile: Partial<BusinessProfile> = {
      name: 'DK Rubber Works',
      gstin: `27AAACT1234A1Z${computeGstinCheckDigit('27AAACT1234A1Z')}`,
      state: 'Maharashtra',
      compositionCategory: 'trader_1pct',
    };
    const parties: Party[] = [
      {
        id: 'c_reg',
        name: 'Reliance Industries',
        phone: '9999999999',
        gstin: `27AABCR1234A1Z${computeGstinCheckDigit('27AABCR1234A1Z')}`,
        billingAddress: 'Mumbai',
        state: 'Maharashtra',
        outstandingBalance: 0,
        type: 'customer',
      },
      {
        id: 'c_b2cl',
        name: 'Gujarat Infra Individual',
        phone: '9888888888',
        billingAddress: 'Ahmedabad',
        state: 'Gujarat',
        outstandingBalance: 0,
        type: 'customer',
      },
      {
        id: 's_1',
        name: 'Supreme Chemicals',
        phone: '9777777777',
        gstin: '27AAACS9999B1Z5',
        billingAddress: 'Pune',
        state: 'Maharashtra',
        outstandingBalance: 0,
        type: 'supplier',
      },
    ];
    const invoices: Invoice[] = [
      {
        id: 'inv_b2b',
        invoiceNumber: 'INV-101',
        type: 'Tax Invoice',
        date: '2026-12-05',
        dueDate: '2026-12-20',
        partyId: 'c_reg',
        partyType: 'customer',
        items: [
          {
            id: 'i1',
            name: 'Moulded Gasket',
            itemType: 'goods',
            hsnCode: '4016',
            qty: 10,
            unit: 'PCS',
            unitPrice: 1000,
            discount: 0,
            discountType: 'percentage',
            taxableValue: 10000,
            gstRate: 18,
            cgst: 900,
            sgst: 900,
            igst: 0,
            total: 11800,
          },
        ],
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
        paymentMode: 'Bank Transfer',
        amountReceived: 0,
        balanceDue: 11800,
        paymentStatus: 'Unpaid',
        status: 'Active',
        createdAt: '2026-12-05',
        updatedAt: '2026-12-05',
        auditTrail: [],
      },
      {
        id: 'inv_b2cl',
        invoiceNumber: 'INV-102',
        type: 'Tax Invoice',
        date: '2026-12-06',
        dueDate: '2026-12-20',
        partyId: 'c_b2cl',
        partyType: 'customer',
        items: [
          {
            id: 'i2',
            name: 'Industrial Roll',
            itemType: 'goods',
            hsnCode: '4016',
            qty: 1,
            unit: 'PCS',
            unitPrice: 260000,
            discount: 0,
            discountType: 'percentage',
            taxableValue: 260000,
            gstRate: 18,
            cgst: 0,
            sgst: 0,
            igst: 46800,
            total: 306800,
          },
        ],
        subtotal: 260000,
        discount: 0,
        taxableAmount: 260000,
        cgst: 0,
        sgst: 0,
        igst: 46800,
        cess: 0,
        roundOff: 0,
        grandTotal: 306800,
        amountInWords: '',
        paymentMode: 'Credit',
        amountReceived: 0,
        balanceDue: 306800,
        paymentStatus: 'Unpaid',
        status: 'Active',
        createdAt: '2026-12-06',
        updatedAt: '2026-12-06',
        auditTrail: [],
      },
      {
        id: 'inv_cancelled_ignore',
        invoiceNumber: 'INV-999',
        type: 'Tax Invoice',
        date: '2026-12-06',
        dueDate: '2026-12-20',
        partyId: 'c_reg',
        partyType: 'customer',
        items: [],
        subtotal: 50000,
        discount: 0,
        taxableAmount: 50000,
        cgst: 4500,
        sgst: 4500,
        igst: 0,
        cess: 0,
        roundOff: 0,
        grandTotal: 59000,
        amountInWords: '',
        paymentMode: 'Cash',
        amountReceived: 0,
        balanceDue: 59000,
        paymentStatus: 'Unpaid',
        status: 'Cancelled',
        createdAt: '2026-12-06',
        updatedAt: '2026-12-06',
        auditTrail: [],
      },
      {
        id: 'pur_match',
        invoiceNumber: 'PB-01',
        referenceNumber: 'SUP-77',
        type: 'Purchase Invoice',
        date: '2026-12-04',
        dueDate: '2026-12-20',
        partyId: 's_1',
        partyType: 'supplier',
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
        createdAt: '2026-12-04',
        updatedAt: '2026-12-04',
        auditTrail: [],
      },
    ];

    it('builds GSTR-1 & GSTR-3B aligned offline JSON/XLSX, excludes Cancelled docs, and computes GSTR-9/4', () => {
      const g1 = buildGstr1Report({
        profile,
        invoices,
        parties,
        filter: { period: '2026-12' },
      });
      assert.strictEqual(g1.b2b.length, 1);
      assert.strictEqual(g1.b2cl.length, 1);
      assert.strictEqual(g1.totals.totalTaxableValue, 270000); // Excluded cancelled 50,000!
      assert.strictEqual(g1.docIssued[0].cancelled, 1);

      const g1Json = buildGstr1OfflineJson(g1);
      assert.strictEqual(g1Json.filingStatus, 'PREPARED_OFFLINE_NOT_FILED');
      assert.strictEqual(g1Json.preparationOnly, true);

      const g1Buf = buildGstr1WorkbookBuffer(g1);
      assert.ok(Buffer.isBuffer(g1Buf) && g1Buf.length > 500);

      const g3 = buildGstr3bReport({
        profile,
        invoices,
        expenses: [],
        parties,
        filter: { period: '2026-12' },
      });
      assert.strictEqual(g3.crossCheckWithGstr1.aligned, true);
      assert.strictEqual(g3.table4.netItcAvailable.cgst, 450);

      const g3Buf = buildGstr3bWorkbookBuffer(g3);
      assert.ok(Buffer.isBuffer(g3Buf) && g3Buf.length > 500);

      const g4 = buildGstr4Report({ profile, invoices, expenses: [], financialYear: '2026-27' });
      assert.strictEqual(g4.itcClaimAllowed, false);
      assert.strictEqual(g4.totalCompositionTax, 2700);

      const g9 = buildGstr9Report({ profile, invoices, expenses: [], parties, financialYear: '2026-27' });
      assert.strictEqual(g9.gstr9cBooksVsReturns.reconciled, true);
    });

    it('parses GSTR-2B Portal JSON & XLSX files and reconciles accurately without mutating books', () => {
      const portalJson = JSON.stringify({
        data: {
          docdata: {
            b2b: [
              {
                ctin: '27AAACS9999B1Z5',
                trdnm: 'Supreme Chemicals',
                inv: [
                  { inum: 'SUP-77', dt: '04-12-2026', txval: 5000, cgst: 450, sgst: 450, igst: 0, itcavl: 'Y' },
                  { inum: 'SUP-99', dt: '08-12-2026', txval: 2000, cgst: 180, sgst: 180, igst: 0, itcavl: 'Y' },
                ],
              },
            ],
          },
        },
      });
      const parsedJson = parseGstr2bUpload({ fileName: 'gstr2b.json', textContent: portalJson });
      assert.strictEqual(parsedJson.errors.length, 0);
      assert.strictEqual(parsedJson.lines.length, 2);

      const recon = reconcileGstr2bAgainstBooks({
        lines2b: parsedJson.lines,
        invoices,
        expenses: [],
        parties,
      });
      assert.strictEqual(recon.summary.matched, 1);
      assert.strictEqual(recon.summary.missingInBooks, 1);

      // XLSX upload test
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.json_to_sheet([
          { supplierGstin: '27AAACS9999B1Z5', invoiceNumber: 'SUP-77', invoiceDate: '2026-12-04', taxableValue: 5000, cgst: 450, sgst: 450, igst: 0 },
        ]),
        '2B'
      );
      const xBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
      const parsedX = parseGstr2bUpload({ fileName: '2b.xlsx', buffer: xBuf });
      assert.strictEqual(parsedX.lines.length, 1);
      assert.strictEqual(parsedX.lines[0].totalTax, 900);
    });

    it('validates Offline E-Way Bill threshold, vehicle format & generates NIC JSON without fake EWB No', () => {
      const inv = invoices[1]; // ₹306,800 >= 50,000
      const checkOk = validateEwayBillPreparation({
        invoice: inv,
        profile,
        party: parties[1],
        transMode: 'Road',
        vehicleNo: 'MH12AB1234',
        approxDistanceKm: 520,
        fromPinCode: '400001',
        toPinCode: '380001',
      });
      assert.strictEqual(checkOk.applicable, true);
      assert.strictEqual(checkOk.valid, true);

      const json = buildEwayBillOfflineJson({
        invoice: inv,
        profile,
        party: parties[1],
        transMode: 'Road',
        vehicleNo: 'MH12AB1234',
        approxDistanceKm: 520,
        fromPinCode: '400001',
        toPinCode: '380001',
      });
      assert.strictEqual(json.preparationOnly, true);
      assert.strictEqual(json.portalStatus, 'OFFLINE_PREPARATION_READY_FOR_NIC_UPLOAD');
      assert.strictEqual((json as any).ewayBillNo, undefined);
    });
  });

  describe('17.5 Security, RBAC, Tenant Isolation & Zero Gov API Boundary', () => {
    let server: http.Server;
    let baseUrl = '';
    const gstStore = new InMemoryGstComplianceStore();

    const USERS: Record<string, { id: string; email: string; role: BusinessRole; biz: string }> = {
      owner_a: { id: 'u_own_a', email: 'own@a.test', role: 'owner', biz: 'biz_a' },
      viewer_a: { id: 'u_view_a', email: 'view@a.test', role: 'viewer', biz: 'biz_a' },
      owner_b: { id: 'u_own_b', email: 'own@b.test', role: 'owner', biz: 'biz_b' },
    };

    before(async () => {
      const tokenVerifier: TokenVerifier = async (token) => {
        const u = USERS[token];
        return u ? { id: u.id, email: u.email } : null;
      };
      const membershipResolver: MembershipResolver = async (userId, bizId) => {
        const u = Object.values(USERS).find((x) => x.id === userId);
        if (!u || (bizId && bizId !== u.biz)) {
          return { found: false, reason: 'NOT_FOUND' };
        }
        return { found: true, businessId: u.biz, role: u.role, isActive: true };
      };
      const syncStore = new TestMobileStore();
      await syncStore.saveBusinessProfile('biz_a', 'u_own_a', {
        name: 'Biz A',
        gstin: '',
        state: 'Maharashtra',
        address: 'Mumbai',
        phone: '9999999999',
        email: 'a@test.com',
        bankName: '',
        bankAccount: '',
        bankIFSC: '',
        bankBranch: '',
      });
      const hsnRepo = new HsnRepository();
      const gstService = new GstComplianceService(gstStore, syncStore, hsnRepo);
      const app = createApp({ tokenVerifier, membershipResolver, gstStore, gstService, hsnRepo });
      await new Promise<void>((resolve) => {
        server = app.listen(0, () => {
          const addr = server.address() as any;
          baseUrl = `http://127.0.0.1:${addr.port}`;
          resolve();
        });
      });
    });

    after(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it('blocks unauthorized roles (viewer 403), isolates businesses, and recalculates tampered client totals server-side', async () => {
      // Viewer cannot mutate GST drafts or export returns
      const rForbidden = await fetch(`${baseUrl}/api/gst/returns/drafts`, {
        method: 'POST',
        headers: { Authorization: 'Bearer viewer_a', 'Content-Type': 'application/json' },
        body: JSON.stringify({ returnType: 'GSTR1', periodKey: '2026-12' }),
      });
      assert.strictEqual(rForbidden.status, 403);

      // Owner A creates LUT
      const rLut = await fetch(`${baseUrl}/api/gst/luts`, {
        method: 'POST',
        headers: { Authorization: 'Bearer owner_a', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lutNumber: 'AD270426000999X',
          financialYear: '2026-27',
          validFrom: '2026-04-01',
          validTo: '2027-03-31',
        }),
      });
      assert.strictEqual(rLut.status, 201);

      // Owner B cannot see Owner A's LUT (strict tenant isolation)
      const rLutB = await fetch(`${baseUrl}/api/gst/luts`, {
        headers: { Authorization: 'Bearer owner_b' },
      });
      const lutDataB = await rLutB.json();
      assert.strictEqual((lutDataB.luts || []).length, 0);

      // Server recalculates tampered invoice grandTotal / tax values on /api/invoices
      const rTamper = await fetch(`${baseUrl}/api/invoices`, {
        method: 'POST',
        headers: { Authorization: 'Bearer owner_a', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          partyId: 'p1',
          sellerState: 'Maharashtra',
          partyState: 'Maharashtra',
          subtotal: 999999,
          taxableAmount: 999999,
          grandTotal: 1, // Tampered client payload!
          items: [
            {
              id: 'i1',
              name: 'Moulded Seal',
              itemType: 'goods',
              hsnCode: '84807900',
              qty: 1,
              unit: 'PCS',
              unitPrice: 1000,
              discount: 0,
              discountType: 'percentage',
              gstRate: 18,
            },
          ],
        }),
      });
      assert.strictEqual(rTamper.status, 201);
      const tamperBody = await rTamper.json();
      assert.strictEqual(tamperBody.invoice.taxableAmount, 1000);
      assert.strictEqual(tamperBody.invoice.cgst, 90);
      assert.strictEqual(tamperBody.invoice.sgst, 90);
      assert.strictEqual(tamperBody.invoice.grandTotal, 1180);
    });

    it('contains zero misleading government portal API credentials or Sandbox Active badges in UI', () => {
      const settingsText = fs.readFileSync(
        path.join(process.cwd(), 'src/features/settings/SettingsView.tsx'),
        'utf8'
      );
      assert.strictEqual(settingsText.includes('irpApiKey'), false);
      assert.strictEqual(settingsText.includes('ewayBillUsername'), false);
      assert.strictEqual(settingsText.includes('Sandbox Active'), false);

      const migSql = fs.readFileSync(
        path.join(process.cwd(), 'supabase/migrations/2026121801_offline_gst_compliance_system.sql'),
        'utf8'
      );
      assert.ok(migSql.includes('ENABLE ROW LEVEL SECURITY'));
      assert.ok(migSql.includes('hsn_master'));
      assert.ok(migSql.includes('sac_master'));
    });
  });
});
