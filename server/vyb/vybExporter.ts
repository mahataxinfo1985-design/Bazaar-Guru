import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { zipSync } from 'fflate';
import { round2 } from '../../src/utils/decimal';
import { BusinessBackupV3 } from '../../src/types/sync';
import { VybExportMetadata } from './vybTypes';

/**
 * Generates a genuine ZIP + SQLite (.vyb -> Html/ + <name>.vyp) export archive
 * implementing the core Vyapar v111 compatible relational schema.
 *
 * Compatibility labeling:
 *   - Uses SQLite user_version = 111 core DDL + FKs verified with PRAGMA integrity_check and PRAGMA foreign_key_check.
 *   - Explicitly labeled best_effort_v111_compatible because full restoration inside a proprietary
 *     Vyapar runtime has not been tested in this environment.
 */
export async function exportBusinessDataToVyb(
  backupData: BusinessBackupV3['data'],
  options?: { businessName?: string }
): Promise<{
  buffer: Buffer;
  filename: string;
  metadata: VybExportMetadata;
}> {
  const profile = backupData.profile || ({} as any);
  const rawBizName = options?.businessName || profile.name || 'BazaarGuru_Business';
  const safeBizSlug = rawBizName.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'bazaarguru';
  const timestampMs = Date.now();
  const vypFilename = `${safeBizSlug}${timestampMs}.vyp`;
  const downloadFilename = `${safeBizSlug}_${new Date().toISOString().split('T')[0]}.vyb`;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bazaarguru-vyb-exp-'));
  const tmpVypPath = path.join(tmpDir, vypFilename);

  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(tmpVypPath);
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA user_version = 111;');

    createVyaparCoreSchema(db);
    seedStandardLookupTables(db);

    // 1. Insert Firm
    db.prepare(`
      INSERT INTO kb_firms (
        firm_id, firm_name, firm_email, firm_phone, firm_address,
        firm_gstin_number, firm_state, firm_bank_name, firm_bank_account_number,
        firm_bank_ifsc_code, firm_upi_bank_account_number, firm_description
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      1,
      profile.name || rawBizName,
      profile.email || '',
      profile.phone || '',
      profile.address || '',
      profile.gstin || '',
      profile.state || 'Maharashtra',
      profile.bankName || '',
      profile.bankAccount || '',
      profile.bankIFSC || '',
      profile.upiId || '',
      'Exported from Bazaar-Guru'
    );

    // Settings baseline
    const insertSetting = db.prepare('INSERT INTO kb_settings (setting_key, setting_value) VALUES (?, ?)');
    insertSetting.run('VYAPAR.GSTENABLED', '1');
    insertSetting.run('VYAPAR.CURRENCYSYMBOL', '₹');
    insertSetting.run('VYAPAR.HSNSACENABLED', '1');
    insertSetting.run('VYAPAR.TAXENABLED', '1');
    if (profile.termsTemplate) {
      insertSetting.run('VYAPAR.TERMSANDCONDITIONS', profile.termsTemplate);
    }

    // 2. Payment Types (Bank Accounts & Cash Accounts)
    const paymentTypeIdBySource = new Map<string, number>();
    let nextPtId = 10;
    const insertPt = db.prepare(`
      INSERT INTO kb_paymentTypes (
        paymentType_id, paymentType_type, paymentType_name, paymentType_bankName,
        paymentType_accountNumber, paymentType_opening_balance, paymentType_opening_date,
        pt_bank_ifsc_code, pt_bank_account_holder_name, pt_bank_upi_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const ca of backupData.cashAccounts || []) {
      const id = ca.id === 'cash_default_1' ? 1 : nextPtId++;
      paymentTypeIdBySource.set(ca.id, id);
      if (id !== 1) {
        insertPt.run(id, 'CASH', ca.accountName || ca.name || 'Cash', '', '', ca.openingBalance || 0, new Date().toISOString(), '', '', '');
      }
    }

    for (const ba of backupData.bankAccounts || []) {
      const id = nextPtId++;
      paymentTypeIdBySource.set(ba.id, id);
      insertPt.run(
        id,
        'BANK',
        ba.accountName || ba.bankName,
        ba.bankName,
        ba.accountNumber || '',
        ba.openingBalance || 0,
        ba.openingBalanceDate || new Date().toISOString().split('T')[0],
        ba.ifscCode || '',
        ba.accountHolderName || profile.name || '',
        ba.upiId || ''
      );
      db.prepare(`
        INSERT INTO kb_bank_accounts (bank_account_ref_id, bank_account_number, bank_account_type, paymentType_id)
        VALUES (?, ?, ?, ?)
      `).run(ba.id, ba.accountNumber || '', ba.accountType || 'current', id);
    }

    // 3. Parties -> kb_names + kb_address
    const partyIdMap = new Map<string, number>();
    let nextNameId = 1;
    const insertParty = db.prepare(`
      INSERT INTO kb_names (
        name_id, full_name, phone_number, email, amount, address, name_type,
        name_gstin_number, name_state, name_shipping_address, name_customer_type,
        date_created, date_modified
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertAddr = db.prepare(`
      INSERT INTO kb_address (name_id, address_type, address, state_name, country)
      VALUES (?, ?, ?, ?, ?)
    `);

    for (const p of backupData.parties || []) {
      const nid = nextNameId++;
      partyIdMap.set(p.id, nid);
      const now = new Date().toISOString();
      insertParty.run(
        nid,
        p.name,
        p.phone || '',
        p.email || '',
        Number(p.outstandingBalance || 0),
        p.billingAddress || '',
        1,
        p.gstin || '',
        p.state || 'Maharashtra',
        p.shippingAddress || '',
        p.type === 'supplier' ? 2 : 1,
        now,
        now
      );
      if (p.billingAddress) {
        insertAddr.run(nid, 1, p.billingAddress, p.state || '', 'India');
      }
      if (p.shippingAddress) {
        insertAddr.run(nid, 2, p.shippingAddress, p.state || '', 'India');
      }
    }

    // 4. Units lookup & Items -> kb_items
    const unitLookup = new Map<string, number>();
    for (const row of db.prepare('SELECT unit_id, unit_short_name, unit_name FROM kb_item_units').all() as any[]) {
      unitLookup.set(String(row.unit_short_name).toUpperCase(), Number(row.unit_id));
      unitLookup.set(String(row.unit_name).toUpperCase(), Number(row.unit_id));
    }

    const taxRateGroupLookup = new Map<number, number>();
    const taxRateIgstLookup = new Map<number, number>();
    for (const row of db.prepare('SELECT tax_code_id, tax_rate, tax_code_type, tax_rate_type FROM kb_tax_code').all() as any[]) {
      if (Number(row.tax_code_type) === 1) {
        taxRateGroupLookup.set(Number(row.tax_rate), Number(row.tax_code_id));
      } else if (Number(row.tax_rate_type) === 3) {
        taxRateIgstLookup.set(Number(row.tax_rate), Number(row.tax_code_id));
      }
    }

    const itemIdMap = new Map<string, number>();
    let nextItemId = 1;
    const insertItem = db.prepare(`
      INSERT INTO kb_items (
        item_id, item_name, item_sale_unit_price, item_purchase_unit_price,
        item_stock_quantity, item_min_stock_quantity, item_type, item_code,
        base_unit_id, item_hsn_sac_code, item_tax_id, item_tax_type,
        item_additional_cess_per_unit, item_description, item_is_active,
        item_mrp, item_wholesale_price, item_date_created, item_date_modified
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const it of backupData.items || []) {
      const iid = nextItemId++;
      itemIdMap.set(it.id, iid);
      const unitId = unitLookup.get((it.unit || 'PCS').toUpperCase()) || 15;
      const taxId = taxRateGroupLookup.get(Number(it.gstRate || 0)) || 24;
      const isService = (it as any).itemType === 'service';
      insertItem.run(
        iid,
        it.name,
        Number(it.unitPrice || 0),
        Number((it as any).purchasePrice || 0),
        Number(it.stockQty || 0),
        Number((it as any).minStockLevel || 5),
        isService ? 2 : 1,
        (it as any).sku || '',
        unitId,
        it.hsnCode || '',
        taxId,
        (it as any).taxInclusive ? 1 : 2,
        Number((it as any).cess || 0),
        (it as any).description || '',
        (it as any).isActive === false ? 0 : 1,
        Number(it.mrp || 0),
        Number((it as any).wholesalePrice || 0),
        (it as any).createdAt || new Date().toISOString(),
        (it as any).updatedAt || new Date().toISOString()
      );
    }

    // 5. Invoices + Purchase Bills + Payment Vouchers + Expenses -> kb_transactions + kb_lineitems
    let nextTxnId = 1;
    let nextLineId = 1;
    let nextPayMapId = 1;
    const txnIdMap = new Map<string, number>();

    const insertTxn = db.prepare(`
      INSERT INTO kb_transactions (
        txn_id, txn_date_created, txn_date_modified, txn_name_id, txn_cash_amount,
        txn_balance_amount, txn_type, txn_date, txn_discount_amount, txn_tax_amount,
        txn_due_date, txn_description, txn_payment_type_id, txn_ref_number_char,
        txn_status, txn_firm_id, txn_sub_type, txn_invoice_prefix, txn_reverse_charge,
        txn_round_off_amount, txn_po_ref_number, txn_payment_status, txn_tax_inclusive
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertLine = db.prepare(`
      INSERT INTO kb_lineitems (
        lineitem_id, lineitem_txn_id, item_id, quantity, priceperunit,
        total_amount, lineitem_tax_amount, lineitem_discount_amount,
        lineitem_unit_id, lineitem_tax_id, lineitem_mrp, lineitem_batch_number,
        lineitem_expiry_date, lineitem_manufacturing_date, lineitem_additional_cess,
        lineitem_discount_percent
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertTxnPayment = db.prepare(`
      INSERT INTO txn_payment_mapping (id, payment_id, txn_id, amount, payment_reference)
      VALUES (?, ?, ?, ?, ?)
    `);

    for (const inv of backupData.invoices || []) {
      const tid = nextTxnId++;
      txnIdMap.set(inv.id, tid);
      const vyaparType =
        inv.type === 'Purchase Invoice'
          ? 2
          : inv.type === 'Credit Note'
          ? 6
          : inv.type === 'Debit Note'
          ? 7
          : inv.type === 'Proforma Invoice'
          ? 27
          : inv.type === 'Delivery Challan'
          ? 28
          : inv.type === 'Purchase Order'
          ? 29
          : 1;

      const nameId = partyIdMap.get(inv.partyId) ?? null;
      const totalTax = round2((inv.cgst || 0) + (inv.sgst || 0) + (inv.igst || 0));
      const ptId = inv.paymentMode?.toLowerCase().includes('cheque') ? 2 : 1;

      insertTxn.run(
        tid,
        inv.createdAt || new Date().toISOString(),
        inv.updatedAt || new Date().toISOString(),
        nameId,
        Number(inv.amountReceived || 0),
        Number(inv.balanceDue || 0),
        vyaparType,
        inv.date,
        Number(inv.discount || 0),
        totalTax,
        inv.dueDate || inv.date,
        inv.notes || '',
        ptId,
        inv.invoiceNumber,
        inv.status === 'Cancelled' ? 4 : 1,
        1,
        1,
        '',
        inv.reverseChargeApplicable ? 1 : 0,
        Number(inv.roundOff || 0),
        inv.poNumber || inv.referenceNumber || '',
        inv.paymentStatus === 'Paid' ? 2 : inv.paymentStatus === 'Partial' ? 3 : 1,
        2
      );

      insertTxnPayment.run(nextPayMapId++, ptId, tid, Number(inv.amountReceived || 0), inv.referenceNumber || '');

      for (const li of inv.items || []) {
        let mappedItemId = li.itemId ? itemIdMap.get(li.itemId) ?? null : null;
        if (!mappedItemId) {
          // Ensure FK integrity: create matching item row in kb_items if invoice used ad-hoc item
          const adHocId = nextItemId++;
          mappedItemId = adHocId;
          insertItem.run(
            adHocId,
            li.name,
            Number(li.unitPrice || 0),
            0,
            0,
            0,
            1,
            '',
            unitLookup.get((li.unit || 'PCS').toUpperCase()) || 15,
            li.hsnCode || '',
            taxRateGroupLookup.get(Number(li.gstRate || 0)) || 24,
            2,
            0,
            '',
            1,
            Number(li.mrp || 0),
            0,
            new Date().toISOString(),
            new Date().toISOString()
          );
        }

        const lineTax = round2((li.cgst || 0) + (li.sgst || 0) + (li.igst || 0));
        const isIgstLine = (li.igst || 0) > 0;
        const taxCodeId =
          (isIgstLine
            ? taxRateIgstLookup.get(Number(li.gstRate || 0))
            : taxRateGroupLookup.get(Number(li.gstRate || 0))) || 24;

        insertLine.run(
          nextLineId++,
          tid,
          mappedItemId,
          Number(li.qty || 0),
          Number(li.unitPrice || 0),
          Number(li.total || 0),
          lineTax,
          li.discountType === 'fixed' ? Number(li.discount || 0) : 0,
          unitLookup.get((li.unit || 'PCS').toUpperCase()) || 15,
          taxCodeId,
          li.mrp ? Number(li.mrp) : null,
          li.batchNumber || null,
          li.expiryDate || null,
          li.manufacturingDate || null,
          0,
          li.discountType === 'percentage' ? Number(li.discount || 0) : 0
        );
      }
    }

    // Payment Vouchers -> kb_transactions (3=Payment In, 4=Payment Out)
    for (const pv of backupData.paymentVouchers || []) {
      const tid = nextTxnId++;
      const vyaparType = pv.type === 'payment_in' ? 3 : 4;
      const nameId = partyIdMap.get(pv.partyId) ?? null;
      const ptId = paymentTypeIdBySource.get(pv.accountId || '') || 1;
      insertTxn.run(
        tid,
        pv.createdAt || new Date().toISOString(),
        pv.createdAt || new Date().toISOString(),
        nameId,
        Number(pv.amount || 0),
        0,
        vyaparType,
        pv.date,
        0,
        0,
        pv.date,
        pv.notes || pv.narration || '',
        ptId,
        pv.voucherNumber,
        pv.status === 'cancelled' ? 4 : 1,
        1,
        1,
        '',
        0,
        0,
        pv.referenceNumber || '',
        2,
        2
      );
      insertTxnPayment.run(nextPayMapId++, ptId, tid, Number(pv.amount || 0), pv.referenceNumber || '');
    }

    // Expenses -> kb_transactions (txn_type = 5)
    for (const exp of backupData.expenses || []) {
      const tid = nextTxnId++;
      insertTxn.run(
        tid,
        exp.createdAt || new Date().toISOString(),
        exp.createdAt || new Date().toISOString(),
        null,
        Number(exp.amount || 0),
        0,
        5,
        exp.date,
        0,
        Number(exp.gstAmount || 0),
        exp.date,
        `${exp.category}: ${exp.vendorName}${exp.description ? ' - ' + exp.description : ''}`,
        1,
        `EXP-${tid}`,
        1,
        1,
        1,
        '',
        0,
        0,
        '',
        2,
        2
      );
    }

    // 6. Journal Entries
    let nextJeId = 1;
    let nextJelId = 1;
    const insertJe = db.prepare(`
      INSERT INTO journal_entry (id, journal_firm_id, reference_number, date, description, created_at, modified_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const insertJeLine = db.prepare(`
      INSERT INTO journal_entry_line_items (id, journal_entry_id, account_id, amount, amount_type)
      VALUES (?, ?, ?, ?, ?)
    `);

    for (const je of backupData.journalEntries || []) {
      const jeId = nextJeId++;
      insertJe.run(
        jeId,
        1,
        je.entryNumber,
        je.date,
        je.narration || '',
        je.createdAt || new Date().toISOString(),
        je.createdAt || new Date().toISOString()
      );
      for (const l of je.lines || []) {
        const amt = l.debit > 0 ? l.debit : l.credit;
        const amtType = l.debit > 0 ? 1 : 2;
        insertJeLine.run(nextJelId++, jeId, l.debit > 0 ? 11 : 28, Number(amt), amtType);
      }
    }

    // Record ops_logs metadata
    db.prepare(`
      INSERT INTO ops_logs (id, ops_date_time, operation, platform, app_version, db_version, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      1,
      new Date().toISOString(),
      4,
      1,
      'Bazaar-Guru-Export-1.0',
      '111',
      new Date().toISOString()
    );

    const fkErrors = db.prepare('PRAGMA foreign_key_check').all();
    const integrityRow = db.prepare('PRAGMA integrity_check').get() as any;
    const integrityCheck = String(integrityRow?.integrity_check ?? 'unknown');

    if (fkErrors.length > 0) {
      throw new Error(`Exported SQLite foreign_key_check failed with ${fkErrors.length} violations.`);
    }
    if (integrityCheck.toLowerCase() !== 'ok') {
      throw new Error(`Exported SQLite integrity_check failed: ${integrityCheck}`);
    }

    db.close();
    db = null;

    const vypBytes = fs.readFileSync(tmpVypPath);
    const checksumSha256 = crypto.createHash('sha256').update(vypBytes).digest('hex');

    // Package in expected Vyapar ZIP structure: Html/ directory + <name>.vyp
    const zipBytes = zipSync({
      'Html/': new Uint8Array(0),
      [vypFilename]: new Uint8Array(vypBytes),
    }, { level: 6 });

    const recordCounts = {
      firms: 1,
      parties: (backupData.parties || []).length,
      items: (backupData.items || []).length,
      invoices: (backupData.invoices || []).length,
      paymentVouchers: (backupData.paymentVouchers || []).length,
      expenses: (backupData.expenses || []).length,
      journalEntries: (backupData.journalEntries || []).length,
      bankAccounts: (backupData.bankAccounts || []).length,
    };

    const metadata: VybExportMetadata = {
      format: 'vyb',
      compatibilityLevel: 'best_effort_v111_compatible',
      compatibilityNotice:
        'SQLite database implements core Vyapar v111 compatible tables and passes PRAGMA integrity_check and foreign_key_check. Live restoration inside proprietary Vyapar software has not been verified in this environment.',
      sqliteUserVersion: 111,
      integrityCheck,
      foreignKeyViolations: fkErrors.length,
      vypFilename,
      archiveEntries: ['Html/', vypFilename],
      recordCounts,
      checksumSha256,
      exportedAt: new Date().toISOString(),
    };

    return {
      buffer: Buffer.from(zipBytes),
      filename: downloadFilename,
      metadata,
    };
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore close error
      }
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
}

function createVyaparCoreSchema(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE android_metadata (locale TEXT);
    CREATE TABLE ops_logs (
      id INTEGER PRIMARY KEY, ops_date_time datetime, device_id TEXT, operation INTEGER,
      current_company_id_prev TEXT, current_company_id_current TEXT, platform INTEGER,
      app_version TEXT, db_version TEXT, created_at datetime
    );
    CREATE TABLE kb_paymentTypes (
      paymentType_id INTEGER PRIMARY KEY AUTOINCREMENT,
      paymentType_type varchar(30), paymentType_name varchar(30),
      paymentType_bankName varchar(30), paymentType_accountNumber varchar(30),
      paymentType_opening_balance double, paymentType_opening_date datetime,
      pt_bank_ifsc_code varchar(30), pt_bank_account_holder_name varchar(30),
      pt_bank_upi_id varchar(30), pt_bank_ref_id varchar(50), pt_bank_code INTEGER
    );
    CREATE TABLE kb_bank_accounts (
      bank_account_seq_id INTEGER PRIMARY KEY AUTOINCREMENT,
      bank_account_ref_id varchar(50), bank_account_number varchar(30),
      bank_account_type varchar(30), paymentType_id INTEGER REFERENCES kb_paymentTypes(paymentType_id)
    );
    CREATE TABLE kb_firms (
      firm_id INTEGER PRIMARY KEY AUTOINCREMENT,
      firm_name varchar(256), firm_invoice_prefix varchar(10), firm_invoice_number INTEGER DEFAULT 0,
      firm_tax_invoice_prefix varchar(10), firm_tax_invoice_number INTEGER DEFAULT 0,
      firm_email varchar(256), firm_phone varchar(20), firm_address varchar(256),
      firm_tin_number varchar(20), firm_gstin_number varchar(32), firm_state varchar(32),
      firm_bank_name varchar(32), firm_bank_account_number varchar(32),
      firm_bank_ifsc_code varchar(32), firm_upi_bank_account_number varchar(32),
      firm_description varchar(256), firm_pincode varchar(10)
    );
    CREATE TABLE kb_settings (
      setting_id INTEGER PRIMARY KEY AUTOINCREMENT,
      setting_key varchar(256), setting_value varchar(1024)
    );
    CREATE TABLE kb_prefix (
      prefix_id INTEGER PRIMARY KEY AUTOINCREMENT,
      prefix_firm_id INTEGER REFERENCES kb_firms(firm_id),
      prefix_txn_type INTEGER, prefix_value varchar(50), prefix_is_default INTEGER
    );
    CREATE TABLE kb_party_groups (
      party_group_id INTEGER PRIMARY KEY AUTOINCREMENT,
      party_group_name varchar(1024)
    );
    CREATE TABLE kb_names (
      name_id INTEGER PRIMARY KEY AUTOINCREMENT,
      date_created datetime, date_modified datetime,
      full_name varchar(50), phone_number varchar(11), email varchar(50), amount double,
      address varchar(2000), name_type INTEGER,
      name_group_id INTEGER REFERENCES kb_party_groups(party_group_id),
      name_gstin_number varchar(32), name_state varchar(32),
      name_shipping_address varchar(2000), name_customer_type INTEGER DEFAULT 1
    );
    CREATE TABLE kb_address (
      address_id INTEGER PRIMARY KEY AUTOINCREMENT,
      name_id INTEGER REFERENCES kb_names(name_id),
      address_type INTEGER, address varchar(2000),
      city varchar, pincode varchar, state_name varchar, country varchar
    );
    CREATE TABLE kb_tax_code (
      tax_code_id INTEGER PRIMARY KEY AUTOINCREMENT,
      tax_code_name varchar(32), tax_rate double,
      tax_code_type INTEGER, tax_rate_type INTEGER
    );
    CREATE TABLE kb_tax_mapping (
      tax_mapping_id INTEGER PRIMARY KEY AUTOINCREMENT,
      tax_mapping_group_id INTEGER REFERENCES kb_tax_code(tax_code_id),
      tax_mapping_code_id INTEGER REFERENCES kb_tax_code(tax_code_id)
    );
    CREATE TABLE kb_item_units (
      unit_id INTEGER PRIMARY KEY AUTOINCREMENT,
      unit_name varchar(50), unit_short_name varchar(10)
    );
    CREATE TABLE kb_item_units_mapping (
      unit_mapping_id INTEGER PRIMARY KEY AUTOINCREMENT,
      base_unit_id INTEGER REFERENCES kb_item_units(unit_id),
      secondary_unit_id INTEGER REFERENCES kb_item_units(unit_id),
      conversion_rate double
    );
    CREATE TABLE kb_item_categories (
      item_category_id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_category_name varchar(1024)
    );
    CREATE TABLE kb_items (
      item_id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_name varchar(256), item_sale_unit_price double, item_purchase_unit_price double,
      item_stock_quantity double, item_min_stock_quantity double, item_type INTEGER,
      category_id INTEGER REFERENCES kb_item_categories(item_category_id),
      item_code varchar(32), base_unit_id INTEGER REFERENCES kb_item_units(unit_id),
      item_hsn_sac_code varchar(32), item_tax_id INTEGER REFERENCES kb_tax_code(tax_code_id),
      item_tax_type INTEGER, item_additional_cess_per_unit double,
      item_description varchar(256), item_is_active INTEGER,
      item_mrp double, item_wholesale_price double,
      item_date_created datetime, item_date_modified datetime
    );
    CREATE TABLE kb_transactions (
      txn_id INTEGER PRIMARY KEY AUTOINCREMENT,
      txn_date_created datetime, txn_date_modified datetime,
      txn_name_id INTEGER REFERENCES kb_names(name_id),
      txn_cash_amount double, txn_balance_amount double, txn_type INTEGER, txn_date date,
      txn_discount_amount double, txn_tax_amount double, txn_due_date date,
      txn_description varchar(1024), txn_payment_type_id INTEGER,
      txn_ref_number_char varchar(50), txn_status INTEGER,
      txn_firm_id INTEGER REFERENCES kb_firms(firm_id),
      txn_sub_type INTEGER, txn_invoice_prefix varchar(10),
      txn_reverse_charge INTEGER, txn_round_off_amount double,
      txn_po_ref_number varchar(50), txn_payment_status INTEGER, txn_tax_inclusive INTEGER
    );
    CREATE INDEX index_transaction_txn_type ON kb_transactions(txn_type);
    CREATE TABLE kb_lineitems (
      lineitem_id INTEGER PRIMARY KEY AUTOINCREMENT,
      lineitem_txn_id INTEGER REFERENCES kb_transactions(txn_id),
      item_id INTEGER REFERENCES kb_items(item_id),
      quantity double, priceperunit double, total_amount double,
      lineitem_tax_amount double, lineitem_discount_amount double,
      lineitem_unit_id INTEGER REFERENCES kb_item_units(unit_id),
      lineitem_tax_id INTEGER REFERENCES kb_tax_code(tax_code_id),
      lineitem_mrp double, lineitem_batch_number varchar(30),
      lineitem_expiry_date datetime, lineitem_manufacturing_date datetime,
      lineitem_additional_cess double, lineitem_discount_percent double
    );
    CREATE TABLE txn_payment_mapping (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payment_id INTEGER REFERENCES kb_paymentTypes(paymentType_id),
      txn_id INTEGER REFERENCES kb_transactions(txn_id),
      amount double, payment_reference varchar
    );
    CREATE TABLE other_accounts (
      id INTEGER PRIMARY KEY, name VARCHAR(256), opening_balance DOUBLE, account_type INTEGER
    );
    CREATE TABLE chart_of_accounts_mapping (
      id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES chart_of_accounts_mapping(id),
      account_code varchar(256), foreign_account_id INTEGER, foreign_account_type INTEGER
    );
    CREATE TABLE journal_entry (
      id INTEGER PRIMARY KEY, journal_firm_id INTEGER REFERENCES kb_firms(firm_id),
      reference_number VARCHAR(256), date DATETIME, description TEXT,
      created_at DATETIME, modified_at DATETIME
    );
    CREATE TABLE journal_entry_line_items (
      id INTEGER PRIMARY KEY,
      journal_entry_id INTEGER REFERENCES journal_entry(id),
      account_id INTEGER REFERENCES chart_of_accounts_mapping(id),
      amount DOUBLE, amount_type INTEGER
    );
  `);
}

function seedStandardLookupTables(db: DatabaseSync) {
  db.prepare('INSERT INTO android_metadata (locale) VALUES (?)').run('en_US');
  db.prepare(`INSERT INTO kb_paymentTypes (paymentType_id, paymentType_type, paymentType_name) VALUES (1, 'CASH', 'Cash'), (2, 'CHEQUE', 'Cheque')`).run();
  db.prepare(`INSERT INTO kb_party_groups (party_group_id, party_group_name) VALUES (1, 'General')`).run();

  const units: Array<[number, string, string]> = [
    [1, 'BAGS', 'Bag'], [2, 'BOX', 'Box'], [3, 'BOTTLES', 'Btl'], [4, 'BUNDLES', 'Bdl'],
    [5, 'CANS', 'Can'], [6, 'CARTONS', 'Ctn'], [7, 'DOZENS', 'Dzn'], [8, 'GRAMMES', 'Gm'],
    [9, 'KILOGRAMS', 'Kg'], [10, 'LITRE', 'Ltr'], [11, 'MILILITRE', 'Ml'], [12, 'METERS', 'Mtr'],
    [13, 'NUMBERS', 'Nos'], [14, 'PACKS', 'Pac'], [15, 'PIECES', 'Pcs'], [16, 'PAIRS', 'Prs'],
    [17, 'QUINTAL', 'Qtl'], [18, 'ROLLS', 'Rol'], [22, 'HOUR', 'Hur'], [24, 'UNIT', 'Unit'],
    [25, 'SET', 'Set'], [26, 'TON / METRIC TON', 'Ton'], [29, 'SERVICE', 'Ser'],
  ];
  const insertUnit = db.prepare('INSERT INTO kb_item_units (unit_id, unit_name, unit_short_name) VALUES (?, ?, ?)');
  for (const [id, name, shortName] of units) insertUnit.run(id, name, shortName);

  const taxes: Array<[number, string, number, number, number | null]> = [
    [1, 'IGST@0%', 0, 0, 3], [2, 'SGST@0%', 0, 0, 1], [3, 'CGST@0%', 0, 0, 2], [4, 'GST@0%', 0, 1, null],
    [13, 'IGST@5%', 5, 0, 3], [14, 'SGST@2.5%', 2.5, 0, 1], [15, 'CGST@2.5%', 2.5, 0, 2], [16, 'GST@5%', 5, 1, null],
    [17, 'IGST@12%', 12, 0, 3], [18, 'SGST@6%', 6, 0, 1], [19, 'CGST@6%', 6, 0, 2], [20, 'GST@12%', 12, 1, null],
    [21, 'IGST@18%', 18, 0, 3], [22, 'SGST@9%', 9, 0, 1], [23, 'CGST@9%', 9, 0, 2], [24, 'GST@18%', 18, 1, null],
    [25, 'IGST@28%', 28, 0, 3], [26, 'SGST@14%', 14, 0, 1], [27, 'CGST@14%', 14, 0, 2], [28, 'GST@28%', 28, 1, null],
    [29, 'Exempted', 0, 0, 6],
  ];
  const insertTax = db.prepare('INSERT INTO kb_tax_code (tax_code_id, tax_code_name, tax_rate, tax_code_type, tax_rate_type) VALUES (?, ?, ?, ?, ?)');
  for (const row of taxes) insertTax.run(...row);

  db.prepare(`INSERT INTO kb_tax_mapping (tax_mapping_group_id, tax_mapping_code_id) VALUES (4,2),(4,3),(16,14),(16,15),(20,18),(20,19),(24,22),(24,23),(28,26),(28,27)`).run();

  db.prepare(`INSERT INTO other_accounts (id, name, opening_balance, account_type) VALUES (11, 'Owners Equity', 0, 14), (28, 'Sale (Revenue) Account', 0, 18), (34, 'Purchase', 0, 21)`).run();
  db.prepare(`INSERT INTO chart_of_accounts_mapping (id, foreign_account_id, foreign_account_type) VALUES (11, 11, 0), (28, 28, 0), (34, 34, 0)`).run();
}
