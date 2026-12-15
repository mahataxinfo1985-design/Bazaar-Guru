import crypto from 'crypto';
import { getSupabaseAdmin } from '../lib/supabaseAdmin';
import { HsnRepository, getHsnRepository } from '../hsn/hsnRepository';
import { parseAndImportVybArchive } from '../vyb/adapters/adapterRegistry';
import { exportBusinessDataToVyb } from '../vyb/vybExporter';
import { VybSecurityError } from '../vyb/vybArchiveParser';
import { ParityError, ParityOperationsService, ParityStore, SupabaseParityStore } from './parityOperationsService';
import {
  parseCsvToBackupData,
  serializeBackupToCsv,
} from '../../src/services/backup/csvBackupCodec';
import type { BusinessBackupV3, BackupMetadata } from '../../src/types/sync';
import type { BusinessProfile } from '../../src/types';

export type BackupFormat = 'invbak' | 'json' | 'csv' | 'vyb';
export type RestoreMode = 'skip_duplicates' | 'overwrite_existing' | 'replace_all';

export interface BackupHistoryEntry {
  id: string;
  businessId: string;
  userId?: string | null;
  format: BackupFormat;
  direction: 'export' | 'import' | 'pre_restore_snapshot';
  schemaVersion?: string;
  checksum?: string;
  fileName?: string;
  fileSizeBytes?: number;
  restoreMode?: string;
  recordCounts: Record<string, number>;
  warnings?: string[];
  status: string;
  createdAt: string;
}

export interface BackupPersistenceAdapter {
  collectData(businessId: string): Promise<BusinessBackupV3['data']>;
  restoreData(
    businessId: string,
    incoming: BusinessBackupV3['data'],
    mode: RestoreMode
  ): Promise<{ appliedCounts: Record<string, number>; skippedCounts: Record<string, number> }>;
  insertHistory(entry: BackupHistoryEntry): Promise<void>;
  listHistory(businessId: string): Promise<BackupHistoryEntry[]>;
  logAudit(businessId: string, userId: string, action: string, entityId: string, details: any): Promise<void>;
}

/**
 * In-Memory Adapter wrapping InMemoryParityStore + extra datasets for tests
 */
export class InMemoryBackupAdapter implements BackupPersistenceAdapter {
  public history = new Map<string, BackupHistoryEntry[]>();
  public extraProfiles = new Map<string, BusinessProfile>();

  constructor(private readonly parityStore: ParityStore) {}

  async collectData(businessId: string): Promise<BusinessBackupV3['data']> {
    const [
      profMeta,
      parties,
      items,
      warehouses,
      invoices,
      expenses,
      accounts,
      journalEntries,
      paymentVouchers,
      accountingPeriods,
      bankAccounts,
      cashAccounts,
      fundTransfers,
      chequeRecords,
      bankStatements,
      bankStatementLines,
      bankReconciliations,
      stockMovements,
      productBatches,
      stockTransfers,
      stockAdjustments,
    ] = await Promise.all([
      this.parityStore.getBusinessProfile(businessId),
      this.parityStore.listParties(businessId),
      this.parityStore.listItems(businessId),
      this.parityStore.listWarehouses(businessId),
      this.parityStore.listInvoices(businessId),
      this.parityStore.listExpenses(businessId),
      this.parityStore.listAccounts(businessId),
      this.parityStore.listJournalEntries(businessId),
      this.parityStore.listPaymentVouchers(businessId),
      this.parityStore.listAccountingPeriods(businessId),
      this.parityStore.listBankAccounts(businessId),
      this.parityStore.listCashAccounts(businessId),
      this.parityStore.listFundTransfers(businessId),
      this.parityStore.listCheques(businessId),
      this.parityStore.listStatements(businessId),
      this.parityStore.listStatementLines(businessId),
      this.parityStore.listReconciliations(businessId),
      this.parityStore.listStockMovements(businessId),
      this.parityStore.listBatches(businessId),
      this.parityStore.listStockTransfers(businessId),
      this.parityStore.listStockAdjustments(businessId),
    ]);

    const profile: BusinessProfile = this.extraProfiles.get(businessId) || {
      id: businessId,
      name: profMeta?.name || 'My Business',
      gstin: profMeta?.gstin || '',
      address: '',
      state: profMeta?.state || 'Maharashtra',
      phone: '',
      email: '',
      bankName: '',
      bankAccount: '',
      bankIFSC: '',
      bankBranch: '',
      inventoryConfig: profMeta?.inventoryConfig,
    };

    return {
      profile,
      parties,
      items,
      warehouses,
      invoices,
      expenses,
      accounts,
      journalEntries,
      paymentVouchers,
      accountingPeriods,
      bankAccounts,
      cashAccounts,
      fundTransfers,
      chequeRecords,
      bankStatements,
      bankStatementLines,
      bankReconciliations,
      stockMovements,
      inventoryLayers: [],
      productBatches,
      stockTransfers,
      stockAdjustments,
      attachmentsManifest: [],
    };
  }

  async restoreData(businessId: string, incoming: BusinessBackupV3['data'], mode: RestoreMode) {
    const store = this.parityStore as any;
    const keys: Array<[string, any[]]> = [
      ['warehouses', incoming.warehouses || []],
      ['parties', incoming.parties || []],
      ['items', incoming.items || []],
      ['invoices', incoming.invoices || []],
      ['expenses', incoming.expenses || []],
      ['accounts', incoming.accounts || []],
      ['journals', incoming.journalEntries || []],
      ['vouchers', incoming.paymentVouchers || []],
      ['periods', incoming.accountingPeriods || []],
      ['bankAccounts', incoming.bankAccounts || []],
      ['cashAccounts', incoming.cashAccounts || []],
      ['fundTransfers', incoming.fundTransfers || []],
      ['cheques', incoming.chequeRecords || []],
      ['statements', incoming.bankStatements || []],
      ['statementLines', incoming.bankStatementLines || []],
      ['reconciliations', incoming.bankReconciliations || []],
      ['movements', incoming.stockMovements || []],
      ['batches', incoming.productBatches || []],
      ['transfers', incoming.stockTransfers || []],
      ['adjustments', incoming.stockAdjustments || []],
    ];

    const appliedCounts: Record<string, number> = {};
    const skippedCounts: Record<string, number> = {};

    if (incoming.profile?.name) {
      this.extraProfiles.set(businessId, { ...incoming.profile, id: businessId });
      if (store.profiles) {
        store.profiles.set(businessId, {
          name: incoming.profile.name,
          state: incoming.profile.state || 'Maharashtra',
          gstin: incoming.profile.gstin || '',
          inventoryConfig: incoming.profile.inventoryConfig,
        });
      }
    }

    for (const [mapProp, list] of keys) {
      const targetMap: Map<string, any[]> | undefined = store[mapProp];
      if (!targetMap) continue;
      if (mode === 'replace_all') {
        targetMap.set(businessId, []);
      }
      const cur = [...(targetMap.get(businessId) || [])];
      const byId = new Map(cur.map((r: any) => [r.id, r]));
      let applied = 0;
      let skipped = 0;
      for (const rec of list) {
        if (!rec?.id) continue;
        const scoped = { ...rec, businessId };
        if (byId.has(rec.id) && mode === 'skip_duplicates') {
          skipped++;
          continue;
        }
        byId.set(rec.id, scoped);
        applied++;
      }
      targetMap.set(businessId, Array.from(byId.values()));
      appliedCounts[mapProp] = applied;
      skippedCounts[mapProp] = skipped;
    }

    return { appliedCounts, skippedCounts };
  }

  async insertHistory(entry: BackupHistoryEntry): Promise<void> {
    const arr = this.history.get(entry.businessId) || [];
    arr.unshift(entry);
    this.history.set(entry.businessId, arr);
  }

  async listHistory(businessId: string): Promise<BackupHistoryEntry[]> {
    return [...(this.history.get(businessId) || [])];
  }

  async logAudit(businessId: string, userId: string, action: string, entityId: string, details: any) {
    await this.parityStore.logAudit(businessId, userId, action, 'backup_restore', entityId, details);
  }
}

/**
 * Production Supabase PostgreSQL Backup & Restore Adapter
 */
export class SupabaseBackupAdapter implements BackupPersistenceAdapter {
  private readonly parityStore = new SupabaseParityStore();

  public async collectData(businessId: string): Promise<BusinessBackupV3['data']> {
    const admin = getSupabaseAdmin();
    const [{ data: biz }, parties, items, warehouses, invoices, expenses, accounts, journalEntries, paymentVouchers, accountingPeriods, bankAccounts, cashAccounts, fundTransfers, chequeRecords, bankStatements, bankStatementLines, bankReconciliations, stockMovements, productBatches, stockTransfers, stockAdjustments] =
      await Promise.all([
        admin.from('businesses').select('*').eq('id', businessId).maybeSingle(),
        this.parityStore.listParties(businessId),
        this.parityStore.listItems(businessId),
        this.parityStore.listWarehouses(businessId),
        this.parityStore.listInvoices(businessId),
        this.parityStore.listExpenses(businessId),
        this.parityStore.listAccounts(businessId),
        this.parityStore.listJournalEntries(businessId),
        this.parityStore.listPaymentVouchers(businessId),
        this.parityStore.listAccountingPeriods(businessId),
        this.parityStore.listBankAccounts(businessId),
        this.parityStore.listCashAccounts(businessId),
        this.parityStore.listFundTransfers(businessId),
        this.parityStore.listCheques(businessId),
        this.parityStore.listStatements(businessId),
        this.parityStore.listStatementLines(businessId),
        this.parityStore.listReconciliations(businessId),
        this.parityStore.listStockMovements(businessId),
        this.parityStore.listBatches(businessId),
        this.parityStore.listStockTransfers(businessId),
        this.parityStore.listStockAdjustments(businessId),
      ]);

    // Strictly sanitized business profile — NEVER exports keys, secrets, or tokens
    const profile: BusinessProfile = {
      id: businessId,
      name: String(biz?.trade_name || biz?.name || 'My Business'),
      gstin: String(biz?.gstin || ''),
      address: String(biz?.address || ''),
      state: String(biz?.state || 'Maharashtra'),
      phone: String(biz?.phone || ''),
      email: String(biz?.email || ''),
      logoUrl: biz?.logo_url || undefined,
      signatureUrl: biz?.signature_url || undefined,
      bankName: String(biz?.bank_name || ''),
      bankAccount: String(biz?.bank_account || ''),
      bankIFSC: String(biz?.bank_ifsc || ''),
      bankBranch: String(biz?.bank_branch || ''),
      termsTemplate: biz?.terms_template || undefined,
      upiId: biz?.upi_id || undefined,
      inventoryConfig: biz?.inventory_config || undefined,
    };

    return {
      profile,
      parties,
      items,
      warehouses,
      invoices,
      expenses,
      accounts,
      journalEntries,
      paymentVouchers,
      accountingPeriods,
      bankAccounts,
      cashAccounts,
      fundTransfers,
      chequeRecords,
      bankStatements,
      bankStatementLines,
      bankReconciliations,
      stockMovements,
      inventoryLayers: [],
      productBatches,
      stockTransfers,
      stockAdjustments,
      attachmentsManifest: [],
    };
  }

  public async restoreData(
    businessId: string,
    incoming: BusinessBackupV3['data'],
    mode: RestoreMode
  ): Promise<{ appliedCounts: Record<string, number>; skippedCounts: Record<string, number> }> {
    const admin = getSupabaseAdmin();
    const appliedCounts: Record<string, number> = {};
    const skippedCounts: Record<string, number> = {};

    if (mode === 'replace_all') {
      // Clear only scoped business records in child-before-parent order (never touches business/members/users!)
      const tables = [
        'bank_reconciliations',
        'bank_statement_lines',
        'bank_statements',
        'cheque_records',
        'fund_transfers',
        'stock_transfers',
        'stock_adjustments',
        'stock_movements',
        'product_batches',
        'payment_vouchers',
        'journal_entries',
        'invoices',
        'expenses',
        'items',
        'parties',
        'accounting_periods',
        'bank_accounts',
        'cash_accounts',
        'warehouses',
      ];
      for (const tbl of tables) {
        await admin.from(tbl).delete().eq('business_id', businessId);
      }
    }

    // Update profile fields safely when provided
    if (incoming.profile?.name) {
      await admin
        .from('businesses')
        .update({
          trade_name: incoming.profile.name,
          gstin: incoming.profile.gstin || null,
          address: incoming.profile.address || null,
          state: incoming.profile.state || null,
          phone: incoming.profile.phone || null,
          email: incoming.profile.email || null,
          bank_name: incoming.profile.bankName || null,
          bank_account: incoming.profile.bankAccount || null,
          bank_ifsc: incoming.profile.bankIFSC || null,
          bank_branch: incoming.profile.bankBranch || null,
          upi_id: incoming.profile.upiId || null,
          terms_template: incoming.profile.termsTemplate || null,
        })
        .eq('id', businessId);
    }

    const filterSkip = async <T extends { id: string }>(table: string, rows: T[]) => {
      if (mode !== 'skip_duplicates' || rows.length === 0) {
        return { toApply: rows, skipped: 0 };
      }
      const { data: existing } = await admin.from(table).select('id').eq('business_id', businessId);
      const existingIds = new Set((existing || []).map((r: any) => String(r.id)));
      const toApply = rows.filter((r) => !existingIds.has(r.id));
      return { toApply, skipped: rows.length - toApply.length };
    };

    // Restore Warehouses
    {
      const { toApply, skipped } = await filterSkip('warehouses', incoming.warehouses || []);
      for (const w of toApply) await this.parityStore.upsertWarehouse(businessId, w);
      appliedCounts.warehouses = toApply.length;
      skippedCounts.warehouses = skipped;
    }

    // Restore Parties
    {
      const { toApply, skipped } = await filterSkip('parties', incoming.parties || []);
      if (toApply.length > 0) {
        await admin.from('parties').upsert(
          toApply.map((p) => ({
            id: p.id,
            business_id: businessId,
            name: p.name,
            phone: p.phone || null,
            email: p.email || null,
            gstin: p.gstin || null,
            billing_address: p.billingAddress || null,
            shipping_address: p.shippingAddress || null,
            state: p.state || 'Maharashtra',
            type: p.type === 'supplier' ? 'supplier' : 'customer',
            opening_balance: Number(p.openingBalance || 0),
            opening_balance_type: p.openingBalanceType === 'credit' ? 'credit' : 'debit',
          }))
        );
      }
      appliedCounts.parties = toApply.length;
      skippedCounts.parties = skipped;
    }

    // Restore Items
    {
      const { toApply, skipped } = await filterSkip('items', incoming.items || []);
      if (toApply.length > 0) {
        await admin.from('items').upsert(
          toApply.map((i) => ({
            id: i.id,
            business_id: businessId,
            name: i.name,
            item_type: i.itemType === 'service' ? 'service' : 'goods',
            hsn_code: i.itemType === 'service' ? null : i.hsnCode || null,
            sac_code: i.itemType === 'service' ? i.sacCode || null : null,
            unit: i.unit || 'PCS',
            unit_price: Number(i.unitPrice || 0),
            purchase_price: Number(i.purchasePrice || 0),
            cost_price: Number(i.costPrice ?? i.purchasePrice ?? 0),
            mrp: Number(i.mrp || 0),
            gst_rate: Number(i.gstRate || 0),
            stock_qty: Number(i.stockQty || 0),
            sku: i.sku || null,
            barcode: i.barcode || null,
          }))
        );
      }
      appliedCounts.items = toApply.length;
      skippedCounts.items = skipped;
    }

    // Restore Bank & Cash Accounts
    {
      const { toApply, skipped } = await filterSkip('bank_accounts', incoming.bankAccounts || []);
      for (const b of toApply) await this.parityStore.upsertBankAccount(businessId, b);
      appliedCounts.bankAccounts = toApply.length;
      skippedCounts.bankAccounts = skipped;
    }
    {
      const { toApply, skipped } = await filterSkip('cash_accounts', incoming.cashAccounts || []);
      for (const c of toApply) await this.parityStore.upsertCashAccount(businessId, c);
      appliedCounts.cashAccounts = toApply.length;
      skippedCounts.cashAccounts = skipped;
    }

    // Restore Invoices + Line Items
    {
      const { toApply, skipped } = await filterSkip('invoices', incoming.invoices || []);
      for (const inv of toApply) {
        await admin.from('invoices').upsert({
          id: inv.id,
          business_id: businessId,
          invoice_number: inv.invoiceNumber,
          type: inv.type,
          date: inv.date,
          due_date: inv.dueDate || inv.date,
          party_id: inv.partyId || null,
          party_type: inv.partyType || 'customer',
          subtotal: Number(inv.subtotal || 0),
          discount: Number(inv.discount || 0),
          taxable_amount: Number(inv.taxableAmount || 0),
          cgst: Number(inv.cgst || 0),
          sgst: Number(inv.sgst || 0),
          igst: Number(inv.igst || 0),
          cess: Number(inv.cess || 0),
          round_off: Number(inv.roundOff || 0),
          grand_total: Number(inv.grandTotal || 0),
          amount_in_words: inv.amountInWords || '',
          payment_mode: inv.paymentMode || 'Cash',
          amount_received: Number(inv.amountReceived || 0),
          balance_due: Number(inv.balanceDue || 0),
          payment_status: inv.paymentStatus || 'Unpaid',
          status: inv.status || 'Active',
        });
        await admin.from('invoice_items').delete().eq('invoice_id', inv.id);
        if (inv.items?.length) {
          await admin.from('invoice_items').insert(
            inv.items.map((l) => ({
              id: l.id || `li_${crypto.randomUUID().slice(0, 10)}`,
              invoice_id: inv.id,
              item_id: l.itemId || null,
              name: l.name,
              hsn_code: l.hsnCode || l.sacCode || '',
              qty: Number(l.qty || 0),
              unit: l.unit || 'PCS',
              unit_price: Number(l.unitPrice || 0),
              discount: Number(l.discount || 0),
              taxable_value: Number(l.taxableValue || 0),
              gst_rate: Number(l.gstRate || 0),
              cgst: Number(l.cgst || 0),
              sgst: Number(l.sgst || 0),
              igst: Number(l.igst || 0),
              total: Number(l.total || 0),
            }))
          );
        }
      }
      appliedCounts.invoices = toApply.length;
      skippedCounts.invoices = skipped;
    }

    // Restore Expenses, Batches, Transfers, Movements, Periods, Journals, Vouchers, Cheques, Fund Transfers
    {
      const { toApply, skipped } = await filterSkip('expenses', incoming.expenses || []);
      if (toApply.length > 0) {
        await admin.from('expenses').upsert(
          toApply.map((e) => ({
            id: e.id,
            business_id: businessId,
            date: e.date,
            category: e.category,
            vendor_name: e.vendorName || 'Vendor',
            vendor_gstin: e.vendorGstin || null,
            amount: Number(e.amount || 0),
            gst_amount: Number(e.gstAmount || 0),
            payment_mode: e.paymentMode || 'Cash',
            description: e.description || null,
            receipt_url: e.receiptUrl || null,
          }))
        );
      }
      appliedCounts.expenses = toApply.length;
      skippedCounts.expenses = skipped;
    }

    {
      const { toApply, skipped } = await filterSkip('product_batches', incoming.productBatches || []);
      for (const b of toApply) await this.parityStore.upsertBatch(businessId, b);
      appliedCounts.productBatches = toApply.length;
      skippedCounts.productBatches = skipped;
    }

    {
      const { toApply, skipped } = await filterSkip('stock_transfers', incoming.stockTransfers || []);
      for (const t of toApply) await this.parityStore.upsertStockTransfer(businessId, t);
      appliedCounts.stockTransfers = toApply.length;
      skippedCounts.stockTransfers = skipped;
    }

    {
      const { toApply, skipped } = await filterSkip('stock_movements', incoming.stockMovements || []);
      for (const m of toApply) await this.parityStore.saveStockMovement(businessId, m);
      appliedCounts.stockMovements = toApply.length;
      skippedCounts.stockMovements = skipped;
    }

    {
      const { toApply, skipped } = await filterSkip('accounting_periods', incoming.accountingPeriods || []);
      for (const p of toApply) await this.parityStore.upsertAccountingPeriod(businessId, p);
      appliedCounts.accountingPeriods = toApply.length;
      skippedCounts.accountingPeriods = skipped;
    }

    {
      const { toApply, skipped } = await filterSkip('accounts', incoming.accounts || []);
      for (const a of toApply) await this.parityStore.upsertAccount(businessId, a);
      appliedCounts.accounts = toApply.length;
      skippedCounts.accounts = skipped;
    }

    {
      const { toApply, skipped } = await filterSkip('journal_entries', incoming.journalEntries || []);
      for (const j of toApply) await this.parityStore.saveJournalEntry(businessId, j);
      appliedCounts.journalEntries = toApply.length;
      skippedCounts.journalEntries = skipped;
    }

    {
      const { toApply, skipped } = await filterSkip('payment_vouchers', incoming.paymentVouchers || []);
      for (const v of toApply) await this.parityStore.savePaymentVoucher(businessId, v);
      appliedCounts.paymentVouchers = toApply.length;
      skippedCounts.paymentVouchers = skipped;
    }

    {
      const { toApply, skipped } = await filterSkip('cheque_records', incoming.chequeRecords || []);
      for (const c of toApply) await this.parityStore.upsertCheque(businessId, c);
      appliedCounts.chequeRecords = toApply.length;
      skippedCounts.chequeRecords = skipped;
    }

    {
      const { toApply, skipped } = await filterSkip('fund_transfers', incoming.fundTransfers || []);
      for (const ft of toApply) await this.parityStore.upsertFundTransfer(businessId, ft);
      appliedCounts.fundTransfers = toApply.length;
      skippedCounts.fundTransfers = skipped;
    }

    {
      const { toApply, skipped } = await filterSkip('bank_statements', incoming.bankStatements || []);
      for (const s of toApply) await this.parityStore.saveStatement(businessId, s);
      appliedCounts.bankStatements = toApply.length;
      skippedCounts.bankStatements = skipped;
    }

    {
      const { toApply, skipped } = await filterSkip('bank_statement_lines', incoming.bankStatementLines || []);
      if (toApply.length > 0) await this.parityStore.saveStatementLines(businessId, toApply);
      appliedCounts.bankStatementLines = toApply.length;
      skippedCounts.bankStatementLines = skipped;
    }

    {
      const { toApply, skipped } = await filterSkip('bank_reconciliations', incoming.bankReconciliations || []);
      for (const r of toApply) await this.parityStore.saveReconciliation(businessId, r);
      appliedCounts.bankReconciliations = toApply.length;
      skippedCounts.bankReconciliations = skipped;
    }

    return { appliedCounts, skippedCounts };
  }

  public async insertHistory(entry: BackupHistoryEntry): Promise<void> {
    try {
      const admin = getSupabaseAdmin();
      await admin.from('backup_history').insert({
        id: entry.id,
        business_id: entry.businessId,
        user_id: entry.userId || null,
        format: entry.format,
        direction: entry.direction,
        schema_version: entry.schemaVersion || '3.0',
        checksum: entry.checksum || null,
        file_name: entry.fileName || null,
        file_size_bytes: entry.fileSizeBytes || null,
        restore_mode: entry.restoreMode || null,
        record_counts: entry.recordCounts || {},
        warnings: entry.warnings || [],
        status: entry.status || 'completed',
        restored_at: entry.direction === 'import' ? entry.createdAt : null,
        created_at: entry.createdAt,
      });
    } catch {
      // ignore if migration not yet run
    }
  }

  public async listHistory(businessId: string): Promise<BackupHistoryEntry[]> {
    try {
      const admin = getSupabaseAdmin();
      const { data, error } = await admin
        .from('backup_history')
        .select('*')
        .eq('business_id', businessId)
        .order('created_at', { ascending: false })
        .limit(50);
      if (error) return [];
      return (data || []).map((r: any) => ({
        id: String(r.id),
        businessId: String(r.business_id),
        userId: r.user_id || null,
        format: r.format as BackupFormat,
        direction: r.direction as BackupHistoryEntry['direction'],
        schemaVersion: r.schema_version || undefined,
        checksum: r.checksum || undefined,
        fileName: r.file_name || undefined,
        fileSizeBytes: r.file_size_bytes ? Number(r.file_size_bytes) : undefined,
        restoreMode: r.restore_mode || undefined,
        recordCounts: r.record_counts || {},
        warnings: Array.isArray(r.warnings) ? r.warnings : [],
        status: String(r.status || 'completed'),
        createdAt: String(r.created_at),
      }));
    } catch {
      return [];
    }
  }

  public async logAudit(businessId: string, userId: string, action: string, entityId: string, details: any) {
    await this.parityStore.logAudit(businessId, userId, action, 'backup_restore', entityId, details);
  }
}

export class BackupRestoreServerService {
  private readonly adapter: BackupPersistenceAdapter;
  private readonly hsnRepo: HsnRepository;

  constructor(adapter?: BackupPersistenceAdapter, hsnRepo?: HsnRepository) {
    this.adapter = adapter || new SupabaseBackupAdapter();
    this.hsnRepo = hsnRepo || getHsnRepository();
  }

  private computeCounts(data: BusinessBackupV3['data']): BackupMetadata['counts'] {
    return {
      parties: data.parties.length,
      items: data.items.length,
      warehouses: data.warehouses.length,
      invoices: data.invoices.length,
      expenses: data.expenses.length,
      accounts: data.accounts.length,
      journalEntries: data.journalEntries.length,
      paymentVouchers: data.paymentVouchers.length,
      bankAccounts: data.bankAccounts.length,
      fundTransfers: data.fundTransfers.length,
      chequeRecords: data.chequeRecords.length,
      stockMovements: data.stockMovements.length,
      stockTransfers: data.stockTransfers.length,
      stockAdjustments: data.stockAdjustments.length,
      batches: data.productBatches.length,
    };
  }

  private sha256(str: string): string {
    return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
  }

  public async exportBackup(businessId: string, userId: string, format: BackupFormat) {
    const data = await this.adapter.collectData(businessId);
    const counts = this.computeCounts(data);
    const checksum = this.sha256(JSON.stringify(data));
    const safeName = (data.profile.name || 'BazaarGuru_Business').replace(/[^a-zA-Z0-9_-]/g, '_');
    const dateStr = new Date().toISOString().slice(0, 10);

    const metadata: BackupMetadata = {
      version: '3.0',
      generator: 'BazaarGuru_Backup_Engine',
      businessId,
      businessName: data.profile.name || 'My Business',
      gstin: data.profile.gstin || 'UNREGISTERED',
      exportedAt: new Date().toISOString(),
      schemaVersion: 5,
      environment: 'production',
      checksum,
      counts,
    };

    let contentBase64 = '';
    let filename = '';
    let mimeType = 'application/json';

    if (format === 'vyb') {
      const vybOut = await exportBusinessDataToVyb(data, { businessName: data.profile.name });
      contentBase64 = vybOut.buffer.toString('base64');
      filename = vybOut.filename;
      mimeType = 'application/octet-stream';
    } else if (format === 'csv') {
      const csvStr = serializeBackupToCsv(data);
      contentBase64 = Buffer.from(csvStr, 'utf8').toString('base64');
      filename = `${safeName}_Backup_${dateStr}.csv`;
      mimeType = 'text/csv';
    } else {
      const payload: BusinessBackupV3 = { metadata, data };
      const jsonStr = JSON.stringify(payload, null, 2);
      contentBase64 = Buffer.from(jsonStr, 'utf8').toString('base64');
      filename = format === 'json' ? `${safeName}_Backup_${dateStr}.json` : `${safeName}_Backup_v3_${dateStr}.invbak`;
      mimeType = 'application/json';
    }

    const bakId = `bak_${crypto.randomUUID().slice(0, 12)}`;
    await this.adapter.insertHistory({
      id: bakId,
      businessId,
      userId,
      format,
      direction: 'export',
      schemaVersion: '3.0',
      checksum,
      fileName: filename,
      fileSizeBytes: Buffer.byteLength(contentBase64, 'base64'),
      recordCounts: counts,
      status: 'completed',
      createdAt: new Date().toISOString(),
    });
    await this.adapter.logAudit(businessId, userId, `export_${format}_backup`, bakId, { filename, counts });

    return { id: bakId, filename, mimeType, format, metadata, contentBase64 };
  }

  private async decodeIncomingBackup(
    businessId: string,
    input: { format?: BackupFormat; contentBase64?: string; backupJson?: any }
  ): Promise<{
    detectedFormat: BackupFormat;
    valid: boolean;
    checksumMatch: boolean;
    schemaCompatible: boolean;
    validationErrors: string[];
    warnings: string[];
    metadata: BackupMetadata;
    data: BusinessBackupV3['data'] | null;
  }> {
    // 1. Check for binary .vyb ZIP signature or format === 'vyb'
    const rawBuffer = input.contentBase64 ? Buffer.from(input.contentBase64, 'base64') : null;
    const looksLikeZip = Boolean(rawBuffer && rawBuffer.length >= 4 && rawBuffer[0] === 0x50 && rawBuffer[1] === 0x4b);

    if (input.format === 'vyb' || looksLikeZip) {
      if (!rawBuffer) {
        throw new ParityError('Missing binary archive content for .vyb restore.', 'MISSING_BACKUP_FILE', 400);
      }
      try {
        const vybResult = await parseAndImportVybArchive(rawBuffer, businessId, this.hsnRepo);
        const checksum = this.sha256(JSON.stringify(vybResult.backupPayload.data));
        return {
          detectedFormat: 'vyb',
          valid: vybResult.success,
          checksumMatch: true,
          schemaCompatible: true,
          validationErrors: vybResult.errors || [],
          warnings: vybResult.warnings || [],
          metadata: { ...vybResult.backupPayload.metadata, checksum },
          data: vybResult.backupPayload.data,
        };
      } catch (err: any) {
        const msg = err instanceof VybSecurityError ? err.message : err?.message || 'Corrupted .vyb archive';
        return {
          detectedFormat: 'vyb',
          valid: false,
          checksumMatch: false,
          schemaCompatible: false,
          validationErrors: [msg],
          warnings: [],
          metadata: {
            version: '3.0',
            generator: 'BazaarGuru_Backup_Engine',
            businessId,
            businessName: 'Invalid .vyb Archive',
            gstin: '',
            exportedAt: new Date().toISOString(),
            schemaVersion: 5,
            environment: 'production',
            checksum: '',
            counts: {} as any,
          },
          data: null,
        };
      }
    }

    // 2. Parse .csv when specified or text looks like CSV rather than JSON
    if (
      input.format === 'csv' ||
      (rawBuffer && !rawBuffer.toString('utf8').trimStart().startsWith('{'))
    ) {
      const csvText = rawBuffer ? rawBuffer.toString('utf8') : '';
      const csvData = csvText ? parseCsvToBackupData(csvText) : null;
      if (csvData) {
        const checksum = this.sha256(JSON.stringify(csvData));
        return {
          detectedFormat: 'csv',
          valid: true,
          checksumMatch: true,
          schemaCompatible: true,
          validationErrors: [],
          warnings: [],
          metadata: {
            version: '3.0',
            generator: 'BazaarGuru_Backup_Engine',
            businessId,
            businessName: csvData.profile?.name || 'CSV Backup Restore',
            gstin: csvData.profile?.gstin || '',
            exportedAt: new Date().toISOString(),
            schemaVersion: 5,
            environment: 'production',
            checksum,
            counts: this.computeCounts(csvData),
          },
          data: csvData,
        };
      }
      if (input.format === 'csv') {
        throw new ParityError('CSV backup file has unrecognized headers or is empty.', 'INVALID_CSV_BACKUP', 400);
      }
    }

    // 3. Parse .invbak / .json
    let parsed: any = input.backupJson;
    if (!parsed && rawBuffer) {
      try {
        parsed = JSON.parse(rawBuffer.toString('utf8'));
      } catch {
        throw new ParityError('Backup file is not valid JSON or .invbak format.', 'INVALID_BACKUP_FORMAT', 400);
      }
    }
    if (!parsed || typeof parsed !== 'object') {
      throw new ParityError('Backup payload is missing or empty.', 'EMPTY_BACKUP', 400);
    }

    const validationErrors: string[] = [];
    const warnings: string[] = [];
    let data: BusinessBackupV3['data'];
    let metadata: BackupMetadata;
    let checksumMatch = true;

    if (parsed.metadata && parsed.data) {
      metadata = parsed.metadata;
      data = parsed.data;
      if (metadata.checksum) {
        const actual = this.sha256(JSON.stringify(data));
        if (actual !== metadata.checksum) {
          checksumMatch = false;
          validationErrors.push('Backup integrity check failed: SHA-256 checksum mismatch (file was altered or corrupted).');
        }
      } else {
        warnings.push('No checksum present in backup header.');
      }
      if (metadata.version !== '3.0') {
        warnings.push(`Older backup schema (${metadata.version}); defaults will be mapped safely.`);
      }
    } else if (Array.isArray(parsed.parties) || Array.isArray(parsed.invoices) || Array.isArray(parsed.items)) {
      data = {
        profile: parsed.profile || ({} as any),
        parties: parsed.parties || [],
        items: parsed.items || [],
        warehouses: parsed.warehouses || [],
        invoices: parsed.invoices || [],
        expenses: parsed.expenses || [],
        accounts: parsed.accounts || [],
        journalEntries: parsed.journalEntries || [],
        paymentVouchers: parsed.paymentVouchers || [],
        accountingPeriods: parsed.accountingPeriods || [],
        bankAccounts: parsed.bankAccounts || [],
        cashAccounts: parsed.cashAccounts || [],
        fundTransfers: parsed.fundTransfers || [],
        chequeRecords: parsed.chequeRecords || [],
        bankStatements: parsed.bankStatements || [],
        bankStatementLines: parsed.bankStatementLines || [],
        bankReconciliations: parsed.bankReconciliations || [],
        stockMovements: parsed.stockMovements || [],
        inventoryLayers: parsed.inventoryLayers || [],
        productBatches: parsed.productBatches || [],
        stockTransfers: parsed.stockTransfers || [],
        stockAdjustments: parsed.stockAdjustments || [],
      };
      metadata = {
        version: '3.0',
        generator: 'BazaarGuru_Backup_Engine',
        businessId,
        businessName: data.profile?.name || 'Imported Business',
        gstin: data.profile?.gstin || '',
        exportedAt: new Date().toISOString(),
        schemaVersion: 5,
        environment: 'production',
        checksum: this.sha256(JSON.stringify(data)),
        counts: this.computeCounts(data),
      };
    } else {
      throw new ParityError('Unrecognized backup schema. Expected Bazaar-Guru V3 .invbak, .json, or Vyapar .vyb.', 'UNKNOWN_SCHEMA', 400);
    }

    return {
      detectedFormat: input.format === 'json' ? 'json' : 'invbak',
      valid: validationErrors.length === 0,
      checksumMatch,
      schemaCompatible: true,
      validationErrors,
      warnings,
      metadata,
      data,
    };
  }

  public async previewRestore(
    businessId: string,
    input: { format?: BackupFormat; contentBase64?: string; backupJson?: any }
  ) {
    const decoded = await this.decodeIncomingBackup(businessId, input);
    const existing = await this.adapter.collectData(businessId);
    const existingCounts = this.computeCounts(existing);

    const conflicts: Record<string, number> = {};
    if (decoded.data) {
      const checkConflict = (key: keyof BusinessBackupV3['data'], existingArr: any[]) => {
        const incArr: any[] = (decoded.data as any)[key] || [];
        const idSet = new Set(existingArr.map((r) => r.id));
        conflicts[key as string] = incArr.filter((r) => idSet.has(r.id)).length;
      };
      checkConflict('parties', existing.parties);
      checkConflict('items', existing.items);
      checkConflict('invoices', existing.invoices);
      checkConflict('expenses', existing.expenses);
      checkConflict('warehouses', existing.warehouses);
      checkConflict('productBatches', existing.productBatches);
      checkConflict('bankAccounts', existing.bankAccounts);
      checkConflict('chequeRecords', existing.chequeRecords);
    }

    return {
      valid: decoded.valid,
      detectedFormat: decoded.detectedFormat,
      checksumMatch: decoded.checksumMatch,
      schemaCompatible: decoded.schemaCompatible,
      validationErrors: decoded.validationErrors,
      warnings: decoded.warnings,
      metadata: decoded.metadata,
      existingCounts,
      incomingCounts: decoded.data ? this.computeCounts(decoded.data) : {},
      conflicts,
      totalConflicts: Object.values(conflicts).reduce((s, n) => s + n, 0),
    };
  }

  public async executeRestore(
    businessId: string,
    userId: string,
    input: {
      format?: BackupFormat;
      contentBase64?: string;
      backupJson?: any;
      mode: RestoreMode;
      confirmed: boolean;
      fileName?: string;
    }
  ) {
    if (input.confirmed !== true) {
      throw new ParityError('Explicit user confirmation is required before restoring backup data.', 'CONFIRMATION_REQUIRED', 400);
    }
    const mode: RestoreMode = ['skip_duplicates', 'overwrite_existing', 'replace_all'].includes(input.mode)
      ? input.mode
      : 'skip_duplicates';

    const decoded = await this.decodeIncomingBackup(businessId, input);
    if (!decoded.valid || !decoded.checksumMatch || !decoded.data) {
      throw new ParityError(
        decoded.validationErrors[0] || 'Backup failed integrity/checksum verification.',
        'CHECKSUM_MISMATCH',
        422,
        { validationErrors: decoded.validationErrors }
      );
    }

    // 1. Pre-Restore Safety Snapshot
    const currentSnapshot = await this.adapter.collectData(businessId);
    const snapCounts = this.computeCounts(currentSnapshot);
    const snapChecksum = this.sha256(JSON.stringify(currentSnapshot));
    const snapId = `snap_${crypto.randomUUID().slice(0, 12)}`;
    await this.adapter.insertHistory({
      id: snapId,
      businessId,
      userId,
      format: 'invbak',
      direction: 'pre_restore_snapshot',
      schemaVersion: '3.0',
      checksum: snapChecksum,
      fileName: `pre_restore_${new Date().toISOString().slice(0, 10)}.invbak`,
      recordCounts: snapCounts,
      status: 'completed',
      createdAt: new Date().toISOString(),
    });

    // 2. Apply scoped restoration
    const { appliedCounts, skippedCounts } = await this.adapter.restoreData(businessId, decoded.data, mode);

    // 3. Log restore completion
    const restoreId = `rst_${crypto.randomUUID().slice(0, 12)}`;
    await this.adapter.insertHistory({
      id: restoreId,
      businessId,
      userId,
      format: decoded.detectedFormat,
      direction: 'import',
      schemaVersion: decoded.metadata.version,
      checksum: decoded.metadata.checksum,
      fileName: input.fileName || `restored.${decoded.detectedFormat}`,
      restoreMode: mode,
      recordCounts: appliedCounts,
      warnings: decoded.warnings,
      status: 'completed',
      createdAt: new Date().toISOString(),
    });
    await this.adapter.logAudit(businessId, userId, 'execute_backup_restore', restoreId, {
      format: decoded.detectedFormat,
      mode,
      preRestoreSnapshotId: snapId,
      appliedCounts,
      skippedCounts,
    });

    return {
      success: true,
      restoreId,
      preRestoreSnapshotId: snapId,
      format: decoded.detectedFormat,
      mode,
      appliedCounts,
      skippedCounts,
      warnings: decoded.warnings,
    };
  }

  public async listHistory(businessId: string) {
    return this.adapter.listHistory(businessId);
  }
}
