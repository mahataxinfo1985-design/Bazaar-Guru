import crypto from 'crypto';
import { DatabaseSync } from 'node:sqlite';
import { HsnRepository } from '../../hsn/hsnRepository';
import { numberToIndianWords } from '../../../src/utils/gstEngine';
import { round2 } from '../../../src/utils/decimal';
import { generateDefaultAccounts } from '../../../src/services/accounting/chartOfAccounts';
import { DEFAULT_ACCOUNTING_PERIODS } from '../../../src/services/accounting/periodService';
import {
  VybInspectionResult,
  VybImportResult,
  VybIdMappingEntry,
  VybHsnAuditEntry,
  VybHsnStatus,
} from '../vybTypes';
import {
  BusinessProfile,
  Party,
  Item,
  Invoice,
  InvoiceItem,
  Expense,
  InvoiceType,
  PaymentMode,
  PaymentStatus,
} from '../../../src/types';
import { BusinessBackupV3 } from '../../../src/types/sync';
import { BankAccount, CashAccount, ChequeRecord } from '../../../src/types/banking';
import { StockMovement, Warehouse } from '../../../src/types/inventory';
import { Account, JournalEntry, PaymentVoucher } from '../../../src/types/accounting';
import { CustomerGroup, CustomerGroupMember } from '../../../src/types/hierarchy';

const MAPPED_TABLES = new Set([
  'kb_firms',
  'kb_settings',
  'kb_prefix',
  'kb_names',
  'kb_address',
  'kb_party_groups',
  'party_notes',
  'kb_items',
  'kb_item_units',
  'kb_item_units_mapping',
  'kb_item_categories',
  'kb_item_categories_mapping',
  'kb_item_stock_tracking',
  'kb_item_adjustments',
  'kb_tax_code',
  'kb_tax_mapping',
  'kb_extra_charges',
  'tds_tax_rates',
  'kb_tcs_tax_rates',
  'kb_transactions',
  'kb_lineitems',
  'kb_paymentTypes',
  'txn_payment_mapping',
  'kb_bank_accounts',
  'kb_cheque_status',
  'kb_bank_adjustments',
  'kb_cash_adjustments',
  'kb_payment_terms',
  'terms_and_conditions',
  'tnc_txn_type_mapping',
  'other_accounts',
  'chart_of_accounts_mapping',
  'journal_entry',
  'journal_entry_line_items',
  'kb_linked_transactions',
  'kb_txn_links',
]);

const INTERNAL_SQLITE_TABLES = new Set([
  'android_metadata',
  'sqlite_sequence',
  'sqlite_stat1',
  'kb_fts_vtable',
  'kb_fts_vtable_content',
  'kb_fts_vtable_segdir',
  'kb_fts_vtable_segments',
]);

const REQUIRED_V111_TABLES = ['kb_firms', 'kb_names', 'kb_items', 'kb_transactions', 'kb_lineitems'];

function safeTableExists(db: DatabaseSync, tableName: string): boolean {
  const row = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName);
  return Boolean(row);
}

function queryAll(db: DatabaseSync, tableName: string): any[] {
  if (!safeTableExists(db, tableName)) return [];
  const escaped = tableName.replace(/"/g, '""');
  return db.prepare(`SELECT * FROM "${escaped}"`).all();
}

function normalizeDate(val: any, fallback = new Date().toISOString().split('T')[0]): string {
  if (!val) return fallback;
  if (typeof val === 'number') {
    const d = new Date(val > 1e12 ? val : val * 1000);
    return Number.isNaN(d.getTime()) ? fallback : d.toISOString().split('T')[0];
  }
  const str = String(val).trim();
  const isoMatch = str.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];
  const parsed = new Date(str);
  return Number.isNaN(parsed.getTime()) ? fallback : parsed.toISOString().split('T')[0];
}

function normalizeIsoTimestamp(val: any): string {
  if (!val) return new Date().toISOString();
  const str = String(val).trim();
  const d = new Date(str.includes('T') ? str : str.replace(' ', 'T') + (str.endsWith('Z') ? '' : 'Z'));
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

function mapTxnTypeToInvoiceType(txnType: number): {
  kind: 'invoice' | 'voucher_in' | 'voucher_out' | 'expense' | 'unsupported';
  invoiceType?: InvoiceType;
  partyType?: 'customer' | 'supplier';
} {
  switch (txnType) {
    case 1:
      return { kind: 'invoice', invoiceType: 'Tax Invoice', partyType: 'customer' };
    case 2:
      return { kind: 'invoice', invoiceType: 'Purchase Invoice', partyType: 'supplier' };
    case 3:
      return { kind: 'voucher_in' };
    case 4:
      return { kind: 'voucher_out' };
    case 5:
      return { kind: 'expense' };
    case 6:
    case 23:
      return { kind: 'invoice', invoiceType: 'Credit Note', partyType: 'customer' };
    case 7:
    case 24:
      return { kind: 'invoice', invoiceType: 'Debit Note', partyType: 'supplier' };
    case 8:
    case 17:
      return { kind: 'expense' };
    case 14:
    case 27:
      return { kind: 'invoice', invoiceType: 'Proforma Invoice', partyType: 'customer' };
    case 20:
    case 28:
      return { kind: 'invoice', invoiceType: 'Delivery Challan', partyType: 'customer' };
    case 29:
      return { kind: 'invoice', invoiceType: 'Purchase Order', partyType: 'supplier' };
    default:
      return { kind: 'unsupported' };
  }
}

export class VyaparV111Adapter {
  public readonly version = 111;
  public readonly name = 'Vyapar SQLite Schema v111 Adapter';

  public canHandle(db: DatabaseSync, userVersion: number): boolean {
    if (userVersion !== 111) return false;
    return REQUIRED_V111_TABLES.every(t => safeTableExists(db, t));
  }

  public importDatabase(
    db: DatabaseSync,
    inspection: VybInspectionResult,
    hsnRepo: HsnRepository,
    targetBusinessId: string
  ): VybImportResult {
    const warnings: string[] = [...inspection.warnings];
    const errors: string[] = [];
    const idMappings: VybIdMappingEntry[] = [];
    const hsnAuditEntries: VybHsnAuditEntry[] = [];
    const skippedRecords: Array<{ sourceTable: string; sourceRecordId: string; reason: string }> = [];

    const addMapping = (
      sourceTable: string,
      sourceId: string | number,
      destTable: string,
      destId: string
    ) => {
      idMappings.push({
        sourceSystem: 'vyapar_vyb',
        sourceSchemaVersion: this.version,
        sourceTable,
        sourceRecordId: String(sourceId),
        destinationTable: destTable,
        destinationRecordId: destId,
      });
    };

    const evaluateHsn = (
      sourceTable: 'kb_items' | 'kb_lineitems',
      sourceId: string | number,
      itemName: string,
      rawHsn: string | null | undefined,
      asOfDate?: string
    ): VybHsnStatus => {
      const code = (rawHsn || '').trim();
      if (!code) {
        hsnAuditEntries.push({
          sourceTable,
          sourceRecordId: String(sourceId),
          itemName,
          hsnCode: '',
          status: 'missing_code',
          note: 'Historical record has no HSN/SAC code assigned.',
        });
        return 'missing_code';
      }
      const res = hsnRepo.validateCode(code, asOfDate);
      if (res.valid) {
        hsnAuditEntries.push({
          sourceTable,
          sourceRecordId: String(sourceId),
          itemName,
          hsnCode: res.code,
          status: 'valid_active',
          officialDescription: res.description,
          note: 'Verified active in HSN master.',
        });
        return 'valid_active';
      }
      const status: VybHsnStatus =
        res.errorCode === 'INACTIVE_CODE'
          ? 'inactive_code'
          : res.errorCode === 'EFFECTIVE_DATE_MISMATCH'
          ? 'effective_date_mismatch'
          : res.errorCode === 'INVALID_FORMAT'
          ? 'invalid_format'
          : 'historical_unverified';
      hsnAuditEntries.push({
        sourceTable,
        sourceRecordId: String(sourceId),
        itemName,
        hsnCode: code,
        status,
        note: `Historical snapshot preserved; ${res.error || 'code not present in loaded HSN master dataset.'}`,
      });
      return status;
    };

    // 1. Settings & Firm Identity
    const settingsRows = queryAll(db, 'kb_settings');
    const settingsMap = new Map<string, string>();
    for (const s of settingsRows) {
      if (s.setting_key) settingsMap.set(String(s.setting_key), String(s.setting_value ?? ''));
    }

    const firms = queryAll(db, 'kb_firms');
    const primaryFirm = firms[0] || {};
    const firmId = primaryFirm.firm_id ?? 1;
    const bizDestId = targetBusinessId || `vyb_biz_${firmId}`;
    addMapping('kb_firms', firmId, 'businesses', bizDestId);

    const profile: BusinessProfile = {
      id: bizDestId,
      name: String(primaryFirm.firm_name || 'Imported Business'),
      gstin: String(primaryFirm.firm_gstin_number || ''),
      address: String(primaryFirm.firm_address || settingsMap.get('VYAPAR.USERADDRESS') || ''),
      state: String(primaryFirm.firm_state || 'Maharashtra'),
      phone: String(primaryFirm.firm_phone || primaryFirm.firm_phone_secondary || ''),
      email: String(primaryFirm.firm_email || ''),
      bankName: String(primaryFirm.firm_bank_name || ''),
      bankAccount: String(primaryFirm.firm_bank_account_number || ''),
      bankIFSC: String(primaryFirm.firm_bank_ifsc_code || ''),
      bankBranch: '',
      upiId: String(primaryFirm.firm_upi_bank_account_number || ''),
      termsTemplate: settingsMap.get('VYAPAR.TERMSANDCONDITIONS') || undefined,
    };

    // 2. Payment Types -> Bank & Cash Accounts
    const paymentTypes = queryAll(db, 'kb_paymentTypes');
    const bankDetailsExtras = queryAll(db, 'kb_bank_accounts');
    const paymentTypeMap = new Map<number, any>();
    const bankAccounts: BankAccount[] = [];
    const cashAccounts: CashAccount[] = [];

    for (const pt of paymentTypes) {
      paymentTypeMap.set(Number(pt.paymentType_id), pt);
      const ptType = String(pt.paymentType_type || '').toUpperCase();
      if (ptType === 'BANK') {
        const extra = bankDetailsExtras.find(b => Number(b.paymentType_id) === Number(pt.paymentType_id));
        const destId = `vyb_bank_${pt.paymentType_id}`;
        addMapping('kb_paymentTypes', pt.paymentType_id, 'bank_accounts', destId);
        bankAccounts.push({
          id: destId,
          businessId: bizDestId,
          accountName: String(pt.paymentType_name || 'Bank Account'),
          bankName: String(pt.paymentType_bankName || pt.paymentType_name || 'Bank'),
          accountHolderName: String(pt.pt_bank_account_holder_name || profile.name),
          accountNumber: String(extra?.bank_account_number || pt.paymentType_accountNumber || ''),
          ifscCode: String(pt.pt_bank_ifsc_code || ''),
          branchName: '',
          accountType: 'current',
          openingBalance: Number(pt.paymentType_opening_balance || 0),
          openingBalanceDate: normalizeDate(pt.paymentType_opening_date),
          currentBalance: Number(pt.paymentType_opening_balance || 0),
          linkedAccountId: 'acc_1020',
          upiId: pt.pt_bank_upi_id ? String(pt.pt_bank_upi_id) : undefined,
          isDefault: bankAccounts.length === 0,
          isActive: true,
          createdAt: new Date().toISOString(),
        });
      } else if (ptType === 'CASH') {
        const destId = `vyb_cash_${pt.paymentType_id}`;
        addMapping('kb_paymentTypes', pt.paymentType_id, 'cash_accounts', destId);
        cashAccounts.push({
          id: destId,
          businessId: bizDestId,
          accountName: String(pt.paymentType_name || 'Cash'),
          name: String(pt.paymentType_name || 'Cash'),
          accountType: 'main_cash',
          openingBalance: Number(pt.paymentType_opening_balance || 0),
          currentBalance: Number(pt.paymentType_opening_balance || 0),
          linkedAccountId: 'acc_1010',
          isDefault: cashAccounts.length === 0,
          isActive: true,
          createdAt: new Date().toISOString(),
        });
      }
    }

    // 3. Lookup tables: Units, Categories, Tax Codes, Prefixes, Addresses
    const unitMap = new Map<number, string>();
    for (const u of queryAll(db, 'kb_item_units')) {
      unitMap.set(Number(u.unit_id), String(u.unit_short_name || u.unit_name || 'PCS').toUpperCase());
    }

    const categoryMap = new Map<number, string>();
    for (const c of queryAll(db, 'kb_item_categories')) {
      categoryMap.set(Number(c.item_category_id), String(c.item_category_name || 'General'));
    }

    const taxCodeMap = new Map<number, { name: string; rate: number; codeType: number; rateType: number | null }>();
    for (const t of queryAll(db, 'kb_tax_code')) {
      taxCodeMap.set(Number(t.tax_code_id), {
        name: String(t.tax_code_name || ''),
        rate: Number(t.tax_rate || 0),
        codeType: Number(t.tax_code_type ?? 1),
        rateType: t.tax_rate_type !== null && t.tax_rate_type !== undefined ? Number(t.tax_rate_type) : null,
      });
    }

    const addressByNameId = new Map<number, { billing?: any; shipping?: any }>();
    for (const addr of queryAll(db, 'kb_address')) {
      const nid = Number(addr.name_id);
      const entry = addressByNameId.get(nid) || {};
      if (Number(addr.address_type) === 1) entry.billing = addr;
      else entry.shipping = addr;
      addressByNameId.set(nid, entry);
    }

    const prefixMap = new Map<number, string>();
    for (const pr of queryAll(db, 'kb_prefix')) {
      prefixMap.set(Number(pr.prefix_id), String(pr.prefix_value || ''));
    }

    // Determine party customer vs supplier role from transactions as well as kb_names fields
    const rawTxns = queryAll(db, 'kb_transactions');
    const supplierPartyIds = new Set<number>();
    const customerPartyIds = new Set<number>();
    for (const tx of rawTxns) {
      const nid = Number(tx.txn_name_id);
      const tt = Number(tx.txn_type);
      if (!nid) continue;
      if (tt === 1 || tt === 3 || tt === 6 || tt === 23 || tt === 27 || tt === 28) customerPartyIds.add(nid);
      if (tt === 2 || tt === 4 || tt === 7 || tt === 24 || tt === 29) supplierPartyIds.add(nid);
    }

    // 4. Parties (kb_names) & Party Groups (kb_party_groups -> independent segments, NOT parent hierarchy)
    const rawPartyGroups = queryAll(db, 'kb_party_groups');
    const customerGroups: CustomerGroup[] = [];
    const groupDestIdByVyaparId = new Map<number, string>();
    for (const pg of rawPartyGroups) {
      const gid = Number(pg.party_group_id || pg.group_id || pg.id);
      const groupName = String(pg.party_group_name || pg.group_name || pg.name || '').trim();
      if (!gid || !groupName) continue;
      const destGroupId = `vyb_grp_${gid}`;
      groupDestIdByVyaparId.set(gid, destGroupId);
      addMapping('kb_party_groups', gid, 'customer_groups', destGroupId);
      customerGroups.push({
        id: destGroupId,
        businessId: bizDestId,
        name: groupName,
        description: 'Imported from Vyapar kb_party_groups (customer segment only; hierarchy not inferred)',
        status: 'active',
      });
    }

    const rawNames = queryAll(db, 'kb_names');
    const parties: Party[] = [];
    const customerGroupMembers: CustomerGroupMember[] = [];
    const partyIdLookup = new Map<number, string>();
    const expenseCategoryById = new Map<number, string>();

    for (const n of rawNames) {
      const nid = Number(n.name_id);
      if (!Number.isFinite(nid) || nid <= 0) {
        skippedRecords.push({
          sourceTable: 'kb_names',
          sourceRecordId: String(n.name_id ?? 'unknown'),
          reason: 'Missing or invalid numeric name_id in Vyapar kb_names.',
        });
        continue;
      }
      // name_type === 2 in Vyapar represents Expense Categories
      if (Number(n.name_type) === 2) {
        expenseCategoryById.set(nid, String(n.full_name || 'Others'));
        continue;
      }

      const destId = `vyb_party_${nid}`;
      partyIdLookup.set(nid, destId);
      addMapping('kb_names', nid, 'parties', destId);

      const addrInfo = addressByNameId.get(nid);
      const billingAddr = String(n.address || addrInfo?.billing?.address || '');
      const shippingAddr = String(n.name_shipping_address || addrInfo?.shipping?.address || '') || undefined;

      const isDualRole = supplierPartyIds.has(nid) && customerPartyIds.has(nid);
      const isSupplierOnly = supplierPartyIds.has(nid) && !customerPartyIds.has(nid);
      const partyType: 'customer' | 'supplier' =
        isSupplierOnly || (!isDualRole && Number(n.name_customer_type) === 2) ? 'supplier' : 'customer';

      const vyaparGroupId = Number(n.name_group_id || 0);
      const mappedGroupId = vyaparGroupId ? groupDestIdByVyaparId.get(vyaparGroupId) : undefined;
      if (mappedGroupId) {
        customerGroupMembers.push({
          id: `vyb_cgm_${nid}_${vyaparGroupId}`,
          businessId: bizDestId,
          groupId: mappedGroupId,
          partyId: destId,
        });
      }

      parties.push({
        id: destId,
        name: String(n.full_name || `Party ${nid}`),
        phone: String(n.phone_number || ''),
        email: n.email ? String(n.email) : undefined,
        gstin: n.name_gstin_number ? String(n.name_gstin_number) : undefined,
        billingAddress: billingAddr || profile.state,
        shippingAddress: shippingAddr,
        state: String(n.name_state || addrInfo?.shipping?.state_name || profile.state || 'Maharashtra'),
        outstandingBalance: Number(n.amount || 0),
        openingBalance: Number(n.amount || 0),
        openingBalanceType: partyType === 'customer' ? 'debit' : 'credit',
        type: partyType,
        ...(isDualRole ? { dualRole: true } : {}),
      } as Party);
    }

    let walkinCreated = false;
    const ensureWalkinParty = (): Party => {
      const existingWalkin = parties.find((p) => p.id === 'vyb_party_walkin');
      if (existingWalkin) return existingWalkin;
      const walkin: Party = {
        id: 'vyb_party_walkin',
        name: 'Walk-in / Cash Party',
        phone: '',
        billingAddress: profile.state || 'India',
        state: profile.state || 'Maharashtra',
        outstandingBalance: 0,
        openingBalance: 0,
        openingBalanceType: 'debit',
        type: 'customer',
      };
      parties.push(walkin);
      if (!walkinCreated) {
        walkinCreated = true;
        addMapping('kb_names', 'walkin', 'parties', walkin.id);
      }
      return walkin;
    };

    // 5. Products / Items (kb_items) & Warehouses
    const defaultWarehouse: Warehouse = {
      id: 'wh_default_01',
      businessId: bizDestId,
      name: 'Main Warehouse',
      code: 'MAIN',
      address: profile.address || '',
      isDefault: true,
      isActive: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const rawItems = queryAll(db, 'kb_items');
    const items: Item[] = [];
    const itemIdLookup = new Map<number, { destId: string; item: Item }>();
    const stockMovements: StockMovement[] = [];

    for (const it of rawItems) {
      const iid = Number(it.item_id);
      const destId = `vyb_item_${iid}`;
      addMapping('kb_items', iid, 'items', destId);

      const hsnCode = String(it.item_hsn_sac_code || '').trim();
      evaluateHsn('kb_items', iid, String(it.item_name || ''), hsnCode);

      const unit = unitMap.get(Number(it.base_unit_id)) || 'PCS';
      const taxInfo = taxCodeMap.get(Number(it.item_tax_id));
      const gstRate = taxInfo ? taxInfo.rate : 18;
      const stockQty = Number(it.item_stock_quantity || 0);
      const isService = Number(it.item_type) === 2;

      const mappedItem: Item = {
        id: destId,
        businessId: bizDestId,
        name: String(it.item_name || `Item ${iid}`),
        sku: it.item_code ? String(it.item_code) : undefined,
        description: it.item_description ? String(it.item_description) : undefined,
        category: categoryMap.get(Number(it.category_id)) || 'General',
        itemType: isService ? 'service' : 'goods',
        unit,
        unitPrice: Number(it.item_sale_unit_price || 0),
        purchasePrice: Number(it.item_purchase_unit_price || 0),
        costPrice: Number(it.item_purchase_unit_price || 0),
        mrp: it.item_mrp ? Number(it.item_mrp) : undefined,
        wholesalePrice: it.item_wholesale_price ? Number(it.item_wholesale_price) : undefined,
        taxInclusive: Number(it.item_tax_type) === 1,
        hsnCode,
        gstRate,
        cess: Number(it.item_additional_cess_per_unit || 0),
        stockQty,
        openingStock: stockQty,
        minStockLevel: Number(it.item_min_stock_quantity || 5),
        trackStock: !isService,
        warehouseId: defaultWarehouse.id,
        isActive: Number(it.item_is_active ?? 1) === 1,
        createdAt: normalizeIsoTimestamp(it.item_date_created),
        updatedAt: normalizeIsoTimestamp(it.item_date_modified),
      };

      items.push(mappedItem);
      itemIdLookup.set(iid, { destId, item: mappedItem });

      if (!isService && stockQty > 0) {
        stockMovements.push({
          id: `vyb_sm_open_${iid}`,
          businessId: bizDestId,
          productId: destId,
          productName: mappedItem.name,
          sku: mappedItem.sku,
          warehouseId: defaultWarehouse.id,
          warehouseName: defaultWarehouse.name,
          movementType: 'opening_stock',
          quantityIn: stockQty,
          quantityOut: 0,
          quantityChange: stockQty,
          runningBalance: stockQty,
          unitCost: mappedItem.purchasePrice || 0,
          totalCost: round2(stockQty * (mappedItem.purchasePrice || 0)),
          date: normalizeDate(it.item_date_created),
          referenceType: 'opening',
          referenceId: destId,
          notes: 'Imported stock balance from Vyapar backup',
          createdAt: normalizeIsoTimestamp(it.item_date_created),
        });
      }
    }

    // 6. Group Line Items & Payment Mappings by txn_id
    const rawLineItems = queryAll(db, 'kb_lineitems');
    const lineItemsByTxnId = new Map<number, any[]>();
    for (const li of rawLineItems) {
      const tid = Number(li.lineitem_txn_id);
      if (!lineItemsByTxnId.has(tid)) lineItemsByTxnId.set(tid, []);
      lineItemsByTxnId.get(tid)!.push(li);
    }

    const txnPayments = queryAll(db, 'txn_payment_mapping');
    const paymentByTxnId = new Map<number, any>();
    for (const tp of txnPayments) {
      paymentByTxnId.set(Number(tp.txn_id), tp);
    }

    // 7. Transactions -> Invoices, PaymentVouchers, Expenses
    const invoices: Invoice[] = [];
    const paymentVouchers: PaymentVoucher[] = [];
    const expenses: Expense[] = [];

    const txnById = new Map<number, any>();
    for (const t of rawTxns) {
      const idNum = Number(t.txn_id);
      if (Number.isFinite(idNum) && idNum > 0) txnById.set(idNum, t);
    }

    for (const tx of rawTxns) {
      const txnId = Number(tx.txn_id);
      if (!Number.isFinite(txnId) || txnId <= 0) {
        skippedRecords.push({
          sourceTable: 'kb_transactions',
          sourceRecordId: String(tx.txn_id ?? 'unknown'),
          reason: 'Missing or invalid numeric txn_id in Vyapar kb_transactions.',
        });
        continue;
      }
      const txnType = Number(tx.txn_type);
      const mappedKind = mapTxnTypeToInvoiceType(txnType);
      if (mappedKind.kind === 'unsupported') {
        skippedRecords.push({
          sourceTable: 'kb_transactions',
          sourceRecordId: String(txnId),
          reason: `Unsupported Vyapar txn_type (${txnType}) cannot be converted to an invoice, voucher, or expense.`,
        });
        continue;
      }
      const txnDate = normalizeDate(tx.txn_date);
      const dueDate = normalizeDate(tx.txn_due_date, txnDate);
      const rawPartyDestId = partyIdLookup.get(Number(tx.txn_name_id));
      const matchedParty = rawPartyDestId
        ? parties.find(p => p.id === rawPartyDestId)
        : ensureWalkinParty();
      const partyDestId = matchedParty?.id || ensureWalkinParty().id;
      const paymentMapRow = paymentByTxnId.get(txnId);
      const paymentTypeObj = paymentTypeMap.get(
        Number(paymentMapRow?.payment_id || tx.txn_payment_type_id)
      );
      const paymentModeStr = String(paymentTypeObj?.paymentType_type || 'CASH');
      const paymentMode: PaymentMode =
        paymentModeStr === 'BANK'
          ? 'Bank Transfer'
          : paymentModeStr === 'CHEQUE'
          ? 'Cheque'
          : 'Cash';

      const prefixVal =
        String(tx.txn_invoice_prefix || '') ||
        (tx.txn_prefix_id ? prefixMap.get(Number(tx.txn_prefix_id)) || '' : '');
      const refNum = String(tx.txn_ref_number_char || txnId);
      const invoiceNumber = `${prefixVal}${refNum}`;

      if (mappedKind.kind === 'expense') {
        const expId = `vyb_exp_${txnId}`;
        addMapping('kb_transactions', txnId, 'expenses', expId);
        const amount = round2(Number(tx.txn_cash_amount || 0) + Number(tx.txn_balance_amount || 0));
        expenses.push({
          id: expId,
          businessId: bizDestId,
          date: txnDate,
          category: (expenseCategoryById.get(Number(tx.txn_category_id)) as any) || 'Others',
          amount: Math.max(amount, 0.01),
          paymentMode,
          vendorName: matchedParty?.name || String(tx.txn_display_name || 'Vendor'),
          description: tx.txn_description ? String(tx.txn_description) : undefined,
          gstAmount: Number(tx.txn_tax_amount || 0),
          createdAt: normalizeIsoTimestamp(tx.txn_date_created),
        });
        continue;
      }

      if (mappedKind.kind === 'voucher_in' || mappedKind.kind === 'voucher_out') {
        const pvId = `vyb_pv_${txnId}`;
        const isIn = mappedKind.kind === 'voucher_in';
        addMapping('kb_transactions', txnId, 'payment_vouchers', pvId);
        const amount = round2(Number(tx.txn_cash_amount || 0) + Number(tx.txn_balance_amount || 0));
        if (amount > 0) {
          paymentVouchers.push({
            id: pvId,
            businessId: bizDestId,
            voucherNumber: invoiceNumber,
            voucherType: isIn ? 'receipt' : 'payment',
            type: isIn ? 'payment_in' : 'payment_out',
            partyId: partyDestId,
            partyName: matchedParty?.name,
            date: txnDate,
            paymentMode: paymentMode === 'Bank Transfer' ? 'bank_transfer' : paymentMode === 'Cheque' ? 'cheque' : 'cash',
            accountId: paymentMode === 'Bank Transfer' ? (bankAccounts[0]?.id || 'acc_1020') : 'acc_1010',
            amount,
            referenceNumber: tx.txn_payment_reference ? String(tx.txn_payment_reference) : undefined,
            notes: tx.txn_description ? String(tx.txn_description) : undefined,
            status: Number(tx.txn_status) === 4 ? 'cancelled' : 'completed',
            allocations: [],
            createdAt: normalizeIsoTimestamp(tx.txn_date_created),
          });
        }
        continue;
      }

      // Invoice / Bill / Note / Order / Estimate
      const invDestId = `vyb_inv_${txnId}`;
      addMapping('kb_transactions', txnId, 'invoices', invDestId);

      const rawLines = lineItemsByTxnId.get(txnId) || [];
      let totalTaxable = 0;
      let totalCgst = 0;
      let totalSgst = 0;
      let totalIgst = 0;
      let totalLineSubtotal = 0;
      let totalLineDiscount = 0;

      const invoiceItems: InvoiceItem[] = rawLines.map(li => {
        const liId = Number(li.lineitem_id);
        const liDestId = `vyb_li_${liId}`;
        addMapping('kb_lineitems', liId, 'invoice_items', liDestId);

        const linkedItem = itemIdLookup.get(Number(li.item_id))?.item;
        const qty = Number(li.quantity || 0);
        const unitPrice = Number(li.priceperunit || 0);
        const taxAmt = Number(li.lineitem_tax_amount || 0);
        const discAmt = Number(li.lineitem_discount_amount || 0);
        const lineTotal = Number(li.total_amount || 0);

        const taxMeta = taxCodeMap.get(Number(li.lineitem_tax_id));
        const gstRate = taxMeta ? taxMeta.rate : linkedItem?.gstRate || 0;
        const isIgst = taxMeta?.rateType === 3 ||
          (tx.txn_place_of_supply &&
            profile.state &&
            String(tx.txn_place_of_supply).toLowerCase() !== profile.state.toLowerCase());

        let cgst = 0;
        let sgst = 0;
        let igst = 0;
        if (isIgst) {
          igst = round2(taxAmt);
        } else {
          cgst = round2(taxAmt / 2);
          sgst = round2(taxAmt - cgst);
        }

        // Preserve historical taxable value directly from snapshot
        const taxableValue = round2(Math.max(0, lineTotal - taxAmt));
        const gross = round2(qty * unitPrice);

        totalLineSubtotal += gross;
        totalLineDiscount += discAmt;
        totalTaxable += taxableValue;
        totalCgst += cgst;
        totalSgst += sgst;
        totalIgst += igst;

        const hsnCode = linkedItem?.hsnCode || '';
        evaluateHsn('kb_lineitems', liId, linkedItem?.name || `Item #${li.item_id}`, hsnCode, txnDate);

        return {
          id: liDestId,
          itemId: linkedItem?.id,
          name: linkedItem?.name || `Item #${li.item_id}`,
          hsnCode,
          qty,
          unit: unitMap.get(Number(li.lineitem_unit_id)) || linkedItem?.unit || 'PCS',
          unitPrice,
          mrp: li.lineitem_mrp ? Number(li.lineitem_mrp) : linkedItem?.mrp,
          discount: discAmt > 0 ? discAmt : Number(li.lineitem_discount_percent || 0),
          discountType: discAmt > 0 ? 'fixed' : 'percentage',
          taxableValue,
          gstRate,
          cgst,
          sgst,
          igst,
          total: round2(lineTotal),
          batchNumber: li.lineitem_batch_number ? String(li.lineitem_batch_number) : undefined,
          expiryDate: li.lineitem_expiry_date ? normalizeDate(li.lineitem_expiry_date) : undefined,
          manufacturingDate: li.lineitem_manufacturing_date
            ? normalizeDate(li.lineitem_manufacturing_date)
            : undefined,
        };
      });

      const cashAmt = Number(tx.txn_cash_amount || 0);
      const balAmt = Number(tx.txn_balance_amount || 0);
      const grandTotal = round2(cashAmt + balAmt);
      const roundOff = round2(Number(tx.txn_round_off_amount || 0));
      const invDiscount = round2(totalLineDiscount + Number(tx.txn_discount_amount || 0));
      const cess = round2(
        rawLines.reduce((s, r) => s + Number(r.lineitem_additional_cess || 0), 0)
      );

      let paymentStatus: PaymentStatus = 'Unpaid';
      if (balAmt <= 0.01 && grandTotal > 0) paymentStatus = 'Paid';
      else if (cashAmt > 0 && balAmt > 0) paymentStatus = 'Partial';
      else if (Number(tx.txn_payment_status) === 2 && grandTotal === 0) paymentStatus = 'Paid';

      const status = Number(tx.txn_status) === 4 ? 'Cancelled' : 'Active';

      invoices.push({
        id: invDestId,
        invoiceNumber,
        referenceNumber: tx.txn_po_ref_number ? String(tx.txn_po_ref_number) : undefined,
        poNumber: tx.txn_po_ref_number ? String(tx.txn_po_ref_number) : undefined,
        type: mappedKind.invoiceType || 'Tax Invoice',
        date: txnDate,
        dueDate,
        partyId: partyDestId,
        partyType: mappedKind.partyType || 'customer',
        items: invoiceItems,
        subtotal: round2(totalLineSubtotal || grandTotal),
        discount: invDiscount,
        taxableAmount: round2(totalTaxable),
        cgst: round2(totalCgst),
        sgst: round2(totalSgst),
        igst: round2(totalIgst),
        cess,
        roundOff,
        grandTotal,
        amountInWords: numberToIndianWords(grandTotal),
        paymentMode,
        amountReceived: round2(cashAmt),
        balanceDue: status === 'Cancelled' ? 0 : round2(balAmt),
        paymentStatus,
        notes: tx.txn_description ? String(tx.txn_description) : undefined,
        terms: profile.termsTemplate,
        status,
        reverseChargeApplicable: Number(tx.txn_reverse_charge || 0) === 1,
        createdAt: normalizeIsoTimestamp(tx.txn_date_created),
        updatedAt: normalizeIsoTimestamp(tx.txn_date_modified),
        auditTrail: [
          {
            timestamp: new Date().toISOString(),
            action: 'Imported historical snapshot from Vyapar (.vyb)',
            user: 'vyb_importer',
          },
        ],
      });
    }

    // 8. Accounts & Journals (ensure every referenced Vyapar other_account exists in accounts[]!)
    const accounts: Account[] = generateDefaultAccounts(bizDestId);
    const otherAccounts = queryAll(db, 'other_accounts');
    const rawJes = queryAll(db, 'journal_entry');
    const rawJeLines = queryAll(db, 'journal_entry_line_items');
    const coaMapping = queryAll(db, 'chart_of_accounts_mapping');

    const accIdSet = new Set(accounts.map((a) => a.id));
    const fallbackSalesAccount =
      accounts.find((a) => a.code === '4010')?.id || accounts[0]?.id || 'acc_4010';

    for (const oa of otherAccounts) {
      const oaId = `vyb_oa_${oa.id}`;
      addMapping('other_accounts', oa.id, 'accounts', oaId);
      if (!accIdSet.has(oaId)) {
        accIdSet.add(oaId);
        const oaRawType = String(oa.account_type || oa.type || '').toLowerCase();
        const mappedAccType: Account['type'] =
          oaRawType.includes('liab')
            ? 'liability'
            : oaRawType.includes('eq') || oaRawType.includes('cap')
            ? 'equity'
            : oaRawType.includes('inc') || oaRawType.includes('rev')
            ? 'income'
            : oaRawType.includes('exp')
            ? 'expense'
            : 'asset';
        accounts.push({
          id: oaId,
          businessId: bizDestId,
          code: `VYB-${oa.id}`,
          name: String(oa.name || oa.account_name || `Vyapar Account ${oa.id}`),
          type: mappedAccType,
          subtype:
            mappedAccType === 'liability'
              ? 'other_current_liabilities'
              : mappedAccType === 'equity'
              ? 'equity'
              : mappedAccType === 'income'
              ? 'other_income'
              : mappedAccType === 'expense'
              ? 'other_expense'
              : 'other_current_assets',
          openingBalance: Number(oa.opening_balance || 0),
          openingBalanceType: mappedAccType === 'liability' || mappedAccType === 'income' || mappedAccType === 'equity' ? 'credit' : 'debit',
          currentBalance: Number(oa.current_balance ?? oa.opening_balance ?? 0),
          isSystem: false,
          isActive: true,
          createdAt: new Date().toISOString(),
        });
      }
    }

    const journalEntries: JournalEntry[] = [];
    if (rawJes.length > 0) {
      const linesByJe = new Map<number, any[]>();
      for (const l of rawJeLines) {
        const jid = Number(l.journal_entry_id);
        if (!linesByJe.has(jid)) linesByJe.set(jid, []);
        linesByJe.get(jid)!.push(l);
      }

      for (const je of rawJes) {
        const jid = Number(je.id);
        const destJeId = `vyb_je_${jid}`;
        addMapping('journal_entry', jid, 'journal_entries', destJeId);
        const jLines = linesByJe.get(jid) || [];
        let totalDebit = 0;
        let totalCredit = 0;
        const lines = jLines.map((jl, i) => {
          const amt = round2(Number(jl.amount || 0));
          const isDebit = Number(jl.amount_type) === 1;
          if (isDebit) totalDebit += amt;
          else totalCredit += amt;
          const coaRow = coaMapping.find(c => Number(c.id) === Number(jl.account_id));
          const candidateAccId = coaRow ? `vyb_oa_${coaRow.foreign_account_id}` : fallbackSalesAccount;
          const resolvedAccId = accIdSet.has(candidateAccId) ? candidateAccId : fallbackSalesAccount;
          return {
            id: `vyb_jel_${jl.id || i}`,
            entryId: destJeId,
            accountId: resolvedAccId,
            debit: isDebit ? amt : 0,
            credit: isDebit ? 0 : amt,
            description: String(je.description || 'Imported journal line'),
          };
        });
        journalEntries.push({
          id: destJeId,
          businessId: bizDestId,
          entryNumber: String(je.reference_number || `VYB-JE-${jid}`),
          date: normalizeDate(je.date),
          sourceType: 'manual',
          sourceId: destJeId,
          narration: String(je.description || 'Imported from Vyapar backup'),
          totalDebit: round2(totalDebit),
          totalCredit: round2(totalCredit),
          status: 'posted',
          createdAt: normalizeIsoTimestamp(je.created_at),
          lines,
        });
      }
    }

    // 9. Cheques (kb_cheque_status joined with kb_transactions so partyId & amount never stay blank)
    const chequeRecords: ChequeRecord[] = [];
    for (const cq of queryAll(db, 'kb_cheque_status')) {
      const cqId = `vyb_chq_${cq.cheque_id}`;
      const linkedTxn = cq.cheque_txn_id ? txnById.get(Number(cq.cheque_txn_id)) : undefined;
      const cqPartyId =
        (linkedTxn && partyIdLookup.get(Number(linkedTxn.txn_name_id))) || ensureWalkinParty().id;
      const cqParty = parties.find((p) => p.id === cqPartyId);
      const cqAmount = round2(
        Number(
          cq.cheque_amount ||
            linkedTxn?.txn_cash_amount ||
            linkedTxn?.txn_balance_amount ||
            0
        )
      );
      const cqTxnType = Number(linkedTxn?.txn_type || 0);
      addMapping('kb_cheque_status', cq.cheque_id, 'cheque_records', cqId);
      chequeRecords.push({
        id: cqId,
        businessId: bizDestId,
        chequeNumber: String(cq.cheque_reference_number || cq.cheque_number || `CHQ-${cq.cheque_id}`),
        chequeDate: normalizeDate(cq.cheque_issued_date || cq.check_creation_date),
        amount: cqAmount,
        partyId: cqPartyId,
        partyName: cqParty?.name || 'Walk-in / Cash Party',
        bankName: bankAccounts[0]?.bankName || 'Bank',
        bankAccountId: bankAccounts[0]?.id || '',
        chequeType: cqTxnType === 2 || cqTxnType === 4 ? 'issued' : 'received',
        status: Number(cq.cheque_current_status) === 1 ? 'cleared' : 'received',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    }

    // 9B. Batches (kb_item_stock_tracking)
    const rawBatches = queryAll(db, 'kb_item_stock_tracking');
    const productBatches: any[] = [];
    for (const st of rawBatches) {
      const linked = itemIdLookup.get(Number(st.ist_item_id));
      if (!linked) continue;
      const batId = `vyb_bat_${st.ist_id}`;
      addMapping('kb_item_stock_tracking', st.ist_id, 'product_batches', batId);
      productBatches.push({
        id: batId,
        businessId: bizDestId,
        productId: linked.destId,
        itemId: linked.destId,
        warehouseId: defaultWarehouse.id,
        batchNumber: String(st.ist_batch_number || `BATCH-${st.ist_id}`),
        manufacturingDate: st.ist_mfg_date ? normalizeDate(st.ist_mfg_date) : undefined,
        expiryDate: st.ist_exp_date ? normalizeDate(st.ist_exp_date) : '2099-12-31',
        quantityReceived: Number(st.ist_opening_quantity || 0),
        remainingQuantity: Number(st.ist_current_quantity || 0),
        openingStock: Number(st.ist_opening_quantity || 0),
        currentStock: Number(st.ist_current_quantity || 0),
        unitCost: Number(linked.item.purchasePrice || 0),
        mrp: st.ist_mrp ? Number(st.ist_mrp) : linked.item.mrp,
        createdAt: new Date().toISOString(),
      });
    }

    // 10. Unmapped Tables & Fields Audit
    const unmappedTables: Array<{ table: string; rowCount: number; reason: string }> = [];
    for (const tbl of inspection.tables) {
      if (INTERNAL_SQLITE_TABLES.has(tbl.name) || MAPPED_TABLES.has(tbl.name)) continue;
      if (tbl.rowCount > 0) {
        unmappedTables.push({
          table: tbl.name,
          rowCount: tbl.rowCount,
          reason: tbl.name.startsWith('urp_') || tbl.name === 'ops_logs' || tbl.name === 'audit_trails' || tbl.name === 'recycle_bin'
            ? 'Vyapar application runtime/audit/recycle-bin metadata (not imported into operational ledger).'
            : 'Table has no direct equivalent in Bazaar-Guru core schema; reported for review.',
        });
      }
    }

    const unmappedFields: Array<{ sourceTable: string; fields: string[]; reason: string }> = [
      {
        sourceTable: 'kb_transactions',
        fields: ['txn_irn_number', 'txn_einvoice_qr', 'txn_eway_bill_number', 'latitude', 'longitude'],
        reason: 'Government IRP/E-Way Bill/geolocation fields are excluded or deferred to post-launch integration.',
      },
      {
        sourceTable: 'kb_items',
        fields: ['item_catalogue_sale_unit_price', 'item_catalogue_status', 'icf_values'],
        reason: 'Vyapar online catalogue storefront attributes have no active storefront table in Bazaar-Guru.',
      },
    ];

    // 11. Build BusinessBackupV3 with SHA-256 Checksum
    const dataPayload: BusinessBackupV3['data'] = {
      profile,
      parties,
      items,
      warehouses: [defaultWarehouse],
      invoices,
      expenses,
      accounts,
      journalEntries,
      paymentVouchers,
      accountingPeriods: [...DEFAULT_ACCOUNTING_PERIODS],
      bankAccounts,
      cashAccounts,
      fundTransfers: [],
      chequeRecords,
      bankStatements: [],
      bankStatementLines: [],
      bankReconciliations: [],
      stockMovements,
      inventoryLayers: [],
      productBatches,
      stockTransfers: [],
      stockAdjustments: [],
      customerGroups,
      customerGroupMembers,
      attachmentsManifest: [],
    };

    const checksum = crypto
      .createHash('sha256')
      .update(JSON.stringify(dataPayload))
      .digest('hex');

    const backupPayload: BusinessBackupV3 = {
      metadata: {
        version: '3.0',
        generator: 'BazaarGuru_Backup_Engine',
        businessId: bizDestId,
        businessName: profile.name,
        gstin: profile.gstin || 'UNREGISTERED',
        exportedAt: new Date().toISOString(),
        schemaVersion: 5,
        environment: 'production',
        checksum,
        counts: {
          parties: parties.length,
          items: items.length,
          warehouses: 1,
          invoices: invoices.length,
          expenses: expenses.length,
          accounts: accounts.length,
          journalEntries: journalEntries.length,
          paymentVouchers: paymentVouchers.length,
          bankAccounts: bankAccounts.length,
          fundTransfers: 0,
          chequeRecords: chequeRecords.length,
          stockMovements: stockMovements.length,
          stockTransfers: 0,
          stockAdjustments: 0,
          batches: 0,
        },
      },
      data: dataPayload,
    };

    const validActiveCount = hsnAuditEntries.filter(e => e.status === 'valid_active').length;
    const historicalUnverifiedCount = hsnAuditEntries.filter(e => e.status === 'historical_unverified').length;
    const inactiveOrMismatchCount = hsnAuditEntries.filter(
      e => e.status === 'inactive_code' || e.status === 'effective_date_mismatch'
    ).length;
    const missingOrInvalidCount = hsnAuditEntries.filter(
      e => e.status === 'missing_code' || e.status === 'invalid_format'
    ).length;

    if (historicalUnverifiedCount > 0 || missingOrInvalidCount > 0) {
      warnings.push(
        `HSN Review: Preserved ${invoices.length} historical transactions; ${historicalUnverifiedCount} code(s) not in loaded HSN master and ${missingOrInvalidCount} missing/malformed code(s) flagged for review.`
      );
    }

    return {
      success: true,
      sourceSchemaVersion: this.version,
      adapterName: this.name,
      inspection: {
        ...inspection,
        businessSummary: {
          firmName: profile.name,
          gstin: profile.gstin || 'UNREGISTERED',
          state: profile.state,
          recordCounts: {
            parties: parties.length,
            items: items.length,
            invoices: invoices.length,
            expenses: expenses.length,
            paymentVouchers: paymentVouchers.length,
            bankAccounts: bankAccounts.length,
            cashAccounts: cashAccounts.length,
            journalEntries: journalEntries.length,
            stockMovements: stockMovements.length,
          },
        },
      },
      backupPayload,
      extractedSettings: {
        identity: {
          legalName: profile.name,
          tradeName: profile.name,
          constitution: 'proprietorship',
          pan: profile.gstin && profile.gstin.length >= 12 ? profile.gstin.substring(2, 12) : '',
          gstType: 'regular',
          gstin: profile.gstin,
        },
        taxGst: {
          registrationType: 'regular',
          defaultGstRate: 18,
          rcmApplicable: settingsMap.get('VYAPAR.ENABLEREVERSECHARGE') === '1',
          ewayBillThreshold: 50000,
          roundOffTaxMode: 'total',
          priceTaxMode: 'exclusive',
          autoIgstCalculation: true,
          minHsnDigits: 4,
          tdsTcsApplicable: false,
          defaultTdsRate: 0,
          sandboxMode: true,
        },
      },
      idMappings,
      hsnAudit: {
        totalChecked: hsnAuditEntries.length,
        validActiveCount,
        historicalUnverifiedCount,
        inactiveOrMismatchCount,
        missingOrInvalidCount,
        flaggedEntries: hsnAuditEntries.filter(e => e.status !== 'valid_active').slice(0, 200),
      },
      unmappedTables,
      unmappedFields,
      skippedRecords,
      warnings,
      errors,
    };
  }
}
