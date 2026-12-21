import crypto from 'crypto';
import * as XLSX from 'xlsx';
import { getSupabaseAdmin } from '../lib/supabaseAdmin';
import { ConcurrencyError, ConcurrencyService, SupabaseConcurrencyStore } from './concurrencyService';
import { round2, safeAdd, safeSub, safeMul } from '../../src/utils/decimal';
import { buildGstRegisterRows, type GstRegisterType } from '../../src/utils/gstDocumentFilter';
import {
  generateProfitAndLoss,
  generateBalanceSheet,
  generateCashFlowStatement,
  generateDaybook,
  generateTrialBalance,
  generateGeneralLedger,
  generateItemProfitability,
} from '../../src/services/accounting/financialReports';
import {
  createChequeBounceJournalEntry,
  createFundTransferJournalEntry,
  createManualJournalEntry,
  createReversalJournalEntry,
  validateJournalEntry,
} from '../../src/services/accounting/journalEngine';
import { generateDefaultAccounts } from '../../src/services/accounting/chartOfAccounts';
import { buildGstr1Report } from '../../src/services/gst/gstr1Engine';
import { buildGstr3bReport } from '../../src/services/gst/gstr3bEngine';
import { generateStandardPeriods, canPostToDate, getFinancialYearName } from '../../src/services/accounting/periodService';
import { canTransitionChequeStatus } from '../../src/services/banking/chequeService';
import { validateFundTransfer } from '../../src/services/banking/fundTransferService';
import { parseCSVStatement } from '../../src/services/banking/statementImportService';
import {
  extractBankBookTransactions,
  autoMatchBankTransactions,
} from '../../src/services/banking/reconciliationService';
import { validateBatch, getNearExpiryBatches } from '../../src/services/inventory/batchService';
import { computeReceivablesPayablesAgeing } from '../../src/services/banking/ageingService';
import { computeHierarchicalAgeingReport } from '../../src/services/accounting/hierarchicalLedger';
import { convertToCSV } from '../../src/utils/exportHelpers';
import type {
  Expense,
  Invoice,
  Item,
  Party,
  StockMovement,
  Warehouse,
  ProductBatch,
  StockTransfer,
  StockAdjustment,
} from '../../src/types';
import type {
  Account,
  AccountingPeriod,
  JournalEntry,
  JournalLine,
  ManualJournalInput,
  PaymentVoucher,
} from '../../src/types/accounting';
import type {
  BankAccount,
  BankReconciliation,
  BankStatementImport,
  BankStatementLine,
  CashAccount,
  ChequeRecord,
  ChequeStatus,
  FundTransfer,
} from '../../src/types/banking';

export class ParityError extends Error {
  public readonly code: string;
  public readonly statusCode: number;
  public readonly details?: any;

  constructor(message: string, code: string, statusCode = 400, details?: any) {
    super(message);
    this.name = 'ParityError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export type ReportCategory =
  | 'pnl'
  | 'balance_sheet'
  | 'cash_flow'
  | 'daybook'
  | 'trial'
  | 'general_ledger'
  | 'profitability'
  | 'tax'
  | 'hierarchy_ageing'
  | 'registers';

export interface ReportFilterParams {
  dateFrom?: string;
  dateTo?: string;
  preset?: string;
  accountId?: string;
  partyId?: string;
  branchId?: string;
  warehouseId?: string;
  groupBy?: 'root_customer' | 'branch';
  registerType?: 'sales' | 'purchase' | 'expenses';
  asOfDate?: string;
}

export interface ParityStore {
  getBusinessProfile(businessId: string): Promise<{ name: string; state: string; gstin: string; inventoryConfig?: any } | null>;
  listWarehouses(businessId: string): Promise<Warehouse[]>;
  upsertWarehouse(businessId: string, wh: Warehouse): Promise<Warehouse>;
  listBatches(businessId: string): Promise<ProductBatch[]>;
  upsertBatch(businessId: string, batch: ProductBatch): Promise<ProductBatch>;
  listStockTransfers(businessId: string): Promise<StockTransfer[]>;
  upsertStockTransfer(businessId: string, transfer: StockTransfer): Promise<StockTransfer>;
  listStockAdjustments(businessId: string): Promise<StockAdjustment[]>;
  listStockMovements(businessId: string): Promise<StockMovement[]>;
  saveStockMovement(businessId: string, movement: StockMovement): Promise<StockMovement>;
  listItems(businessId: string): Promise<Item[]>;
  upsertItem(businessId: string, item: Item): Promise<Item>;
  listParties(businessId: string): Promise<Party[]>;
  listInvoices(businessId: string): Promise<Invoice[]>;
  saveInvoice(businessId: string, invoice: Invoice): Promise<Invoice>;
  listExpenses(businessId: string): Promise<Expense[]>;
  listPaymentVouchers(businessId: string): Promise<PaymentVoucher[]>;
  savePaymentVoucher(businessId: string, voucher: PaymentVoucher): Promise<PaymentVoucher>;

  listBankAccounts(businessId: string): Promise<BankAccount[]>;
  upsertBankAccount(businessId: string, acc: BankAccount): Promise<BankAccount>;
  listCashAccounts(businessId: string): Promise<CashAccount[]>;
  upsertCashAccount(businessId: string, acc: CashAccount): Promise<CashAccount>;
  listCheques(businessId: string): Promise<ChequeRecord[]>;
  upsertCheque(businessId: string, chq: ChequeRecord): Promise<ChequeRecord>;
  listFundTransfers(businessId: string): Promise<FundTransfer[]>;
  upsertFundTransfer(businessId: string, trf: FundTransfer): Promise<FundTransfer>;
  listStatements(businessId: string): Promise<BankStatementImport[]>;
  saveStatement(businessId: string, stmt: BankStatementImport): Promise<BankStatementImport>;
  listStatementLines(businessId: string, bankAccountId?: string): Promise<BankStatementLine[]>;
  saveStatementLines(businessId: string, lines: BankStatementLine[]): Promise<BankStatementLine[]>;
  updateStatementLine(businessId: string, line: BankStatementLine): Promise<BankStatementLine>;
  listReconciliations(businessId: string, bankAccountId?: string): Promise<BankReconciliation[]>;
  saveReconciliation(businessId: string, rec: BankReconciliation): Promise<BankReconciliation>;

  listAccounts(businessId: string): Promise<Account[]>;
  upsertAccount(businessId: string, account: Account): Promise<Account>;
  listJournalEntries(businessId: string): Promise<JournalEntry[]>;
  saveJournalEntry(businessId: string, entry: JournalEntry): Promise<JournalEntry>;
  listAccountingPeriods(businessId: string): Promise<AccountingPeriod[]>;
  upsertAccountingPeriod(businessId: string, period: AccountingPeriod): Promise<AccountingPeriod>;

  logAudit(businessId: string, userId: string, action: string, entityType: string, entityId: string, details: any): Promise<void>;
}

/**
 * Shared Pure Store Implementation for Automated Testing & Verification
 */
export class InMemoryParityStore implements ParityStore {
  public profiles = new Map<string, { name: string; state: string; gstin: string; inventoryConfig?: any }>();
  public warehouses = new Map<string, Warehouse[]>();
  public batches = new Map<string, ProductBatch[]>();
  public transfers = new Map<string, StockTransfer[]>();
  public adjustments = new Map<string, StockAdjustment[]>();
  public movements = new Map<string, StockMovement[]>();
  public items = new Map<string, Item[]>();
  public parties = new Map<string, Party[]>();
  public invoices = new Map<string, Invoice[]>();
  public expenses = new Map<string, Expense[]>();
  public vouchers = new Map<string, PaymentVoucher[]>();
  public bankAccounts = new Map<string, BankAccount[]>();
  public cashAccounts = new Map<string, CashAccount[]>();
  public cheques = new Map<string, ChequeRecord[]>();
  public fundTransfers = new Map<string, FundTransfer[]>();
  public statements = new Map<string, BankStatementImport[]>();
  public statementLines = new Map<string, BankStatementLine[]>();
  public reconciliations = new Map<string, BankReconciliation[]>();
  public accounts = new Map<string, Account[]>();
  public journals = new Map<string, JournalEntry[]>();
  public periods = new Map<string, AccountingPeriod[]>();
  public auditEvents: Array<{ businessId: string; userId: string; action: string; entityType: string; entityId: string; details: any; timestamp: string }> = [];

  private upsertList<T extends { id: string }>(map: Map<string, T[]>, bizId: string, rec: T): T {
    const arr = [...(map.get(bizId) || [])];
    const idx = arr.findIndex(r => r.id === rec.id);
    if (idx >= 0) arr[idx] = { ...rec };
    else arr.unshift({ ...rec });
    map.set(bizId, arr);
    return rec;
  }

  async getBusinessProfile(bizId: string) {
    return this.profiles.get(bizId) || { name: 'My Business', state: 'Maharashtra', gstin: '', inventoryConfig: { allowNegativeStock: false, nearExpiryDays: 30 } };
  }
  async listWarehouses(bizId: string) { return [...(this.warehouses.get(bizId) || [])]; }
  async upsertWarehouse(bizId: string, wh: Warehouse) { return this.upsertList(this.warehouses, bizId, wh); }
  async listBatches(bizId: string) { return [...(this.batches.get(bizId) || [])]; }
  async upsertBatch(bizId: string, batch: ProductBatch) { return this.upsertList(this.batches, bizId, batch); }
  async listStockTransfers(bizId: string) { return [...(this.transfers.get(bizId) || [])]; }
  async upsertStockTransfer(bizId: string, t: StockTransfer) { return this.upsertList(this.transfers, bizId, t); }
  async listStockAdjustments(bizId: string) { return [...(this.adjustments.get(bizId) || [])]; }
  async listStockMovements(bizId: string) { return [...(this.movements.get(bizId) || [])]; }
  async saveStockMovement(bizId: string, m: StockMovement) { return this.upsertList(this.movements, bizId, m); }
  async listItems(bizId: string) { return [...(this.items.get(bizId) || [])]; }
  async upsertItem(bizId: string, i: Item) { return this.upsertList(this.items, bizId, i); }
  async listParties(bizId: string) { return [...(this.parties.get(bizId) || [])]; }
  async listInvoices(bizId: string) { return [...(this.invoices.get(bizId) || [])]; }
  async saveInvoice(bizId: string, inv: Invoice) { return this.upsertList(this.invoices, bizId, inv); }
  async listExpenses(bizId: string) { return [...(this.expenses.get(bizId) || [])]; }
  async listPaymentVouchers(bizId: string) { return [...(this.vouchers.get(bizId) || [])]; }
  async savePaymentVoucher(bizId: string, v: PaymentVoucher) { return this.upsertList(this.vouchers, bizId, v); }
  async listBankAccounts(bizId: string) { return [...(this.bankAccounts.get(bizId) || [])]; }
  async upsertBankAccount(bizId: string, a: BankAccount) { return this.upsertList(this.bankAccounts, bizId, a); }
  async listCashAccounts(bizId: string) { return [...(this.cashAccounts.get(bizId) || [])]; }
  async upsertCashAccount(bizId: string, a: CashAccount) { return this.upsertList(this.cashAccounts, bizId, a); }
  async listCheques(bizId: string) { return [...(this.cheques.get(bizId) || [])]; }
  async upsertCheque(bizId: string, c: ChequeRecord) { return this.upsertList(this.cheques, bizId, c); }
  async listFundTransfers(bizId: string) { return [...(this.fundTransfers.get(bizId) || [])]; }
  async upsertFundTransfer(bizId: string, trf: FundTransfer) { return this.upsertList(this.fundTransfers, bizId, trf); }
  async listStatements(bizId: string) { return [...(this.statements.get(bizId) || [])]; }
  async saveStatement(bizId: string, s: BankStatementImport) { return this.upsertList(this.statements, bizId, s); }
  async listStatementLines(bizId: string, bankAccountId?: string) {
    const all = [...(this.statementLines.get(bizId) || [])];
    return bankAccountId ? all.filter(l => l.bankAccountId === bankAccountId) : all;
  }
  async saveStatementLines(bizId: string, lines: BankStatementLine[]) {
    for (const l of lines) this.upsertList(this.statementLines, bizId, l);
    return lines;
  }
  async updateStatementLine(bizId: string, line: BankStatementLine) { return this.upsertList(this.statementLines, bizId, line); }
  async listReconciliations(bizId: string, bankAccountId?: string) {
    const all = [...(this.reconciliations.get(bizId) || [])];
    return bankAccountId ? all.filter(r => r.bankAccountId === bankAccountId) : all;
  }
  async saveReconciliation(bizId: string, rec: BankReconciliation) { return this.upsertList(this.reconciliations, bizId, rec); }
  async listAccounts(bizId: string) {
    const cur = this.accounts.get(bizId);
    if (cur && cur.length > 0) return [...cur];
    const seeded = generateDefaultAccounts(bizId);
    this.accounts.set(bizId, seeded);
    return [...seeded];
  }
  async upsertAccount(bizId: string, a: Account) { return this.upsertList(this.accounts, bizId, a); }
  async listJournalEntries(bizId: string) { return [...(this.journals.get(bizId) || [])]; }
  async saveJournalEntry(bizId: string, e: JournalEntry) { return this.upsertList(this.journals, bizId, e); }
  async listAccountingPeriods(bizId: string) { return [...(this.periods.get(bizId) || [])]; }
  async upsertAccountingPeriod(bizId: string, p: AccountingPeriod) { return this.upsertList(this.periods, bizId, p); }
  async logAudit(businessId: string, userId: string, action: string, entityType: string, entityId: string, details: any) {
    this.auditEvents.push({ businessId, userId, action, entityType, entityId, details, timestamp: new Date().toISOString() });
  }
}

/**
 * Production Supabase PostgreSQL Parity Store
 */
export class SupabaseParityStore implements ParityStore {
  private async upsertWithFallback(table: string, extendedRow: Record<string, any> | Record<string, any>[], baseRow: Record<string, any> | Record<string, any>[]) {
    const admin = getSupabaseAdmin();
    let { error } = await admin.from(table).upsert(extendedRow);
    if (error && (error.code === '42703' || error.code === 'PGRST204' || String(error.message || '').includes('column'))) {
      const retry = await admin.from(table).upsert(baseRow);
      error = retry.error;
    }
    if (error) throw new ParityError(error.message, 'DB_ERROR', 500);
  }

  public async getBusinessProfile(businessId: string) {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('businesses')
      .select('name, trade_name, state, gstin, inventory_config')
      .eq('id', businessId)
      .maybeSingle();
    if (error) throw new ParityError(error.message, 'DB_ERROR', 500);
    if (!data) return null;
    return {
      name: String(data.trade_name || data.name || 'My Business'),
      state: String(data.state || 'Maharashtra'),
      gstin: String(data.gstin || ''),
      inventoryConfig: data.inventory_config || {},
    };
  }

  public async listWarehouses(businessId: string): Promise<Warehouse[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('warehouses')
      .select('*')
      .eq('business_id', businessId)
      .order('created_at', { ascending: true });
    if (error) throw new ParityError(error.message, 'DB_ERROR', 500);
    return (data || []).map((w: any) => ({
      id: String(w.id),
      businessId: String(w.business_id),
      name: String(w.name),
      code: String(w.code),
      address: w.address || undefined,
      contactNumber: w.contact_number || undefined,
      isDefault: Boolean(w.is_default),
      isActive: w.is_active !== false,
      createdAt: String(w.created_at || new Date().toISOString()),
      updatedAt: w.updated_at || undefined,
    }));
  }

  public async upsertWarehouse(businessId: string, wh: Warehouse): Promise<Warehouse> {
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('warehouses').upsert({
      id: wh.id,
      business_id: businessId,
      name: wh.name,
      code: wh.code,
      address: wh.address || null,
      contact_number: wh.contactNumber || null,
      is_default: Boolean(wh.isDefault),
      is_active: wh.isActive !== false,
      updated_at: new Date().toISOString(),
    });
    if (error) throw new ParityError(error.message, 'DB_ERROR', 500);
    return wh;
  }

  public async listBatches(businessId: string): Promise<ProductBatch[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('product_batches')
      .select('*')
      .eq('business_id', businessId)
      .order('expiry_date', { ascending: true });
    if (error) throw new ParityError(error.message, 'DB_ERROR', 500);
    return (data || []).map((b: any) => ({
      id: String(b.id),
      businessId: String(b.business_id),
      productId: String(b.product_id),
      warehouseId: String(b.warehouse_id || 'wh_default'),
      batchNumber: String(b.batch_number),
      manufacturingDate: b.manufacturing_date || undefined,
      expiryDate: String(b.expiry_date || '2099-12-31'),
      purchaseReference: b.purchase_reference || undefined,
      quantityReceived: Number(b.quantity_received ?? b.qty ?? 0),
      remainingQuantity: Number(b.remaining_quantity ?? b.qty ?? 0),
      unitCost: Number(b.unit_cost || 0),
      mrp: b.mrp !== null && b.mrp !== undefined ? Number(b.mrp) : undefined,
      createdAt: String(b.created_at || new Date().toISOString()),
      updatedAt: b.updated_at || undefined,
    }));
  }

  public async resolveOrCreateWarehouse(
    businessId: string,
    preferredId?: string | null
  ): Promise<{ id: string; name: string }> {
    const admin = getSupabaseAdmin();
    const { data: existing, error: listErr } = await admin
      .from('warehouses')
      .select('id, name, is_default, is_active')
      .eq('business_id', businessId);

    if (!listErr && Array.isArray(existing) && existing.length > 0) {
      if (preferredId && preferredId !== 'wh_default') {
        const match = existing.find((w: any) => String(w.id) === String(preferredId));
        if (match) {
          return { id: String(match.id), name: String(match.name || 'Main Godown') };
        }
      }
      const def =
        existing.find((w: any) => w.is_default && w.is_active !== false) ||
        existing.find((w: any) => w.is_active !== false) ||
        existing[0];
      if (def) {
        return { id: String(def.id), name: String(def.name || 'Main Godown') };
      }
    }

    const cleanBiz = String(businessId).replace(/[^a-zA-Z0-9]/g, '').slice(0, 12) || 'biz';
    const defaultId = `wh_${cleanBiz}_main`;
    const { error: upsertErr } = await admin
      .from('warehouses')
      .upsert(
        {
          id: defaultId,
          business_id: businessId,
          name: 'Main Godown',
          code: 'MAIN',
          address: 'Primary Location',
          is_default: true,
          is_active: true,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'id' }
      );

    if (upsertErr) {
      const { data: retryRows } = await admin
        .from('warehouses')
        .select('id, name')
        .eq('business_id', businessId)
        .limit(1);
      if (retryRows && retryRows.length > 0) {
        return { id: String(retryRows[0].id), name: String(retryRows[0].name || 'Main Godown') };
      }
      throw new ParityError(upsertErr.message, 'DB_ERROR', 500);
    }

    return { id: defaultId, name: 'Main Godown' };
  }

  public async upsertBatch(businessId: string, batch: ProductBatch): Promise<ProductBatch> {
    const resolvedWh = await this.resolveOrCreateWarehouse(businessId, batch.warehouseId);
    batch.warehouseId = resolvedWh.id;
    const ext = {
      id: batch.id,
      business_id: businessId,
      product_id: batch.productId,
      warehouse_id: resolvedWh.id,
      batch_number: batch.batchNumber,
      manufacturing_date: batch.manufacturingDate || null,
      expiry_date: batch.expiryDate,
      purchase_reference: batch.purchaseReference || null,
      quantity: Number(batch.remainingQuantity || 0),
      quantity_received: Number(batch.quantityReceived || 0),
      remaining_quantity: Number(batch.remainingQuantity || 0),
      unit_cost: Number(batch.unitCost || 0),
      mrp: batch.mrp ?? null,
      is_active: true,
      updated_at: new Date().toISOString(),
    };
    const base = {
      id: batch.id,
      business_id: businessId,
      product_id: batch.productId,
      batch_number: batch.batchNumber,
      manufacturing_date: batch.manufacturingDate || null,
      expiry_date: batch.expiryDate,
      quantity: Number(batch.remainingQuantity || 0),
      unit_cost: Number(batch.unitCost || 0),
      mrp: batch.mrp ?? null,
    };
    await this.upsertWithFallback('product_batches', ext, base);
    return batch;
  }

  public async listStockTransfers(businessId: string): Promise<StockTransfer[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('stock_transfers')
      .select('*')
      .eq('business_id', businessId)
      .order('created_at', { ascending: false });
    if (error) throw new ParityError(error.message, 'DB_ERROR', 500);
    return (data || []).map((t: any) => ({
      id: String(t.id),
      businessId: String(t.business_id),
      transferNumber: String(t.transfer_number || t.id),
      date: String(t.date || new Date().toISOString().slice(0, 10)),
      sourceWarehouseId: String(t.source_warehouse_id),
      sourceWarehouseName: t.source_warehouse_name || undefined,
      destinationWarehouseId: String(t.destination_warehouse_id),
      destinationWarehouseName: t.destination_warehouse_name || undefined,
      status: (t.status || 'completed') as StockTransfer['status'],
      notes: t.notes || undefined,
      lines: Array.isArray(t.lines) ? t.lines : Array.isArray(t.items) ? t.items : [],
      createdAt: String(t.created_at || new Date().toISOString()),
    }));
  }

  public async upsertStockTransfer(businessId: string, trf: StockTransfer): Promise<StockTransfer> {
    const ext = {
      id: trf.id,
      business_id: businessId,
      transfer_number: trf.transferNumber,
      date: trf.date,
      source_warehouse_id: trf.sourceWarehouseId,
      source_warehouse_name: trf.sourceWarehouseName || null,
      destination_warehouse_id: trf.destinationWarehouseId,
      destination_warehouse_name: trf.destinationWarehouseName || null,
      status: trf.status,
      notes: trf.notes || null,
      items: trf.lines,
      lines: trf.lines,
      updated_at: new Date().toISOString(),
    };
    const base = {
      id: trf.id,
      business_id: businessId,
      transfer_number: trf.transferNumber,
      date: trf.date,
      source_warehouse_id: trf.sourceWarehouseId,
      destination_warehouse_id: trf.destinationWarehouseId,
      status: trf.status,
      items: trf.lines,
      notes: trf.notes || null,
    };
    await this.upsertWithFallback('stock_transfers', ext, base);
    return trf;
  }

  public async listStockAdjustments(businessId: string): Promise<StockAdjustment[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('stock_adjustments')
      .select('*')
      .eq('business_id', businessId)
      .order('created_at', { ascending: false });
    if (error) return [];
    return (data || []).map((a: any) => ({
      id: String(a.id),
      businessId: String(a.business_id),
      adjustmentNumber: String(a.adjustment_number || a.id),
      date: String(a.date),
      warehouseId: String(a.warehouse_id || 'wh_default'),
      status: (a.status || 'posted') as StockAdjustment['status'],
      narration: a.narration || undefined,
      lines: Array.isArray(a.lines) ? a.lines : [],
      totalAdjustmentValue: Number(a.total_adjustment_value || 0),
      createdAt: String(a.created_at || new Date().toISOString()),
    }));
  }

  public async listStockMovements(businessId: string): Promise<StockMovement[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('stock_movements')
      .select('*')
      .eq('business_id', businessId)
      .order('created_at', { ascending: false });
    if (error) throw new ParityError(error.message, 'DB_ERROR', 500);
    return (data || []).map((m: any) => ({
      id: String(m.id),
      businessId: String(m.business_id),
      productId: String(m.product_id),
      productName: String(m.product_name || 'Item'),
      sku: m.sku || undefined,
      warehouseId: String(m.warehouse_id || 'wh_default'),
      warehouseName: m.warehouse_name || undefined,
      movementType: m.movement_type as StockMovement['movementType'],
      quantityIn: Number(m.quantity_in || 0),
      quantityOut: Number(m.quantity_out || 0),
      quantityChange: Number(m.quantity_change || 0),
      runningBalance: m.running_balance !== null && m.running_balance !== undefined ? Number(m.running_balance) : undefined,
      unitCost: Number(m.unit_cost || 0),
      totalCost: Number(m.total_cost || 0),
      date: String(m.date || new Date().toISOString().slice(0, 10)),
      referenceType: m.reference_type || 'manual',
      referenceId: m.reference_id || undefined,
      referenceNumber: m.reference_number || undefined,
      batchId: m.batch_id || undefined,
      batchNumber: m.batch_number || undefined,
      notes: m.notes || undefined,
      createdAt: String(m.created_at || new Date().toISOString()),
    }));
  }

  public async saveStockMovement(businessId: string, m: StockMovement): Promise<StockMovement> {
    const resolvedWh = await this.resolveOrCreateWarehouse(businessId, m.warehouseId);
    m.warehouseId = resolvedWh.id;
    m.warehouseName = m.warehouseName || resolvedWh.name;
    const base = {
      id: m.id,
      business_id: businessId,
      product_id: m.productId,
      product_name: m.productName,
      sku: m.sku || null,
      warehouse_id: resolvedWh.id,
      warehouse_name: m.warehouseName || null,
      movement_type: m.movementType,
      quantity_in: Number(m.quantityIn || 0),
      quantity_out: Number(m.quantityOut || 0),
      quantity_change: Number(m.quantityChange || 0),
      running_balance: m.runningBalance ?? null,
      unit_cost: Number(m.unitCost || 0),
      total_cost: Number(m.totalCost || 0),
      reference_type: m.referenceType,
      reference_id: m.referenceId || '',
      reference_number: m.referenceNumber || null,
      batch_number: m.batchNumber || null,
      notes: m.notes || null,
    };
    const ext = { ...base, date: m.date, batch_id: m.batchId || null };
    await this.upsertWithFallback('stock_movements', ext, base);
    return m;
  }

  public async listItems(businessId: string): Promise<Item[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.from('items').select('*').eq('business_id', businessId);
    if (error) throw new ParityError(error.message, 'DB_ERROR', 500);
    return (data || []).map((i: any) => ({
      id: String(i.id),
      name: String(i.name),
      itemType: i.item_type === 'service' ? 'service' : 'goods',
      hsnCode: i.hsn_code ? String(i.hsn_code) : '',
      sacCode: i.sac_code ? String(i.sac_code) : undefined,
      classificationDescription: i.classification_description || null,
      unit: String(i.unit || 'PCS'),
      unitPrice: Number(i.unit_price || 0),
      purchasePrice: Number(i.purchase_price || 0),
      costPrice: Number(i.cost_price || i.purchase_price || 0),
      mrp: Number(i.mrp || 0),
      gstRate: Number(i.gst_rate || 0),
      stockQty: Number(i.stock_qty || 0),
      sku: i.sku || undefined,
      barcode: i.barcode || undefined,
      category: i.category || undefined,
      reorderLevel: Number(i.reorder_level ?? 5),
      isActive: i.is_active !== false,
    }));
  }

  public async upsertItem(businessId: string, item: Item): Promise<Item> {
    const admin = getSupabaseAdmin();
    const { error } = await admin
      .from('items')
      .update({ stock_qty: Number(item.stockQty || 0) })
      .eq('id', item.id)
      .eq('business_id', businessId);
    if (error) throw new ParityError(error.message, 'DB_ERROR', 500);
    return item;
  }

  public async listParties(businessId: string): Promise<Party[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.from('parties').select('*').eq('business_id', businessId);
    if (error) throw new ParityError(error.message, 'DB_ERROR', 500);
    return (data || []).map((p: any) => ({
      id: String(p.id),
      name: String(p.name),
      phone: String(p.phone || ''),
      email: p.email || undefined,
      gstin: p.gstin || undefined,
      billingAddress: String(p.billing_address || ''),
      shippingAddress: p.shipping_address || undefined,
      state: String(p.state || 'Maharashtra'),
      type: p.type === 'supplier' ? 'supplier' : 'customer',
      outstandingBalance: Number(p.outstanding_balance || 0),
      openingBalance: Number(p.opening_balance || 0),
      openingBalanceType: p.opening_balance_type === 'credit' ? 'credit' : 'debit',
    }));
  }

  public async listInvoices(businessId: string): Promise<Invoice[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('invoices')
      .select('*, invoice_items(*)')
      .eq('business_id', businessId)
      .order('date', { ascending: false });
    if (error) throw new ParityError(error.message, 'DB_ERROR', 500);
    return (data || []).map((inv: any) => ({
      id: String(inv.id),
      invoiceNumber: String(inv.invoice_number),
      type: inv.type,
      invoiceMode:
        inv.invoice_mode === 'non_inventory' || inv.invoice_mode === 'inventory_linked'
          ? inv.invoice_mode
          : undefined,
      warehouseId: inv.warehouse_id || undefined,
      warehouseName: inv.warehouse_name || undefined,
      date: String(inv.date),
      dueDate: String(inv.due_date || inv.date),
      partyId: String(inv.party_id || ''),
      partyType: inv.party_type === 'supplier' ? 'supplier' : 'customer',
      items: (inv.invoice_items || []).map((l: any) => ({
        id: String(l.id),
        itemId: String(l.item_id || ''),
        name: String(l.name),
        itemType: l.item_type === 'service' ? 'service' : 'goods',
        hsnCode: String(l.hsn_code || ''),
        sacCode: l.sac_code || undefined,
        qty: Number(l.qty || 0),
        unit: String(l.unit || 'PCS'),
        unitPrice: Number(l.unit_price || 0),
        discount: Number(l.discount || 0),
        discountType: 'fixed',
        taxableValue: Number(l.taxable_value || 0),
        gstRate: Number(l.gst_rate || 0),
        cgst: Number(l.cgst || 0),
        sgst: Number(l.sgst || 0),
        igst: Number(l.igst || 0),
        total: Number(l.total || 0),
      })),
      subtotal: Number(inv.subtotal || 0),
      discount: Number(inv.discount || 0),
      taxableAmount: Number(inv.taxable_amount || 0),
      cgst: Number(inv.cgst || 0),
      sgst: Number(inv.sgst || 0),
      igst: Number(inv.igst || 0),
      cess: Number(inv.cess || 0),
      roundOff: Number(inv.round_off || 0),
      grandTotal: Number(inv.grand_total || 0),
      amountInWords: String(inv.amount_in_words || ''),
      paymentMode: inv.payment_mode || 'Cash',
      amountReceived: Number(inv.amount_received || 0),
      balanceDue: Number(inv.balance_due || 0),
      paymentStatus: inv.payment_status || 'Unpaid',
      status: inv.status || 'Active',
      deleted: Boolean(inv.deleted),
      branchId: inv.branch_id || undefined,
      parentPartyIdSnapshot: inv.parent_party_id_snapshot || undefined,
      createdAt: String(inv.created_at || new Date().toISOString()),
      updatedAt: String(inv.updated_at || new Date().toISOString()),
      auditTrail: [],
    }));
  }

  public async saveInvoice(businessId: string, inv: Invoice): Promise<Invoice> {
    const admin = getSupabaseAdmin();
    const { error } = await admin
      .from('invoices')
      .update({
        amount_received: Number(inv.amountReceived || 0),
        balance_due: Number(inv.balanceDue || 0),
        payment_status: inv.paymentStatus,
        updated_at: new Date().toISOString(),
      })
      .eq('id', inv.id)
      .eq('business_id', businessId);
    if (error) throw new ParityError(error.message, 'DB_ERROR', 500);
    return inv;
  }

  public async listExpenses(businessId: string): Promise<Expense[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.from('expenses').select('*').eq('business_id', businessId);
    if (error) throw new ParityError(error.message, 'DB_ERROR', 500);
    return (data || []).map((e: any) => ({
      id: String(e.id),
      businessId: String(e.business_id || businessId),
      date: String(e.date),
      category: e.category || 'Others',
      amount: Number(e.amount || 0),
      paymentMode: e.payment_mode || 'Cash',
      vendorName: e.vendor_name || '',
      description: String(e.description || e.notes || ''),
      receiptUrl: e.receipt_url || e.attachment_url || undefined,
      gstAmount: Number(e.gst_amount || 0),
      vendorGstin: e.vendor_gstin || undefined,
      createdAt: String(e.created_at || new Date().toISOString()),
    }));
  }

  public async listPaymentVouchers(businessId: string): Promise<PaymentVoucher[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('payment_vouchers')
      .select('*, payment_allocations(*)')
      .eq('business_id', businessId)
      .order('date', { ascending: false });
    if (error) throw new ParityError(error.message, 'DB_ERROR', 500);
    return (data || []).map((v: any) => ({
      id: String(v.id),
      businessId: String(v.business_id),
      voucherNumber: String(v.voucher_number),
      type: v.type === 'payment_out' ? 'payment_out' : 'payment_in',
      partyId: v.party_id || undefined,
      partyName: v.party_name || undefined,
      branchId: v.branch_id || undefined,
      parentPartyIdSnapshot: v.parent_party_id_snapshot || undefined,
      date: String(v.date),
      paymentMode: v.payment_mode || 'Cash',
      accountId: v.account_id || undefined,
      amount: Number(v.amount || 0),
      unallocatedAmount: Number(v.unallocated_amount || 0),
      referenceNumber: v.reference_number || undefined,
      notes: v.notes || undefined,
      allocations: (v.payment_allocations || []).map((a: any) => ({
        id: String(a.id),
        voucherId: String(a.voucher_id),
        invoiceId: String(a.invoice_id),
        invoiceNumber: String(a.invoice_number || ''),
        amount: Number(a.amount || 0),
      })),
      journalEntryId: String(v.journal_entry_id || ''),
      status: v.status || 'completed',
      createdAt: String(v.created_at || new Date().toISOString()),
    }));
  }

  public async savePaymentVoucher(businessId: string, v: PaymentVoucher): Promise<PaymentVoucher> {
    const admin = getSupabaseAdmin();
    const base = {
      id: v.id,
      business_id: businessId,
      voucher_number: v.voucherNumber,
      type: v.type,
      party_id: v.partyId || '',
      date: v.date,
      payment_mode: v.paymentMode,
      account_id: v.accountId || '1010',
      amount: Number(v.amount || 0),
      reference_number: v.referenceNumber || null,
      notes: v.notes || null,
      status: v.status,
    };
    const ext = {
      ...base,
      party_name: v.partyName || null,
      unallocated_amount: Number(v.unallocatedAmount || 0),
      journal_entry_id: v.journalEntryId || null,
    };
    await this.upsertWithFallback('payment_vouchers', ext, base);
    if (v.allocations && v.allocations.length > 0) {
      await admin.from('payment_allocations').upsert(
        v.allocations.map((a) => ({
          id: a.id,
          voucher_id: v.id,
          business_id: businessId,
          invoice_id: a.invoiceId,
          amount: a.amount,
        }))
      );
    }
    return v;
  }

  public async listBankAccounts(businessId: string): Promise<BankAccount[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.from('bank_accounts').select('*').eq('business_id', businessId);
    if (error) throw new ParityError(error.message, 'DB_ERROR', 500);
    return (data || []).map((b: any) => ({
      id: String(b.id),
      businessId: String(b.business_id),
      accountName: String(b.account_name),
      bankName: String(b.bank_name),
      accountHolderName: b.account_holder_name || undefined,
      accountNumber: String(b.account_number),
      ifscCode: b.ifsc_code || undefined,
      branchName: b.branch_name || undefined,
      accountType: b.account_type || 'current',
      openingBalance: Number(b.opening_balance || 0),
      currentBalance: Number(b.current_balance || 0),
      overdraftLimit: Number(b.overdraft_limit || 0),
      linkedAccountId: b.linked_account_id || undefined,
      upiId: b.upi_id || undefined,
      isDefault: Boolean(b.is_default),
      isActive: b.is_active !== false,
      createdAt: String(b.created_at || new Date().toISOString()),
    }));
  }

  public async upsertBankAccount(businessId: string, acc: BankAccount): Promise<BankAccount> {
    const base = {
      id: acc.id,
      business_id: businessId,
      account_name: acc.accountName,
      bank_name: acc.bankName,
      account_holder_name: acc.accountHolderName || null,
      account_number: acc.accountNumber,
      ifsc_code: acc.ifscCode || null,
      branch_name: acc.branchName || null,
      account_type: acc.accountType || 'current',
      opening_balance: Number(acc.openingBalance || 0),
      current_balance: Number(acc.currentBalance || 0),
      overdraft_limit: Number(acc.overdraftLimit || 0),
      upi_id: acc.upiId || null,
      is_default: Boolean(acc.isDefault),
      is_active: acc.isActive !== false,
      updated_at: new Date().toISOString(),
    };
    const ext = {
      ...base,
      linked_account_id: acc.linkedAccountId || null,
    };
    await this.upsertWithFallback('bank_accounts', ext, base);
    return acc;
  }

  public async listCashAccounts(businessId: string): Promise<CashAccount[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.from('cash_accounts').select('*').eq('business_id', businessId);
    if (error) throw new ParityError(error.message, 'DB_ERROR', 500);
    return (data || []).map((c: any) => ({
      id: String(c.id),
      businessId: String(c.business_id),
      accountName: String(c.account_name || c.name || 'Cash'),
      name: String(c.account_name || c.name || 'Cash'),
      accountType: c.account_type || 'main_cash',
      openingBalance: Number(c.opening_balance || 0),
      currentBalance: Number(c.current_balance || 0),
      linkedAccountId: c.linked_account_id || undefined,
      isDefault: Boolean(c.is_default),
      isActive: c.is_active !== false,
      createdAt: String(c.created_at || new Date().toISOString()),
    }));
  }

  public async upsertCashAccount(businessId: string, acc: CashAccount): Promise<CashAccount> {
    const label = acc.accountName || acc.name || 'Main Cash';
    const mappedType = acc.accountType === 'petty_cash' ? 'petty_cash' : 'main_cash';
    const base = {
      id: acc.id,
      business_id: businessId,
      name: label,
      account_type: mappedType,
      opening_balance: Number(acc.openingBalance || 0),
      current_balance: Number(acc.currentBalance || 0),
      is_default: Boolean(acc.isDefault),
      is_active: acc.isActive !== false,
      updated_at: new Date().toISOString(),
    };
    const ext = { ...base, account_name: label, linked_account_id: acc.linkedAccountId || null };
    await this.upsertWithFallback('cash_accounts', ext, base);
    return acc;
  }

  public async listCheques(businessId: string): Promise<ChequeRecord[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('cheque_records')
      .select('*')
      .eq('business_id', businessId)
      .order('cheque_date', { ascending: false });
    if (error) throw new ParityError(error.message, 'DB_ERROR', 500);
    return (data || []).map((c: any) => ({
      id: String(c.id),
      businessId: String(c.business_id),
      chequeNumber: String(c.cheque_number),
      chequeDate: String(c.cheque_date),
      amount: Number(c.amount || 0),
      partyId: c.party_id || undefined,
      partyName: String(c.party_name || c.party_id || 'Party'),
      type: (c.cheque_type || c.type) === 'issued' ? 'issued' : 'received',
      chequeType: (c.cheque_type || c.type) === 'issued' ? 'issued' : 'received',
      bankName: String(c.bank_name || ''),
      bankAccountId: c.bank_account_id || undefined,
      depositDate: c.deposit_date || undefined,
      clearingDate: c.clearing_date || undefined,
      bounceDate: c.bounce_date || undefined,
      status: (c.status || 'received') as ChequeStatus,
      bounceReason: c.bounce_reason || undefined,
      bounceCharges: Number(c.bounce_charges || 0),
      bounceJournalId: c.bounce_journal_id || undefined,
      voucherId: c.voucher_id || undefined,
      notes: c.notes || undefined,
      createdAt: String(c.created_at || new Date().toISOString()),
    }));
  }

  public async upsertCheque(businessId: string, c: ChequeRecord): Promise<ChequeRecord> {
    const base = {
      id: c.id,
      business_id: businessId,
      cheque_number: c.chequeNumber,
      cheque_date: c.chequeDate,
      amount: Number(c.amount || 0),
      party_id: c.partyId || c.partyName || 'walkin',
      type: c.type || c.chequeType || 'received',
      bank_name: c.bankName || 'Bank',
      deposit_date: c.depositDate || null,
      clearing_date: c.clearingDate || null,
      status: c.status,
      bounce_reason: c.bounceReason || null,
      bounce_charges: Number(c.bounceCharges || 0),
      voucher_id: c.voucherId || null,
    };
    const ext = {
      ...base,
      party_name: c.partyName,
      cheque_type: c.type || c.chequeType || 'received',
      bank_account_id: c.bankAccountId || null,
      bounce_date: c.bounceDate || null,
      bounce_journal_id: c.bounceJournalId || null,
      notes: c.notes || null,
      updated_at: new Date().toISOString(),
    };
    await this.upsertWithFallback('cheque_records', ext, base);
    return c;
  }

  public async listFundTransfers(businessId: string): Promise<FundTransfer[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('fund_transfers')
      .select('*')
      .eq('business_id', businessId)
      .order('date', { ascending: false });
    if (error) throw new ParityError(error.message, 'DB_ERROR', 500);
    return (data || []).map((t: any) => ({
      id: String(t.id),
      businessId: String(t.business_id),
      transferNumber: String(t.transfer_number),
      date: String(t.date),
      sourceAccountId: String(t.source_account_id),
      sourceAccountType: t.source_account_type === 'cash' ? 'cash' : 'bank',
      sourceAccountName: t.source_account_name || undefined,
      destinationAccountId: String(t.destination_account_id),
      destinationAccountType: t.destination_account_type === 'cash' ? 'cash' : 'bank',
      destinationAccountName: t.destination_account_name || undefined,
      amount: Number(t.amount || 0),
      transferMode: t.transfer_mode || 'internal_transfer',
      referenceNumber: t.reference_number || undefined,
      narration: t.narration || undefined,
      journalEntryId: t.journal_entry_id || undefined,
      status: t.status === 'cancelled' ? 'cancelled' : 'completed',
      cancelledReason: t.cancelled_reason || undefined,
      createdAt: String(t.created_at || new Date().toISOString()),
    }));
  }

  public async upsertFundTransfer(businessId: string, trf: FundTransfer): Promise<FundTransfer> {
    const base = {
      id: trf.id,
      business_id: businessId,
      transfer_number: trf.transferNumber,
      date: trf.date,
      source_account_id: trf.sourceAccountId,
      source_account_type: trf.sourceAccountType,
      destination_account_id: trf.destinationAccountId,
      destination_account_type: trf.destinationAccountType,
      amount: Number(trf.amount || 0),
      transfer_mode: trf.transferMode || 'internal_transfer',
      reference_number: trf.referenceNumber || null,
      narration: trf.narration || null,
      status: trf.status,
    };
    const ext = {
      ...base,
      source_account_name: trf.sourceAccountName || null,
      destination_account_name: trf.destinationAccountName || null,
      journal_entry_id: trf.journalEntryId || null,
      cancelled_reason: trf.cancelledReason || null,
    };
    await this.upsertWithFallback('fund_transfers', ext, base);
    return trf;
  }

  public async listStatements(businessId: string): Promise<BankStatementImport[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('bank_statements')
      .select('*')
      .eq('business_id', businessId)
      .order('imported_at', { ascending: false });
    if (error) throw new ParityError(error.message, 'DB_ERROR', 500);
    return (data || []).map((s: any) => ({
      id: String(s.id),
      businessId: String(s.business_id),
      bankAccountId: String(s.bank_account_id),
      bankAccountName: s.bank_account_name || undefined,
      fileName: String(s.file_name || s.filename || 'statement.csv'),
      fileType: s.file_type || 'csv',
      importDate: String(s.import_date || s.imported_at || new Date().toISOString()),
      importedAt: String(s.imported_at || s.import_date || new Date().toISOString()),
      totalRows: Number(s.total_rows ?? s.total_lines ?? 0),
      importedRowsCount: Number(s.imported_rows_count ?? s.total_lines ?? 0),
      duplicateRowsCount: Number(s.duplicate_rows_count || 0),
      openingBalance: s.opening_balance !== null ? Number(s.opening_balance) : undefined,
      closingBalance: s.closing_balance !== null ? Number(s.closing_balance) : undefined,
      checksum: s.checksum || undefined,
      status: s.status || 'imported',
    }));
  }

  public async saveStatement(businessId: string, s: BankStatementImport): Promise<BankStatementImport> {
    const base = {
      id: s.id,
      business_id: businessId,
      bank_account_id: s.bankAccountId,
      filename: s.fileName,
      total_lines: Number(s.totalRows || 0),
      opening_balance: s.openingBalance ?? null,
      closing_balance: s.closingBalance ?? null,
    };
    const ext = {
      ...base,
      bank_account_name: s.bankAccountName || null,
      file_name: s.fileName,
      file_type: s.fileType || 'csv',
      total_rows: Number(s.totalRows || 0),
      imported_rows_count: Number(s.importedRowsCount || 0),
      duplicate_rows_count: Number(s.duplicateRowsCount || 0),
      checksum: s.checksum || null,
      status: s.status || 'imported',
    };
    await this.upsertWithFallback('bank_statements', ext, base);
    return s;
  }

  public async listStatementLines(businessId: string, bankAccountId?: string): Promise<BankStatementLine[]> {
    const admin = getSupabaseAdmin();
    let q = admin
      .from('bank_statement_lines')
      .select('*')
      .eq('business_id', businessId)
      .order('date', { ascending: false });
    if (bankAccountId) q = q.eq('bank_account_id', bankAccountId);
    const { data, error } = await q;
    if (error) throw new ParityError(error.message, 'DB_ERROR', 500);
    return (data || []).map((l: any) => ({
      id: String(l.id),
      businessId: String(l.business_id),
      statementId: String(l.statement_id),
      importId: String(l.statement_id),
      bankAccountId: String(l.bank_account_id || ''),
      date: String(l.date || l.transaction_date),
      transactionDate: String(l.date || l.transaction_date),
      description: String(l.description || ''),
      referenceNumber: l.reference_number || undefined,
      debit: Number(l.debit ?? l.withdrawal_amount ?? 0),
      withdrawalAmount: Number(l.debit ?? l.withdrawal_amount ?? 0),
      credit: Number(l.credit ?? l.deposit_amount ?? 0),
      depositAmount: Number(l.credit ?? l.deposit_amount ?? 0),
      balance: l.balance !== null && l.balance !== undefined ? Number(l.balance) : l.balance_after !== null && l.balance_after !== undefined ? Number(l.balance_after) : undefined,
      matchedStatus: (l.matched_status || l.status || (l.is_reconciled ? 'matched' : 'unmatched')) as BankStatementLine['matchedStatus'],
      isReconciled: Boolean(l.is_reconciled || l.status === 'matched' || l.status === 'reconciled'),
      matchedVoucherId: l.matched_voucher_id || undefined,
      matchedTransactionId: l.matched_transaction_id || l.matched_voucher_id || undefined,
      matchedJournalLineId: l.matched_journal_line_id || undefined,
      matchedType: l.matched_type || undefined,
      rowChecksum: l.row_checksum || undefined,
    }));
  }

  public async saveStatementLines(businessId: string, lines: BankStatementLine[]): Promise<BankStatementLine[]> {
    if (lines.length === 0) return [];
    const baseRows = lines.map((l) => ({
      id: l.id,
      business_id: businessId,
      statement_id: l.statementId || l.importId,
      bank_account_id: l.bankAccountId,
      date: l.date || l.transactionDate,
      description: l.description,
      reference_number: l.referenceNumber || null,
      debit: Number(l.debit ?? l.withdrawalAmount ?? 0),
      credit: Number(l.credit ?? l.depositAmount ?? 0),
      balance: l.balance ?? l.balanceAfter ?? null,
      status: l.matchedStatus === 'matched' ? 'matched' : 'unmatched',
      matched_voucher_id: l.matchedVoucherId || l.matchedTransactionId || null,
    }));
    const extRows = lines.map((l, idx) => ({
      ...baseRows[idx],
      matched_status: l.matchedStatus || 'unmatched',
      matched_transaction_id: l.matchedTransactionId || null,
      matched_type: l.matchedType || null,
      row_checksum: l.rowChecksum || null,
    }));
    await this.upsertWithFallback('bank_statement_lines', extRows, baseRows);
    return lines;
  }

  public async updateStatementLine(businessId: string, l: BankStatementLine): Promise<BankStatementLine> {
    const admin = getSupabaseAdmin();
    let { error } = await admin
      .from('bank_statement_lines')
      .update({
        status: l.matchedStatus === 'matched' ? 'matched' : 'unmatched',
        matched_status: l.matchedStatus || 'unmatched',
        matched_voucher_id: l.matchedVoucherId || l.matchedTransactionId || null,
        matched_transaction_id: l.matchedTransactionId || null,
        matched_type: l.matchedType || null,
      })
      .eq('id', l.id)
      .eq('business_id', businessId);
    if (error && (error.code === '42703' || error.code === 'PGRST204' || String(error.message || '').includes('column'))) {
      const retry = await admin
        .from('bank_statement_lines')
        .update({
          status: l.matchedStatus === 'matched' ? 'matched' : 'unmatched',
          matched_voucher_id: l.matchedVoucherId || l.matchedTransactionId || null,
        })
        .eq('id', l.id)
        .eq('business_id', businessId);
      error = retry.error;
    }
    if (error) throw new ParityError(error.message, 'DB_ERROR', 500);
    return l;
  }

  public async listReconciliations(businessId: string, bankAccountId?: string): Promise<BankReconciliation[]> {
    const admin = getSupabaseAdmin();
    let q = admin
      .from('bank_reconciliations')
      .select('*')
      .eq('business_id', businessId)
      .order('created_at', { ascending: false });
    if (bankAccountId) q = q.eq('bank_account_id', bankAccountId);
    const { data, error } = await q;
    if (error) throw new ParityError(error.message, 'DB_ERROR', 500);
    return (data || []).map((r: any) => ({
      id: String(r.id),
      businessId: String(r.business_id),
      bankAccountId: String(r.bank_account_id),
      statementId: r.statement_id || undefined,
      reconciliationDate: String(r.reconciliation_date),
      statementDate: String(r.reconciliation_date),
      statementClosingBalance: Number(r.statement_closing_balance ?? r.bank_statement_balance ?? 0),
      bookClosingBalance: Number(r.book_closing_balance ?? r.book_balance ?? 0),
      unreconciledAmount: Number(r.unreconciled_amount ?? r.difference ?? 0),
      difference: Number(r.difference || 0),
      isBalanced: Boolean(r.is_balanced ?? r.status === 'balanced'),
      matchedCount: Number(r.matched_count || 0),
      status: (r.status === 'balanced' ? 'completed' : r.status || 'completed') as BankReconciliation['status'],
      completedAt: r.completed_at || undefined,
      notes: r.notes || undefined,
      createdAt: String(r.created_at || new Date().toISOString()),
    }));
  }

  public async saveReconciliation(businessId: string, rec: BankReconciliation): Promise<BankReconciliation> {
    const base = {
      id: rec.id,
      business_id: businessId,
      bank_account_id: rec.bankAccountId,
      reconciliation_date: rec.reconciliationDate || rec.statementDate,
      book_balance: Number(rec.bookClosingBalance || 0),
      bank_statement_balance: Number(rec.statementClosingBalance || 0),
      difference: Number(rec.difference ?? 0),
      status: rec.isBalanced ? 'balanced' : 'discrepancy',
      notes: rec.notes || null,
    };
    const ext = {
      ...base,
      statement_id: rec.statementId || null,
      statement_closing_balance: Number(rec.statementClosingBalance || 0),
      book_closing_balance: Number(rec.bookClosingBalance || 0),
      is_balanced: Boolean(rec.isBalanced),
      matched_count: Number(rec.matchedCount || 0),
      completed_at: rec.completedAt || null,
    };
    await this.upsertWithFallback('bank_reconciliations', ext, base);
    return rec;
  }

  public async listAccounts(businessId: string): Promise<Account[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('accounts')
      .select('*')
      .eq('business_id', businessId)
      .order('code', { ascending: true });
    if (error) throw new ParityError(error.message, 'DB_ERROR', 500);
    if (!data || data.length === 0) {
      const defaults = generateDefaultAccounts(businessId);
      await admin.from('accounts').upsert(
        defaults.map((a) => ({
          id: `${businessId.slice(0, 8)}_${a.id}`,
          business_id: businessId,
          code: a.code,
          name: a.name,
          type: a.type,
          subtype: a.subtype,
          opening_balance: a.openingBalance,
          current_balance: a.currentBalance,
          is_system: a.isSystem,
          is_active: a.isActive,
        }))
      );
      return defaults.map((a) => ({ ...a, id: `${businessId.slice(0, 8)}_${a.id}` }));
    }
    return data.map((a: any) => ({
      id: String(a.id),
      businessId: String(a.business_id),
      code: String(a.code),
      name: String(a.name),
      type: a.type,
      subtype: a.subtype || 'other_expense',
      parentId: a.parent_id || undefined,
      openingBalance: Number(a.opening_balance || 0),
      openingBalanceType: a.opening_balance_type === 'credit' ? 'credit' : 'debit',
      currentBalance: Number(a.current_balance || 0),
      isSystem: Boolean(a.is_system),
      isActive: a.is_active !== false,
      createdAt: String(a.created_at || new Date().toISOString()),
    }));
  }

  public async upsertAccount(businessId: string, a: Account): Promise<Account> {
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('accounts').upsert({
      id: a.id,
      business_id: businessId,
      code: a.code,
      name: a.name,
      type: a.type,
      subtype: a.subtype,
      opening_balance: Number(a.openingBalance || 0),
      current_balance: Number(a.currentBalance || 0),
      is_system: Boolean(a.isSystem),
      is_active: a.isActive !== false,
    });
    if (error) throw new ParityError(error.message, 'DB_ERROR', 500);
    return a;
  }

  public async listJournalEntries(businessId: string): Promise<JournalEntry[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('journal_entries')
      .select('*, journal_lines(*)')
      .eq('business_id', businessId)
      .order('date', { ascending: false });
    if (error) throw new ParityError(error.message, 'DB_ERROR', 500);
    return (data || []).map((j: any) => ({
      id: String(j.id),
      businessId: String(j.business_id),
      entryNumber: String(j.entry_number),
      date: String(j.date),
      sourceType: (j.source_type || 'manual') as JournalEntry['sourceType'],
      sourceId: j.source_id || undefined,
      partyId: j.party_id || undefined,
      branchId: j.branch_id || undefined,
      narration: String(j.narration || ''),
      totalDebit: Number(j.total_debit || 0),
      totalCredit: Number(j.total_credit || 0),
      status: (j.status || 'posted') as JournalEntry['status'],
      periodId: j.period_id || undefined,
      reversalOf: j.reversal_of || undefined,
      reversalEntryId: j.reversal_entry_id || undefined,
      isSystemGenerated: Boolean(j.is_system_generated),
      lines: (j.journal_lines || []).map((l: any) => ({
        id: String(l.id),
        entryId: String(l.entry_id),
        accountId: String(l.account_id),
        accountCode: l.account_code || undefined,
        accountName: l.account_name || undefined,
        partyId: l.party_id || undefined,
        partyName: l.party_name || undefined,
        description: l.description || undefined,
        debit: Number(l.debit || 0),
        credit: Number(l.credit || 0),
      })),
      createdAt: String(j.created_at || new Date().toISOString()),
    }));
  }

  public async saveJournalEntry(businessId: string, entry: JournalEntry): Promise<JournalEntry> {
    const admin = getSupabaseAdmin();
    const baseEntry = {
      id: entry.id,
      business_id: businessId,
      entry_number: entry.entryNumber,
      date: entry.date,
      source_type: entry.sourceType,
      source_id: entry.sourceId || entry.id,
      party_id: entry.partyId || null,
      narration: entry.narration || '',
      total_debit: Number(entry.totalDebit || 0),
      total_credit: Number(entry.totalCredit || 0),
      status: entry.status,
    };
    const extEntry = {
      ...baseEntry,
      period_id: entry.periodId || null,
      reversal_of: entry.reversalOf || null,
      reversal_entry_id: entry.reversalEntryId || null,
      is_system_generated: Boolean(entry.isSystemGenerated),
    };
    await this.upsertWithFallback('journal_entries', extEntry, baseEntry);
    await admin.from('journal_lines').delete().eq('entry_id', entry.id);
    if (entry.lines.length > 0) {
      const bizAccounts = await this.listAccounts(businessId);
      const resolveAccountId = (rawId: string, rawCode?: string) => {
        const direct = bizAccounts.find((a) => a.id === rawId);
        if (direct) return direct.id;
        const byCode = bizAccounts.find((a) => a.code === rawId || (rawCode && a.code === rawCode));
        if (byCode) return byCode.id;
        const bySuffix = bizAccounts.find(
          (a) => a.id.endsWith(`_${rawId}`) || a.id.endsWith(`_acc_${rawId}`)
        );
        return bySuffix ? bySuffix.id : rawId;
      };
      const baseLines = entry.lines.map((l) => ({
        id: l.id,
        entry_id: entry.id,
        business_id: businessId,
        account_id: resolveAccountId(l.accountId, l.accountCode),
        party_id: l.partyId || null,
        description: l.description || null,
        debit: Number(l.debit || 0),
        credit: Number(l.credit || 0),
      }));
      const extLines = entry.lines.map((l, idx) => ({
        ...baseLines[idx],
        account_code: l.accountCode || null,
        account_name: l.accountName || null,
        party_name: l.partyName || null,
      }));
      await this.upsertWithFallback('journal_lines', extLines, baseLines);
    }
    return entry;
  }

  public async listAccountingPeriods(businessId: string): Promise<AccountingPeriod[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('accounting_periods')
      .select('*')
      .eq('business_id', businessId)
      .order('start_date', { ascending: true });
    if (error) throw new ParityError(error.message, 'DB_ERROR', 500);
    return (data || []).map((p: any) => ({
      id: String(p.id),
      businessId: String(p.business_id),
      name: String(p.name),
      startDate: String(p.start_date),
      endDate: String(p.end_date),
      status: (p.status || 'open') as AccountingPeriod['status'],
      closedAt: p.closed_at || undefined,
      closedBy: p.closed_by || undefined,
      reopenedAt: p.reopened_at || undefined,
      reopenedBy: p.reopened_by || undefined,
      reopenReason: p.reopen_reason || undefined,
    }));
  }

  public async upsertAccountingPeriod(businessId: string, p: AccountingPeriod): Promise<AccountingPeriod> {
    const base = {
      id: p.id,
      business_id: businessId,
      name: p.name,
      start_date: p.startDate,
      end_date: p.endDate,
      status: p.status,
      closed_at: p.closedAt || null,
    };
    const ext = {
      ...base,
      closed_by: p.closedBy || null,
      reopened_at: p.reopenedAt || null,
      reopened_by: p.reopenedBy || null,
      reopen_reason: p.reopenReason || null,
      updated_at: new Date().toISOString(),
    };
    await this.upsertWithFallback('accounting_periods', ext, base);
    return p;
  }

  public async logAudit(
    businessId: string,
    userId: string,
    action: string,
    entityType: string,
    entityId: string,
    details: any
  ): Promise<void> {
    try {
      const admin = getSupabaseAdmin();
      await admin.from('audit_events').insert({
        id: `aud_${crypto.randomUUID().slice(0, 12)}`,
        business_id: businessId,
        user_id: userId,
        action,
        entity_type: entityType,
        entity_id: entityId,
        details,
        timestamp: new Date().toISOString(),
      });
    } catch {
      // Never block business op if audit write is best-effort
    }
  }
}

export class ParityOperationsService {
  private readonly store: ParityStore;
  private readonly concurrency: ConcurrencyService;
  private readonly inFlightJournalReversals = new Set<string>();

  constructor(store?: ParityStore, concurrency?: ConcurrencyService) {
    this.store = store || new SupabaseParityStore();
    this.concurrency = concurrency || new ConcurrencyService(new SupabaseConcurrencyStore());
  }

  // ===========================================================================
  // SHARED FINANCIAL PERIOD LOCK CHECK
  // ===========================================================================
  public async assertPeriodOpen(businessId: string, date: string): Promise<void> {
    const periods = await this.store.listAccountingPeriods(businessId);
    if (periods.length === 0) return;
    const check = canPostToDate(periods, date);
    if (!check.allowed) {
      throw new ParityError(check.reason || `Posting to ${date} is blocked because the financial period is locked.`, 'PERIOD_LOCKED', 423);
    }
  }

  // ===========================================================================
  // 1. ADVANCED INVENTORY: GODOWNS, TRANSFERS, BATCHES & EXPIRY
  // ===========================================================================
  public async getGodownOverview(businessId: string) {
    const [warehousesRaw, items, movements] = await Promise.all([
      this.store.listWarehouses(businessId),
      this.store.listItems(businessId),
      this.store.listStockMovements(businessId),
    ]);

    let warehouses = warehousesRaw;
    if (warehouses.length === 0) {
      const defWh: Warehouse = {
        id: `wh_${businessId.slice(0, 8)}_main`,
        businessId,
        name: 'Main Godown',
        code: 'MAIN',
        address: 'Primary Location',
        isDefault: true,
        isActive: true,
        createdAt: new Date().toISOString(),
      };
      await this.store.upsertWarehouse(businessId, defWh);
      warehouses = [defWh];
    }

    const godownMetrics = warehouses.map((wh) => {
      const whMoves = movements.filter((m) => m.warehouseId === wh.id);
      const stockByProduct = new Map<string, number>();
      let damagedQty = 0;

      for (const m of whMoves) {
        const prev = stockByProduct.get(m.productId) || 0;
        stockByProduct.set(m.productId, round2(prev + m.quantityIn - m.quantityOut));
        if (m.movementType === 'damage' || m.movementType === 'write_off') {
          damagedQty = round2(damagedQty + m.quantityOut);
        }
      }

      let totalUnits = 0;
      let totalValue = 0;
      const itemBreakdown: Array<{ itemId: string; name: string; sku?: string; qty: number; value: number }> = [];

      for (const item of items) {
        if (item.itemType === 'service') continue;
        // If no movement exists anywhere yet, credit opening stock to default warehouse
        const hasAnyMoves = movements.some((m) => m.productId === item.id);
        const qty = hasAnyMoves
          ? Math.max(0, round2(stockByProduct.get(item.id) || 0))
          : wh.isDefault
          ? Number(item.stockQty || 0)
          : 0;
        if (qty > 0) {
          const val = round2(qty * Number(item.costPrice ?? item.purchasePrice ?? 0));
          totalUnits = round2(totalUnits + qty);
          totalValue = round2(totalValue + val);
          itemBreakdown.push({ itemId: item.id, name: item.name, sku: item.sku, qty, value: val });
        }
      }

      return {
        ...wh,
        totalUnits,
        totalValuation: totalValue,
        damagedQty,
        reservedQty: 0,
        availableUnits: totalUnits,
        itemCount: itemBreakdown.length,
        items: itemBreakdown,
        movementCount: whMoves.length,
      };
    });

    return { warehouses: godownMetrics };
  }

  public async upsertGodown(businessId: string, userId: string, body: Partial<Warehouse> & { name: string; code: string }) {
    const name = String(body.name || '').trim();
    const code = String(body.code || '').trim().toUpperCase();
    if (!name || !code) {
      throw new ParityError('Godown name and code are required.', 'INVALID_GODOWN', 400);
    }

    const existing = await this.store.listWarehouses(businessId);
    const conflict = existing.find((w) => w.code.toUpperCase() === code && w.id !== body.id);
    if (conflict) {
      throw new ParityError(`Godown code "${code}" already exists.`, 'DUPLICATE_CODE', 409);
    }

    const prev = body.id ? existing.find((w) => w.id === body.id) : undefined;
    const wh: Warehouse = {
      id: prev?.id || `wh_${crypto.randomUUID().slice(0, 12)}`,
      businessId,
      name,
      code,
      address: body.address,
      contactNumber: body.contactNumber,
      isDefault: body.isDefault ?? prev?.isDefault ?? existing.length === 0,
      isActive: body.isActive ?? prev?.isActive ?? true,
      createdAt: prev?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const saved = await this.store.upsertWarehouse(businessId, wh);
    await this.store.logAudit(businessId, userId, prev ? 'update_godown' : 'create_godown', 'warehouse', saved.id, {
      name: saved.name,
      code: saved.code,
      isActive: saved.isActive,
    });
    return saved;
  }

  public async getGodownHistory(businessId: string, warehouseId: string) {
    const warehouses = await this.store.listWarehouses(businessId);
    const exists = warehouses.some((w) => w.id === warehouseId);
    if (!exists) {
      throw new ParityError('Godown not found in this business.', 'GODOWN_NOT_FOUND', 404);
    }
    const movements = await this.store.listStockMovements(businessId);
    return movements.filter((m) => m.warehouseId === warehouseId);
  }

  public async listStockTransfers(businessId: string) {
    return this.store.listStockTransfers(businessId);
  }

  public async createStockTransfer(
    businessId: string,
    userId: string,
    idempotencyKey: string | undefined,
    payload: {
      sourceWarehouseId: string;
      destinationWarehouseId: string;
      date?: string;
      notes?: string;
      lines: Array<{ productId: string; quantity: number; batchNumber?: string }>;
    }
  ) {
    const result = await this.concurrency.runIdempotent({
      businessId,
      userId,
      idempotencyKey,
      operation: 'mobile:stock_transfer',
      execute: async () => {
        if (!payload.sourceWarehouseId || !payload.destinationWarehouseId) {
          throw new ParityError('Source and destination godowns are required.', 'INVALID_TRANSFER', 400);
        }
        if (payload.sourceWarehouseId === payload.destinationWarehouseId) {
          throw new ParityError('Source and destination godown cannot be the same.', 'SAME_GODOWN', 400);
        }
        const date = payload.date || new Date().toISOString().slice(0, 10);
        await this.assertPeriodOpen(businessId, date);

        const [overview, items] = await Promise.all([
          this.getGodownOverview(businessId),
          this.store.listItems(businessId),
        ]);
        const srcWh = overview.warehouses.find((w) => w.id === payload.sourceWarehouseId);
        const destWh = overview.warehouses.find((w) => w.id === payload.destinationWarehouseId);
        if (!srcWh || !destWh) {
          throw new ParityError('Selected godown does not belong to this business.', 'GODOWN_NOT_FOUND', 404);
        }
        if (!srcWh.isActive || !destWh.isActive) {
          throw new ParityError('Cannot transfer using an inactive godown.', 'GODOWN_INACTIVE', 400);
        }
        if (!Array.isArray(payload.lines) || payload.lines.length === 0) {
          throw new ParityError('At least one product line is required for transfer.', 'EMPTY_TRANSFER', 400);
        }

        const transferLines = payload.lines.map((line, idx) => {
          const qty = round2(Number(line.quantity || 0));
          if (!Number.isFinite(qty) || qty <= 0) {
            throw new ParityError(`Line ${idx + 1}: Quantity must be greater than zero.`, 'INVALID_QTY', 400);
          }
          const catalog = items.find((i) => i.id === line.productId);
          if (!catalog || catalog.itemType === 'service') {
            throw new ParityError(`Line ${idx + 1}: Stock product not found.`, 'ITEM_NOT_FOUND', 404);
          }
          const srcStockEntry = srcWh.items.find((si) => si.itemId === line.productId);
          const available = srcStockEntry?.qty || 0;
          if (available < qty) {
            throw new ParityError(
              `Insufficient stock at ${srcWh.name} for "${catalog.name}". Available: ${available}, Requested: ${qty}.`,
              'INSUFFICIENT_SOURCE_STOCK',
              409
            );
          }
          const unitCost = Number(catalog.costPrice ?? catalog.purchasePrice ?? 0);
          return {
            id: `trl_${crypto.randomUUID().slice(0, 10)}`,
            productId: catalog.id,
            productName: catalog.name,
            sku: catalog.sku,
            quantity: qty,
            unitCost,
            totalValue: round2(safeMul(qty, unitCost)),
            batchNumber: line.batchNumber,
          };
        });

        const seq = await this.concurrency.allocateNextNumber(businessId, 'INV', date).catch(() => null);
        const transferNumber = `TRF-${(seq?.sequenceNumber ?? Date.now()).toString().slice(-5)}`;
        const transfer: StockTransfer = {
          id: `trf_${crypto.randomUUID().slice(0, 12)}`,
          businessId,
          transferNumber,
          date,
          sourceWarehouseId: srcWh.id,
          sourceWarehouseName: srcWh.name,
          destinationWarehouseId: destWh.id,
          destinationWarehouseName: destWh.name,
          status: 'completed',
          notes: payload.notes,
          lines: transferLines,
          createdAt: new Date().toISOString(),
          createdBy: userId,
        };

        await this.store.upsertStockTransfer(businessId, transfer);

        for (const line of transfer.lines) {
          const outMove: StockMovement = {
            id: `sm_${crypto.randomUUID().slice(0, 12)}`,
            businessId,
            productId: line.productId,
            productName: line.productName,
            sku: line.sku,
            warehouseId: srcWh.id,
            warehouseName: srcWh.name,
            movementType: 'stock_transfer_out',
            quantityIn: 0,
            quantityOut: line.quantity,
            quantityChange: -line.quantity,
            unitCost: line.unitCost,
            totalCost: line.totalValue,
            date,
            referenceType: 'transfer',
            referenceId: transfer.id,
            referenceNumber: transfer.transferNumber,
            batchNumber: line.batchNumber,
            notes: `Transfer out to ${destWh.name}`,
            createdBy: userId,
            createdAt: new Date().toISOString(),
          };
          const inMove: StockMovement = {
            id: `sm_${crypto.randomUUID().slice(0, 12)}`,
            businessId,
            productId: line.productId,
            productName: line.productName,
            sku: line.sku,
            warehouseId: destWh.id,
            warehouseName: destWh.name,
            movementType: 'stock_transfer_in',
            quantityIn: line.quantity,
            quantityOut: 0,
            quantityChange: line.quantity,
            unitCost: line.unitCost,
            totalCost: line.totalValue,
            date,
            referenceType: 'transfer',
            referenceId: transfer.id,
            referenceNumber: transfer.transferNumber,
            batchNumber: line.batchNumber,
            notes: `Transfer in from ${srcWh.name}`,
            createdBy: userId,
            createdAt: new Date().toISOString(),
          };
          await this.store.saveStockMovement(businessId, outMove);
          await this.store.saveStockMovement(businessId, inMove);
        }

        await this.store.logAudit(businessId, userId, 'stock_transfer', 'stock_transfer', transfer.id, {
          transferNumber: transfer.transferNumber,
          source: srcWh.name,
          destination: destWh.name,
          lineCount: transfer.lines.length,
        });

        return { status: 201, body: { transfer } };
      },
    });
    return { transfer: result.body.transfer, replayed: result.replayed };
  }

  public async cancelStockTransfer(businessId: string, userId: string, transferId: string, reason: string) {
    const all = await this.store.listStockTransfers(businessId);
    const existing = all.find((t) => t.id === transferId);
    if (!existing) throw new ParityError('Stock transfer not found.', 'TRANSFER_NOT_FOUND', 404);
    if (existing.status === 'cancelled') {
      throw new ParityError('Stock transfer is already cancelled.', 'ALREADY_CANCELLED', 409);
    }

    const revDate = new Date().toISOString().slice(0, 10);
    await this.assertPeriodOpen(businessId, revDate);

    const updated: StockTransfer = { ...existing, status: 'cancelled', notes: `${existing.notes ? existing.notes + ' | ' : ''}Cancelled: ${reason || 'Reversed'}` };
    await this.store.upsertStockTransfer(businessId, updated);

    for (const line of existing.lines) {
      await this.store.saveStockMovement(businessId, {
        id: `sm_${crypto.randomUUID().slice(0, 12)}`,
        businessId,
        productId: line.productId,
        productName: line.productName,
        sku: line.sku,
        warehouseId: existing.destinationWarehouseId,
        warehouseName: existing.destinationWarehouseName,
        movementType: 'stock_transfer_out',
        quantityIn: 0,
        quantityOut: line.quantity,
        quantityChange: -line.quantity,
        unitCost: line.unitCost,
        totalCost: line.totalValue,
        date: revDate,
        referenceType: 'transfer',
        referenceId: existing.id,
        referenceNumber: `REV-${existing.transferNumber}`,
        notes: `Reversal of transfer ${existing.transferNumber}: ${reason || ''}`,
        createdBy: userId,
        createdAt: new Date().toISOString(),
      });
      await this.store.saveStockMovement(businessId, {
        id: `sm_${crypto.randomUUID().slice(0, 12)}`,
        businessId,
        productId: line.productId,
        productName: line.productName,
        sku: line.sku,
        warehouseId: existing.sourceWarehouseId,
        warehouseName: existing.sourceWarehouseName,
        movementType: 'stock_transfer_in',
        quantityIn: line.quantity,
        quantityOut: 0,
        quantityChange: line.quantity,
        unitCost: line.unitCost,
        totalCost: line.totalValue,
        date: revDate,
        referenceType: 'transfer',
        referenceId: existing.id,
        referenceNumber: `REV-${existing.transferNumber}`,
        notes: `Reversal of transfer ${existing.transferNumber}: ${reason || ''}`,
        createdBy: userId,
        createdAt: new Date().toISOString(),
      });
    }

    await this.store.logAudit(businessId, userId, 'cancel_stock_transfer', 'stock_transfer', existing.id, {
      transferNumber: existing.transferNumber,
      reason,
    });
    return updated;
  }

  public async listBatchesWithExpiry(businessId: string, params?: { warningDays?: number; productId?: string }) {
    const [batches, items, profile] = await Promise.all([
      this.store.listBatches(businessId),
      this.store.listItems(businessId),
      this.store.getBusinessProfile(businessId),
    ]);
    const warningDays = Number(params?.warningDays ?? profile?.inventoryConfig?.nearExpiryDays ?? 30);
    const today = new Date().toISOString().slice(0, 10);
    const todayMs = new Date(today).getTime();

    const filtered = params?.productId ? batches.filter((b) => b.productId === params.productId) : batches;
    const nearExpiryIds = new Set(getNearExpiryBatches(filtered, warningDays, today).map((b) => b.id));

    const enriched = filtered.map((b) => {
      const product = items.find((i) => i.id === b.productId);
      const expMs = new Date(b.expiryDate).getTime();
      const daysToExpiry = Math.ceil((expMs - todayMs) / (1000 * 60 * 60 * 24));
      const expiryStatus = daysToExpiry < 0 ? 'expired' : nearExpiryIds.has(b.id) ? 'expiring_soon' : 'valid';
      return {
        ...b,
        productName: product?.name || b.productName || 'Item',
        daysToExpiry,
        expiryStatus,
        valuation: round2(Number(b.remainingQuantity || 0) * Number(b.unitCost || 0)),
      };
    });

    return {
      warningDays,
      batches: enriched,
      summary: {
        total: enriched.length,
        expiredCount: enriched.filter((b) => b.expiryStatus === 'expired').length,
        expiringSoonCount: enriched.filter((b) => b.expiryStatus === 'expiring_soon').length,
        validCount: enriched.filter((b) => b.expiryStatus === 'valid').length,
      },
    };
  }

  public async upsertBatch(businessId: string, userId: string, body: Partial<ProductBatch> & { productId: string; batchNumber: string; expiryDate: string }) {
    if (!body.productId || !body.batchNumber || !body.expiryDate) {
      throw new ParityError('Product, batch number, and expiry date are required.', 'INVALID_BATCH', 400);
    }
    const existing = await this.store.listBatches(businessId);
    const prev = body.id ? existing.find((b) => b.id === body.id) : undefined;
    const qtyRec = Number(body.quantityReceived ?? prev?.quantityReceived ?? body.remainingQuantity ?? 0);
    const remQty = Number(body.remainingQuantity ?? prev?.remainingQuantity ?? qtyRec);

    const batch: ProductBatch = {
      id: prev?.id || `bat_${crypto.randomUUID().slice(0, 12)}`,
      businessId,
      productId: body.productId,
      productName: body.productName,
      warehouseId: body.warehouseId || prev?.warehouseId || 'wh_default',
      batchNumber: String(body.batchNumber).trim(),
      manufacturingDate: body.manufacturingDate,
      expiryDate: body.expiryDate,
      purchaseReference: body.purchaseReference,
      quantityReceived: qtyRec,
      remainingQuantity: remQty,
      unitCost: Number(body.unitCost ?? prev?.unitCost ?? 0),
      mrp: body.mrp,
      createdAt: prev?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const val = validateBatch(batch);
    if (!val.valid) {
      throw new ParityError(val.error || 'Invalid batch configuration.', 'INVALID_BATCH', 400);
    }
    const saved = await this.store.upsertBatch(businessId, batch);
    await this.store.logAudit(businessId, userId, prev ? 'update_batch' : 'create_batch', 'product_batch', saved.id, {
      batchNumber: saved.batchNumber,
      productId: saved.productId,
      expiryDate: saved.expiryDate,
      remainingQuantity: saved.remainingQuantity,
    });
    return saved;
  }

  public async getBatchHistory(businessId: string, batchId: string) {
    const [batches, movements] = await Promise.all([
      this.store.listBatches(businessId),
      this.store.listStockMovements(businessId),
    ]);
    const target = batches.find((b) => b.id === batchId);
    if (!target) throw new ParityError('Batch not found.', 'BATCH_NOT_FOUND', 404);
    const history = movements.filter((m) => m.batchId === batchId || (m.batchNumber && m.batchNumber === target.batchNumber));
    return { batch: target, movements: history };
  }

  // ===========================================================================
  // 2. ADVANCED BANKING: ACCOUNTS, CHEQUES & BOUNCE, TRANSFERS, STATEMENTS, RECON
  // ===========================================================================
  public async getBankingOverview(businessId: string) {
    const [bankAccounts, cashAccounts, cheques, fundTransfers, statements, reconciliations] = await Promise.all([
      this.store.listBankAccounts(businessId),
      this.store.listCashAccounts(businessId),
      this.store.listCheques(businessId),
      this.store.listFundTransfers(businessId),
      this.store.listStatements(businessId),
      this.store.listReconciliations(businessId),
    ]);
    return { bankAccounts, cashAccounts, cheques, fundTransfers, statements, reconciliations };
  }

  public async upsertBankAccount(businessId: string, userId: string, body: Partial<BankAccount> & { accountName: string; bankName: string; accountNumber: string }) {
    if (!body.accountName?.trim() || !body.bankName?.trim() || !body.accountNumber?.trim()) {
      throw new ParityError('Account name, bank name, and account number are required.', 'INVALID_BANK_ACCOUNT', 400);
    }
    const existing = await this.store.listBankAccounts(businessId);
    const prev = body.id ? existing.find((a) => a.id === body.id) : undefined;
    const acc: BankAccount = {
      id: prev?.id || `bnk_${crypto.randomUUID().slice(0, 12)}`,
      businessId,
      accountName: body.accountName.trim(),
      bankName: body.bankName.trim(),
      accountHolderName: body.accountHolderName,
      accountNumber: body.accountNumber.trim(),
      ifscCode: body.ifscCode?.trim().toUpperCase(),
      branchName: body.branchName,
      accountType: body.accountType || 'current',
      openingBalance: Number(body.openingBalance ?? prev?.openingBalance ?? 0),
      currentBalance: Number(body.currentBalance ?? prev?.currentBalance ?? body.openingBalance ?? 0),
      overdraftLimit: Number(body.overdraftLimit ?? prev?.overdraftLimit ?? 0),
      upiId: body.upiId,
      isDefault: body.isDefault ?? prev?.isDefault ?? existing.length === 0,
      isActive: body.isActive ?? prev?.isActive ?? true,
      createdAt: prev?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const saved = await this.store.upsertBankAccount(businessId, acc);
    await this.store.logAudit(businessId, userId, prev ? 'update_bank_account' : 'create_bank_account', 'bank_account', saved.id, { accountName: saved.accountName });
    return saved;
  }

  public async upsertCashAccount(businessId: string, userId: string, body: Partial<CashAccount> & { accountName?: string; name?: string }) {
    const label = String(body.accountName || body.name || '').trim();
    if (!label) throw new ParityError('Cash account name is required.', 'INVALID_CASH_ACCOUNT', 400);
    const existing = await this.store.listCashAccounts(businessId);
    const prev = body.id ? existing.find((c) => c.id === body.id) : undefined;
    const acc: CashAccount = {
      id: prev?.id || `csh_${crypto.randomUUID().slice(0, 12)}`,
      businessId,
      accountName: label,
      name: label,
      accountType: body.accountType || 'main',
      openingBalance: Number(body.openingBalance ?? prev?.openingBalance ?? 0),
      currentBalance: Number(body.currentBalance ?? prev?.currentBalance ?? body.openingBalance ?? 0),
      isDefault: body.isDefault ?? prev?.isDefault ?? existing.length === 0,
      isActive: body.isActive ?? prev?.isActive ?? true,
      createdAt: prev?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const saved = await this.store.upsertCashAccount(businessId, acc);
    await this.store.logAudit(businessId, userId, prev ? 'update_cash_account' : 'create_cash_account', 'cash_account', saved.id, { accountName: label });
    return saved;
  }

  public async createCheque(
    businessId: string,
    userId: string,
    body: {
      chequeNumber: string;
      chequeDate: string;
      amount: number;
      partyId?: string;
      partyName: string;
      type: 'received' | 'issued';
      bankName: string;
      bankAccountId?: string;
      voucherId?: string;
      notes?: string;
    }
  ) {
    const amount = round2(Number(body.amount || 0));
    if (!body.chequeNumber?.trim() || amount <= 0 || !body.partyName?.trim()) {
      throw new ParityError('Cheque number, party name, and positive amount are required.', 'INVALID_CHEQUE', 400);
    }
    const chqDate = body.chequeDate || new Date().toISOString().slice(0, 10);
    await this.assertPeriodOpen(businessId, chqDate);

    const initialStatus: ChequeStatus = body.type === 'issued' ? 'issued' : 'received';
    const record: ChequeRecord = {
      id: `chq_${crypto.randomUUID().slice(0, 12)}`,
      businessId,
      chequeNumber: body.chequeNumber.trim(),
      chequeDate: chqDate,
      amount,
      partyId: body.partyId,
      partyName: body.partyName.trim(),
      type: body.type,
      chequeType: body.type,
      bankName: body.bankName || 'Bank',
      bankAccountId: body.bankAccountId,
      voucherId: body.voucherId,
      notes: body.notes,
      status: initialStatus,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const saved = await this.store.upsertCheque(businessId, record);
    await this.store.logAudit(businessId, userId, 'create_cheque', 'cheque_record', saved.id, { chequeNumber: saved.chequeNumber, amount });
    return saved;
  }

  public async transitionCheque(
    businessId: string,
    userId: string,
    chequeId: string,
    targetStatus: ChequeStatus,
    details?: { depositDate?: string; clearingDate?: string; bankAccountId?: string; bounceReason?: string; bounceCharges?: number; bounceDate?: string }
  ) {
    if (targetStatus === 'bounced') {
      return this.bounceCheque(businessId, userId, undefined, chequeId, {
        reason: details?.bounceReason || 'Dishonoured / Insufficient funds',
        bankCharges: details?.bounceCharges || 0,
        bounceDate: details?.bounceDate,
      });
    }

    const cheques = await this.store.listCheques(businessId);
    const existing = cheques.find((c) => c.id === chequeId);
    if (!existing) throw new ParityError('Cheque record not found.', 'CHEQUE_NOT_FOUND', 404);
    if (existing.status === 'bounced' || existing.status === 'cancelled') {
      throw new ParityError(`Cheque is already in terminal status "${existing.status}".`, 'TERMINAL_CHEQUE_STATUS', 409);
    }
    if (!canTransitionChequeStatus(existing.status, targetStatus)) {
      throw new ParityError(`Invalid cheque transition from "${existing.status}" to "${targetStatus}".`, 'INVALID_CHEQUE_TRANSITION', 400);
    }

    const opDate = details?.clearingDate || details?.depositDate || new Date().toISOString().slice(0, 10);
    await this.assertPeriodOpen(businessId, opDate);

    const updated: ChequeRecord = {
      ...existing,
      status: targetStatus,
      bankAccountId: details?.bankAccountId || existing.bankAccountId,
      depositDate: targetStatus === 'deposited' ? opDate : existing.depositDate,
      clearingDate: targetStatus === 'cleared' ? opDate : existing.clearingDate,
      updatedAt: new Date().toISOString(),
    };

    // Update linked bank account balance when cheque clears
    if (targetStatus === 'cleared' && updated.bankAccountId) {
      const banks = await this.store.listBankAccounts(businessId);
      const bank = banks.find((b) => b.id === updated.bankAccountId);
      if (bank) {
        const delta = (updated.type || 'received') === 'received' ? updated.amount : -updated.amount;
        await this.store.upsertBankAccount(businessId, {
          ...bank,
          currentBalance: round2(safeAdd(bank.currentBalance, delta)),
          updatedAt: new Date().toISOString(),
        });
      }
    }

    const saved = await this.store.upsertCheque(businessId, updated);
    await this.store.logAudit(businessId, userId, 'transition_cheque', 'cheque_record', saved.id, {
      from: existing.status,
      to: targetStatus,
    });
    return { cheque: saved };
  }

  public async bounceCheque(
    businessId: string,
    userId: string,
    idempotencyKey: string | undefined,
    chequeId: string,
    params: { reason: string; bankCharges?: number; bounceDate?: string }
  ) {
    const result = await this.concurrency.runIdempotent({
      businessId,
      userId,
      idempotencyKey,
      operation: `mobile:cheque_bounce:${chequeId}`,
      execute: async () => {
        const cheques = await this.store.listCheques(businessId);
        const existing = cheques.find((c) => c.id === chequeId);
        if (!existing) throw new ParityError('Cheque record not found.', 'CHEQUE_NOT_FOUND', 404);
        if (existing.status === 'bounced') {
          throw new ParityError('Cheque has already been bounced and reversed.', 'CHEQUE_ALREADY_BOUNCED', 409);
        }
        if (existing.status === 'cancelled') {
          throw new ParityError('Cancelled cheques cannot be marked bounced.', 'CHEQUE_CANCELLED', 409);
        }

        const bounceDate = params.bounceDate || new Date().toISOString().slice(0, 10);
        await this.assertPeriodOpen(businessId, bounceDate);

        const charges = round2(Math.max(0, Number(params.bankCharges || 0)));
        const accounts = await this.store.listAccounts(businessId);
        const bounceEntry = createChequeBounceJournalEntry(
          existing,
          accounts,
          params.reason || 'Dishonoured Cheque',
          charges
        );
        bounceEntry.businessId = businessId;
        bounceEntry.date = bounceDate;
        await this.store.saveJournalEntry(businessId, bounceEntry);

        // Reverse bank balance if previously cleared & deduct bounce charges
        if (existing.bankAccountId) {
          const banks = await this.store.listBankAccounts(businessId);
          const bank = banks.find((b) => b.id === existing.bankAccountId);
          if (bank) {
            let delta = -charges;
            if (existing.status === 'cleared') {
              delta = safeAdd(delta, (existing.type || 'received') === 'received' ? -existing.amount : existing.amount);
            }
            await this.store.upsertBankAccount(businessId, {
              ...bank,
              currentBalance: round2(safeAdd(bank.currentBalance, delta)),
              updatedAt: new Date().toISOString(),
            });
          }
        }

        // Reopen linked payment voucher & allocated invoices
        if (existing.voucherId) {
          const vouchers = await this.store.listPaymentVouchers(businessId);
          const linkedVoucher = vouchers.find((v) => v.id === existing.voucherId);
          if (linkedVoucher && linkedVoucher.status !== 'cancelled') {
            await this.store.savePaymentVoucher(businessId, {
              ...linkedVoucher,
              status: 'cancelled',
              notes: `${linkedVoucher.notes ? linkedVoucher.notes + ' | ' : ''}Reversed due to cheque bounce #${existing.chequeNumber}`,
            });

            if (linkedVoucher.allocations?.length) {
              const invoices = await this.store.listInvoices(businessId);
              for (const alloc of linkedVoucher.allocations) {
                const inv = invoices.find((i) => i.id === alloc.invoiceId);
                if (inv) {
                  const newRecv = Math.max(0, round2(safeSub(inv.amountReceived, alloc.amount)));
                  const newDue = round2(Math.max(0, safeSub(inv.grandTotal, newRecv)));
                  await this.store.saveInvoice(businessId, {
                    ...inv,
                    amountReceived: newRecv,
                    balanceDue: newDue,
                    paymentStatus: newDue <= 0.01 ? 'Paid' : newRecv > 0 ? 'Partial' : 'Unpaid',
                  });
                }
              }
            }
          }
        }

        const updated: ChequeRecord = {
          ...existing,
          status: 'bounced',
          bounceDate,
          bounceReason: params.reason || 'Dishonoured Cheque',
          bounceCharges: charges,
          bounceJournalId: bounceEntry.id,
          updatedAt: new Date().toISOString(),
        };
        await this.store.upsertCheque(businessId, updated);
        await this.store.logAudit(businessId, userId, 'bounce_cheque', 'cheque_record', updated.id, {
          chequeNumber: updated.chequeNumber,
          amount: updated.amount,
          charges,
          journalId: bounceEntry.id,
        });

        return { status: 200, body: { cheque: updated, bounceJournal: bounceEntry } };
      },
    });
    return { ...result.body, replayed: result.replayed };
  }

  public async createFundTransfer(
    businessId: string,
    userId: string,
    idempotencyKey: string | undefined,
    payload: {
      sourceAccountId: string;
      sourceAccountType: 'bank' | 'cash';
      destinationAccountId: string;
      destinationAccountType: 'bank' | 'cash';
      amount: number;
      date?: string;
      transferMode?: FundTransfer['transferMode'];
      referenceNumber?: string;
      narration?: string;
    }
  ) {
    const result = await this.concurrency.runIdempotent({
      businessId,
      userId,
      idempotencyKey,
      operation: 'mobile:fund_transfer',
      execute: async () => {
        const date = payload.date || new Date().toISOString().slice(0, 10);
        await this.assertPeriodOpen(businessId, date);

        const [banks, cashes, accounts] = await Promise.all([
          this.store.listBankAccounts(businessId),
          this.store.listCashAccounts(businessId),
          this.store.listAccounts(businessId),
        ]);

        const sourceAcc =
          payload.sourceAccountType === 'bank'
            ? banks.find((b) => b.id === payload.sourceAccountId)
            : cashes.find((c) => c.id === payload.sourceAccountId);
        const destAcc =
          payload.destinationAccountType === 'bank'
            ? banks.find((b) => b.id === payload.destinationAccountId)
            : cashes.find((c) => c.id === payload.destinationAccountId);

        if (!sourceAcc || !destAcc) {
          throw new ParityError('Source and destination accounts must belong to this business.', 'ACCOUNT_NOT_FOUND', 404);
        }

        const val = validateFundTransfer({
          sourceAccountId: payload.sourceAccountId,
          sourceAccountType: payload.sourceAccountType,
          destinationAccountId: payload.destinationAccountId,
          destinationAccountType: payload.destinationAccountType,
          amount: Number(payload.amount || 0),
          bankAccounts: banks,
          cashAccounts: cashes,
        });
        if (!val.valid) {
          throw new ParityError(val.error || 'Fund transfer validation failed.', 'INVALID_TRANSFER', 400);
        }

        const seq = await this.concurrency.allocateNextNumber(businessId, 'PAY', date).catch(() => null);
        const transferNumber = `TRF-${(seq?.sequenceNumber ?? Date.now()).toString().slice(-5)}`;
        const sourceName = (sourceAcc as any).accountName || (sourceAcc as any).name || 'Source';
        const destName = (destAcc as any).accountName || (destAcc as any).name || 'Destination';

        const transfer: FundTransfer = {
          id: `ft_${crypto.randomUUID().slice(0, 12)}`,
          businessId,
          transferNumber,
          date,
          sourceAccountId: sourceAcc.id,
          sourceAccountType: payload.sourceAccountType,
          sourceAccountName: sourceName,
          destinationAccountId: destAcc.id,
          destinationAccountType: payload.destinationAccountType,
          destinationAccountName: destName,
          amount: round2(Number(payload.amount)),
          transferMode: payload.transferMode || 'internal_transfer',
          referenceNumber: payload.referenceNumber,
          narration: payload.narration,
          status: 'completed',
          createdBy: userId,
          createdAt: new Date().toISOString(),
        };

        const journal = createFundTransferJournalEntry(transfer, accounts, sourceName, destName);
        journal.businessId = businessId;
        await this.store.saveJournalEntry(businessId, journal);
        transfer.journalEntryId = journal.id;

        // Apply balances
        if (payload.sourceAccountType === 'bank') {
          await this.store.upsertBankAccount(businessId, {
            ...(sourceAcc as BankAccount),
            currentBalance: round2(safeSub(sourceAcc.currentBalance, transfer.amount)),
          });
        } else {
          await this.store.upsertCashAccount(businessId, {
            ...(sourceAcc as CashAccount),
            currentBalance: round2(safeSub(sourceAcc.currentBalance, transfer.amount)),
          });
        }

        if (payload.destinationAccountType === 'bank') {
          const latestDest = payload.destinationAccountId === payload.sourceAccountId
            ? sourceAcc
            : (await this.store.listBankAccounts(businessId)).find((b) => b.id === payload.destinationAccountId) || destAcc;
          await this.store.upsertBankAccount(businessId, {
            ...(latestDest as BankAccount),
            currentBalance: round2(safeAdd(latestDest.currentBalance, transfer.amount)),
          });
        } else {
          const latestDest = (await this.store.listCashAccounts(businessId)).find((c) => c.id === payload.destinationAccountId) || destAcc;
          await this.store.upsertCashAccount(businessId, {
            ...(latestDest as CashAccount),
            currentBalance: round2(safeAdd(latestDest.currentBalance, transfer.amount)),
          });
        }

        const saved = await this.store.upsertFundTransfer(businessId, transfer);
        await this.store.logAudit(businessId, userId, 'fund_transfer', 'fund_transfer', saved.id, {
          transferNumber: saved.transferNumber,
          amount: saved.amount,
          from: sourceName,
          to: destName,
        });

        return { status: 201, body: { transfer: saved, journal } };
      },
    });
    return { ...result.body, replayed: result.replayed };
  }

  public async importBankStatementCSV(
    businessId: string,
    userId: string,
    payload: { bankAccountId: string; fileName: string; csvContent: string }
  ) {
    const banks = await this.store.listBankAccounts(businessId);
    const bank = banks.find((b) => b.id === payload.bankAccountId);
    if (!bank) throw new ParityError('Bank account not found.', 'BANK_NOT_FOUND', 404);
    if (!payload.csvContent?.trim()) throw new ParityError('CSV statement content is empty.', 'EMPTY_STATEMENT', 400);

    const parsedRows = parseCSVStatement(payload.csvContent);
    if (parsedRows.length === 0) {
      throw new ParityError('No valid transaction rows parsed from statement CSV.', 'NO_STATEMENT_ROWS', 400);
    }

    const existingLines = await this.store.listStatementLines(businessId, payload.bankAccountId);
    const existingHashes = new Set(existingLines.map((l) => l.rowChecksum).filter(Boolean));

    const statementId = `stmt_${crypto.randomUUID().slice(0, 12)}`;
    const newLines: BankStatementLine[] = [];
    let duplicateCount = 0;

    for (const row of parsedRows) {
      const dr = Number(row.debit ?? row.withdrawalAmount ?? 0);
      const cr = Number(row.credit ?? row.depositAmount ?? 0);
      const hashKey = crypto
        .createHash('sha256')
        .update(`${payload.bankAccountId}|${row.date}|${row.description}|${row.referenceNumber || ''}|${dr}|${cr}`)
        .digest('hex');

      if (existingHashes.has(hashKey)) {
        duplicateCount++;
        continue;
      }
      existingHashes.add(hashKey);
      newLines.push({
        id: `bsl_${crypto.randomUUID().slice(0, 12)}`,
        businessId,
        statementId,
        importId: statementId,
        bankAccountId: payload.bankAccountId,
        date: row.date,
        transactionDate: row.date,
        description: row.description,
        referenceNumber: row.referenceNumber,
        debit: dr,
        withdrawalAmount: dr,
        credit: cr,
        depositAmount: cr,
        balance: row.balance,
        matchedStatus: 'unmatched',
        isReconciled: false,
        rowChecksum: hashKey,
      });
    }

    const stmt: BankStatementImport = {
      id: statementId,
      businessId,
      bankAccountId: payload.bankAccountId,
      bankAccountName: bank.accountName,
      fileName: payload.fileName || 'statement.csv',
      fileType: 'csv',
      importDate: new Date().toISOString().slice(0, 10),
      importedAt: new Date().toISOString(),
      totalRows: parsedRows.length,
      importedRowsCount: newLines.length,
      duplicateRowsCount: duplicateCount,
      closingBalance: parsedRows[parsedRows.length - 1]?.balance,
      checksum: crypto.createHash('sha256').update(payload.csvContent).digest('hex'),
      status: 'imported',
    };

    await this.store.saveStatement(businessId, stmt);
    await this.store.saveStatementLines(businessId, newLines);
    await this.store.logAudit(businessId, userId, 'import_bank_statement', 'bank_statement', stmt.id, {
      bankAccountId: bank.id,
      importedRows: newLines.length,
      duplicatesSkipped: duplicateCount,
    });

    return { statement: stmt, importedLines: newLines, duplicateRowsSkipped: duplicateCount };
  }

  public async getReconciliationWorkspace(businessId: string, bankAccountId: string) {
    const [banks, lines, journals, vouchers, transfers, reconciliations] = await Promise.all([
      this.store.listBankAccounts(businessId),
      this.store.listStatementLines(businessId, bankAccountId),
      this.store.listJournalEntries(businessId),
      this.store.listPaymentVouchers(businessId),
      this.store.listFundTransfers(businessId),
      this.store.listReconciliations(businessId, bankAccountId),
    ]);
    const bank = banks.find((b) => b.id === bankAccountId);
    if (!bank) throw new ParityError('Bank account not found.', 'BANK_NOT_FOUND', 404);

    const bookById = new Map<string, any>();
    for (const item of extractBankBookTransactions(bank.linkedAccountId || bankAccountId, journals, vouchers, transfers)) {
      bookById.set(item.id, item);
    }
    // Also surface all posted journal lines on code 1020 + direct transfers & vouchers targeting this bank account
    for (const item of extractBankBookTransactions('acc_bank_default', journals, vouchers, transfers)) {
      bookById.set(item.id, item);
    }
    for (const ft of transfers) {
      if (ft.status === 'cancelled') continue;
      if (ft.destinationAccountId === bankAccountId) {
        bookById.set(ft.id, {
          id: ft.id,
          date: ft.date,
          type: 'transfer_in',
          referenceNumber: ft.transferNumber,
          particulars: ft.narration || `Transfer in from ${ft.sourceAccountName || ft.sourceAccountId}`,
          debit: ft.amount,
          credit: 0,
          isMatched: lines.some((l) => l.matchedTransactionId === ft.id),
        });
      } else if (ft.sourceAccountId === bankAccountId) {
        bookById.set(ft.id, {
          id: ft.id,
          date: ft.date,
          type: 'transfer_out',
          referenceNumber: ft.transferNumber,
          particulars: ft.narration || `Transfer out to ${ft.destinationAccountName || ft.destinationAccountId}`,
          debit: 0,
          credit: ft.amount,
          isMatched: lines.some((l) => l.matchedTransactionId === ft.id),
        });
      }
    }

    const bookTransactions = Array.from(bookById.values());
    const unmatched = lines.filter((l) => l.matchedStatus !== 'matched' && l.matchedStatus !== 'ignored');
    const matchOut = autoMatchBankTransactions(unmatched, bookTransactions);

    const lineById = new Map(lines.map((l) => [l.id, l]));
    const suggestedMatches = matchOut.matches
      .map((m) => {
        const sLine = lineById.get(m.statementLineId);
        const bItem = bookById.get(m.bookTransactionId);
        if (!sLine || !bItem) return null;
        return {
          statementLineId: m.statementLineId,
          bookTransactionId: m.bookTransactionId,
          confidence: sLine.referenceNumber && sLine.referenceNumber === bItem.referenceNumber ? 'HIGH' : 'MEDIUM',
          statementLine: sLine,
          bookItem: bItem,
        };
      })
      .filter(Boolean);

    return {
      bankAccount: bank,
      statementLines: lines,
      bookTransactions,
      suggestedMatches,
      reconciliations,
    };
  }

  public async matchStatementLine(
    businessId: string,
    userId: string,
    lineId: string,
    payload: { action: 'match' | 'unmatch' | 'ignore'; bookTransactionId?: string; matchedType?: 'voucher' | 'transfer' | 'expense' | 'manual' }
  ) {
    const lines = await this.store.listStatementLines(businessId);
    const line = lines.find((l) => l.id === lineId);
    if (!line) throw new ParityError('Statement line not found.', 'LINE_NOT_FOUND', 404);

    if (payload.action === 'unmatch') {
      const updated: BankStatementLine = {
        ...line,
        matchedStatus: 'unmatched',
        isReconciled: false,
        matchedTransactionId: undefined,
        matchedVoucherId: undefined,
        matchedType: undefined,
      };
      await this.store.updateStatementLine(businessId, updated);
      await this.store.logAudit(businessId, userId, 'unmatch_statement_line', 'bank_statement_line', line.id, {});
      return updated;
    }

    if (payload.action === 'ignore') {
      const updated: BankStatementLine = { ...line, matchedStatus: 'ignored', isReconciled: false };
      await this.store.updateStatementLine(businessId, updated);
      return updated;
    }

    if (!payload.bookTransactionId) {
      throw new ParityError('Book transaction ID is required to confirm match.', 'MISSING_BOOK_TX', 400);
    }
    const updated: BankStatementLine = {
      ...line,
      matchedStatus: 'matched',
      isReconciled: true,
      matchedTransactionId: payload.bookTransactionId,
      matchedVoucherId: payload.matchedType === 'voucher' ? payload.bookTransactionId : undefined,
      matchedType: payload.matchedType || 'manual',
    };
    await this.store.updateStatementLine(businessId, updated);
    await this.store.logAudit(businessId, userId, 'match_statement_line', 'bank_statement_line', line.id, {
      bookTransactionId: payload.bookTransactionId,
    });
    return updated;
  }

  public async completeReconciliation(
    businessId: string,
    userId: string,
    payload: { bankAccountId: string; reconciliationDate?: string; statementClosingBalance: number; notes?: string }
  ) {
    const date = payload.reconciliationDate || new Date().toISOString().slice(0, 10);
    await this.assertPeriodOpen(businessId, date);

    const [banks, lines] = await Promise.all([
      this.store.listBankAccounts(businessId),
      this.store.listStatementLines(businessId, payload.bankAccountId),
    ]);
    const bank = banks.find((b) => b.id === payload.bankAccountId);
    if (!bank) throw new ParityError('Bank account not found.', 'BANK_NOT_FOUND', 404);

    const bookBalance = Number(bank.currentBalance || 0);
    const stmtBalance = Number(payload.statementClosingBalance || 0);
    const difference = round2(safeSub(stmtBalance, bookBalance));
    const matchedCount = lines.filter((l) => l.matchedStatus === 'matched').length;

    const rec: BankReconciliation = {
      id: `rec_${crypto.randomUUID().slice(0, 12)}`,
      businessId,
      bankAccountId: bank.id,
      reconciliationDate: date,
      statementDate: date,
      statementClosingBalance: stmtBalance,
      bookClosingBalance: bookBalance,
      difference,
      unreconciledAmount: difference,
      isBalanced: Math.abs(difference) <= 0.01,
      matchedCount,
      status: Math.abs(difference) <= 0.01 ? 'completed' : 'in_progress',
      completedAt: Math.abs(difference) <= 0.01 ? new Date().toISOString() : undefined,
      notes: payload.notes,
      createdAt: new Date().toISOString(),
    };

    const saved = await this.store.saveReconciliation(businessId, rec);
    await this.store.logAudit(businessId, userId, 'complete_reconciliation', 'bank_reconciliation', saved.id, {
      bankAccountId: bank.id,
      difference,
      matchedCount,
    });
    return saved;
  }

  // ===========================================================================
  // 3. ADVANCED ACCOUNTING: MANUAL JOURNAL VOUCHERS & FINANCIAL PERIODS
  // ===========================================================================
  public async listAccounts(businessId: string) {
    return this.store.listAccounts(businessId);
  }

  public async listJournalEntries(businessId: string) {
    return this.store.listJournalEntries(businessId);
  }

  public async createManualJournal(
    businessId: string,
    userId: string,
    idempotencyKey: string | undefined,
    payload: ManualJournalInput & { status?: 'draft' | 'posted' }
  ) {
    const result = await this.concurrency.runIdempotent({
      businessId,
      userId,
      idempotencyKey,
      operation: 'mobile:manual_journal',
      execute: async () => {
        if (!payload.date || !payload.narration?.trim()) {
          throw new ParityError('Date and narration are required.', 'INVALID_JOURNAL', 400);
        }
        await this.assertPeriodOpen(businessId, payload.date);

        const accounts = await this.store.listAccounts(businessId);
        // Validate each line account exists & is active in this business
        for (const l of payload.lines || []) {
          const acc = accounts.find((a) => a.id === l.accountId);
          if (!acc) throw new ParityError(`Account "${l.accountId}" does not belong to this business.`, 'ACCOUNT_NOT_FOUND', 404);
          if (!acc.isActive) throw new ParityError(`Account "${acc.name}" is inactive.`, 'ACCOUNT_INACTIVE', 400);
        }

        const seq = payload.status === 'draft'
          ? null
          : await this.concurrency.allocateNextNumber(businessId, 'JRN', payload.date).catch(() => null);
        const entryNumber = payload.status === 'draft'
          ? `DFT-JV-${Date.now().toString().slice(-5)}`
          : seq?.formattedNumber || `JV-${Date.now().toString().slice(-6)}`;

        let built: JournalEntry;
        try {
          built = createManualJournalEntry(payload, accounts, entryNumber, businessId);
        } catch (err: any) {
          throw new ParityError(err.message || 'Journal voucher validation failed.', 'UNBALANCED_JOURNAL', 400);
        }

        built.status = payload.status === 'draft' ? 'draft' : 'posted';
        built.createdBy = userId;
        const saved = await this.store.saveJournalEntry(businessId, built);
        await this.store.logAudit(businessId, userId, built.status === 'draft' ? 'create_draft_journal' : 'post_manual_journal', 'journal_entry', saved.id, {
          entryNumber: saved.entryNumber,
          totalDebit: saved.totalDebit,
          status: saved.status,
        });
        return { status: 201, body: { journal: saved } };
      },
    });
    return { ...result.body, replayed: result.replayed };
  }

  public async updateDraftJournal(businessId: string, userId: string, journalId: string, payload: ManualJournalInput) {
    const entries = await this.store.listJournalEntries(businessId);
    const existing = entries.find((j) => j.id === journalId);
    if (!existing) throw new ParityError('Journal entry not found.', 'JOURNAL_NOT_FOUND', 404);
    if (existing.status !== 'draft') {
      throw new ParityError('Posted or voided journal entries are immutable. Use reversal instead.', 'IMMUTABLE_POSTED_JOURNAL', 409);
    }

    await this.assertPeriodOpen(businessId, payload.date);
    const accounts = await this.store.listAccounts(businessId);
    const built = createManualJournalEntry(payload, accounts, existing.entryNumber, businessId);
    built.id = existing.id;
    built.status = 'draft';
    built.createdAt = existing.createdAt;
    built.createdBy = userId;

    const saved = await this.store.saveJournalEntry(businessId, built);
    await this.store.logAudit(businessId, userId, 'update_draft_journal', 'journal_entry', saved.id, { entryNumber: saved.entryNumber });
    return saved;
  }

  public async postDraftJournal(businessId: string, userId: string, journalId: string) {
    const entries = await this.store.listJournalEntries(businessId);
    const existing = entries.find((j) => j.id === journalId);
    if (!existing) throw new ParityError('Journal entry not found.', 'JOURNAL_NOT_FOUND', 404);
    if (existing.status !== 'draft') {
      throw new ParityError('Only draft journals can be posted.', 'NOT_A_DRAFT', 409);
    }
    await this.assertPeriodOpen(businessId, existing.date);
    const accounts = await this.store.listAccounts(businessId);
    const val = validateJournalEntry(existing, accounts);
    if (!val.valid) throw new ParityError(val.error || 'Journal entry failed validation.', 'INVALID_JOURNAL', 400);

    const seq = await this.concurrency.allocateNextNumber(businessId, 'JRN', existing.date).catch(() => null);
    const posted: JournalEntry = {
      ...existing,
      entryNumber: seq?.formattedNumber || existing.entryNumber.replace(/^DFT-/, ''),
      status: 'posted',
    };
    const saved = await this.store.saveJournalEntry(businessId, posted);
    await this.store.logAudit(businessId, userId, 'post_manual_journal', 'journal_entry', saved.id, { entryNumber: saved.entryNumber });
    return saved;
  }

  public async reverseJournal(businessId: string, userId: string, journalId: string, reason: string) {
    const lockKey = `${businessId}:${journalId}`;
    if (this.inFlightJournalReversals.has(lockKey)) {
      throw new ParityError('Journal reversal is already in progress.', 'REVERSAL_IN_PROGRESS', 409);
    }
    this.inFlightJournalReversals.add(lockKey);
    try {
      const entries = await this.store.listJournalEntries(businessId);
      const existing = entries.find((j) => j.id === journalId);
      if (!existing) throw new ParityError('Journal entry not found.', 'JOURNAL_NOT_FOUND', 404);
      if (existing.status !== 'posted') {
        throw new ParityError('Only posted journal entries can be reversed.', 'CANNOT_REVERSE_DRAFT', 409);
      }
      if (existing.reversalEntryId || existing.reversalOf || entries.some((j) => j.reversalOf === existing.id)) {
        throw new ParityError('Journal entry has already been reversed.', 'ALREADY_REVERSED', 409);
      }

      const revDate = new Date().toISOString().slice(0, 10);
      await this.assertPeriodOpen(businessId, revDate);

      const reversal = createReversalJournalEntry(existing, reason || 'Manual reversal');
      reversal.businessId = businessId;
      reversal.date = revDate;
      reversal.createdBy = userId;

      await this.store.saveJournalEntry(businessId, reversal);
      const updatedOrig = await this.store.saveJournalEntry(businessId, {
        ...existing,
        reversalEntryId: reversal.id,
      });

      await this.store.logAudit(businessId, userId, 'reverse_journal', 'journal_entry', existing.id, {
        originalEntryNumber: existing.entryNumber,
        reversalEntryNumber: reversal.entryNumber,
        reason,
      });
      return { original: updatedOrig, reversal };
    } finally {
      this.inFlightJournalReversals.delete(lockKey);
    }
  }

  public async listFinancialPeriods(businessId: string) {
    let periods = await this.store.listAccountingPeriods(businessId);
    if (periods.length === 0) {
      const fyName = getFinancialYearName(new Date().toISOString().slice(0, 10));
      const generated = generateStandardPeriods(businessId);
      for (const p of generated) {
        await this.store.upsertAccountingPeriod(businessId, { ...p, id: `${businessId.slice(0, 8)}_${p.id}` });
      }
      void fyName;
      periods = await this.store.listAccountingPeriods(businessId);
    }
    return periods;
  }

  public async lockOrUnlockPeriod(
    businessId: string,
    userId: string,
    role: string,
    periodId: string,
    action: 'lock' | 'unlock',
    reason?: string
  ) {
    const normalizedRole = String(role || '').toLowerCase();
    if (action === 'lock' && !['owner', 'admin', 'accountant'].includes(normalizedRole)) {
      throw new ParityError('Only owners, admins, or accountants can lock financial periods.', 'FORBIDDEN', 403);
    }
    if (action === 'unlock' && !['owner', 'admin'].includes(normalizedRole)) {
      throw new ParityError('Only business owners or administrators can unlock a closed financial period.', 'FORBIDDEN', 403);
    }
    if (action === 'unlock' && (!reason || reason.trim().length < 5)) {
      throw new ParityError('A detailed reason (minimum 5 characters) is required to unlock a period.', 'REASON_REQUIRED', 400);
    }

    const periods = await this.listFinancialPeriods(businessId);
    const period = periods.find((p) => p.id === periodId);
    if (!period) throw new ParityError('Financial period not found.', 'PERIOD_NOT_FOUND', 404);

    const now = new Date().toISOString();
    const updated: AccountingPeriod =
      action === 'lock'
        ? { ...period, status: 'locked', closedAt: now, closedBy: userId }
        : { ...period, status: 'open', reopenedAt: now, reopenedBy: userId, reopenReason: reason!.trim() };

    const saved = await this.store.upsertAccountingPeriod(businessId, updated);
    await this.store.logAudit(businessId, userId, action === 'lock' ? 'lock_financial_period' : 'unlock_financial_period', 'accounting_period', saved.id, {
      periodName: saved.name,
      status: saved.status,
      reason: reason || null,
    });
    return saved;
  }

  // ===========================================================================
  // 4. COMPLETE 10-CATEGORY FINANCIAL REPORTING & .XLSX / .CSV EXPORTS
  // ===========================================================================
  public resolveDateRange(filters?: ReportFilterParams): { dateFrom?: string; dateTo?: string } {
    if (filters?.dateFrom || filters?.dateTo) {
      return { dateFrom: filters.dateFrom, dateTo: filters.dateTo };
    }
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    switch (filters?.preset) {
      case 'today':
        return { dateFrom: today, dateTo: today };
      case 'this_month': {
        const y = now.getFullYear();
        const m = String(now.getMonth() + 1).padStart(2, '0');
        return { dateFrom: `${y}-${m}-01`, dateTo: today };
      }
      case 'this_quarter': {
        const qStartMonth = Math.floor(now.getMonth() / 3) * 3 + 1;
        return { dateFrom: `${now.getFullYear()}-${String(qStartMonth).padStart(2, '0')}-01`, dateTo: today };
      }
      case 'this_fy': {
        const fyYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
        return { dateFrom: `${fyYear}-04-01`, dateTo: `${fyYear + 1}-03-31` };
      }
      case 'last_fy': {
        const fyYear = (now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1) - 1;
        return { dateFrom: `${fyYear}-04-01`, dateTo: `${fyYear + 1}-03-31` };
      }
      default:
        return { dateFrom: undefined, dateTo: undefined };
    }
  }

  public async generateReport(businessId: string, category: ReportCategory, filters?: ReportFilterParams) {
    const { dateFrom, dateTo } = this.resolveDateRange(filters);
    const [accounts, journalsAll, invoicesAll, items, parties, expensesAll, vouchersAll] = await Promise.all([
      this.store.listAccounts(businessId),
      this.store.listJournalEntries(businessId),
      this.store.listInvoices(businessId),
      this.store.listItems(businessId),
      this.store.listParties(businessId),
      this.store.listExpenses(businessId),
      this.store.listPaymentVouchers(businessId),
    ]);

    const journals = filters?.branchId ? journalsAll.filter((j) => j.branchId === filters.branchId) : journalsAll;
    const invoices = invoicesAll.filter((inv) => {
      if (inv.deleted || inv.status === 'Cancelled') return false;
      if (dateFrom && inv.date < dateFrom) return false;
      if (dateTo && inv.date > dateTo) return false;
      if (filters?.partyId && inv.partyId !== filters.partyId) return false;
      if (filters?.branchId && inv.branchId !== filters.branchId) return false;
      return true;
    });

    const expenses = expensesAll.filter((e) => (!dateFrom || e.date >= dateFrom) && (!dateTo || e.date <= dateTo));

    switch (category) {
      case 'pnl':
        return { category, dateRange: { dateFrom, dateTo }, data: generateProfitAndLoss(accounts, journals, dateFrom, dateTo) };
      case 'balance_sheet':
        return { category, dateRange: { dateFrom, dateTo }, data: generateBalanceSheet(accounts, journals, dateTo || filters?.asOfDate) };
      case 'cash_flow': {
        const start = dateFrom || `${new Date().getFullYear()}-04-01`;
        const end = dateTo || new Date().toISOString().slice(0, 10);
        return { category, dateRange: { dateFrom: start, dateTo: end }, data: generateCashFlowStatement(accounts, journals, start, end) };
      }
      case 'daybook':
        return { category, dateRange: { dateFrom, dateTo }, data: generateDaybook(journals, dateFrom, dateTo) };
      case 'trial':
        return { category, dateRange: { dateFrom, dateTo }, data: generateTrialBalance(accounts, journals, dateFrom, dateTo) };
      case 'general_ledger': {
        const targetAcc = accounts.find((a) => a.id === filters?.accountId) || accounts[0];
        return {
          category,
          dateRange: { dateFrom, dateTo },
          accounts,
          data: targetAcc ? generateGeneralLedger(targetAcc, journals, dateFrom, dateTo) : null,
        };
      }
      case 'profitability':
        return { category, dateRange: { dateFrom, dateTo }, data: generateItemProfitability(invoices) };
      case 'tax': {
        const bizProfile = await (this.store as any).getBusinessProfile?.(businessId).catch(() => null);
        const profile = (bizProfile as any)?.profile || bizProfile || { name: 'Business', gstin: '', state: 'Maharashtra' };
        const g1 = buildGstr1Report({
          profile,
          invoices,
          parties,
          filter: { dateFrom, dateTo },
        });
        const g3 = buildGstr3bReport({
          profile,
          invoices,
          expenses,
          parties,
          filter: { dateFrom, dateTo },
        });
        const outputTax = {
          taxable: g1.totals.totalTaxableValue,
          cgst: g1.totals.totalCgst,
          sgst: round2(safeAdd(g1.totals.totalSgst, g1.totals.totalUtgst)),
          utgst: g1.totals.totalUtgst,
          igst: g1.totals.totalIgst,
          cess: g1.totals.totalCess,
        };
        const inputTax = {
          taxable: round2(
            invoices
              .filter((i) => (i.type as string) === 'Purchase' || i.type === 'Purchase Invoice')
              .reduce((s, i) => safeAdd(s, i.taxableAmount), 0)
          ),
          cgst: g3.table4.netItcAvailable.cgst,
          sgst: round2(safeAdd(g3.table4.netItcAvailable.sgst, g3.table4.netItcAvailable.utgst)),
          utgst: g3.table4.netItcAvailable.utgst,
          igst: g3.table4.netItcAvailable.igst,
          cess: g3.table4.netItcAvailable.cess,
        };
        return {
          category,
          dateRange: { dateFrom, dateTo },
          data: {
            outputTax,
            inputTax,
            netPayable: g3.table6.totals.cashRequiredBeforeChallan,
            hsnSummary: g1.hsn.map((h) => ({
              hsn: h.hsnSacCode,
              description: h.description,
              taxable: h.taxableValue,
              cgst: h.cgst,
              sgst: round2(safeAdd(h.sgst, h.utgst)),
              utgst: h.utgst,
              igst: h.igst,
              cess: h.cess,
              qty: h.totalQty,
            })),
            gstr1Count: g1.totals.documentCount,
            gstr3bExpenseInputGst: round2(expenses.reduce((s, e) => safeAdd(s, e.gstAmount || 0), 0)),
            gstr1: g1,
            gstr3b: g3,
          },
        };
      }
      case 'hierarchy_ageing': {
        const asOf = filters?.asOfDate || dateTo || new Date().toISOString().slice(0, 10);
        const rpAgeing = computeReceivablesPayablesAgeing(parties, invoicesAll, asOf);
        const consolidated = computeHierarchicalAgeingReport({
          groupBy: filters?.groupBy === 'branch' ? 'branch' : 'parent_consolidated',
          asOfDate: asOf,
          parties: parties as any,
          branches: [],
          invoices: invoicesAll,
        });
        void vouchersAll;
        return {
          category,
          dateRange: { dateFrom, dateTo: asOf },
          data: { ...rpAgeing, consolidated },
        };
      }
      case 'registers': {
        const regType = (filters?.registerType || 'sales') as GstRegisterType;
        const rows = buildGstRegisterRows({
          registerType: regType,
          invoices: invoicesAll,
          expenses: expensesAll,
          parties,
          dateFrom,
          dateTo,
          partyId: filters?.partyId,
        });
        return {
          category,
          dateRange: { dateFrom, dateTo },
          data: { registerType: regType, rows },
        };
      }
      default:
        throw new ParityError(`Unsupported report category "${category}".`, 'UNSUPPORTED_REPORT', 400);
    }
  }

  public async exportReportFile(
    businessId: string,
    category: ReportCategory,
    filters: ReportFilterParams | undefined,
    format: 'csv' | 'xlsx'
  ) {
    const report = await this.generateReport(businessId, category, filters);
    let rows: Record<string, any>[] = [];
    const data: any = report.data;

    switch (category) {
      case 'pnl':
        rows = [
          ...data.revenueLines.map((r: any) => ({ Section: 'Income', Account: r.accountName, Amount: r.amount })),
          ...data.expenseLines.map((e: any) => ({ Section: 'Expense', Account: e.accountName, Amount: e.amount })),
          { Section: 'Summary', Account: 'Gross Profit', Amount: data.grossProfit },
          { Section: 'Summary', Account: 'Net Profit', Amount: data.netProfit },
        ];
        break;
      case 'balance_sheet': {
        const flattenSec = (secName: string, sec: any) =>
          (sec?.lines || []).map((l: any) => ({ Section: secName, Code: l.accountCode, Account: l.accountName, Amount: l.amount }));
        rows = [
          ...flattenSec('Cash & Bank', data.assets?.cashAndBank),
          ...flattenSec('Accounts Receivable', data.assets?.accountsReceivable),
          ...flattenSec('Inventory', data.assets?.inventory),
          ...flattenSec('Other Current Assets & GST Input', data.assets?.otherCurrentAssets),
          ...flattenSec('Fixed Assets', data.assets?.fixedAssets),
          ...flattenSec('Accounts Payable', data.liabilities?.accountsPayable),
          ...flattenSec('GST Output Liabilities', data.liabilities?.gstLiabilities),
          ...flattenSec('Loans & Borrowings', data.liabilities?.loans),
          ...flattenSec('Other Current Liabilities', data.liabilities?.otherCurrentLiabilities),
          ...flattenSec('Owner Capital', data.equity?.ownerCapital),
          ...flattenSec('Drawings', data.equity?.drawings),
          ...flattenSec('Retained Earnings', data.equity?.retainedEarnings),
          { Section: 'Equity', Code: '', Account: 'Current Period Net Profit', Amount: data.equity?.currentPeriodProfit || 0 },
          { Section: 'Summary', Code: '', Account: 'Total Assets', Amount: data.assets?.totalAssets || 0 },
          { Section: 'Summary', Code: '', Account: 'Total Liabilities & Equity', Amount: data.totalLiabilitiesAndEquity || 0 },
        ];
        break;
      }
      case 'cash_flow':
        rows = [
          { Category: 'Opening Balance', Line: 'Opening Cash & Bank', Amount: data.openingCashAndBank ?? data.openingCashBalance ?? 0 },
          { Category: 'Operating', Line: 'Net Operating Cash Flow', Amount: data.operatingActivities?.netCashFlow ?? data.operatingActivities?.netOperatingCash ?? 0 },
          { Category: 'Investing', Line: 'Net Investing Cash Flow', Amount: data.investingActivities?.netCashFlow ?? data.investingActivities?.netInvestingCash ?? 0 },
          { Category: 'Financing', Line: 'Net Financing Cash Flow', Amount: data.financingActivities?.netCashFlow ?? data.financingActivities?.netFinancingCash ?? 0 },
          { Category: 'Closing Balance', Line: 'Closing Cash & Bank', Amount: data.closingCashAndBank ?? data.closingCashBalance ?? 0 },
        ];
        break;
      case 'daybook':
        rows = (data || []).map((r: any) => ({
          Date: r.date,
          VoucherNumber: r.voucherNumber,
          VoucherType: r.voucherType,
          Party: r.partyName || '',
          Narration: r.narration,
          Debit: r.debit,
          Credit: r.credit,
        }));
        break;
      case 'trial':
        rows = (data?.rows || []).map((r: any) => ({
          Code: r.accountCode,
          Account: r.accountName,
          Type: r.type ?? r.accountType ?? '',
          Debit: r.debit ?? r.debitBalance ?? 0,
          Credit: r.credit ?? r.creditBalance ?? 0,
        }));
        break;
      case 'general_ledger':
        rows = (data?.transactions || []).map((r: any) => ({
          Date: r.date,
          Voucher: r.voucherNumber,
          Source: r.sourceType,
          Particulars: r.particulars,
          Debit: r.debit,
          Credit: r.credit,
          Balance: r.runningBalance,
        }));
        break;
      case 'profitability':
        rows = (data || []).map((r: any) => ({
          Item: r.productName,
          QtySold: r.quantitySold,
          Revenue: r.salesRevenue,
          COGS: r.costOfGoodsSold,
          GrossProfit: r.grossProfit,
          MarginPct: r.grossMarginPercentage ?? r.profitMarginPercentage ?? 0,
        }));
        break;
      case 'tax':
        rows = (data?.hsnSummary || []).map((r: any) => ({
          HSN_SAC: r.hsn,
          Description: r.description,
          Qty: r.qty,
          TaxableValue: r.taxable,
          CGST: r.cgst,
          SGST: r.sgst,
          IGST: r.igst,
        }));
        break;
      case 'hierarchy_ageing':
        rows = (data?.consolidated || []).map((r: any) => ({
          GroupName: r.label,
          TotalDue: r.totalOutstanding,
          Current: r.current,
          Days_1_30: r.days1to30,
          Days_31_60: r.days31to60,
          Days_61_90: r.days61to90,
          Over_90_Days: r.days90Plus,
        }));
        break;
      case 'registers':
        rows = data?.rows || [];
        break;
    }

    if (rows.length === 0) {
      rows = [{ Message: 'No records matched selected report filters' }];
    }

    const today = new Date().toISOString().slice(0, 10);
    if (format === 'xlsx') {
      const ws = XLSX.utils.json_to_sheet(rows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, category.slice(0, 31));
      const base64 = XLSX.write(wb, { type: 'base64', bookType: 'xlsx' });
      return {
        filename: `BazaarGuru_${category}_${today}.xlsx`,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        format: 'xlsx' as const,
        contentBase64: base64,
        rowCount: rows.length,
      };
    }

    const csvBody = '\uFEFF' + convertToCSV(rows);
    return {
      filename: `BazaarGuru_${category}_${today}.csv`,
      mimeType: 'text/csv;charset=utf-8',
      format: 'csv' as const,
      contentBase64: Buffer.from(csvBody, 'utf8').toString('base64'),
      rowCount: rows.length,
    };
  }
}
