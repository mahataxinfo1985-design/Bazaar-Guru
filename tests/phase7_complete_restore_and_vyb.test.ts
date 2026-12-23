import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { zipSync } from 'fflate';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server';
import { MembershipResolver, TokenVerifier } from '../server/auth/authMiddleware';
import {
  InMemoryParityStore,
  ParityOperationsService,
} from '../server/services/parityOperationsService';
import {
  BackupRestoreServerService,
  InMemoryBackupAdapter,
} from '../server/services/backupRestoreServerService';
import { InMemoryBackupKeyProvider } from '../server/services/backupKeyProvider';
import { HsnRepository } from '../server/hsn/hsnRepository';
import { BackupManager } from '../src/services/backup/BackupManager';
import { clearMemoryStores, idbGetAll } from '../src/services/storage/idb';
import { prepareBackupForRestore } from '../src/services/backup/backupRestoreIdMapper';

async function apiCall(
  server: http.Server,
  method: string,
  urlPath: string,
  body?: any,
  headers: Record<string, string> = {}
): Promise<{ status: number; json: any }> {
  const addr = server.address() as any;
  const res = await fetch(`http://127.0.0.1:${addr.port}${urlPath}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

function buildRealisticVyaparV111Zip(tmpDir: string): Buffer {
  const dbPath = path.join(tmpDir, 'synthetic_vyapar_111.db');
  if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA user_version = 111;
    CREATE TABLE kb_settings (setting_key TEXT, setting_value TEXT);
    CREATE TABLE kb_firms (
      firm_id INTEGER PRIMARY KEY,
      firm_name TEXT,
      firm_gstin_number TEXT,
      firm_address TEXT,
      firm_state TEXT,
      firm_phone TEXT,
      firm_email TEXT,
      firm_bank_name TEXT,
      firm_bank_account_number TEXT,
      firm_bank_ifsc_code TEXT
    );
    CREATE TABLE kb_paymentTypes (
      paymentType_id INTEGER PRIMARY KEY,
      paymentType_name TEXT,
      paymentType_type TEXT,
      paymentType_bankName TEXT,
      paymentType_accountNumber TEXT,
      pt_bank_ifsc_code TEXT,
      paymentType_opening_balance REAL,
      paymentType_opening_date TEXT
    );
    CREATE TABLE kb_bank_accounts (
      paymentType_id INTEGER,
      bank_account_number TEXT
    );
    CREATE TABLE kb_party_groups (
      party_group_id INTEGER PRIMARY KEY,
      party_group_name TEXT
    );
    CREATE TABLE kb_names (
      name_id INTEGER PRIMARY KEY,
      full_name TEXT,
      phone_number TEXT,
      email TEXT,
      address TEXT,
      gst_in TEXT,
      state TEXT,
      opening_balance REAL,
      opening_date TEXT,
      closing_balance REAL,
      name_group_id INTEGER,
      name_type INTEGER
    );
    CREATE TABLE kb_item_units (
      unit_id INTEGER PRIMARY KEY,
      unit_name TEXT,
      unit_short_name TEXT
    );
    CREATE TABLE kb_item_categories (
      item_category_id INTEGER PRIMARY KEY,
      item_category_name TEXT
    );
    CREATE TABLE kb_tax_code (
      tax_code_id INTEGER PRIMARY KEY,
      tax_code_name TEXT,
      tax_rate REAL
    );
    CREATE TABLE kb_items (
      item_id INTEGER PRIMARY KEY,
      item_name TEXT,
      item_hsn_sac_code TEXT,
      item_type INTEGER,
      item_sale_unit_price REAL,
      item_purchase_unit_price REAL,
      item_mrp REAL,
      item_stock_quantity REAL,
      item_min_stock_quantity REAL,
      base_unit_id INTEGER,
      category_id INTEGER,
      item_tax_id INTEGER
    );
    CREATE TABLE kb_item_stock_tracking (
      ist_id INTEGER PRIMARY KEY,
      ist_item_id INTEGER,
      ist_batch_number TEXT,
      ist_mfg_date TEXT,
      ist_exp_date TEXT,
      ist_opening_quantity REAL,
      ist_current_quantity REAL,
      ist_mrp REAL
    );
    CREATE TABLE kb_transactions (
      txn_id INTEGER PRIMARY KEY,
      txn_type INTEGER,
      txn_name_id INTEGER,
      txn_date TEXT,
      txn_due_date TEXT,
      txn_ref_number_char TEXT,
      txn_po_ref_number TEXT,
      txn_cash_amount REAL,
      txn_balance_amount REAL,
      txn_round_off_amount REAL,
      txn_discount_amount REAL,
      txn_payment_type_id INTEGER,
      txn_payment_status INTEGER,
      txn_status INTEGER,
      txn_description TEXT,
      txn_reverse_charge INTEGER,
      txn_date_created TEXT,
      txn_date_modified TEXT
    );
    CREATE TABLE kb_lineitems (
      lineitem_id INTEGER PRIMARY KEY,
      lineitem_txn_id INTEGER,
      item_id INTEGER,
      lineitem_unit_id INTEGER,
      quantity REAL,
      priceperunit REAL,
      lineitem_mrp REAL,
      lineitem_discount_amount REAL,
      lineitem_discount_percent REAL,
      lineitem_tax_amount REAL,
      total_amount REAL,
      lineitem_tax_id INTEGER,
      lineitem_igst_amount REAL,
      lineitem_cgst_amount REAL,
      lineitem_sgst_amount REAL,
      lineitem_additional_cess REAL,
      lineitem_batch_number TEXT
    );
    CREATE TABLE kb_txn_links (
      txn_links_id INTEGER PRIMARY KEY,
      txn_links_txn_1_id INTEGER,
      txn_links_txn_2_id INTEGER,
      txn_links_amount REAL
    );
    CREATE TABLE kb_cheque_status (
      cheque_id INTEGER PRIMARY KEY,
      cheque_txn_id INTEGER,
      cheque_current_status INTEGER,
      cheque_issued_date TEXT,
      cheque_reference_number TEXT
    );
    CREATE TABLE other_accounts (
      id INTEGER PRIMARY KEY,
      name TEXT,
      account_type TEXT,
      opening_balance REAL,
      current_balance REAL
    );
    CREATE TABLE journal_entry (
      id INTEGER PRIMARY KEY,
      date TEXT,
      narration TEXT,
      reference_number TEXT
    );
    CREATE TABLE journal_entry_line_items (
      id INTEGER PRIMARY KEY,
      journal_entry_id INTEGER,
      account_id INTEGER,
      other_account_id INTEGER,
      debit REAL,
      credit REAL
    );
    CREATE TABLE urp_custom_audit (
      id INTEGER PRIMARY KEY,
      note TEXT
    );
  `);

  db.exec(`
    INSERT INTO kb_settings VALUES ('VYAPAR.USERADDRESS', 'Plot 9, MIDC Thane');
    INSERT INTO kb_firms VALUES (1, 'Apex Traders Vyapar', '27AABCA8888E1Z2', 'MIDC Thane', 'Maharashtra', '9820012345', 'apex@vyb.in', 'HDFC Bank', '50100999888', 'HDFC0001234');
    INSERT INTO kb_paymentTypes VALUES
      (1, 'Cash', 'CASH', NULL, NULL, NULL, 15000, '2026-04-01'),
      (2, 'HDFC Current', 'BANK', 'HDFC Bank', '50100999888', 'HDFC0001234', 120000, '2026-04-01');
    INSERT INTO kb_bank_accounts VALUES (2, '50100999888');
    INSERT INTO kb_party_groups VALUES (10, 'Wholesale Distributors');
    -- Party 1: customer only; Party 2: supplier + customer (dual-role across txns)
    INSERT INTO kb_names VALUES
      (1, 'Bright Retail Mart', '9811112222', 'bright@mart.in', 'Pune', '27AAACB1111K1Z8', 'Maharashtra', 0, '2026-04-01', 11800, 10, 1),
      (2, 'Dual Role Polymer Co', '9822223333', 'dual@poly.in', 'Mumbai', '27AAACD2222M1Z3', 'Maharashtra', 5000, '2026-04-01', 5900, 10, 1);
    INSERT INTO kb_item_units VALUES (1, 'Pieces', 'PCS');
    INSERT INTO kb_item_categories VALUES (1, 'Rubber Seals');
    INSERT INTO kb_tax_code VALUES (1, 'GST 18%', 18);
    INSERT INTO kb_items VALUES
      (101, 'Industrial Gasket', '40169320', 1, 500, 350, 600, 42, 5, 1, 1, 1);
    INSERT INTO kb_item_stock_tracking VALUES
      (1, 101, 'BATCH-VYB-01', '2026-01-10', '2028-01-10', 50, 42, 600);
    -- Txns: 1=Sale (credit party 1), 2=Cash Walk-In Sale (name_id NULL!), 3=Purchase (party 2), 4=Sale to party 2 (triggers dualRole!), 5=Payment-In cheque (party 1), 999=Unsupported type
    INSERT INTO kb_transactions VALUES
      (201, 1, 1, '2026-04-10', '2026-04-25', 'INV-VYB-01', 'PO-9', 5000, 6800, 0, 0, 2, 1, 1, 'Credit sale', 0, '2026-04-10T10:00:00Z', '2026-04-10T10:00:00Z'),
      (202, 1, NULL, '2026-04-11', '2026-04-11', 'INV-WALKIN-02', NULL, 2360, 0, 0, 0, 1, 2, 1, 'Counter cash sale', 0, '2026-04-11T12:00:00Z', '2026-04-11T12:00:00Z'),
      (203, 2, 2, '2026-04-12', '2026-05-12', 'PUR-VYB-01', NULL, 0, 7080, 0, 0, 2, 0, 1, 'Raw purchase', 0, '2026-04-12T14:00:00Z', '2026-04-12T14:00:00Z'),
      (204, 1, 2, '2026-04-13', '2026-04-28', 'INV-DUAL-03', NULL, 1180, 0, 0, 0, 2, 2, 1, 'Sale to dual-role supplier', 0, '2026-04-13T15:00:00Z', '2026-04-13T15:00:00Z'),
      (205, 3, 1, '2026-04-15', '2026-04-15', 'RCPT-01', NULL, 5000, 0, 0, 0, 2, 2, 1, 'Cheque payment', 0, '2026-04-15T09:00:00Z', '2026-04-15T09:00:00Z'),
      (299, 999, 1, '2026-04-16', '2026-04-16', 'UNSUP-999', NULL, 100, 0, 0, 0, 1, 2, 1, 'Unsupported custom txn', 0, '2026-04-16T09:00:00Z', '2026-04-16T09:00:00Z');
    INSERT INTO kb_lineitems VALUES
      (301, 201, 101, 1, 20, 500, 600, 0, 0, 1800, 11800, 1, 0, 900, 900, 0, 'BATCH-VYB-01'),
      (302, 202, 101, 1, 4, 500, 600, 0, 0, 360, 2360, 1, 0, 180, 180, 0, 'BATCH-VYB-01'),
      (303, 203, 101, 1, 12, 500, 600, 0, 0, 1080, 7080, 1, 0, 540, 540, 0, 'BATCH-VYB-01'),
      (304, 204, 101, 1, 2, 500, 600, 0, 0, 180, 1180, 1, 0, 90, 90, 0, 'BATCH-VYB-01');
    INSERT INTO kb_txn_links VALUES (401, 205, 201, 5000);
    INSERT INTO kb_cheque_status VALUES (501, 205, 1, '2026-04-15', 'CHQ-778899');
    INSERT INTO other_accounts VALUES (71, 'Factory Rent Vyapar', 'expense', 0, 12000);
    INSERT INTO journal_entry VALUES (801, '2026-04-14', 'Monthly Factory Rent', 'JE-VYB-1');
    INSERT INTO journal_entry_line_items VALUES
      (8011, 801, NULL, 71, 12000, 0),
      (8012, 801, NULL, NULL, 0, 12000);
    INSERT INTO urp_custom_audit VALUES (1, 'Extra unsupported Vyapar plugin table row');
  `);
  db.close();

  const dbBytes = fs.readFileSync(dbPath);
  const zipped = zipSync({ 'vyapar_backup.vyp': new Uint8Array(dbBytes) });
  return Buffer.from(zipped);
}

describe('Phase 7 Gate: Complete Restore (Multi-Format 7G Round-Trip, .vyb Multi-Module, New Business & Rollback)', () => {
  const BIZ_SRC = 'biz_p7_src';
  const BIZ_DEST_A = 'biz_p7_dest_a';
  const BIZ_DEST_B = 'biz_p7_dest_b';
  const createdBusinesses = new Map<string, { businessId: string; name: string }>();

  let tmpDir: string;
  let server: http.Server;
  let parityStore: InMemoryParityStore;
  let backupAdapter: InMemoryBackupAdapter;
  let keyProvider: InMemoryBackupKeyProvider;
  let hsnRepo: HsnRepository;
  let newBizSeq = 0;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-p7-gate-'));
    parityStore = new InMemoryParityStore();
    backupAdapter = new InMemoryBackupAdapter(parityStore);
    keyProvider = new InMemoryBackupKeyProvider('kek_p7_v1', crypto.randomBytes(32));
    hsnRepo = new HsnRepository(path.join(tmpDir, 'hsn.db'));
    hsnRepo.upsertBatch([
      {
        code: '40169320',
        codeType: 'HSN',
        chapter: '40',
        heading: '4016',
        subheading: '401693',
        tariffItem: '40169320',
        description: 'Gaskets and seals of vulcanised rubber',
        parentCode: '401693',
        effectiveFrom: '2017-07-01',
        effectiveTo: null,
        isActive: true,
        source: 'HSN_MSTR',
        datasetVersion: 'test',
      },
    ]);

    // Seed rich source business across ALL modules for 7G round-trip tests
    parityStore.profiles.set(BIZ_SRC, {
      name: 'Phase 7 Complete Test Co',
      gstin: '27AABCP7777P1Z5',
      state: 'Maharashtra',
    });
    (parityStore as any).warehouses.set(BIZ_SRC, [
      {
        id: 'wh_src_main',
        businessId: BIZ_SRC,
        name: 'Bhiwandi Central Hub',
        code: 'WH-BWD',
        address: 'Bhiwandi, Thane',
        isDefault: true,
        isActive: true,
      },
    ]);
    (parityStore as any).periods.set(BIZ_SRC, [
      {
        id: 'per_fy2627',
        businessId: BIZ_SRC,
        name: 'FY 2026-27',
        startDate: '2026-04-01',
        endDate: '2027-03-31',
        isLocked: false,
        status: 'open',
      },
    ]);
    (parityStore as any).accounts.set(BIZ_SRC, [
      {
        id: 'acc_1010',
        businessId: BIZ_SRC,
        code: '1010',
        name: 'Cash in Hand',
        type: 'asset',
        subtype: 'cash',
        openingBalance: 10000,
        openingBalanceType: 'debit',
        currentBalance: 10000,
        isSystem: true,
        isActive: true,
      },
      {
        id: 'acc_1200',
        businessId: BIZ_SRC,
        code: '1200',
        name: 'Accounts Receivable',
        type: 'asset',
        subtype: 'receivable',
        openingBalance: 0,
        openingBalanceType: 'debit',
        currentBalance: 6800,
        isSystem: true,
        isActive: true,
      },
      {
        id: 'acc_4010',
        businessId: BIZ_SRC,
        code: '4010',
        name: 'Sales Revenue',
        type: 'income',
        subtype: 'sales',
        openingBalance: 0,
        openingBalanceType: 'credit',
        currentBalance: 10000,
        isSystem: true,
        isActive: true,
      },
    ]);
    parityStore.parties.set(BIZ_SRC, [
      {
        id: 'pty_parent_1',
        businessId: BIZ_SRC,
        name: 'Kiran Enterprise HQ',
        partyKind: 'parent_group',
        dualRole: false,
        phone: '9820011111',
        gstin: '27AAACK1111H1Z1',
        state: 'Maharashtra',
        billingAddress: 'Fort, Mumbai',
        openingBalance: 0,
        outstandingBalance: 6800,
        type: 'customer',
      } as any,
      {
        id: 'pty_child_1',
        businessId: BIZ_SRC,
        parentPartyId: 'pty_parent_1',
        partyKind: 'child_entity',
        dualRole: true,
        name: 'Kiran Enterprise Pune Depot',
        phone: '9820022222',
        gstin: '27AAACK1111H1Z1',
        state: 'Maharashtra',
        billingAddress: 'Pimpri, Pune',
        openingBalance: 2000,
        outstandingBalance: 2000,
        type: 'customer',
      } as any,
    ]);
    await parityStore.upsertItem(BIZ_SRC, {
      id: 'itm_seal_1',
      name: 'Viton O-Ring 20mm',
      type: 'goods',
      hsnCode: '40169320',
      unit: 'PCS',
      salePrice: 500,
      purchasePrice: 320,
      gstRate: 18,
      stock: 40,
      minStockAlert: 5,
    } as any);
    (parityStore as any).batches.set(BIZ_SRC, [
      {
        id: 'bat_src_1',
        businessId: BIZ_SRC,
        itemId: 'itm_seal_1',
        batchNumber: 'LOT-26-A',
        openingStock: 60,
        currentStock: 40,
        purchaseRate: 320,
        saleRate: 500,
        mrp: 600,
      },
    ]);
    (parityStore as any).bankAccounts.set(BIZ_SRC, [
      {
        id: 'bank_src_1',
        businessId: BIZ_SRC,
        accountName: 'ICICI Ops',
        bankName: 'ICICI Bank',
        accountNumber: '000999111222',
        ifscCode: 'ICIC0000123',
        accountType: 'current',
        openingBalance: 50000,
        openingBalanceDate: '2026-04-01',
        currentBalance: 55000,
        isDefault: true,
        isActive: true,
      },
    ]);
    (parityStore as any).cashAccounts.set(BIZ_SRC, [
      {
        id: 'cash_src_1',
        businessId: BIZ_SRC,
        name: 'Petty Cash Drawer',
        openingBalance: 10000,
        currentBalance: 10000,
        isDefault: true,
        isActive: true,
      },
    ]);
    (parityStore as any).invoices.set(BIZ_SRC, [
      {
        id: 'inv_src_1',
        businessId: BIZ_SRC,
        invoiceNumber: 'BG-26-0001',
        type: 'Tax Invoice',
        date: '2026-04-10',
        dueDate: '2026-04-25',
        partyId: 'pty_child_1',
        partyType: 'customer',
        branchId: 'br_src_1',
        warehouseId: 'wh_src_main',
        items: [
          {
            id: 'li_src_1',
            itemId: 'itm_seal_1',
            warehouseId: 'wh_src_main',
            name: 'Viton O-Ring 20mm',
            hsnCode: '40169320',
            qty: 20,
            unit: 'PCS',
            unitPrice: 500,
            discount: 0,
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
        amountInWords: 'Eleven Thousand Eight Hundred Only',
        paymentMode: 'Bank Transfer',
        amountReceived: 5000,
        balanceDue: 6800,
        paymentStatus: 'Partial',
        status: 'Active',
        createdAt: '2026-04-10T10:00:00Z',
        updatedAt: '2026-04-10T10:00:00Z',
      },
    ]);
    (parityStore as any).vouchers.set(BIZ_SRC, [
      {
        id: 'pv_src_1',
        businessId: BIZ_SRC,
        voucherNumber: 'RCPT-26-01',
        type: 'payment_in',
        partyId: 'pty_child_1',
        date: '2026-04-12',
        paymentMode: 'bank',
        accountId: 'acc_1010',
        amount: 5000,
        status: 'posted',
        allocations: [{ id: 'al_src_1', invoiceId: 'inv_src_1', allocatedAmount: 5000 }],
      },
    ]);
    (parityStore as any).journals.set(BIZ_SRC, [
      {
        id: 'je_src_1',
        businessId: BIZ_SRC,
        entryNumber: 'JE-26-0001',
        date: '2026-04-10',
        sourceType: 'invoice',
        sourceId: 'inv_src_1',
        partyId: 'pty_child_1',
        narration: 'Sales Invoice BG-26-0001',
        totalDebit: 11800,
        totalCredit: 11800,
        status: 'posted',
        lines: [
          { id: 'jl_src_1', accountId: 'acc_1200', debit: 11800, credit: 0 },
          { id: 'jl_src_2', accountId: 'acc_4010', debit: 0, credit: 11800 },
        ],
      },
    ]);
    (parityStore as any).statements.set(BIZ_SRC, [
      {
        id: 'stmt_src_1',
        businessId: BIZ_SRC,
        bankAccountId: 'bank_src_1',
        fileName: 'icici_apr26.csv',
        openingBalance: 50000,
        closingBalance: 55000,
        totalLines: 1,
        matchedLines: 1,
      },
    ]);
    (parityStore as any).statementLines.set(BIZ_SRC, [
      {
        id: 'stml_src_1',
        statementId: 'stmt_src_1',
        businessId: BIZ_SRC,
        bankAccountId: 'bank_src_1',
        date: '2026-04-12',
        description: 'NEFT Kiran Depot',
        debit: 0,
        credit: 5000,
        matchStatus: 'matched',
        matchedVoucherId: 'pv_src_1',
      },
    ]);
    (parityStore as any).reconciliations.set(BIZ_SRC, [
      {
        id: 'rec_src_1',
        businessId: BIZ_SRC,
        bankAccountId: 'bank_src_1',
        statementId: 'stmt_src_1',
        asOfDate: '2026-04-30',
        statementBalance: 55000,
        bookBalance: 55000,
        difference: 0,
        status: 'completed',
      },
    ]);
    (parityStore as any).movements.set(BIZ_SRC, [
      {
        id: 'sm_src_1',
        businessId: BIZ_SRC,
        itemId: 'itm_seal_1',
        warehouseId: 'wh_src_main',
        date: '2026-04-10',
        movementType: 'sale',
        sourceType: 'invoice',
        sourceId: 'inv_src_1',
        quantityChange: -20,
        balanceAfter: 40,
        unitCost: 320,
        totalCost: 6400,
      },
    ]);
    backupAdapter.extraCollections.set(BIZ_SRC, {
      customerGroups: [{ id: 'grp_src_1', name: 'Key OEM Accounts', discountPercent: 5, isActive: true }],
      customerGroupMembers: [{ groupId: 'grp_src_1', partyId: 'pty_parent_1' }],
      customerBranches: [{ id: 'br_src_1', partyId: 'pty_child_1', branchName: 'Pimpri Plant', state: 'Maharashtra', isDefault: true, isActive: true }],
      partyGstRegistrations: [{ id: 'gstreg_src_1', partyId: 'pty_parent_1', gstin: '27AAACK1111H1Z1', state: 'Maharashtra', isDefault: true }],
      partyContacts: [{ id: 'pcon_src_1', partyId: 'pty_parent_1', name: 'Ramesh', role: 'Purchase Head', phone: '9820011111', isPrimary: true }],
      inventoryLayers: [{ id: 'il_src_1', itemId: 'itm_seal_1', warehouseId: 'wh_src_main', date: '2026-04-01', sourceType: 'opening', quantityReceived: 60, remainingQuantity: 40, unitCost: 320 }],
      attachmentsManifest: [{ entityType: 'invoice', entityId: 'inv_src_1', fileName: 'signed_po.pdf', sizeBytes: 12040 }],
    });

    const tokenVerifier: TokenVerifier = async (token) => {
      if (token === 'owner_tok') return { id: 'u_owner', email: 'owner@test.in' };
      return null;
    };
    const membershipResolver: MembershipResolver = async (_userId, businessId) => ({
      found: true,
      role: 'owner',
      businessId,
      isActive: true,
    });

    const parityService = new ParityOperationsService(parityStore);
    const app = createApp({
      tokenVerifier,
      membershipResolver,
      parityService,
      backupAdapter,
      backupKeyProvider: keyProvider,
      hsnRepo,
      businessCreator: async (_uid, _email, name) => {
        newBizSeq++;
        const id = `biz_p7_new_${newBizSeq}`;
        const created = { businessId: id, name };
        createdBusinesses.set(id, created);
        return created;
      },
    });
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (tmpDir && fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('7G-1: Full .invbak v2 export -> new_business restore preserves counts, remapped PK/FKs, hierarchy, allocations, stock layers, GST, trial balance & attachmentsReport', async () => {
    const exp = await apiCall(
      server,
      'POST',
      '/api/backup/full/export',
      { format: 'invbak' },
      { Authorization: 'Bearer owner_tok', 'x-business-id': BIZ_SRC }
    );
    assert.strictEqual(exp.status, 200);
    assert.strictEqual(exp.json.encrypted, true);

    const prev = await apiCall(
      server,
      'POST',
      '/api/backup/full/preview',
      { format: 'invbak', contentBase64: exp.json.contentBase64, createNewBusiness: true },
      { Authorization: 'Bearer owner_tok', 'x-business-id': BIZ_SRC }
    );
    assert.strictEqual(prev.status, 200);
    assert.strictEqual(prev.json.valid, true);
    assert.strictEqual(prev.json.remapsIds, true);
    assert.ok(prev.json.idMappingsCount >= 12);
    assert.strictEqual(prev.json.attachmentsReport.declaredCount, 1);

    const rst = await apiCall(
      server,
      'POST',
      '/api/backup/full/restore',
      {
        format: 'invbak',
        contentBase64: exp.json.contentBase64,
        mode: 'new_business',
        newBusinessName: 'Restored 7G Isolated Business',
        confirmed: true,
      },
      { Authorization: 'Bearer owner_tok', 'x-business-id': BIZ_SRC }
    );
    assert.strictEqual(rst.status, 200);
    assert.strictEqual(rst.json.success, true);
    const newBizId = rst.json.restoredBusinessId;
    assert.ok(createdBusinesses.has(newBizId));

    const srcData = await backupAdapter.collectData(BIZ_SRC);
    const dstData = await backupAdapter.collectData(newBizId);

    // 1. Counts parity across core & Phase 5/6/7 collections
    assert.strictEqual(dstData.warehouses.length, srcData.warehouses.length);
    assert.strictEqual(dstData.parties.length, srcData.parties.length);
    assert.strictEqual(dstData.items.length, srcData.items.length);
    assert.strictEqual(dstData.invoices.length, srcData.invoices.length);
    assert.strictEqual(dstData.paymentVouchers.length, srcData.paymentVouchers.length);
    assert.strictEqual(dstData.journalEntries.length, srcData.journalEntries.length);
    assert.strictEqual(dstData.bankStatements.length, srcData.bankStatements.length);
    assert.strictEqual(dstData.bankStatementLines.length, srcData.bankStatementLines.length);
    assert.strictEqual((dstData.customerGroups || []).length, 1);
    assert.strictEqual((dstData.customerBranches || []).length, 1);
    assert.strictEqual(dstData.inventoryLayers.length, 1);

    // 2. Old->New remapping verified (zero PK reuse against source IDs, FKs still consistent!)
    const dstInv = dstData.invoices[0];
    assert.notStrictEqual(dstInv.id, 'inv_src_1');
    const dstPartyIds = new Set(dstData.parties.map((p: any) => p.id));
    const dstWhIds = new Set(dstData.warehouses.map((w: any) => w.id));
    assert.ok(dstPartyIds.has(dstInv.partyId), 'Remapped invoice.partyId must resolve inside restored business');
    assert.ok(dstWhIds.has(dstInv.warehouseId || ''), 'Remapped invoice.warehouseId must resolve inside restored business');
    const dstChildParty: any = dstData.parties.find((p: any) => p.dualRole);
    assert.ok(dstPartyIds.has(dstChildParty.parentPartyId), 'Parent->child party FK must remap cleanly');
    assert.strictEqual(dstData.paymentVouchers[0].allocations?.[0]?.invoiceId, dstInv.id);
    assert.strictEqual((dstData.customerBranches || [])[0].partyId, dstChildParty.id);

    // 3. Totals, GST split, Stock Qty & Trial Balance equality
    assert.strictEqual(dstInv.grandTotal, 11800);
    assert.strictEqual(dstInv.cgst, 900);
    assert.strictEqual(dstInv.sgst, 900);
    assert.strictEqual((dstData.items[0] as any).stock ?? dstData.items[0].stockQty, 40);
    assert.strictEqual(dstData.inventoryLayers[0].remainingQuantity, 40);
    assert.strictEqual(dstData.journalEntries[0].totalDebit, dstData.journalEntries[0].totalCredit);
  });

  it('7G-2: .json and .csv export -> new_business restore preserve exact records and financial parity', async () => {
    for (const fmt of ['json', 'csv'] as const) {
      const exp = await apiCall(
        server,
        'POST',
        '/api/backup/full/export',
        { format: fmt },
        { Authorization: 'Bearer owner_tok', 'x-business-id': BIZ_SRC }
      );
      assert.strictEqual(exp.status, 200);

      const rst = await apiCall(
        server,
        'POST',
        '/api/backup/full/restore',
        {
          format: fmt,
          contentBase64: exp.json.contentBase64,
          mode: 'new_business',
          newBusinessName: `Restored via ${fmt.toUpperCase()}`,
          confirmed: true,
        },
        { Authorization: 'Bearer owner_tok', 'x-business-id': BIZ_SRC }
      );
      assert.strictEqual(rst.status, 200, `${fmt} restore must succeed`);
      const dst = await backupAdapter.collectData(rst.json.restoredBusinessId);
      assert.strictEqual(dst.parties.length, 2, `${fmt} must preserve both parent & child party`);
      assert.strictEqual(dst.invoices[0].grandTotal, 11800, `${fmt} must preserve invoice grandTotal`);
      assert.strictEqual(dst.paymentVouchers[0].allocations?.[0]?.allocatedAmount, 5000, `${fmt} must preserve allocations`);
    }
  });

  it('7G-3: Realistic Vyapar SQLite v111 .vyb restores parties, items, invoices (including walk-in), dualRole, groups, cheques, other_accounts, AND surfaces skippedRecords + unmappedTables with zero cross-tenant collisions', async () => {
    const vybBuf = buildRealisticVyaparV111Zip(tmpDir);
    const vybB64 = vybBuf.toString('base64');

    const prev = await apiCall(
      server,
      'POST',
      '/api/backup/full/preview',
      { format: 'vyb', contentBase64: vybB64 },
      { Authorization: 'Bearer owner_tok', 'x-business-id': BIZ_DEST_A }
    );
    assert.strictEqual(prev.status, 200);
    assert.strictEqual(prev.json.valid, true);
    assert.ok((prev.json.unmappedTables || []).some((u: any) => u.table === 'urp_custom_audit'));
    assert.ok((prev.json.skippedRecords || []).some((s: any) => s.recordId === '299'));

    // Restore SAME .vyb into Business A AND Business B (must never collide on wh_default_01 / vyb_party_*)
    const rstA = await apiCall(
      server,
      'POST',
      '/api/backup/full/restore',
      { format: 'vyb', contentBase64: vybB64, mode: 'replace_all', confirmed: true },
      { Authorization: 'Bearer owner_tok', 'x-business-id': BIZ_DEST_A }
    );
    const rstB = await apiCall(
      server,
      'POST',
      '/api/backup/full/restore',
      { format: 'vyb', contentBase64: vybB64, mode: 'replace_all', confirmed: true },
      { Authorization: 'Bearer owner_tok', 'x-business-id': BIZ_DEST_B }
    );
    assert.strictEqual(rstA.status, 200);
    assert.strictEqual(rstB.status, 200);
    assert.ok((rstA.json.skippedRecords || []).some((s: any) => s.recordId === '299'));
    assert.ok((rstA.json.unmappedTables || []).some((u: any) => u.table === 'urp_custom_audit'));

    const dataA = await backupAdapter.collectData(BIZ_DEST_A);
    const dataB = await backupAdapter.collectData(BIZ_DEST_B);

    // Zero cross-tenant primary-key overlap between A and B
    assert.notStrictEqual(dataA.warehouses[0].id, dataB.warehouses[0].id);
    assert.notStrictEqual(dataA.parties[0].id, dataB.parties[0].id);
    assert.notStrictEqual(dataA.invoices[0].id, dataB.invoices[0].id);

    // Synthetic walk-in party created so walk-in invoice NEVER has partyId: ''
    const walkin = dataA.parties.find((p: any) => String(p.name || '').toLowerCase().includes('walk-in'));
    assert.ok(walkin, 'Walk-in cash party must be synthesized for name_id=NULL sales');
    for (const inv of dataA.invoices) {
      assert.ok(inv.partyId && dataA.parties.some((p: any) => p.id === inv.partyId));
    }

    // dualRole detected for party with both Purchase & Sale
    const dualParty: any = dataA.parties.find((p: any) => p.name.includes('Dual Role Polymer'));
    assert.strictEqual(dualParty?.dualRole, true);

    // All Vyapar journal_lines reference accounts that actually exist in accounts[] (including vyb_oa_71)
    const accIdsA = new Set(dataA.accounts.map((a: any) => a.id));
    assert.ok(dataA.journalEntries.length > 0);
    for (const je of dataA.journalEntries) {
      for (const l of je.lines) {
        assert.ok(accIdsA.has(l.accountId), `Journal line account ${l.accountId} must exist in accounts[]`);
      }
    }

    // Cheques, payment vouchers, batches & groups all imported (NOT just customers!)
    assert.ok(dataA.items.length >= 1);
    assert.ok(dataA.invoices.length >= 4);
    assert.ok(dataA.paymentVouchers.length >= 1);
    assert.ok(dataA.chequeRecords.length >= 1);
    assert.ok(dataA.productBatches.length >= 1);
    assert.ok((dataA.customerGroups || []).length >= 1);
    assert.ok((dataA.customerGroupMembers || []).length >= 1);
  });

  it('7G-4: Orphan children rejected cleanly into skippedRecords AND mid-restore failure rolls back atomically', async () => {
    const dirtyData: any = {
      profile: { name: 'Orphan Check Co', state: 'Maharashtra', gstin: '' },
      warehouses: [],
      parties: [{ id: 'p_ok', name: 'Valid Party', phone: '9800000000', state: 'Maharashtra', billingAddress: 'Mumbai', outstandingBalance: 0, type: 'customer' }],
      items: [],
      invoices: [
        {
          id: 'inv_orphan_404',
          invoiceNumber: 'INV-ORPHAN',
          date: '2026-04-10',
          dueDate: '2026-04-10',
          partyId: 'ghost_party_does_not_exist',
          partyType: 'customer',
          items: [],
          subtotal: 100,
          discount: 0,
          taxableAmount: 100,
          cgst: 9,
          sgst: 9,
          igst: 0,
          cess: 0,
          roundOff: 0,
          grandTotal: 118,
          amountInWords: 'One Hundred Eighteen',
          paymentMode: 'Cash',
          amountReceived: 0,
          balanceDue: 118,
          paymentStatus: 'Unpaid',
          status: 'Active',
        },
      ],
      expenses: [],
      accounts: [],
      journalEntries: [],
      paymentVouchers: [],
      accountingPeriods: [],
      bankAccounts: [],
      cashAccounts: [],
      fundTransfers: [],
      chequeRecords: [],
      bankStatements: [],
      bankStatementLines: [],
      bankReconciliations: [],
      stockMovements: [],
      inventoryLayers: [],
      productBatches: [],
      stockTransfers: [],
      stockAdjustments: [],
      customerBranches: [{ id: 'br_orphan', partyId: 'ghost_party_does_not_exist', branchName: 'Orphan Branch' }],
    };

    const prep = prepareBackupForRestore({
      incoming: dirtyData,
      targetBusinessId: 'biz_orphan_test',
      remapIds: true,
    });
    assert.strictEqual(prep.data.invoices.length, 0);
    assert.strictEqual((prep.data.customerBranches || []).length, 0);
    assert.strictEqual(prep.skippedRecords.length, 2);

    // Forced-failure rollback test on existing populated business (BIZ_SRC)
    const beforeSnapshot = await backupAdapter.collectData(BIZ_SRC);
    const exp = await apiCall(
      server,
      'POST',
      '/api/backup/full/export',
      { format: 'json' },
      { Authorization: 'Bearer owner_tok', 'x-business-id': BIZ_SRC }
    );
    backupAdapter.injectFailureAtCollection = 'customerBranches';
    const failRes = await apiCall(
      server,
      'POST',
      '/api/backup/full/restore',
      {
        format: 'json',
        contentBase64: exp.json.contentBase64,
        mode: 'replace_all',
        confirmed: true,
      },
      { Authorization: 'Bearer owner_tok', 'x-business-id': BIZ_SRC }
    );
    backupAdapter.injectFailureAtCollection = null;
    assert.strictEqual(failRes.status, 500);

    const afterRollback = await backupAdapter.collectData(BIZ_SRC);
    assert.deepStrictEqual(afterRollback, beforeSnapshot, 'Zero partial mutations permitted after mid-restore failure');

    // Also verify Desktop IDB BackupRestorer rolls back completely on mid-restore IDB failure
    clearMemoryStores();
    const mgr = new BackupManager();
    const vybBuf = buildRealisticVyaparV111Zip(tmpDir);
    const jsonExp = JSON.parse(Buffer.from(exp.json.contentBase64, 'base64').toString('utf8'));
    assert.ok(vybBuf.length > 0);
    const validPrev = await mgr.jsonAdapter.preview(JSON.stringify(jsonExp));
    const idbFail = await mgr.restorer.executeRestore(validPrev, 'empty_business', {
      __injectIdbFailureAtStore: 'invoices',
    });
    assert.strictEqual(idbFail.success, false);
    assert.strictEqual((await idbGetAll('parties')).length, 0);
  });
});
