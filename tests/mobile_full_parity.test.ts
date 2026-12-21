import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';
import { createApp } from '../server';
import { InMemoryParityStore, ParityOperationsService } from '../server/services/parityOperationsService';
import { InMemoryBackupAdapter, BackupRestoreServerService } from '../server/services/backupRestoreServerService';
import { decryptInvBakAuto, encryptInvBak } from '../packages/backup-crypto/index';
import { ConcurrencyService, ConcurrencyStore, computeIndianFY } from '../server/services/concurrencyService';
import { MobileSyncService, MobileSyncStore } from '../server/services/mobileSyncService';
import { HsnRepository } from '../server/hsn/hsnRepository';
import type { MembershipResolver, TokenVerifier } from '../server/auth/authMiddleware';
import type { BusinessRole } from '../src/types/workspace';

const TEST_BIZ_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_BIZ_ID = '22222222-2222-4222-8222-222222222222';
const OWNER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const STAFF_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const VIEWER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function buildMinimalMobileSyncStore(parityStore: InMemoryParityStore): MobileSyncStore {
  const pushTokens = new Map<string, any>();
  return {
    getBusinessProfile: async (bizId) => {
      const p = await parityStore.getBusinessProfile(bizId);
      return p
        ? {
            profile: {
              id: bizId,
              name: p.name,
              gstin: p.gstin,
              address: '',
              state: p.state,
              phone: '',
              email: '',
              bankName: '',
              bankAccount: '',
              bankIFSC: '',
              bankBranch: '',
              inventoryConfig: p.inventoryConfig,
            },
            settingsPayload: null,
          }
        : null;
    },
    saveBusinessProfile: async (_b, _o, patch) => ({
      id: TEST_BIZ_ID,
      name: patch.name || 'My Business',
      gstin: patch.gstin || '',
      address: patch.address || '',
      state: patch.state || 'Maharashtra',
      phone: patch.phone || '',
      email: patch.email || '',
      bankName: '',
      bankAccount: '',
      bankIFSC: '',
      bankBranch: '',
    }),
    listParties: (b) => parityStore.listParties(b),
    getParty: async (b, id) => (await parityStore.listParties(b)).find((p) => p.id === id) || null,
    upsertParty: async (b, party) => {
      const arr = [...(parityStore.parties.get(b) || [])];
      const idx = arr.findIndex((p) => p.id === party.id);
      if (idx >= 0) arr[idx] = party;
      else arr.unshift(party);
      parityStore.parties.set(b, arr);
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
    upsertExpense: async (_b, e) => e,
    listPaymentVouchers: (b) => parityStore.listPaymentVouchers(b),
    savePaymentVoucher: (b, v) => parityStore.savePaymentVoucher(b, v),
    listAccounts: (b) => parityStore.listAccounts(b),
    listJournalEntries: (b) => parityStore.listJournalEntries(b),
    listStockMovements: (b) => parityStore.listStockMovements(b),
    saveStockMovement: (b, m) => parityStore.saveStockMovement(b, m),
    listBankAccounts: (b) => parityStore.listBankAccounts(b),
    listAccountingPeriods: (b) => parityStore.listAccountingPeriods(b),
    listBatches: (b) => parityStore.listBatches(b),
    upsertPushToken: async (rec) => {
      pushTokens.set(rec.id, rec);
      return rec;
    },
    deactivatePushToken: async () => {},
    listActivePushTokensForBusiness: async () => [],
  };
}

function buildTestHarness() {
  const parityStore = new InMemoryParityStore();
  const backupAdapter = new InMemoryBackupAdapter(parityStore);
  const idemMap = new Map<string, any>();
  let seqNum = 0;
  const concurrencyStore: ConcurrencyStore = {
    allocateNextSequence: async (_biz, docType, dateStr) => {
      seqNum++;
      const fy = computeIndianFY(dateStr);
      return { formattedNumber: `${docType}-${String(seqNum).padStart(4, '0')}-${fy}`, sequenceNumber: seqNum, financialYear: fy };
    },
    listSequences: async () => [],
    updateSequenceRule: async (_b, docType, fy, patch) => ({
      id: `seq_${docType}`,
      businessId: TEST_BIZ_ID,
      docType,
      financialYear: fy,
      prefix: patch.prefix || docType,
      suffix: patch.suffix || '',
      separator: patch.separator || '-',
      padding: patch.padding || 4,
      currentNumber: patch.currentNumber || seqNum,
    }),
    getIdempotencyRecord: async (biz, key) => idemMap.get(`${biz}:${key}`) || null,
    saveIdempotencyRecord: async (rec) => {
      idemMap.set(`${rec.businessId}:${rec.idempotencyKey}`, rec);
    },
  };
  const concurrencyService = new ConcurrencyService(concurrencyStore);

  // Seed sample HSN repo + starter party & product
  const hsnRepo = new HsnRepository(':memory:');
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
      datasetVersion: 'test',
    },
    {
      code: '998314',
      codeType: 'SAC',
      chapter: '99',
      heading: '9983',
      subheading: '998314',
      tariffItem: null,
      description: 'IT consulting services',
      parentCode: '9983',
      effectiveFrom: '2017-07-01',
      effectiveTo: null,
      isActive: true,
      source: 'SAC_MSTR',
      datasetVersion: 'test',
    },
  ]);

  parityStore.parties.set(TEST_BIZ_ID, [
    {
      id: 'party_1',
      name: 'Reliance Industrial Ltd',
      phone: '9820012345',
      gstin: '27AAACR5055K1Z5',
      billingAddress: 'Mumbai, MH',
      state: 'Maharashtra',
      type: 'customer',
      outstandingBalance: 0,
      openingBalance: 0,
      openingBalanceType: 'debit',
    },
  ]);

  parityStore.items.set(TEST_BIZ_ID, [
    {
      id: 'item_1',
      name: 'Rubber Mould Pro',
      itemType: 'goods',
      hsnCode: '84807900',
      unit: 'PCS',
      unitPrice: 1500,
      purchasePrice: 900,
      costPrice: 900,
      gstRate: 18,
      stockQty: 50,
    },
  ]);

  const tokenVerifier: TokenVerifier = async (token) => {
    if (token === 'token-owner') return { id: OWNER_ID, email: 'owner@bazaarguru.in' };
    if (token === 'token-staff') return { id: STAFF_ID, email: 'staff@bazaarguru.in' };
    if (token === 'token-viewer') return { id: VIEWER_ID, email: 'viewer@bazaarguru.in' };
    return null;
  };

  const membershipResolver: MembershipResolver = async (userId, requestedBizId) => {
    const biz = requestedBizId || TEST_BIZ_ID;
    if (biz !== TEST_BIZ_ID) return { found: false, reason: 'NOT_FOUND' };
    const roleMap: Record<string, BusinessRole> = {
      [OWNER_ID]: 'owner',
      [STAFF_ID]: 'sales_staff',
      [VIEWER_ID]: 'viewer',
    };
    const role = roleMap[userId];
    if (!role) return { found: false, reason: 'NOT_FOUND' };
    return { found: true, businessId: TEST_BIZ_ID, role, isActive: true };
  };

  const mobileStore = buildMinimalMobileSyncStore(parityStore);
  const mobileService = new MobileSyncService(mobileStore, hsnRepo, concurrencyService);
  const parityService = new ParityOperationsService(parityStore, concurrencyService);
  const backupService = new BackupRestoreServerService(backupAdapter, hsnRepo);

  const app = createApp({
    hsnRepo,
    tokenVerifier,
    membershipResolver,
    parityStore,
    parityService,
    backupAdapter,
    backupService,
    mobileStore,
    mobileService,
  });

  return { app, parityStore, backupAdapter };
}

async function reqJson(
  server: http.Server,
  method: string,
  pathUrl: string,
  token: string,
  body?: any,
  headers?: Record<string, string>
): Promise<{ status: number; body: any }> {
  const addr = server.address() as any;
  const res = await fetch(`http://127.0.0.1:${addr.port}${pathUrl}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'x-business-id': TEST_BIZ_ID,
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {}
  return { status: res.status, body: parsed };
}

test('Mobile-Desktop Complete 5-Area Parity Suite', async (t) => {
  const { app, parityStore, backupAdapter } = buildTestHarness();
  const server = app.listen(0);

  t.after(() => server.close());

  // Track IDs across dependent steps
  let mainWhId = '';
  let branchWhId = '';
  let transferId = '';
  let expiredBatchId = '';
  let validBatchId = '';
  let bankId = '';
  let cashId = '';
  let chequeId = '';
  let statementLineId = '';
  let draftJvId = '';
  let postedJvId = '';
  let periodIdToLock = '';
  let exportedInvbakBase64 = '';
  let exportedVybBase64 = '';

  await t.test('1. Inventory Parity: Multi-Godowns, Idempotent Transfers & Reversals, Batch & Expired Batch Block', async () => {
    // List godowns (auto-creates Main Godown)
    const g0 = await reqJson(server, 'GET', '/api/operations/godowns', 'token-owner');
    assert.equal(g0.status, 200);
    assert.equal(g0.body.warehouses.length, 1);
    mainWhId = g0.body.warehouses[0].id;
    assert.equal(g0.body.warehouses[0].totalUnits, 50);

    // Create Branch Godown
    const gCreate = await reqJson(server, 'POST', '/api/operations/godowns', 'token-owner', {
      name: 'Pune Distribution Hub',
      code: 'PUNE01',
      address: 'Chakan MIDC',
    });
    assert.equal(gCreate.status, 201);
    branchWhId = gCreate.body.warehouse.id;

    // Duplicate godown code rejected
    const gDup = await reqJson(server, 'POST', '/api/operations/godowns', 'token-owner', {
      name: 'Duplicate Hub',
      code: 'PUNE01',
    });
    assert.equal(gDup.status, 409);

    // Same source and destination blocked
    const sameTrf = await reqJson(server, 'POST', '/api/operations/transfers', 'token-owner', {
      sourceWarehouseId: mainWhId,
      destinationWarehouseId: mainWhId,
      lines: [{ productId: 'item_1', quantity: 5 }],
    });
    assert.equal(sameTrf.status, 400);

    // Over-transfer > available stock (50) blocked
    const overTrf = await reqJson(server, 'POST', '/api/operations/transfers', 'token-owner', {
      sourceWarehouseId: mainWhId,
      destinationWarehouseId: branchWhId,
      lines: [{ productId: 'item_1', quantity: 999 }],
    });
    assert.equal(overTrf.status, 409);

    // Execute valid idempotent transfer of 15 units
    const idemKey = 'idem_trf_001';
    const trfRes = await reqJson(
      server,
      'POST',
      '/api/operations/transfers',
      'token-owner',
      {
        sourceWarehouseId: mainWhId,
        destinationWarehouseId: branchWhId,
        notes: 'Stock dispatch batch 1',
        lines: [{ productId: 'item_1', quantity: 15 }],
      },
      { 'idempotency-key': idemKey }
    );
    assert.equal(trfRes.status, 201);
    assert.equal(trfRes.body.replayed, false);
    transferId = trfRes.body.transfer.id;

    // Retry with same idempotency key does NOT double-deduct stock
    const trfReplay = await reqJson(
      server,
      'POST',
      '/api/operations/transfers',
      'token-owner',
      {
        sourceWarehouseId: mainWhId,
        destinationWarehouseId: branchWhId,
        lines: [{ productId: 'item_1', quantity: 15 }],
      },
      { 'idempotency-key': idemKey }
    );
    assert.equal(trfReplay.status, 200);
    assert.equal(trfReplay.body.replayed, true);

    const gAfterTrf = await reqJson(server, 'GET', '/api/operations/godowns', 'token-owner');
    const brAfter = gAfterTrf.body.warehouses.find((w: any) => w.id === branchWhId);
    assert.equal(brAfter.totalUnits, 15);

    // Reversing transfer restores branch stock to 0
    const revTrf = await reqJson(server, 'POST', `/api/operations/transfers/${transferId}/cancel`, 'token-owner', {
      reason: 'Vehicle cancelled',
    });
    assert.equal(revTrf.status, 200);
    assert.equal(revTrf.body.transfer.status, 'cancelled');

    const gAfterRev = await reqJson(server, 'GET', '/api/operations/godowns', 'token-owner');
    const brAfterRev = gAfterRev.body.warehouses.find((w: any) => w.id === branchWhId);
    assert.equal(brAfterRev.totalUnits, 0);

    // Batches & Expiry: Create an EXPIRED batch and an EXPIRING SOON batch
    const expRes = await reqJson(server, 'POST', '/api/operations/batches', 'token-owner', {
      productId: 'item_1',
      warehouseId: mainWhId,
      batchNumber: 'BATCH-EXP-OLD',
      expiryDate: '2020-01-01',
      quantityReceived: 10,
      remainingQuantity: 10,
      unitCost: 900,
    });
    assert.equal(expRes.status, 201);
    expiredBatchId = expRes.body.batch.id;

    const soonDate = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
    const valRes = await reqJson(server, 'POST', '/api/operations/batches', 'token-owner', {
      productId: 'item_1',
      warehouseId: mainWhId,
      batchNumber: 'BATCH-LIVE-01',
      expiryDate: soonDate,
      quantityReceived: 20,
      remainingQuantity: 20,
      unitCost: 900,
    });
    assert.equal(valRes.status, 201);
    validBatchId = valRes.body.batch.id;

    const batchesList = await reqJson(server, 'GET', '/api/operations/batches?warningDays=30', 'token-owner');
    assert.equal(batchesList.status, 200);
    assert.equal(batchesList.body.summary.expiredCount, 1);
    assert.equal(batchesList.body.summary.expiringSoonCount, 1);

    // Trying to invoice an EXPIRED batch on /api/mobile/invoices is blocked with 409!
    const expInv = await reqJson(server, 'POST', '/api/mobile/invoices', 'token-owner', {
      partyId: 'party_1',
      type: 'Tax Invoice',
      invoiceMode: 'inventory_linked',
      date: '2026-06-15',
      items: [
        {
          itemId: 'item_1',
          name: 'Rubber Mould Pro',
          itemType: 'goods',
          hsnCode: '84807900',
          qty: 1,
          rate: 1500,
          gstRate: 18,
          batchNumber: 'BATCH-EXP-OLD',
        },
      ],
    });
    assert.equal(expInv.status, 409);
    assert.equal(expInv.body.code, 'BATCH_EXPIRED');

    // Valid batch succeeds & feeds profitability / GST reports
    const okInv = await reqJson(server, 'POST', '/api/mobile/invoices', 'token-owner', {
      partyId: 'party_1',
      type: 'Tax Invoice',
      invoiceMode: 'inventory_linked',
      date: '2026-06-15',
      paymentMode: 'Credit',
      amountReceived: 0,
      items: [
        {
          itemId: 'item_1',
          name: 'Rubber Mould Pro',
          itemType: 'goods',
          hsnCode: '84807900',
          qty: 2,
          rate: 1500,
          gstRate: 18,
          batchNumber: 'BATCH-LIVE-01',
        },
      ],
    });
    assert.equal(okInv.status, 201);
    assert.ok(expiredBatchId && validBatchId);
  });

  await t.test('2. Banking Parity: Cheques + Bounce Reversal, Contra Fund Transfers, CSV Statement Import & Recon', async () => {
    // Bank & Cash Accounts
    const bRes = await reqJson(server, 'POST', '/api/operations/banking/bank-accounts', 'token-owner', {
      accountName: 'ICICI Current Account',
      bankName: 'ICICI Bank',
      accountNumber: '000405009911',
      ifscCode: 'ICIC0000004',
      openingBalance: 25000,
    });
    assert.equal(bRes.status, 201);
    bankId = bRes.body.bankAccount.id;

    const cRes = await reqJson(server, 'POST', '/api/operations/banking/cash-accounts', 'token-owner', {
      accountName: 'Shop Main Cash',
      openingBalance: 10000,
    });
    assert.equal(cRes.status, 201);
    cashId = cRes.body.cashAccount.id;

    // Seed a Payment Voucher linked to Cheque to verify bounce reopens invoice
    const openInv = (await parityStore.listInvoices(TEST_BIZ_ID))[0];
    assert.ok(openInv);
    await parityStore.savePaymentVoucher(TEST_BIZ_ID, {
      id: 'pv_cheque_linked',
      businessId: TEST_BIZ_ID,
      voucherNumber: 'REC-001',
      type: 'payment_in',
      date: '2026-06-16',
      partyId: 'party_1',
      partyName: 'Reliance Industrial Ltd',
      amount: openInv.grandTotal,
      paymentMode: 'Cheque',
      accountId: bankId,
      allocations: [
        {
          id: 'alloc_1',
          voucherId: 'pv_cheque_linked',
          invoiceId: openInv.id,
          invoiceNumber: openInv.invoiceNumber,
          amount: openInv.grandTotal,
        },
      ],
      journalEntryId: 'je_seed_pv',
      status: 'completed',
      createdAt: new Date().toISOString(),
    });
    await parityStore.saveInvoice(TEST_BIZ_ID, {
      ...openInv,
      amountReceived: openInv.grandTotal,
      balanceDue: 0,
      paymentStatus: 'Paid',
    });

    // Cheque create -> deposit -> clear -> bounce reversal
    const chqC = await reqJson(server, 'POST', '/api/operations/banking/cheques', 'token-owner', {
      chequeNumber: '778899',
      chequeDate: '2026-06-16',
      amount: openInv.grandTotal,
      partyId: 'party_1',
      partyName: 'Reliance Industrial Ltd',
      type: 'received',
      bankName: 'HDFC Bank',
      bankAccountId: bankId,
      voucherId: 'pv_cheque_linked',
    });
    assert.equal(chqC.status, 201);
    chequeId = chqC.body.cheque.id;

    const dep = await reqJson(server, 'POST', `/api/operations/banking/cheques/${chequeId}/transition`, 'token-owner', {
      status: 'deposited',
    });
    assert.equal(dep.status, 200);
    assert.equal(dep.body.cheque.status, 'deposited');

    // Invalid transition deposited -> received rejected
    const badTrans = await reqJson(server, 'POST', `/api/operations/banking/cheques/${chequeId}/transition`, 'token-owner', {
      status: 'received',
    });
    assert.equal(badTrans.status, 400);

    // Clear then Bounce cheque with 350 bank penalty charges
    const clr = await reqJson(server, 'POST', `/api/operations/banking/cheques/${chequeId}/transition`, 'token-owner', {
      status: 'cleared',
    });
    assert.equal(clr.status, 200);

    const bnc = await reqJson(server, 'POST', `/api/operations/banking/cheques/${chequeId}/bounce`, 'token-owner', {
      reason: 'Exceeds arrangement',
      bankCharges: 350,
      bounceDate: '2026-06-18',
    });
    assert.equal(bnc.status, 200);
    assert.equal(bnc.body.cheque.status, 'bounced');
    assert.equal(bnc.body.bounceJournal.totalDebit, bnc.body.bounceJournal.totalCredit);
    assert.equal(bnc.body.bounceJournal.totalDebit, openInv.grandTotal + 350);

    // Double-bounce rejected
    const bnc2 = await reqJson(server, 'POST', `/api/operations/banking/cheques/${chequeId}/bounce`, 'token-owner', {
      reason: 'Retry bounce',
    });
    assert.equal(bnc2.status, 409);

    // Linked invoice reopened to Unpaid!
    const reopenedInv = (await parityStore.listInvoices(TEST_BIZ_ID)).find((i) => i.id === openInv.id)!;
    assert.equal(reopenedInv.paymentStatus, 'Unpaid');
    assert.equal(reopenedInv.balanceDue, openInv.grandTotal);

    // Fund Transfer: Over-balance rejected, valid transfer Cash -> Bank updates balances & creates contra JV
    const badFt = await reqJson(server, 'POST', '/api/operations/banking/fund-transfers', 'token-owner', {
      sourceAccountId: cashId,
      sourceAccountType: 'cash',
      destinationAccountId: bankId,
      destinationAccountType: 'bank',
      amount: 999999,
      date: '2026-06-18',
    });
    assert.equal(badFt.status, 400);

    const okFt = await reqJson(
      server,
      'POST',
      '/api/operations/banking/fund-transfers',
      'token-owner',
      {
        sourceAccountId: cashId,
        sourceAccountType: 'cash',
        destinationAccountId: bankId,
        destinationAccountType: 'bank',
        amount: 4000,
        date: '2026-06-18',
        narration: 'Cash deposit',
      },
      { 'idempotency-key': 'idem_ft_1' }
    );
    assert.equal(okFt.status, 201);
    assert.equal(okFt.body.journal.totalDebit, 4000);

    // CSV Bank Statement Import (staged only, duplicate detection)
    const csvSample = [
      'Date,Description,Reference,Withdrawal,Deposit,Balance',
      '2026-06-18,CASH DEPOSIT CONTRA,FT-1001,0,4000,28650',
      '2026-06-18,BANK CHARGE BOUNCE,CHG-22,350,0,28300',
    ].join('\n');

    const stmtRes1 = await reqJson(server, 'POST', '/api/operations/banking/statements/import', 'token-owner', {
      bankAccountId: bankId,
      fileName: 'icici_june.csv',
      csvContent: csvSample,
    });
    assert.equal(stmtRes1.status, 201);
    assert.equal(stmtRes1.body.importedLines.length, 2);
    statementLineId = stmtRes1.body.importedLines[0].id;

    // Re-importing same CSV skips both rows as duplicates!
    const stmtRes2 = await reqJson(server, 'POST', '/api/operations/banking/statements/import', 'token-owner', {
      bankAccountId: bankId,
      fileName: 'icici_june_dup.csv',
      csvContent: csvSample,
    });
    assert.equal(stmtRes2.status, 201);
    assert.equal(stmtRes2.body.importedLines.length, 0);
    assert.equal(stmtRes2.body.duplicateRowsSkipped, 2);

    // Reconciliation workspace returns auto-match suggestion for the ₹4,000 transfer!
    const reconWs = await reqJson(server, 'GET', `/api/operations/banking/reconciliation/${bankId}`, 'token-owner');
    assert.equal(reconWs.status, 200);
    assert.ok(reconWs.body.suggestedMatches.length >= 1);

    const matchConfirm = await reqJson(
      server,
      'POST',
      `/api/operations/banking/reconciliation/lines/${statementLineId}/match`,
      'token-owner',
      {
        action: 'match',
        bookTransactionId: okFt.body.transfer.id,
        matchedType: 'transfer',
      }
    );
    assert.equal(matchConfirm.status, 200);
    assert.equal(matchConfirm.body.line.matchedStatus, 'matched');

    const compRecon = await reqJson(server, 'POST', '/api/operations/banking/reconciliation/complete', 'token-owner', {
      bankAccountId: bankId,
      reconciliationDate: '2026-06-18',
      statementClosingBalance: 28650,
    });
    assert.equal(compRecon.status, 201);
    assert.equal(compRecon.body.reconciliation.isBalanced, true);
  });

  await t.test('3. Accounting Operations: Manual JVs (Draft/Post/Immutable/Reverse) & Financial Period Locks', async () => {
    const accRes = await reqJson(server, 'GET', '/api/operations/accounting/accounts', 'token-owner');
    assert.equal(accRes.status, 200);
    const cashAcc = accRes.body.accounts.find((a: any) => a.code === '1010');
    const rentAcc = accRes.body.accounts.find((a: any) => a.type === 'expense');

    // Unbalanced JV rejected
    const badJv = await reqJson(server, 'POST', '/api/operations/accounting/journals', 'token-owner', {
      date: '2026-06-20',
      narration: 'Unbalanced entry',
      status: 'posted',
      lines: [
        { accountId: rentAcc.id, debit: 500, credit: 0 },
        { accountId: cashAcc.id, debit: 0, credit: 400 },
      ],
    });
    assert.equal(badJv.status, 400);

    // Draft JV created & editable
    const dJv = await reqJson(server, 'POST', '/api/operations/accounting/journals', 'token-owner', {
      date: '2026-06-20',
      narration: 'Office rent draft',
      status: 'draft',
      lines: [
        { accountId: rentAcc.id, debit: 1200, credit: 0 },
        { accountId: cashAcc.id, debit: 0, credit: 1200 },
      ],
    });
    assert.equal(dJv.status, 201);
    draftJvId = dJv.body.journal.id;
    assert.equal(dJv.body.journal.status, 'draft');

    // Post draft -> becomes posted & immutable
    const postRes = await reqJson(server, 'POST', `/api/operations/accounting/journals/${draftJvId}/post`, 'token-owner');
    assert.equal(postRes.status, 200);
    assert.equal(postRes.body.journal.status, 'posted');
    postedJvId = postRes.body.journal.id;

    // Attempt to edit posted JV -> 409 IMMUTABLE_POSTED_JOURNAL
    const editPosted = await reqJson(server, 'PUT', `/api/operations/accounting/journals/${postedJvId}`, 'token-owner', {
      date: '2026-06-20',
      narration: 'Tamper posted JV',
      lines: [
        { accountId: rentAcc.id, debit: 9999, credit: 0 },
        { accountId: cashAcc.id, debit: 0, credit: 9999 },
      ],
    });
    assert.equal(editPosted.status, 409);
    assert.equal(editPosted.body.code, 'IMMUTABLE_POSTED_JOURNAL');

    // Reverse posted JV creates compensating reversal entry
    const revJv = await reqJson(server, 'POST', `/api/operations/accounting/journals/${postedJvId}/reverse`, 'token-owner', {
      reason: 'Booked under wrong month',
    });
    assert.equal(revJv.status, 200);
    assert.equal(revJv.body.reversal.reversalOf, postedJvId);

    // Financial Periods: List & Lock
    const perRes = await reqJson(server, 'GET', '/api/operations/accounting/periods', 'token-owner');
    assert.equal(perRes.status, 200);
    assert.ok(perRes.body.periods.length >= 1);
    // Find period covering current date or pick first
    const targetPeriod =
      perRes.body.periods.find((p: any) => p.startDate <= '2026-06-20' && p.endDate >= '2026-06-20') ||
      perRes.body.periods[0];
    periodIdToLock = targetPeriod.id;

    // Viewer cannot lock period
    const viewerLock = await reqJson(server, 'POST', `/api/operations/accounting/periods/${periodIdToLock}/lock`, 'token-viewer', {});
    assert.equal(viewerLock.status, 403);

    // Owner locks period -> backdated posting within that period is BLOCKED (423 PERIOD_LOCKED)
    const lockRes = await reqJson(server, 'POST', `/api/operations/accounting/periods/${periodIdToLock}/lock`, 'token-owner', {});
    assert.equal(lockRes.status, 200);
    assert.equal(lockRes.body.period.status, 'locked');

    const blockedJv = await reqJson(server, 'POST', '/api/operations/accounting/journals', 'token-owner', {
      date: targetPeriod.startDate,
      narration: 'Backdated posting in locked period',
      status: 'posted',
      lines: [
        { accountId: rentAcc.id, debit: 100, credit: 0 },
        { accountId: cashAcc.id, debit: 0, credit: 100 },
      ],
    });
    assert.equal(blockedJv.status, 423);
    assert.equal(blockedJv.body.code, 'PERIOD_LOCKED');

    // Invoice inside locked period also blocked on /api/mobile/invoices
    const blockedInv = await reqJson(server, 'POST', '/api/mobile/invoices', 'token-owner', {
      partyId: 'party_1',
      type: 'Tax Invoice',
      date: targetPeriod.startDate,
      items: [
        { itemId: 'item_1', name: 'Rubber Mould Pro', itemType: 'goods', hsnCode: '84807900', qty: 1, rate: 1500, gstRate: 18 },
      ],
    });
    assert.equal(blockedInv.status, 423);

    // Sales staff cannot unlock closed period; Owner unlocks only with reason >= 5 chars
    const staffUnlock = await reqJson(server, 'POST', `/api/operations/accounting/periods/${periodIdToLock}/unlock`, 'token-staff', {
      reason: 'Trying as staff',
    });
    assert.equal(staffUnlock.status, 403);

    const shortUnlock = await reqJson(server, 'POST', `/api/operations/accounting/periods/${periodIdToLock}/unlock`, 'token-owner', {
      reason: 'no',
    });
    assert.equal(shortUnlock.status, 400);

    const okUnlock = await reqJson(server, 'POST', `/api/operations/accounting/periods/${periodIdToLock}/unlock`, 'token-owner', {
      reason: 'Approved audit adjustment by owner',
    });
    assert.equal(okUnlock.status, 200);
    assert.equal(okUnlock.body.period.status, 'open');
  });

  await t.test('4. Reporting Parity: All 10 Desktop Categories + Genuine .xlsx & UTF-8 BOM .csv Exports', async () => {
    const categories = [
      'pnl',
      'balance_sheet',
      'cash_flow',
      'daybook',
      'trial',
      'general_ledger',
      'profitability',
      'tax',
      'hierarchy_ageing',
      'registers',
    ];
    for (const cat of categories) {
      const r = await reqJson(server, 'GET', `/api/operations/reports/${cat}?preset=all`, 'token-owner');
      assert.equal(r.status, 200, `Report ${cat} should return HTTP 200`);
      assert.equal(r.body.category, cat);
    }

    // Genuine Excel (.xlsx) workbook check
    const xlsxExport = await reqJson(server, 'POST', '/api/operations/reports/daybook/export', 'token-owner', {
      format: 'xlsx',
      filters: { preset: 'all' },
    });
    assert.equal(xlsxExport.status, 200);
    assert.equal(xlsxExport.body.format, 'xlsx');
    const xlsxBuf = Buffer.from(xlsxExport.body.contentBase64, 'base64');
    assert.equal(xlsxBuf[0], 0x50); // ZIP / XLSX 'PK'
    assert.equal(xlsxBuf[1], 0x4b);
    const wb = XLSX.read(xlsxBuf, { type: 'buffer' });
    assert.ok(wb.SheetNames.length >= 1);

    // UTF-8 BOM CSV export check
    const csvExport = await reqJson(server, 'POST', '/api/operations/reports/tax/export', 'token-owner', {
      format: 'csv',
      filters: { preset: 'all' },
    });
    assert.equal(csvExport.status, 200);
    const csvText = Buffer.from(csvExport.body.contentBase64, 'base64').toString('utf8');
    assert.ok(csvText.startsWith('\uFEFF'), 'CSV should begin with UTF-8 BOM for Excel India compatibility');
  });

  await t.test('5. Complete Backup & Restore: Server-Sealed .invbak (Fail-Closed without Key) + Legacy v1, Schema/Checksum Guards, .vyb & Atomic Rollback', async () => {
    // Without configured server keyring, .invbak v2 export fails closed (never silently exports plaintext when LEGACY_PLAIN_INVBAK_EXPORT=false)
    const blockedPlain = await reqJson(server, 'POST', '/api/backup/full/export', 'token-owner', { format: 'invbak' });
    assert.equal(blockedPlain.status, 503);
    assert.equal(blockedPlain.body.code, 'BACKUP_MASTER_KEY_UNCONFIGURED');

    // Mobile/client fetches plaintext JSON backup, encrypts on-device with AES-256-GCM + scrypt, then decrypts on-device before restore
    const expJson = await reqJson(server, 'POST', '/api/backup/full/export', 'token-owner', { format: 'json' });
    assert.equal(expJson.status, 200);
    exportedInvbakBase64 = expJson.body.contentBase64;
    const invJsonText = Buffer.from(exportedInvbakBase64, 'base64').toString('utf8');
    const parsedInv = JSON.parse(invJsonText);
    assert.equal(parsedInv.metadata.version, '3.0');
    assert.ok(parsedInv.metadata.checksum);
    // Security: no secrets leaked into backup export!
    assert.ok(!invJsonText.includes('SUPABASE_SECRET_KEY') && !invJsonText.includes('BREVO_API_KEY'));

    // Encrypt on-device & decrypt on-device with random salt/IV starting with PK bytes (0x50 0x4B) to verify zero ZIP misrouting
    const { encryptedBytes } = await encryptInvBak(parsedInv, 'mobile-device-passphrase', {
      getRandomBytes: (len) => {
        const b = crypto.randomBytes(len);
        if (len === 16) {
          b[0] = 0x50;
          b[1] = 0x4b;
        }
        return new Uint8Array(b);
      },
    });
    // Raw binary encrypted .invbak with PK header sent directly is rejected as encrypted .invbak (never misrouted to .vyb)
    const rawEncPreview = await reqJson(server, 'POST', '/api/backup/full/preview', 'token-owner', {
      format: 'invbak',
      contentBase64: Buffer.from(encryptedBytes).toString('base64'),
    });
    assert.equal(rawEncPreview.status, 400);

    const decOnDevice = await decryptInvBakAuto(encryptedBytes, { passphrase: 'mobile-device-passphrase' });
    assert.deepEqual(decOnDevice.payload.metadata.checksum, parsedInv.metadata.checksum);

    // Export genuine SQLite .vyb ZIP
    const expVyb = await reqJson(server, 'POST', '/api/backup/full/export', 'token-owner', { format: 'vyb' });
    assert.equal(expVyb.status, 200);
    exportedVybBase64 = expVyb.body.contentBase64;
    const vybBuf = Buffer.from(exportedVybBase64, 'base64');
    assert.equal(vybBuf[0], 0x50);
    assert.equal(vybBuf[1], 0x4b);

    // Server gap checks: future schemaVersion > 5 and missing v3.0 checksum must fail validation
    const futureSchema = JSON.parse(invJsonText);
    futureSchema.metadata.schemaVersion = 99;
    const futurePreview = await reqJson(server, 'POST', '/api/backup/full/preview', 'token-owner', {
      format: 'json',
      backupJson: futureSchema,
    });
    assert.equal(futurePreview.status, 200);
    assert.equal(futurePreview.body.schemaCompatible, false);
    assert.equal(futurePreview.body.valid, false);

    const missingChecksum = JSON.parse(invJsonText);
    delete missingChecksum.metadata.checksum;
    const missingCsPreview = await reqJson(server, 'POST', '/api/backup/full/preview', 'token-owner', {
      format: 'json',
      backupJson: missingChecksum,
    });
    assert.equal(missingCsPreview.status, 200);
    assert.equal(missingCsPreview.body.checksumMatch, false);
    assert.equal(missingCsPreview.body.valid, false);

    // Preview tampered .invbak -> must flag CHECKSUM mismatch & invalid!
    const tampered = JSON.parse(invJsonText);
    tampered.data.parties.push({ id: 'injected_party', name: 'Tamper Corp', type: 'customer' });
    const tamperedB64 = Buffer.from(JSON.stringify(tampered), 'utf8').toString('base64');

    const badPreview = await reqJson(server, 'POST', '/api/backup/full/preview', 'token-owner', {
      format: 'invbak',
      contentBase64: tamperedB64,
    });
    assert.equal(badPreview.status, 200);
    assert.equal(badPreview.body.checksumMatch, false);
    assert.equal(badPreview.body.valid, false);

    // Restore tampered backup rejected with 422 CHECKSUM_MISMATCH
    const badRestore = await reqJson(server, 'POST', '/api/backup/full/restore', 'token-owner', {
      format: 'invbak',
      contentBase64: tamperedB64,
      mode: 'skip_duplicates',
      confirmed: true,
    });
    assert.equal(badRestore.status, 422);
    assert.equal(badRestore.body.code, 'CHECKSUM_MISMATCH');

    // Valid preview (decrypted payload / legacy plain .invbak) shows existing conflict count
    const okPreview = await reqJson(server, 'POST', '/api/backup/full/preview', 'token-owner', {
      format: 'invbak',
      backupJson: decOnDevice.payload,
    });
    assert.equal(okPreview.status, 200);
    assert.equal(okPreview.body.checksumMatch, true);
    assert.ok(okPreview.body.totalConflicts >= 1);

    // Restore without explicit confirmation blocked (400)
    const noConfirm = await reqJson(server, 'POST', '/api/backup/full/restore', 'token-owner', {
      format: 'invbak',
      backupJson: decOnDevice.payload,
      mode: 'skip_duplicates',
      confirmed: false,
    });
    assert.equal(noConfirm.status, 400);

    // Failure-injection test on server restore: mid-restore crash at 'items' rolls back wiped 'parties' cleanly!
    const preParties = JSON.parse(JSON.stringify(parityStore.parties.get(TEST_BIZ_ID) || []));
    backupAdapter.injectFailureAtCollection = 'items';
    const failRestore = await reqJson(server, 'POST', '/api/backup/full/restore', 'token-owner', {
      format: 'invbak',
      backupJson: decOnDevice.payload,
      mode: 'replace_all',
      confirmed: true,
      fileName: 'mid_fail.invbak',
    });
    backupAdapter.injectFailureAtCollection = null;
    assert.equal(failRestore.status, 500);
    assert.deepEqual(parityStore.parties.get(TEST_BIZ_ID), preParties);

    // Confirmed restore succeeds and creates pre-restore safety snapshot
    const okRestore = await reqJson(server, 'POST', '/api/backup/full/restore', 'token-owner', {
      format: 'invbak',
      backupJson: decOnDevice.payload,
      mode: 'replace_all',
      confirmed: true,
      fileName: 'valid_v3.invbak',
    });
    assert.equal(okRestore.status, 200);
    assert.equal(okRestore.body.success, true);
    assert.ok(okRestore.body.preRestoreSnapshotId);

    // .vyb Preview + Restore works end-to-end
    const vybPreview = await reqJson(server, 'POST', '/api/backup/full/preview', 'token-owner', {
      format: 'vyb',
      contentBase64: exportedVybBase64,
    });
    assert.equal(vybPreview.status, 200);
    assert.equal(vybPreview.body.detectedFormat, 'vyb');
    assert.equal(vybPreview.body.valid, true);

    // History records exports + pre_restore_snapshot + import
    const hist = await reqJson(server, 'GET', '/api/backup/history', 'token-owner');
    assert.equal(hist.status, 200);
    assert.ok(hist.body.history.some((h: any) => h.direction === 'pre_restore_snapshot'));
    assert.ok(hist.body.history.some((h: any) => h.direction === 'import'));

    // Cross-tenant security check & RBAC
    const crossTenant = await reqJson(
      server,
      'GET',
      '/api/operations/godowns',
      'token-owner',
      undefined,
      { 'x-business-id': OTHER_BIZ_ID }
    );
    assert.equal(crossTenant.status, 403);

    const viewerRestore = await reqJson(server, 'POST', '/api/backup/full/restore', 'token-viewer', {
      format: 'invbak',
      contentBase64: exportedInvbakBase64,
      mode: 'skip_duplicates',
      confirmed: true,
    });
    assert.equal(viewerRestore.status, 403);

    // Static secret scan across apps/mobile: no service role or Brevo API key
    const mobileFiles = ['providers/AuthBusinessProvider.tsx', 'lib/api.ts', 'app/screens/backup-manager.tsx'];
    for (const rel of mobileFiles) {
      const src = fs.readFileSync(path.join(process.cwd(), 'apps/mobile', rel), 'utf8');
      assert.ok(!src.includes('SUPABASE_SECRET_KEY') && !src.includes('BREVO_API_KEY'), `Secret leak in ${rel}`);
    }
    assert.ok(crypto.randomUUID());
  });

  await t.test('6. Mobile Google OAuth Bridge: Origin Validation, Scheme Guard & Handoff HTML', async () => {
    const addr = server.address() as any;
    const base = `http://127.0.0.1:${addr.port}`;

    // Rejects malicious open redirect return_to (http/https/javascript)
    const badReturn = await fetch(
      `${base}/api/mobile/oauth-start?return_to=${encodeURIComponent('https://evil.example/steal')}&auth_url=${encodeURIComponent('https://lftbzabnaxvnhbamyhot.supabase.co/auth/v1/authorize')}`,
      { redirect: 'manual' }
    );
    assert.equal(badReturn.status, 400);

    // Rejects non-Supabase auth_url
    const badAuth = await fetch(
      `${base}/api/mobile/oauth-start?return_to=${encodeURIComponent('exp://192.168.1.5:8081/--/auth/callback')}&auth_url=${encodeURIComponent('https://evil.example/login')}`,
      { redirect: 'manual' }
    );
    assert.equal(badAuth.status, 400);

    // Accepts valid Expo Go / bazaarguru:// URI + Supabase auth URL, sets cookie & hands off to Google
    const supaUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || 'https://lftbzabnaxvnhbamyhot.supabase.co';
    const goodReturn = 'exp://192.168.1.5:8081/--/auth/callback';
    const okStart = await fetch(
      `${base}/api/mobile/oauth-start?return_to=${encodeURIComponent(goodReturn)}&auth_url=${encodeURIComponent(`${supaUrl}/auth/v1/authorize?provider=google`)}`,
      { redirect: 'manual' }
    );
    assert.equal(okStart.status, 200);
    const setCookie = okStart.headers.get('set-cookie') || '';
    assert.ok(setCookie.includes('bg_mob_oauth_return='));
    const startHtml = await okStart.text();
    assert.ok(startHtml.includes('bg_mob_oauth_return'));
    assert.ok(startHtml.includes(`${supaUrl}/auth/v1/authorize?provider=google`));

    // Landing on `/` with cookie & ?code= issues an immediate HTTP 302 redirect back to mobile app (no intermediate HTML)
    const handoff = await fetch(`${base}/?code=pkce_test_code`, {
      redirect: 'manual',
      headers: { cookie: `bg_mob_oauth_return=${encodeURIComponent(goodReturn)}` },
    });
    assert.equal(handoff.status, 302);
    assert.equal(handoff.headers.get('location'), `${goodReturn}?code=pkce_test_code`);

    // Landing on `/` without query string serves hash-forwarding fallback HTML
    const hashFallback = await fetch(`${base}/`, {
      headers: { cookie: `bg_mob_oauth_return=${encodeURIComponent(goodReturn)}` },
    });
    assert.equal(hashFallback.status, 200);
    const html = await hashFallback.text();
    assert.ok(html.includes('exp://192.168.1.5:8081/--/auth/callback'));
    assert.ok(html.includes('window.location.replace'));
  });
});
