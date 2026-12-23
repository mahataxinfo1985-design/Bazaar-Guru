import crypto from 'crypto';
import path from 'path';
import { getSupabaseAdmin } from '../lib/supabaseAdmin';
import { HsnRepository, getHsnRepository } from '../hsn/hsnRepository';
import { getDocumentPermissionScope, isPurchaseScopeDocumentType } from '../../src/services/auth/rbacService';
import {
  ConcurrencyError,
  ConcurrencyService,
  DocSequenceCode,
  SupabaseConcurrencyStore,
} from './concurrencyService';
import { validateGstinFormat } from './customerHierarchyService';
import { round2, safeAdd, safeSub } from '../../src/utils/decimal';
import {
  calculateGstDocument,
  calculationResultFromStoredInvoice,
  numberToIndianWords,
  shouldRecalculateDocument,
} from '../../src/utils/gstEngine';
import { canPostToDate } from '../../src/services/accounting/periodService';
import { generateDefaultAccounts } from '../../src/services/accounting/chartOfAccounts';
import { resolveGstState } from '../../src/services/gst/gstConstants';
import {
  createCOGSJournalEntry,
  createExpenseJournalEntry,
  createPartyOpeningBalanceJournalEntry,
  createPaymentInJournalEntry,
  createPaymentOutJournalEntry,
  createPurchaseInvoiceJournalEntry,
  createPurchaseReturnJournalEntry,
  createReversalJournalEntry,
  createSalesInvoiceJournalEntry,
  createSalesReturnCOGSJournalEntry,
  createSalesReturnJournalEntry,
} from '../../src/services/accounting/journalEngine';
import {
  addValuationLayer,
  calculateCOGSWeightedAverage,
  computeWeightedAverageCost,
  consumeFIFOLayers,
  restoreFIFOLayers,
} from '../../src/services/inventory/valuationService';
import {
  computeGodownStockQty,
  isPhysicalGoodsLine,
  normalizeInvoiceMode,
  resolveEffectiveWarehouse,
  resolveNewInvoiceMode,
  shouldAffectInventoryForDocument,
} from '../../src/services/inventory/invoiceModeService';
import type {
  BusinessProfile,
  Expense,
  ExpenseCategory,
  Invoice,
  InvoiceItem,
  InvoiceMode,
  InvoiceType,
  Item,
  Party,
  StockMovement,
} from '../../src/types';
import type { Account, AccountingPeriod, JournalEntry, PaymentVoucher } from '../../src/types/accounting';
import type { BankAccount } from '../../src/types/banking';
import type { InventoryValuationLayer, ProductBatch, Warehouse } from '../../src/types/inventory';

export class MobileSyncError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: any;

  constructor(message: string, code: string, statusCode = 400, details?: any) {
    super(message);
    this.name = 'MobileSyncError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export interface DevicePushTokenRecord {
  id: string;
  userId: string;
  businessId: string | null;
  expoPushToken: string;
  platform: 'android' | 'ios' | 'web';
  deviceName?: string;
  appVersion?: string;
  isActive: boolean;
  lastSeenAt: string;
}

export interface WorkspaceBootstrapPayload {
  businessId: string;
  profile: BusinessProfile;
  settingsPayload: Record<string, any> | null;
  parties: Party[];
  items: Item[];
  warehouses?: Warehouse[];
  invoices: Invoice[];
  expenses: Expense[];
  paymentVouchers: PaymentVoucher[];
  accounts: Account[];
  journalEntries: JournalEntry[];
  stockMovements: StockMovement[];
  bankAccounts: BankAccount[];
  dashboard: DashboardKpiSummary;
  source: 'relational' | 'snapshot_fallback';
  syncedAt: string;
}

export interface DashboardKpiSummary {
  todaySales: number;
  totalSales: number;
  totalPurchases: number;
  outstandingReceivables: number;
  outstandingPayables: number;
  cashAndBankBalance: number;
  lowStockCount: number;
  recentInvoices: Invoice[];
  recentPayments: PaymentVoucher[];
}

export interface MobileSyncStore {
  getBusinessProfile(businessId: string): Promise<{ profile: BusinessProfile; settingsPayload: Record<string, any> | null } | null>;
  saveBusinessProfile(
    businessId: string,
    ownerId: string,
    patch: Partial<BusinessProfile>,
    settingsPayload?: Record<string, any> | null
  ): Promise<BusinessProfile>;

  listParties(businessId: string): Promise<Party[]>;
  getParty(businessId: string, partyId: string): Promise<Party | null>;
  upsertParty(businessId: string, party: Party): Promise<Party>;
  deleteParty?(businessId: string, partyId: string): Promise<void>;

  listItems(businessId: string): Promise<Item[]>;
  getItem(businessId: string, itemId: string): Promise<Item | null>;
  findItemByBarcode(businessId: string, barcode: string): Promise<Item | null>;
  upsertItem(businessId: string, item: Item): Promise<Item>;
  deleteItem?(businessId: string, itemId: string): Promise<void>;

  listInvoices(businessId: string): Promise<Invoice[]>;
  getInvoice(businessId: string, invoiceId: string): Promise<Invoice | null>;
  saveInvoiceWithItems(businessId: string, invoice: Invoice): Promise<Invoice>;
  deleteInvoice?(businessId: string, invoiceId: string): Promise<void>;

  listExpenses(businessId: string): Promise<Expense[]>;
  upsertExpense(businessId: string, expense: Expense): Promise<Expense>;
  deleteExpense?(businessId: string, expenseId: string): Promise<void>;

  listPaymentVouchers(businessId: string): Promise<PaymentVoucher[]>;
  savePaymentVoucher(businessId: string, voucher: PaymentVoucher): Promise<PaymentVoucher>;
  deletePaymentVoucher?(businessId: string, voucherId: string): Promise<void>;

  listAccounts(businessId: string): Promise<Account[]>;
  listJournalEntries(businessId: string): Promise<JournalEntry[]>;
  saveJournalEntry?(businessId: string, entry: JournalEntry): Promise<JournalEntry>;
  deleteJournalBySource?(businessId: string, sourceId: string): Promise<void>;
  listStockMovements(businessId: string): Promise<StockMovement[]>;
  saveStockMovement(businessId: string, movement: StockMovement): Promise<StockMovement>;
  deleteStockMovement?(businessId: string, movementId: string): Promise<void>;
  transitionInvoiceStatusIfMatch?(
    businessId: string,
    invoiceId: string,
    expectedFromStatus: Invoice['status'],
    patch: { status: Invoice['status']; cancelReason?: string; notes?: string; updatedAt: string }
  ): Promise<boolean>;
  logAudit?(
    businessId: string,
    userId: string,
    action: string,
    entityType: string,
    entityId: string,
    metadata?: Record<string, any>
  ): Promise<void>;
  listBankAccounts(businessId: string): Promise<BankAccount[]>;
  listWarehouses?(businessId: string): Promise<Warehouse[]>;
  listInventoryLayers?(businessId: string): Promise<InventoryValuationLayer[]>;
  saveInventoryLayer?(businessId: string, layer: InventoryValuationLayer): Promise<InventoryValuationLayer>;
  listAccountingPeriods?(businessId: string): Promise<AccountingPeriod[]>;
  listBatches?(businessId: string): Promise<ProductBatch[]>;

  downloadLegacySnapshot?(businessId: string): Promise<any | null>;

  upsertPushToken(record: DevicePushTokenRecord): Promise<DevicePushTokenRecord>;
  deactivatePushToken(userId: string, expoPushToken: string): Promise<void>;
  listActivePushTokensForBusiness(businessId: string): Promise<DevicePushTokenRecord[]>;

  createSignedDocumentUpload?(
    businessId: string,
    storagePath: string
  ): Promise<{ signedUrl: string; token: string; path: string }>;
  createSignedDocumentDownload?(businessId: string, storagePath: string): Promise<string>;
}

function isPurchaseDocumentType(type: InvoiceType | string): boolean {
  return type === 'Purchase Invoice' || type === 'Purchase';
}

function getDocumentStockDirection(type: InvoiceType | string): {
  mode: 'outward' | 'inward' | 'none';
  movementType: StockMovement['movementType'];
  referenceType: StockMovement['referenceType'];
} {
  if (
    type === 'Tax Invoice' ||
    type === 'Non-GST Invoice' ||
    type === 'Bill of Supply' ||
    type === 'Export Invoice' ||
    type === 'SEZ Invoice' ||
    type === 'Delivery Challan'
  ) {
    return { mode: 'outward', movementType: 'sales', referenceType: 'invoice' };
  }
  if (type === 'Credit Note') {
    return { mode: 'inward', movementType: 'sales_return', referenceType: 'credit_note' };
  }
  if (isPurchaseDocumentType(type)) {
    return { mode: 'inward', movementType: 'purchase', referenceType: 'purchase' };
  }
  if (type === 'Purchase Return' || type === 'Purchase Credit Note' || type === 'Debit Note') {
    return { mode: 'outward', movementType: 'purchase_return', referenceType: 'debit_note' };
  }
  return { mode: 'none', movementType: 'opening_stock', referenceType: 'invoice' };
}

function docCodeFromInvoiceType(type: InvoiceType): DocSequenceCode {
  switch (type as string) {
    case 'Purchase Invoice':
    case 'Purchase':
      return 'PB';
    case 'Credit Note':
      return 'CN';
    case 'Debit Note':
    case 'Sales Debit Note':
    case 'Purchase Credit Note':
    case 'Purchase Return':
      return 'DN';
    case 'Delivery Challan':
      return 'DC';
    case 'Proforma Invoice':
    case 'Quotation':
      return 'QUO';
    case 'Bill of Supply':
      return 'BOS';
    case 'Export Invoice':
    case 'SEZ Invoice':
      return 'EXP_INV';
    default:
      return 'INV';
  }
}

export const ALLOWED_MOBILE_UPLOAD_MIMES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
];

export const MAX_MOBILE_UPLOAD_BYTES = 25 * 1024 * 1024;

export function sanitizeUploadFileName(rawName: string): string {
  const base = path.basename(String(rawName || '').replace(/\\/g, '/'));
  const clean = base.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '');
  return clean || `capture_${Date.now()}.jpg`;
}

/**
 * Production Supabase PostgreSQL store for Mobile & Desktop shared sync.
 */
export class SupabaseMobileSyncStore implements MobileSyncStore {
  private async assertRecordOwnerOrNew(table: string, id: string | undefined, businessId: string): Promise<void> {
    const cleanId = String(id || '').trim();
    if (!cleanId) return;
    const admin = getSupabaseAdmin();
    const { data } = await admin.from(table).select('business_id').eq('id', cleanId).maybeSingle();
    if (data && String(data.business_id) !== businessId) {
      throw new MobileSyncError('Cross-business record modification denied.', 'TENANT_FORBIDDEN', 403);
    }
  }

  public async getBusinessProfile(businessId: string) {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('businesses')
      .select('*')
      .eq('id', businessId)
      .maybeSingle();
    if (error) throw new MobileSyncError(error.message, 'DB_ERROR', 500);
    if (!data) return null;
    const settingsPayload =
      data.settings_payload && typeof data.settings_payload === 'object' ? data.settings_payload : null;
    return {
      profile: {
        id: String(data.id),
        name: String(data.trade_name || data.name || 'My Business'),
        legalName: data.legal_name || data.name || undefined,
        gstin: String(data.gstin || ''),
        gstRegime: (data.gst_regime || 'regular') as any,
        registrationType: data.gst_registration_type || data.gst_regime || 'regular',
        isComposition: Boolean(data.is_composition || data.gst_regime === 'composition'),
        compositionCategory: data.composition_category || undefined,
        compositionRate: data.composition_rate !== undefined && data.composition_rate !== null ? Number(data.composition_rate) : undefined,
        defaultGstRate: data.default_gst_rate !== undefined && data.default_gst_rate !== null ? Number(data.default_gst_rate) : undefined,
        taxInclusiveDefault: data.tax_inclusive_default !== undefined ? Boolean(data.tax_inclusive_default) : settingsPayload?.taxGst?.taxInclusiveDefault,
        roundOffTaxMode: data.gst_round_off_mode || settingsPayload?.taxGst?.roundOffTaxMode || 'total',
        ewayBillThreshold: data.eway_bill_threshold !== undefined && data.eway_bill_threshold !== null ? Number(data.eway_bill_threshold) : settingsPayload?.taxGst?.ewayBillThreshold ?? 50000,
        qrmpOpted: Boolean(data.qrmp_opted),
        address: String(data.address || ''),
        state: String(data.state || 'Maharashtra'),
        stateCode: data.state_code || undefined,
        phone: String(data.phone || ''),
        email: String(data.email || ''),
        logoUrl: data.logo_url || undefined,
        signatureUrl: data.signature_url || undefined,
        bankName: String(data.bank_name || ''),
        bankAccount: String(data.bank_account || ''),
        bankIFSC: String(data.bank_ifsc || ''),
        bankBranch: String(data.bank_branch || ''),
        termsTemplate: data.terms_template || settingsPayload?.invoice?.defaultTerms || undefined,
        upiId: data.upi_id || settingsPayload?.primaryBank?.upiId || undefined,
        inventoryConfig: settingsPayload?.inventoryConfig || undefined,
      },
      settingsPayload,
    };
  }

  public async saveBusinessProfile(
    businessId: string,
    ownerId: string,
    patch: Partial<BusinessProfile>,
    settingsPayload?: Record<string, any> | null
  ): Promise<BusinessProfile> {
    const admin = getSupabaseAdmin();
    const dbPatch: Record<string, any> = {
      updated_at: new Date().toISOString(),
    };
    if (patch.name !== undefined) {
      dbPatch.name = patch.name.trim();
      dbPatch.trade_name = patch.name.trim();
    }
    if (patch.legalName !== undefined) dbPatch.legal_name = patch.legalName || null;
    if (patch.gstin !== undefined) dbPatch.gstin = patch.gstin;
    if (patch.gstRegime !== undefined) {
      dbPatch.gst_regime = ['regular', 'composition', 'sez_unit', 'sez_developer', 'unregistered'].includes(patch.gstRegime)
        ? patch.gstRegime
        : 'regular';
    }
    if (patch.registrationType !== undefined) dbPatch.gst_registration_type = patch.registrationType;
    if (patch.isComposition !== undefined) dbPatch.is_composition = Boolean(patch.isComposition);
    if (patch.compositionCategory !== undefined) dbPatch.composition_category = patch.compositionCategory || null;
    if (patch.compositionRate !== undefined) dbPatch.composition_rate = Number(patch.compositionRate || 1);
    if (patch.defaultGstRate !== undefined) dbPatch.default_gst_rate = Number(patch.defaultGstRate || 18);
    if (patch.taxInclusiveDefault !== undefined) dbPatch.tax_inclusive_default = Boolean(patch.taxInclusiveDefault);
    if (patch.roundOffTaxMode !== undefined) dbPatch.gst_round_off_mode = patch.roundOffTaxMode;
    if (patch.ewayBillThreshold !== undefined) dbPatch.eway_bill_threshold = Number(patch.ewayBillThreshold || 50000);
    if (patch.qrmpOpted !== undefined) dbPatch.qrmp_opted = Boolean(patch.qrmpOpted);
    if (patch.address !== undefined) dbPatch.address = patch.address;
    if (patch.state !== undefined) dbPatch.state = patch.state;
    if (patch.phone !== undefined) dbPatch.phone = patch.phone;
    if (patch.email !== undefined) dbPatch.email = patch.email;
    if (patch.logoUrl !== undefined) dbPatch.logo_url = patch.logoUrl || null;
    if (patch.signatureUrl !== undefined) dbPatch.signature_url = patch.signatureUrl || null;
    if (patch.bankName !== undefined) dbPatch.bank_name = patch.bankName;
    if (patch.bankAccount !== undefined) dbPatch.bank_account = patch.bankAccount;
    if (patch.bankIFSC !== undefined) dbPatch.bank_ifsc = patch.bankIFSC;
    if (patch.bankBranch !== undefined) dbPatch.bank_branch = patch.bankBranch;
    if (patch.upiId !== undefined) dbPatch.upi_id = patch.upiId || null;
    if (patch.termsTemplate !== undefined) dbPatch.terms_template = patch.termsTemplate || null;
    if (settingsPayload !== undefined) dbPatch.settings_payload = settingsPayload;

    const { error } = await admin
      .from('businesses')
      .update(dbPatch)
      .eq('id', businessId);
    if (error) throw new MobileSyncError(error.message, 'DB_ERROR', 500);

    const refreshed = await this.getBusinessProfile(businessId);
    if (!refreshed) {
      return {
        id: businessId,
        name: patch.name || 'My Business',
        gstin: patch.gstin || '',
        address: patch.address || '',
        state: patch.state || 'Maharashtra',
        phone: patch.phone || '',
        email: patch.email || '',
        bankName: patch.bankName || '',
        bankAccount: patch.bankAccount || '',
        bankIFSC: patch.bankIFSC || '',
        bankBranch: patch.bankBranch || '',
        upiId: patch.upiId || '',
      };
    }
    void ownerId;
    return refreshed.profile;
  }

  public async listParties(businessId: string): Promise<Party[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('parties')
      .select('*')
      .eq('business_id', businessId)
      .order('name', { ascending: true });
    if (error) throw new MobileSyncError(error.message, 'DB_ERROR', 500);
    return (data || []).map((p: any) => ({
      id: String(p.id),
      name: String(p.name || ''),
      phone: String(p.phone || ''),
      email: p.email || undefined,
      gstin: p.gstin || undefined,
      billingAddress: String(p.billing_address || ''),
      shippingAddress: p.shipping_address || undefined,
      state: String(p.state || 'Maharashtra'),
      type: p.type === 'supplier' ? 'supplier' : 'customer',
      openingBalance: Number(p.opening_balance || 0),
      openingBalanceType: p.opening_balance_type === 'credit' ? 'credit' : 'debit',
      outstandingBalance: Number(p.outstanding_balance || 0),
      creditLimit: p.credit_limit !== null && p.credit_limit !== undefined ? Number(p.credit_limit) : undefined,
      creditPeriodDays: p.credit_period_days !== null && p.credit_period_days !== undefined ? Number(p.credit_period_days) : undefined,
      parentPartyId: p.parent_party_id || null,
      legalName: p.legal_name || undefined,
      displayName: p.display_name || undefined,
      pan: p.pan || undefined,
      dualRole: Boolean(p.dual_role),
      partyKind: p.party_kind || undefined,
      registrationType: p.registration_type || undefined,
      status: p.status || undefined,
      version: Number(p.version || 1),
    }));
  }

  public async getParty(businessId: string, partyId: string): Promise<Party | null> {
    const list = await this.listParties(businessId);
    return list.find((p) => p.id === partyId) || null;
  }

  public async upsertParty(businessId: string, party: Party): Promise<Party> {
    await this.assertRecordOwnerOrNew('parties', party.id, businessId);
    const admin = getSupabaseAdmin();
    const ext = party as any;
    const row: Record<string, any> = {
      id: party.id,
      business_id: businessId,
      name: party.name,
      phone: party.phone || '',
      email: party.email || null,
      gstin: party.gstin || null,
      billing_address: party.billingAddress || '',
      shipping_address: party.shippingAddress || null,
      state: party.state || 'Maharashtra',
      type: party.type,
      opening_balance: Number(party.openingBalance || 0),
      opening_balance_type: party.openingBalanceType || 'debit',
      outstanding_balance: Number(party.outstandingBalance ?? party.openingBalance ?? 0),
    };
    if (ext.creditLimit !== undefined) row.credit_limit = Number(ext.creditLimit || 0);
    if (ext.creditPeriodDays !== undefined) row.credit_period_days = Number(ext.creditPeriodDays || 0);
    if (ext.pan !== undefined) row.pan = ext.pan ? String(ext.pan).trim().toUpperCase() : null;
    if (ext.legalName !== undefined) row.legal_name = ext.legalName || null;
    if (ext.displayName !== undefined) row.display_name = ext.displayName || null;
    if (ext.dualRole !== undefined) row.dual_role = Boolean(ext.dualRole);
    if (ext.registrationType !== undefined) row.registration_type = ext.registrationType;
    if (ext.parentPartyId !== undefined) row.parent_party_id = ext.parentPartyId || null;
    const { data, error } = await admin.from('parties').upsert(row).select('*').maybeSingle();
    if (error) throw new MobileSyncError(error.message, 'DB_ERROR', 500);
    if (!data) return party;
    return {
      ...party,
      id: String(data.id),
      version: Number(data.version || party.version || 1),
    };
  }

  public async deleteParty(businessId: string, partyId: string): Promise<void> {
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('parties').delete().eq('id', partyId).eq('business_id', businessId);
    if (error) throw new MobileSyncError(error.message, 'DB_ERROR', 500);
  }

  public async listItems(businessId: string): Promise<Item[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('items')
      .select('*')
      .eq('business_id', businessId)
      .order('name', { ascending: true });
    if (error) throw new MobileSyncError(error.message, 'DB_ERROR', 500);
    return (data || []).map((i: any) => ({
      id: String(i.id),
      name: String(i.name || ''),
      itemType: i.item_type === 'service' ? 'service' : 'goods',
      hsnCode: String(i.hsn_code || ''),
      sacCode: i.sac_code || undefined,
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
      reorderLevel: i.reorder_level !== null && i.reorder_level !== undefined ? Number(i.reorder_level) : 5,
      isActive: i.is_active !== false,
      version: Number(i.version || 1),
    }));
  }

  public async getItem(businessId: string, itemId: string): Promise<Item | null> {
    const all = await this.listItems(businessId);
    return all.find((i) => i.id === itemId) || null;
  }

  public async findItemByBarcode(businessId: string, barcode: string): Promise<Item | null> {
    const clean = String(barcode || '').trim();
    if (!clean) return null;
    const all = await this.listItems(businessId);
    return (
      all.find(
        (i) =>
          i.barcode?.trim() === clean ||
          i.sku?.trim().toLowerCase() === clean.toLowerCase() ||
          i.id === clean
      ) || null
    );
  }

  public async upsertItem(businessId: string, item: Item): Promise<Item> {
    await this.assertRecordOwnerOrNew('items', item.id, businessId);
    const admin = getSupabaseAdmin();
    const baseRow = {
      id: item.id,
      business_id: businessId,
      name: item.name,
      item_type: item.itemType === 'service' ? 'service' : 'goods',
      hsn_code: item.itemType === 'service' ? null : item.hsnCode || null,
      sac_code: item.itemType === 'service' ? item.sacCode || null : null,
      classification_description: item.classificationDescription || null,
      unit: item.unit || 'PCS',
      unit_price: Number(item.unitPrice || 0),
      purchase_price: Number(item.purchasePrice || 0),
      cost_price: Number(item.costPrice ?? item.purchasePrice ?? 0),
      mrp: Number(item.mrp || 0),
      gst_rate: Number(item.gstRate || 0),
      stock_qty: item.itemType === 'service' ? 0 : Number(item.stockQty || 0),
    };
    const extendedRow = {
      ...baseRow,
      sku: item.sku || null,
      barcode: item.barcode || null,
      category: item.category || null,
      reorder_level: Number(item.reorderLevel ?? 5),
      is_active: item.isActive !== false,
    };
    let { error } = await admin.from('items').upsert(extendedRow);
    // If optional barcode/reorder_level migration columns are not deployed yet, fall back to core item columns cleanly
    if (error && (error.code === '42703' || String(error.message || '').includes('column'))) {
      const retry = await admin.from('items').upsert(baseRow);
      error = retry.error;
    }
    if (error) throw new MobileSyncError(error.message, 'DB_ERROR', 500);
    return item;
  }

  public async deleteItem(businessId: string, itemId: string): Promise<void> {
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('items').delete().eq('id', itemId).eq('business_id', businessId);
    if (error) throw new MobileSyncError(error.message, 'DB_ERROR', 500);
  }

  public async listInvoices(businessId: string): Promise<Invoice[]> {
    const admin = getSupabaseAdmin();
    const { data: invs, error: invErr } = await admin
      .from('invoices')
      .select('*')
      .eq('business_id', businessId)
      .order('date', { ascending: false });
    if (invErr) throw new MobileSyncError(invErr.message, 'DB_ERROR', 500);

    const invIds = (invs || []).map((r: any) => String(r.id)).filter(Boolean);
    let lineItems: any[] = [];
    if (invIds.length > 0) {
      const { data: lines, error: lineErr } = await admin
        .from('invoice_items')
        .select('*')
        .in('invoice_id', invIds);
      if (lineErr) throw new MobileSyncError(lineErr.message, 'DB_ERROR', 500);
      lineItems = lines || [];
    }

    const linesByInv = new Map<string, InvoiceItem[]>();
    for (const r of lineItems || []) {
      const invId = String(r.invoice_id);
      if (!linesByInv.has(invId)) linesByInv.set(invId, []);
      linesByInv.get(invId)!.push({
        id: String(r.id),
        itemId: String(r.item_id || ''),
        name: String(r.name || ''),
        itemType: r.item_type === 'service' ? 'service' : 'goods',
        hsnCode: String(r.hsn_code || ''),
        sacCode: r.sac_code || undefined,
        classificationDescription: r.classification_description || null,
        qty: Number(r.qty || 0),
        unit: String(r.unit || 'PCS'),
        entryMode: r.entry_mode === 'line_total' ? 'line_total' : r.entry_mode === 'rate' ? 'rate' : undefined,
        enteredLineTotal:
          r.entered_line_total !== undefined && r.entered_line_total !== null
            ? Number(r.entered_line_total)
            : undefined,
        unitPrice: Number(r.rate ?? r.unit_price ?? 0),
        discount: Number(r.discount_amount ?? r.discount ?? 0),
        discountType: 'fixed',
        taxableValue: Number(r.taxable_amount ?? r.taxable_value ?? 0),
        gstRate: Number(r.gst_rate || 0),
        cgst: Number(r.cgst_amount ?? r.cgst ?? 0),
        sgst: Number(r.sgst_amount ?? r.sgst ?? 0),
        igst: Number(r.igst_amount ?? r.igst ?? 0),
        total: Number(r.total || 0),
        warehouseId: r.warehouse_id || undefined,
      });
    }

    return (invs || []).map((r: any) => ({
      id: String(r.id),
      invoiceNumber: String(r.invoice_number),
      referenceNumber: r.reference_number || undefined,
      poNumber: r.po_number || undefined,
      type: r.type as InvoiceType,
      invoiceMode: normalizeInvoiceMode(r.invoice_mode),
      warehouseId: r.warehouse_id || undefined,
      warehouseName: r.warehouse_name || undefined,
      date: String(r.date),
      dueDate: String(r.due_date || r.date),
      partyId: String(r.party_id),
      partyType: r.party_type === 'supplier' ? 'supplier' : 'customer',
      items: linesByInv.get(String(r.id)) || [],
      subtotal: Number(r.subtotal || 0),
      discount: Number(r.discount || 0),
      taxableAmount: Number(r.taxable_amount || 0),
      cgst: Number(r.cgst || 0),
      sgst: Number(r.sgst || 0),
      igst: Number(r.igst || 0),
      cess: Number(r.cess || 0),
      roundOff: Number(r.round_off || 0),
      grandTotal: Number(r.grand_total || 0),
      amountInWords: String(r.amount_in_words || ''),
      paymentMode: (r.payment_mode || 'Cash') as any,
      amountReceived: Number(r.amount_received || 0),
      balanceDue: Number(r.balance_due || 0),
      paymentStatus: (r.payment_status || 'Unpaid') as any,
      notes: r.notes || undefined,
      terms: r.terms || undefined,
      status: (r.status || 'Active') as any,
      cancelReason: r.cancel_reason || undefined,
      deleted: Boolean(r.deleted),
      branchId: r.branch_id || undefined,
      gstRegistrationId: r.gst_registration_id || undefined,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      auditTrail: Array.isArray(r.audit_trail) ? r.audit_trail : [],
      version: Number(r.version || 1),
    }));
  }

  public async getInvoice(businessId: string, invoiceId: string): Promise<Invoice | null> {
    const list = await this.listInvoices(businessId);
    return list.find((inv) => inv.id === invoiceId) || null;
  }

  public async saveInvoiceWithItems(businessId: string, invoice: Invoice): Promise<Invoice> {
    const admin = getSupabaseAdmin();
    const invRowBase = {
      id: invoice.id,
      business_id: businessId,
      invoice_number: invoice.invoiceNumber,
      reference_number: invoice.referenceNumber || null,
      po_number: invoice.poNumber || null,
      type: invoice.type,
      date: invoice.date,
      due_date: invoice.dueDate,
      party_id: invoice.partyId,
      party_type: invoice.partyType,
      subtotal: invoice.subtotal,
      discount: invoice.discount,
      taxable_amount: invoice.taxableAmount,
      cgst: invoice.cgst,
      sgst: invoice.sgst,
      igst: invoice.igst,
      cess: invoice.cess,
      round_off: invoice.roundOff,
      grand_total: invoice.grandTotal,
      amount_in_words: invoice.amountInWords,
      payment_mode: invoice.paymentMode,
      amount_received: invoice.amountReceived,
      balance_due: invoice.balanceDue,
      payment_status: invoice.paymentStatus,
      notes: invoice.notes || null,
      terms: invoice.terms || null,
      status: invoice.status,
      cancel_reason: invoice.cancelReason || null,
      deleted: Boolean(invoice.deleted),
      branch_id: invoice.branchId || null,
      gst_registration_id: invoice.gstRegistrationId || null,
      updated_at: new Date().toISOString(),
    };
    const extFields = {
      ...invRowBase,
      invoice_mode: normalizeInvoiceMode(invoice.invoiceMode) || null,
      warehouse_id: invoice.warehouseId || null,
      warehouse_name: invoice.warehouseName || null,
      utgst: invoice.utgst ?? 0,
      invoice_discount: invoice.invoiceDiscount ?? 0,
      place_of_supply: invoice.placeOfSupply || null,
      place_of_supply_code: invoice.placeOfSupplyCode || null,
      supply_type: invoice.supplyType || null,
      supply_category: invoice.supplyCategory || 'taxable',
      is_reverse_charge: Boolean(invoice.isReverseCharge || invoice.reverseChargeApplicable),
      reverse_charge_applicable: Boolean(invoice.isReverseCharge || invoice.reverseChargeApplicable),
      is_composition: Boolean(invoice.isComposition),
      tax_inclusive: Boolean(invoice.taxInclusive),
      export_type: invoice.exportType || null,
      lut_id: invoice.lutId || null,
      lut_number: invoice.lutNumber || null,
      itc_eligibility: invoice.itcEligibility || 'eligible',
      original_invoice_id: invoice.originalInvoiceId || null,
      original_invoice_number: invoice.originalInvoiceNumber || null,
      original_invoice_date: invoice.originalInvoiceDate || null,
      calculation_metadata: invoice.calculationMetadata || null,
    };
    let { error: invErr } = await admin.from('invoices').upsert(extFields);
    if (invErr && (invErr.code === '42703' || invErr.code === 'PGRST204' || String(invErr.message || '').includes('column'))) {
      const retry = await admin.from('invoices').upsert(invRowBase);
      invErr = retry.error;
    }
    if (invErr) throw new MobileSyncError(invErr.message, 'DB_ERROR', 500);

    await admin.from('invoice_items').delete().eq('invoice_id', invoice.id);
    if (invoice.items.length > 0) {
      const baseLines = invoice.items.map((line) => ({
        id: line.id || `line_${crypto.randomUUID().slice(0, 12)}`,
        invoice_id: invoice.id,
        item_id: line.itemId || null,
        name: line.name,
        hsn_code: line.hsnCode || line.sacCode || '',
        qty: line.qty,
        unit: line.unit || 'PCS',
        unit_price: Number((line as { rate?: number }).rate ?? line.unitPrice ?? 0),
        discount: Number((line as { discountAmount?: number }).discountAmount ?? line.discount ?? 0),
        discount_type: line.discountType === 'fixed' ? 'fixed' : 'percentage',
        taxable_value: Number((line as { taxableAmount?: number }).taxableAmount ?? line.taxableValue ?? 0),
        gst_rate: line.gstRate,
        cgst: Number((line as { cgstAmount?: number }).cgstAmount ?? line.cgst ?? 0),
        sgst: Number((line as { sgstAmount?: number }).sgstAmount ?? line.sgst ?? 0),
        igst: Number((line as { igstAmount?: number }).igstAmount ?? line.igst ?? 0),
        total: line.total,
        batch_number: (line as any).batchNumber || null,
      }));
      const extLines = invoice.items.map((line, idx) => ({
        ...baseLines[idx],
        item_type: line.itemType === 'service' ? 'service' : 'goods',
        sac_code: line.sacCode || null,
        classification_description: line.classificationDescription || null,
        utgst: line.utgst ?? 0,
        cess: line.cess ?? 0,
        supply_category: line.supplyCategory || 'taxable',
        tax_inclusive: Boolean(line.taxInclusive),
        itc_eligibility: line.itcEligibility || 'eligible',
        warehouse_id: line.warehouseId || invoice.warehouseId || null,
        entry_mode: line.entryMode === 'line_total' ? 'line_total' : 'rate',
        entered_line_total:
          line.entryMode === 'line_total' && line.enteredLineTotal !== undefined
            ? Number(line.enteredLineTotal)
            : null,
      }));
      let { error: lineErr } = await admin.from('invoice_items').insert(extLines);
      if (lineErr && (lineErr.code === '42703' || String(lineErr.message || '').includes('column'))) {
        const retry = await admin.from('invoice_items').insert(baseLines);
        lineErr = retry.error;
      }
      if (lineErr) throw new MobileSyncError(lineErr.message, 'DB_ERROR', 500);
    }
    return invoice;
  }

  public async deleteInvoice(businessId: string, invoiceId: string): Promise<void> {
    const admin = getSupabaseAdmin();
    await admin.from('payment_allocations').delete().eq('invoice_id', invoiceId).eq('business_id', businessId);
    await admin.from('invoice_items').delete().eq('invoice_id', invoiceId);
    const { error } = await admin.from('invoices').delete().eq('id', invoiceId).eq('business_id', businessId);
    if (error) throw new MobileSyncError(error.message, 'DB_ERROR', 500);
  }

  public async listExpenses(businessId: string): Promise<Expense[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('expenses')
      .select('*')
      .eq('business_id', businessId)
      .order('date', { ascending: false });
    if (error) throw new MobileSyncError(error.message, 'DB_ERROR', 500);
    return (data || []).map((e: any) => {
      const amount = Number(e.amount || 0);
      const gstAmount = Number(e.gst_amount || 0);
      const cess = Number(e.cess || 0);
      return {
        id: String(e.id),
        businessId: String(e.business_id || businessId),
        category: (e.category || 'Others') as ExpenseCategory,
        date: String(e.date),
        amount,
        taxableAmount:
          e.taxable_amount !== undefined && e.taxable_amount !== null
            ? Number(e.taxable_amount)
            : Math.max(0, Number((amount - gstAmount - cess).toFixed(2))),
        gstAmount,
        gstRate: e.gst_rate !== undefined && e.gst_rate !== null ? Number(e.gst_rate) : undefined,
        cgst: Number(e.cgst || 0),
        sgst: Number(e.sgst || 0),
        utgst: Number(e.utgst || 0),
        igst: Number(e.igst || 0),
        cess,
        placeOfSupplyCode: e.place_of_supply_code || undefined,
        placeOfSupply: e.place_of_supply || undefined,
        vendorState: e.vendor_state || undefined,
        hsnSacCode: e.hsn_sac_code || undefined,
        itcEligibility: (e.itc_eligibility || 'eligible') as any,
        reverseChargeApplicable: Boolean(e.reverse_charge_applicable),
        paymentMode: (e.payment_mode || 'Cash') as any,
        vendorName: String(e.vendor_name || e.vendorName || 'Vendor'),
        description: String(e.description || ''),
        receiptUrl: e.attachment_url || e.receipt_url || undefined,
        vendorGstin: e.vendor_gstin || undefined,
        createdAt: String(e.created_at || new Date().toISOString()),
      };
    });
  }

  public async upsertExpense(businessId: string, expense: Expense): Promise<Expense> {
    await this.assertRecordOwnerOrNew('expenses', expense.id, businessId);
    const admin = getSupabaseAdmin();
    const fullRow: Record<string, any> = {
      id: expense.id,
      business_id: businessId,
      category: expense.category,
      date: expense.date,
      amount: expense.amount,
      gst_amount: expense.gstAmount || 0,
      gst_rate: expense.gstRate || 0,
      cgst: expense.cgst || 0,
      sgst: expense.sgst || 0,
      utgst: expense.utgst || 0,
      igst: expense.igst || 0,
      cess: expense.cess || 0,
      place_of_supply_code: expense.placeOfSupplyCode || null,
      hsn_sac_code: expense.hsnSacCode || null,
      itc_eligibility: expense.itcEligibility || 'eligible',
      reverse_charge_applicable: Boolean(expense.reverseChargeApplicable),
      payment_mode: expense.paymentMode,
      vendor_name: expense.vendorName || 'Vendor',
      description: expense.description || '',
      receipt_url: expense.receiptUrl || null,
      vendor_gstin: expense.vendorGstin || null,
    };
    const { error } = await admin.from('expenses').upsert(fullRow);
    if (error && (String(error.code) === '42703' || String(error.message || '').includes('column'))) {
      // Safe fallback if remote deployment has not yet applied GST expense column migration
      const { error: legacyErr } = await admin.from('expenses').upsert({
        id: expense.id,
        business_id: businessId,
        category: expense.category,
        date: expense.date,
        amount: expense.amount,
        gst_amount: expense.gstAmount || 0,
        payment_mode: expense.paymentMode,
        vendor_name: expense.vendorName || 'Vendor',
        description: expense.description || '',
        receipt_url: expense.receiptUrl || null,
        vendor_gstin: expense.vendorGstin || null,
      });
      if (legacyErr) throw new MobileSyncError(legacyErr.message, 'DB_ERROR', 500);
      return expense;
    }
    if (error) throw new MobileSyncError(error.message, 'DB_ERROR', 500);
    return expense;
  }

  public async deleteExpense(businessId: string, expenseId: string): Promise<void> {
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('expenses').delete().eq('id', expenseId).eq('business_id', businessId);
    if (error) throw new MobileSyncError(error.message, 'DB_ERROR', 500);
  }

  public async listPaymentVouchers(businessId: string): Promise<PaymentVoucher[]> {
    const admin = getSupabaseAdmin();
    const [{ data, error }, { data: allocs }, parties] = await Promise.all([
      admin.from('payment_vouchers').select('*').eq('business_id', businessId).order('date', { ascending: false }),
      admin.from('payment_allocations').select('*').eq('business_id', businessId),
      this.listParties(businessId).catch(() => [] as Party[]),
    ]);
    if (error) throw new MobileSyncError(error.message, 'DB_ERROR', 500);
    const partyNameById = new Map(parties.map((p) => [p.id, p.name]));
    const allocsByVoucher = new Map<string, PaymentVoucher['allocations']>();
    for (const a of allocs || []) {
      const vid = String(a.voucher_id);
      if (!allocsByVoucher.has(vid)) allocsByVoucher.set(vid, []);
      allocsByVoucher.get(vid)!.push({
        id: String(a.id),
        voucherId: vid,
        invoiceId: String(a.invoice_id),
        invoiceNumber: String(a.invoice_number || ''),
        amount: Number(a.amount || 0),
      });
    }
    return (data || []).map((v: any) => ({
      id: String(v.id),
      voucherNumber: String(v.voucher_number),
      type: v.type === 'payment_out' ? 'payment_out' : 'payment_in',
      date: String(v.date),
      partyId: String(v.party_id || ''),
      partyName: String(v.party_name || partyNameById.get(String(v.party_id || '')) || ''),
      amount: Number(v.amount || 0),
      paymentMode: (v.payment_mode || 'Cash') as any,
      accountId: String(v.account_id || '1010'),
      referenceNumber: v.reference_number || undefined,
      notes: v.notes || undefined,
      allocations: allocsByVoucher.get(String(v.id)) || (Array.isArray(v.allocations) ? v.allocations : []),
      unallocatedAmount: Number(v.unallocated_amount || 0),
      journalEntryId: String(v.journal_entry_id || ''),
      createdAt: String(v.created_at),
      status: v.status || 'completed',
    }));
  }

  public async savePaymentVoucher(businessId: string, voucher: PaymentVoucher): Promise<PaymentVoucher> {
    await this.assertRecordOwnerOrNew('payment_vouchers', voucher.id, businessId);
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('payment_vouchers').upsert({
      id: voucher.id,
      business_id: businessId,
      voucher_number: voucher.voucherNumber,
      type: voucher.type,
      date: voucher.date,
      party_id: voucher.partyId || '',
      amount: voucher.amount,
      payment_mode: voucher.paymentMode,
      account_id: voucher.accountId || '1010',
      reference_number: voucher.referenceNumber || null,
      notes: voucher.notes || null,
      status: voucher.status || 'completed',
    });
    if (error) throw new MobileSyncError(error.message, 'DB_ERROR', 500);
    if (voucher.allocations && voucher.allocations.length > 0) {
      await admin.from('payment_allocations').upsert(
        voucher.allocations.map((a) => ({
          id: a.id,
          voucher_id: voucher.id,
          business_id: businessId,
          invoice_id: a.invoiceId,
          amount: a.amount,
        }))
      );
    }
    return voucher;
  }

  public async deletePaymentVoucher(businessId: string, voucherId: string): Promise<void> {
    const admin = getSupabaseAdmin();
    await admin.from('payment_allocations').delete().eq('voucher_id', voucherId).eq('business_id', businessId);
    const { error } = await admin
      .from('payment_vouchers')
      .delete()
      .eq('id', voucherId)
      .eq('business_id', businessId);
    if (error) throw new MobileSyncError(error.message, 'DB_ERROR', 500);
  }

  public async listAccounts(businessId: string): Promise<Account[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.from('accounts').select('*').eq('business_id', businessId);
    if (error) return [];
    return (data || []).map((a: any) => ({
      id: String(a.id),
      code: String(a.code),
      name: String(a.name),
      type: (a.type || a.category || 'asset') as Account['type'],
      subtype: (a.subtype || 'cash') as Account['subtype'],
      isSystem: Boolean(a.is_system),
      isActive: a.is_active !== false,
      openingBalance: Number(a.opening_balance || 0),
      openingBalanceType: a.opening_balance_type === 'credit' ? 'credit' : 'debit',
      currentBalance: Number(a.current_balance || a.opening_balance || 0),
      createdAt: String(a.created_at || new Date().toISOString()),
    }));
  }

  public async listJournalEntries(businessId: string): Promise<JournalEntry[]> {
    const admin = getSupabaseAdmin();
    const [{ data: entries }, { data: lines }] = await Promise.all([
      admin.from('journal_entries').select('*').eq('business_id', businessId).order('date', { ascending: false }),
      admin.from('journal_lines').select('*').eq('business_id', businessId),
    ]);
    const linesByEntry = new Map<string, any[]>();
    for (const l of lines || []) {
      const eid = String(l.entry_id);
      if (!linesByEntry.has(eid)) linesByEntry.set(eid, []);
      linesByEntry.get(eid)!.push({
        id: String(l.id),
        accountId: String(l.account_id),
        accountCode: String(l.account_code || ''),
        accountName: String(l.account_name || ''),
        debit: Number(l.debit || 0),
        credit: Number(l.credit || 0),
        partyId: l.party_id || undefined,
      });
    }
    return (entries || []).map((e: any) => ({
      id: String(e.id),
      entryNumber: String(e.voucher_number || e.entry_number || e.id),
      date: String(e.date),
      sourceType: (e.reference_type || e.source_type || 'manual') as JournalEntry['sourceType'],
      sourceId: String(e.reference_id || e.source_id || ''),
      narration: String(e.narration || ''),
      lines: linesByEntry.get(String(e.id)) || [],
      totalDebit: Number(e.total_debit || 0),
      totalCredit: Number(e.total_credit || 0),
      periodId: String(e.period_id || ''),
      reversalOf: e.reversal_of || undefined,
      reversalEntryId: e.reversal_entry_id || undefined,
      createdAt: String(e.created_at || new Date().toISOString()),
      status: (e.status || 'posted') as JournalEntry['status'],
    }));
  }

  public async saveJournalEntry(businessId: string, entry: JournalEntry): Promise<JournalEntry> {
    const admin = getSupabaseAdmin();
    const rowBase = {
      id: entry.id,
      business_id: businessId,
      entry_number: entry.entryNumber,
      date: entry.date,
      source_type: entry.sourceType,
      source_id: entry.sourceId,
      party_id: entry.partyId || null,
      reversal_of: entry.reversalOf || null,
      reversal_entry_id: entry.reversalEntryId || null,
      narration: entry.narration,
      total_debit: entry.totalDebit,
      total_credit: entry.totalCredit,
      status: entry.status || 'posted',
      created_at: entry.createdAt || new Date().toISOString(),
    };
    await admin.from('journal_entries').upsert(rowBase);
    await admin.from('journal_lines').delete().eq('entry_id', entry.id);
    if (entry.lines.length > 0) {
      await admin.from('journal_lines').insert(
        entry.lines.map((l) => ({
          id: l.id,
          entry_id: entry.id,
          business_id: businessId,
          account_id: l.accountId,
          party_id: l.partyId || null,
          description: l.description || null,
          debit: Number(l.debit || 0),
          credit: Number(l.credit || 0),
        }))
      );
    }
    return entry;
  }

  public async deleteJournalBySource(businessId: string, sourceId: string): Promise<void> {
    const admin = getSupabaseAdmin();
    const { data: entries } = await admin
      .from('journal_entries')
      .select('id')
      .eq('business_id', businessId)
      .eq('source_id', sourceId);
    for (const e of entries || []) {
      await admin.from('journal_lines').delete().eq('entry_id', e.id);
    }
    await admin.from('journal_entries').delete().eq('business_id', businessId).eq('source_id', sourceId);
  }

  public async listStockMovements(businessId: string): Promise<StockMovement[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('stock_movements')
      .select('*')
      .eq('business_id', businessId)
      .order('created_at', { ascending: false });
    if (error) return [];
    return (data || []).map((m: any) => {
      const qtyChange = Number(m.quantity_change ?? m.qty ?? 0);
      return {
        id: String(m.id),
        productId: String(m.product_id || m.item_id || ''),
        productName: String(m.product_name || m.item_name || ''),
        warehouseId: String(m.warehouse_id || 'wh_default'),
        movementType: (m.movement_type || m.type || 'stock_adjustment') as StockMovement['movementType'],
        quantityIn: Number(m.quantity_in ?? (qtyChange > 0 ? qtyChange : 0)),
        quantityOut: Number(m.quantity_out ?? (qtyChange < 0 ? Math.abs(qtyChange) : 0)),
        quantityChange: qtyChange,
        unitCost: Number(m.unit_cost || 0),
        totalCost: Number(m.total_cost ?? round2(Math.abs(qtyChange) * Number(m.unit_cost || 0))),
        date: String(m.date || String(m.created_at || '').slice(0, 10) || new Date().toISOString().slice(0, 10)),
        referenceType: (m.reference_type || 'manual') as StockMovement['referenceType'],
        referenceId: String(m.reference_id || ''),
        notes: m.notes || undefined,
        createdAt: String(m.created_at || m.date || new Date().toISOString()),
      };
    });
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
      throw new MobileSyncError(upsertErr.message, 'DB_ERROR', 500);
    }

    return { id: defaultId, name: 'Main Godown' };
  }

  public async listWarehouses(businessId: string): Promise<Warehouse[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('warehouses')
      .select('*')
      .eq('business_id', businessId)
      .order('is_default', { ascending: false });
    if (error) return [];
    return (data || []).map((w: any) => ({
      id: String(w.id),
      name: String(w.name || 'Main Godown'),
      code: String(w.code || 'MAIN'),
      address: String(w.address || ''),
      contactNumber: w.contact_number || undefined,
      isDefault: Boolean(w.is_default),
      isActive: w.is_active !== false,
      createdAt: String(w.created_at || new Date().toISOString()),
    }));
  }

  public async listInventoryLayers(businessId: string): Promise<InventoryValuationLayer[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('inventory_valuation_layers')
      .select('*')
      .eq('business_id', businessId)
      .order('purchase_date', { ascending: true });
    if (error) return [];
    return (data || []).map((l: any) => ({
      id: String(l.id),
      productId: String(l.product_id),
      warehouseId: l.warehouse_id || undefined,
      purchaseDate: String(l.purchase_date),
      referenceType: (l.reference_type || 'purchase') as InventoryValuationLayer['referenceType'],
      referenceId: l.reference_id || undefined,
      originalQuantity: Number(l.original_quantity || 0),
      remainingQuantity: Number(l.remaining_quantity || 0),
      unitCost: Number(l.unit_cost || 0),
      totalCost: Number(l.total_cost || 0),
      createdAt: String(l.created_at || new Date().toISOString()),
    }));
  }

  public async saveInventoryLayer(
    businessId: string,
    layer: InventoryValuationLayer
  ): Promise<InventoryValuationLayer> {
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('inventory_valuation_layers').upsert({
      id: layer.id,
      business_id: businessId,
      product_id: layer.productId,
      warehouse_id: layer.warehouseId || null,
      purchase_date: layer.purchaseDate,
      reference_type: layer.referenceType,
      reference_id: layer.referenceId || null,
      original_quantity: Number(layer.originalQuantity || 0),
      remaining_quantity: Number(layer.remainingQuantity || 0),
      unit_cost: Number(layer.unitCost || 0),
      total_cost: Number(layer.totalCost || 0),
      created_at: layer.createdAt || new Date().toISOString(),
    });
    if (error && !String(error.message || '').includes('does not exist')) {
      throw new MobileSyncError(error.message, 'DB_ERROR', 500);
    }
    return layer;
  }

  public async saveStockMovement(businessId: string, movement: StockMovement): Promise<StockMovement> {
    const admin = getSupabaseAdmin();
    const resolvedWh = await this.resolveOrCreateWarehouse(businessId, movement.warehouseId);
    movement.warehouseId = resolvedWh.id;
    movement.warehouseName = movement.warehouseName || resolvedWh.name;
    const { error } = await admin.from('stock_movements').upsert({
      id: movement.id,
      business_id: businessId,
      product_id: movement.productId,
      product_name: movement.productName || 'Item',
      sku: movement.sku || null,
      warehouse_id: resolvedWh.id,
      warehouse_name: movement.warehouseName || null,
      movement_type: movement.movementType,
      quantity_in: Number(movement.quantityIn || 0),
      quantity_out: Number(movement.quantityOut || 0),
      quantity_change: Number(movement.quantityChange || 0),
      unit_cost: Number(movement.unitCost ?? 0),
      total_cost: Number(movement.totalCost ?? round2(Math.abs(movement.quantityChange || 0) * Number(movement.unitCost || 0))),
      reference_type: movement.referenceType,
      reference_id: movement.referenceId || '',
      reference_number: movement.referenceNumber || null,
      batch_number: movement.batchNumber || null,
      notes: movement.notes || null,
    });
    if (error) throw new MobileSyncError(error.message, 'DB_ERROR', 500);
    return movement;
  }

  public async deleteStockMovement(businessId: string, movementId: string): Promise<void> {
    const admin = getSupabaseAdmin();
    await admin.from('stock_movements').delete().eq('business_id', businessId).eq('id', movementId);
  }

  public async transitionInvoiceStatusIfMatch(
    businessId: string,
    invoiceId: string,
    expectedFromStatus: Invoice['status'],
    patch: { status: Invoice['status']; cancelReason?: string; notes?: string; updatedAt: string }
  ): Promise<boolean> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('invoices')
      .update({
        status: patch.status,
        cancel_reason: patch.cancelReason || null,
        notes: patch.notes || null,
        updated_at: patch.updatedAt,
      })
      .eq('business_id', businessId)
      .eq('id', invoiceId)
      .eq('status', expectedFromStatus)
      .select('id');
    if (error) throw new MobileSyncError(error.message, 'DB_ERROR', 500);
    return Boolean(data && data.length > 0);
  }

  public async logAudit(
    businessId: string,
    userId: string,
    action: string,
    entityType: string,
    entityId: string,
    metadata?: Record<string, any>
  ): Promise<void> {
    const admin = getSupabaseAdmin();
    await admin.from('audit_events').insert({
      id: `aud_${crypto.randomUUID().slice(0, 12)}`,
      business_id: businessId,
      user_id: userId,
      action,
      entity_type: entityType,
      entity_id: entityId,
      after_snapshot: metadata || null,
      created_at: new Date().toISOString(),
    });
  }

  public async listBankAccounts(businessId: string): Promise<BankAccount[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.from('bank_accounts').select('*').eq('business_id', businessId);
    if (error) return [];
    return (data || []).map((b: any) => ({
      id: String(b.id),
      accountName: String(b.account_name || b.bank_name || 'Bank Account'),
      bankName: String(b.bank_name || ''),
      accountNumber: String(b.account_number || ''),
      ifscCode: String(b.ifsc_code || ''),
      branchName: b.branch_name || undefined,
      accountType: b.account_type || 'current',
      openingBalance: Number(b.opening_balance || 0),
      currentBalance: Number(b.current_balance || 0),
      upiId: b.upi_id || undefined,
      isDefault: Boolean(b.is_default),
      isActive: b.is_active !== false,
      createdAt: String(b.created_at || new Date().toISOString()),
    }));
  }

  public async listAccountingPeriods(businessId: string): Promise<AccountingPeriod[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('accounting_periods')
      .select('*')
      .eq('business_id', businessId);
    if (error) return [];
    return (data || []).map((p: any) => ({
      id: String(p.id),
      businessId: String(p.business_id),
      name: String(p.name),
      startDate: String(p.start_date),
      endDate: String(p.end_date),
      status: (p.status || 'open') as AccountingPeriod['status'],
    }));
  }

  public async listBatches(businessId: string): Promise<ProductBatch[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('product_batches')
      .select('*')
      .eq('business_id', businessId);
    if (error) return [];
    return (data || []).map((b: any) => ({
      id: String(b.id),
      businessId: String(b.business_id),
      productId: String(b.product_id),
      warehouseId: String(b.warehouse_id || 'wh_default'),
      batchNumber: String(b.batch_number),
      expiryDate: String(b.expiry_date || '2099-12-31'),
      quantityReceived: Number(b.quantity_received ?? b.qty ?? 0),
      remainingQuantity: Number(b.remaining_quantity ?? b.qty ?? 0),
      unitCost: Number(b.unit_cost || 0),
      createdAt: String(b.created_at || new Date().toISOString()),
    }));
  }

  public async downloadLegacySnapshot(businessId: string): Promise<any | null> {
    try {
      const admin = getSupabaseAdmin();
      const safeBiz = String(businessId).replace(/[^a-zA-Z0-9_-]/g, '');
      const { data, error } = await admin.storage
        .from('business-documents')
        .download(`workspace-snapshots/biz/${safeBiz}.json`);
      if (error || !data) return null;
      const parsed = JSON.parse(await data.text());
      return parsed?.data || parsed || null;
    } catch {
      return null;
    }
  }

  public async upsertPushToken(record: DevicePushTokenRecord): Promise<DevicePushTokenRecord> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('device_push_tokens')
      .upsert(
        {
          id: record.id,
          user_id: record.userId,
          business_id: record.businessId,
          expo_push_token: record.expoPushToken,
          platform: record.platform,
          device_name: record.deviceName || null,
          app_version: record.appVersion || null,
          is_active: true,
          last_seen_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_id,expo_push_token' }
      )
      .select('*')
      .single();
    if (error) throw new MobileSyncError(error.message, 'DB_ERROR', 500);
    return {
      ...record,
      id: String(data.id),
      lastSeenAt: String(data.last_seen_at),
    };
  }

  public async deactivatePushToken(userId: string, expoPushToken: string): Promise<void> {
    const admin = getSupabaseAdmin();
    const { error } = await admin
      .from('device_push_tokens')
      .update({ is_active: false, updated_at: new Date().toISOString() })
      .eq('user_id', userId)
      .eq('expo_push_token', expoPushToken);
    if (error) throw new MobileSyncError(error.message, 'DB_ERROR', 500);
  }

  public async listActivePushTokensForBusiness(businessId: string): Promise<DevicePushTokenRecord[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('device_push_tokens')
      .select('*')
      .eq('business_id', businessId)
      .eq('is_active', true);
    if (error) return [];
    return (data || []).map((r: any) => ({
      id: String(r.id),
      userId: String(r.user_id),
      businessId: r.business_id ? String(r.business_id) : null,
      expoPushToken: String(r.expo_push_token),
      platform: r.platform,
      deviceName: r.device_name || undefined,
      appVersion: r.app_version || undefined,
      isActive: Boolean(r.is_active),
      lastSeenAt: String(r.last_seen_at),
    }));
  }

  public async createSignedDocumentUpload(businessId: string, storagePath: string) {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.storage
      .from('business-documents')
      .createSignedUploadUrl(storagePath);
    if (error || !data) {
      throw new MobileSyncError(error?.message || 'Unable to generate upload URL.', 'STORAGE_ERROR', 500);
    }
    void businessId;
    return {
      signedUrl: data.signedUrl,
      token: data.token,
      path: storagePath,
    };
  }

  public async createSignedDocumentDownload(_businessId: string, storagePath: string) {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.storage
      .from('business-documents')
      .createSignedUrl(storagePath, 120);
    if (error || !data?.signedUrl) {
      throw new MobileSyncError(error?.message || 'Unable to generate signed download URL.', 'STORAGE_ERROR', 500);
    }
    return data.signedUrl;
  }
}

export class MobileSyncService {
  private readonly fallbackSeqCounters = new Map<string, number>();
  private readonly inFlightCancellations = new Set<string>();

  constructor(
    private readonly store: MobileSyncStore = new SupabaseMobileSyncStore(),
    private readonly hsnRepo: HsnRepository = getHsnRepository(),
    private readonly concurrency: ConcurrencyService = new ConcurrencyService(new SupabaseConcurrencyStore())
  ) {}

  private sanitizeAuditMetadata(meta?: Record<string, any>): Record<string, any> | undefined {
    if (!meta || typeof meta !== 'object') return undefined;
    const sensitive = /(password|token|secret|key|auth|cookie|otp|passphrase)/i;
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(meta)) {
      if (sensitive.test(k)) {
        out[k] = '[REDACTED]';
      } else if (v && typeof v === 'object' && !Array.isArray(v)) {
        out[k] = this.sanitizeAuditMetadata(v);
      } else {
        out[k] = v;
      }
    }
    return out;
  }

  private async safeAudit(
    businessId: string,
    userId: string | undefined,
    action: string,
    entityType: string,
    entityId: string,
    metadata?: Record<string, any>
  ): Promise<void> {
    if (!this.store.logAudit || !userId) return;
    try {
      await this.store.logAudit(
        businessId,
        userId,
        action,
        entityType,
        entityId,
        this.sanitizeAuditMetadata(metadata)
      );
    } catch (err) {
      console.warn(`Audit write skipped for ${action} (${entityType}:${entityId}):`, (err as any)?.message || err);
    }
  }

  private async allocateSequentialNumber(
    businessId: string,
    docCode: DocSequenceCode,
    docDate: string
  ): Promise<string> {
    try {
      const seq = await this.concurrency.allocateNextNumber(businessId, docCode, docDate);
      if (seq?.formattedNumber) return seq.formattedNumber;
      throw new Error('Empty formatted number');
    } catch (err: any) {
      if (this.store instanceof SupabaseMobileSyncStore) {
        throw new MobileSyncError(
          err?.message || 'Unable to allocate sequential document number.',
          'SEQUENCE_ALLOCATION_FAILED',
          503
        );
      }
      const key = `${businessId}:${docCode}`;
      const next = (this.fallbackSeqCounters.get(key) || 0) + 1;
      this.fallbackSeqCounters.set(key, next);
      return `${docCode}-${String(next).padStart(4, '0')}`;
    }
  }

  public async getTransactionDocument(businessId: string, invoiceId: string): Promise<Invoice | null> {
    return this.store.getInvoice(businessId, invoiceId);
  }

  public computeDashboardSummary(params: {
    invoices: Invoice[];
    items: Item[];
    paymentVouchers: PaymentVoucher[];
    bankAccounts: BankAccount[];
  }): DashboardKpiSummary {
    const today = new Date().toISOString().slice(0, 10);
    const active = params.invoices.filter((i) => !i.deleted && i.status === 'Active');
    const salesTypes = new Set<InvoiceType>([
      'Tax Invoice',
      'Non-GST Invoice',
      'Bill of Supply',
      'Export Invoice',
      'SEZ Invoice',
    ]);
    const sales = active.filter((i) => salesTypes.has(i.type));
    const purchases = active.filter((i) => isPurchaseDocumentType(i.type));

    const todaySales = round2(
      sales
        .filter((i) => String(i.date).slice(0, 10) === today)
        .reduce((sum, i) => safeAdd(sum, i.grandTotal), 0)
    );
    const totalSales = round2(sales.reduce((sum, i) => safeAdd(sum, i.grandTotal), 0));
    const totalPurchases = round2(purchases.reduce((sum, i) => safeAdd(sum, i.grandTotal), 0));
    const outstandingReceivables = round2(sales.reduce((sum, i) => safeAdd(sum, i.balanceDue), 0));
    const outstandingPayables = round2(purchases.reduce((sum, i) => safeAdd(sum, i.balanceDue), 0));
    const cashAndBankBalance = round2(
      params.bankAccounts
        .filter((b) => b.isActive !== false)
        .reduce((sum, b) => safeAdd(sum, b.currentBalance), 0)
    );
    const lowStockCount = params.items.filter(
      (i) => i.itemType !== 'service' && i.isActive !== false && Number(i.stockQty || 0) <= Number(i.reorderLevel ?? 5)
    ).length;

    return {
      todaySales,
      totalSales,
      totalPurchases,
      outstandingReceivables,
      outstandingPayables,
      cashAndBankBalance,
      lowStockCount,
      recentInvoices: active.slice(0, 10),
      recentPayments: params.paymentVouchers.slice(0, 10),
    };
  }

  public async getWorkspaceBootstrap(businessId: string): Promise<WorkspaceBootstrapPayload> {
    const [bizData, parties, items, invoices, expenses, vouchers, accounts, journals, movements, banks, warehouses] =
      await Promise.all([
        this.store.getBusinessProfile(businessId),
        this.store.listParties(businessId),
        this.store.listItems(businessId),
        this.store.listInvoices(businessId),
        this.store.listExpenses(businessId),
        this.store.listPaymentVouchers(businessId),
        this.store.listAccounts(businessId),
        this.store.listJournalEntries(businessId),
        this.store.listStockMovements(businessId),
        this.store.listBankAccounts(businessId),
        this.store.listWarehouses ? this.store.listWarehouses(businessId) : Promise.resolve([]),
      ]);

    const hasRelational =
      parties.length > 0 || items.length > 0 || invoices.length > 0 || expenses.length > 0;
    const legacy = !hasRelational && this.store.downloadLegacySnapshot
      ? await this.store.downloadLegacySnapshot(businessId)
      : null;

    const effProfile: BusinessProfile = bizData?.profile ||
      legacy?.profile || {
        id: businessId,
        name: 'My Business',
        gstin: '',
        address: '',
        state: 'Maharashtra',
        phone: '',
        email: '',
        bankName: '',
        bankAccount: '',
        bankIFSC: '',
        bankBranch: '',
      };

    const effParties: Party[] = hasRelational ? parties : legacy?.parties || [];
    const effItems: Item[] = hasRelational ? items : legacy?.items || [];
    const effInvoices: Invoice[] = hasRelational ? invoices : legacy?.invoices || [];
    const effExpenses: Expense[] = hasRelational ? expenses : legacy?.expenses || [];
    const effVouchers: PaymentVoucher[] = hasRelational ? vouchers : legacy?.paymentVouchers || [];
    const effAccounts: Account[] = accounts.length > 0 ? accounts : legacy?.accounts || [];
    const effJournals: JournalEntry[] = journals.length > 0 ? journals : legacy?.journalEntries || [];
    const effMovements: StockMovement[] = movements.length > 0 ? movements : legacy?.stockMovements || [];
    const effBanks: BankAccount[] = banks.length > 0 ? banks : legacy?.bankAccounts || [];
    const effWarehouses: Warehouse[] = warehouses.length > 0 ? warehouses : legacy?.warehouses || [];

    return {
      businessId,
      profile: effProfile,
      settingsPayload: bizData?.settingsPayload || legacy?.completeSettings || null,
      parties: effParties,
      items: effItems,
      warehouses: effWarehouses,
      invoices: effInvoices,
      expenses: effExpenses,
      paymentVouchers: effVouchers,
      accounts: effAccounts,
      journalEntries: effJournals,
      stockMovements: effMovements,
      bankAccounts: effBanks,
      dashboard: this.computeDashboardSummary({
        invoices: effInvoices,
        items: effItems,
        paymentVouchers: effVouchers,
        bankAccounts: effBanks,
      }),
      source: hasRelational ? 'relational' : legacy ? 'snapshot_fallback' : 'relational',
      syncedAt: new Date().toISOString(),
    };
  }

  public async lookupByBarcode(businessId: string, barcode: string): Promise<Item | null> {
    const clean = String(barcode || '').trim();
    if (!clean || clean.length > 128) {
      throw new MobileSyncError('Valid barcode or SKU is required.', 'INVALID_BARCODE', 400);
    }
    return this.store.findItemByBarcode(businessId, clean);
  }

  private async postJournalForDocument(businessId: string, invoice: Invoice, partyName: string): Promise<void> {
    if (!this.store.saveJournalEntry) return;
    if (
      invoice.status === 'Draft' ||
      (invoice.type as string) === 'Quotation' ||
      invoice.type === 'Proforma Invoice' ||
      invoice.type === 'Delivery Challan'
    ) {
      return;
    }
    let accounts = await this.store.listAccounts(businessId);
    if (!accounts || accounts.length === 0) {
      accounts = generateDefaultAccounts(businessId);
    }
    let entry: JournalEntry | null = null;
    if (
      invoice.type === 'Tax Invoice' ||
      invoice.type === 'Bill of Supply' ||
      invoice.type === 'Non-GST Invoice' ||
      invoice.type === 'Export Invoice' ||
      invoice.type === 'SEZ Invoice' ||
      invoice.type === 'Sales Debit Note'
    ) {
      entry = createSalesInvoiceJournalEntry(invoice, accounts, partyName);
    } else if (invoice.type === 'Credit Note') {
      entry = createSalesReturnJournalEntry(invoice, accounts, partyName);
    } else if (isPurchaseDocumentType(invoice.type)) {
      entry = createPurchaseInvoiceJournalEntry(invoice, accounts, partyName);
    } else if (
      invoice.type === 'Purchase Return' ||
      invoice.type === 'Debit Note' ||
      invoice.type === 'Purchase Credit Note'
    ) {
      entry = createPurchaseReturnJournalEntry(invoice, accounts, partyName);
    }
    if (entry && entry.lines.length >= 2) {
      await this.store.saveJournalEntry(businessId, entry);
    }
  }

  private async reverseJournalForDocument(businessId: string, invoice: Invoice, reason: string): Promise<void> {
    if (!this.store.saveJournalEntry) return;
    const journals = await this.store.listJournalEntries(businessId);
    const originals = journals.filter((j) => j.sourceId === invoice.id && j.status === 'posted');
    for (const orig of originals) {
      const alreadyReversed =
        Boolean(orig.reversalEntryId) ||
        journals.some((j) => j.reversalOf === orig.id);
      if (alreadyReversed) continue;
      const rev = createReversalJournalEntry(orig, reason);
      await this.store.saveJournalEntry(businessId, rev);
      await this.store.saveJournalEntry(businessId, {
        ...orig,
        reversalEntryId: rev.id,
      });
    }
  }

  private async applyDocumentInventoryEffects(params: {
    businessId: string;
    invoice: Invoice;
    stockDir: {
      mode: 'outward' | 'inward' | 'none';
      movementType: StockMovement['movementType'];
      referenceType: StockMovement['referenceType'];
    };
    stockActive: boolean;
    effectiveWarehouse: { id: string; name: string };
    warehouses: Warehouse[];
    valuationMethod: 'fifo' | 'weighted_average';
    rollbackTracker?: {
      modifiedItemsRollback: Item[];
      createdMovementIds: string[];
      modifiedLayersRollback: InventoryValuationLayer[];
    };
  }): Promise<{
    modifiedItemsRollback: Item[];
    createdMovementIds: string[];
    modifiedLayersRollback: InventoryValuationLayer[];
  }> {
    const modifiedItemsRollback = params.rollbackTracker?.modifiedItemsRollback ?? [];
    const createdMovementIds = params.rollbackTracker?.createdMovementIds ?? [];
    const modifiedLayersRollback = params.rollbackTracker?.modifiedLayersRollback ?? [];

    if (!params.stockActive || params.stockDir.mode === 'none') {
      return { modifiedItemsRollback, createdMovementIds, modifiedLayersRollback };
    }

    const isInward = params.stockDir.mode === 'inward';
    let layers: InventoryValuationLayer[] = this.store.listInventoryLayers
      ? await this.store.listInventoryLayers(params.businessId)
      : [];
    let totalCogs = 0;

    for (const line of params.invoice.items) {
      if (!isPhysicalGoodsLine(line)) continue;
      const catalogItem = await this.store.getItem(params.businessId, String(line.itemId));
      if (!catalogItem) continue;

      const delta = isInward ? line.qty : -line.qty;
      modifiedItemsRollback.push({ ...catalogItem });

      const targetWh = resolveEffectiveWarehouse(
        params.warehouses,
        line.warehouseId || params.invoice.warehouseId || params.effectiveWarehouse.id
      );

      let uCost = isInward
        ? Number(line.unitPrice || 0)
        : Number(catalogItem.costPrice || catalogItem.purchasePrice || 0);
      let lineCogs = round2(line.qty * uCost);

      if (isInward) {
        const nextCost =
          params.valuationMethod === 'weighted_average'
            ? computeWeightedAverageCost(
                Number(catalogItem.stockQty || 0),
                Number(catalogItem.stockQty || 0) * Number(catalogItem.costPrice || catalogItem.purchasePrice || 0),
                line.qty,
                Number(line.unitPrice || 0)
              )
            : Number(line.unitPrice || catalogItem.costPrice || catalogItem.purchasePrice || 0);

        await this.store.upsertItem(params.businessId, {
          ...catalogItem,
          stockQty: round2(Number(catalogItem.stockQty || 0) + delta),
          ...(isPurchaseDocumentType(params.invoice.type)
            ? { purchasePrice: nextCost, costPrice: nextCost }
            : {}),
        });

        if (this.store.saveInventoryLayer) {
          if (params.invoice.type === 'Credit Note') {
            const nextLayers = restoreFIFOLayers(layers, catalogItem.id, line.qty, uCost, params.invoice.id);
            const addedCount = nextLayers.length - layers.length;
            for (const nl of nextLayers.slice(0, addedCount)) {
              const stamped = { ...nl, warehouseId: targetWh.id };
              await this.store.saveInventoryLayer(params.businessId, stamped);
            }
            layers = nextLayers;
          } else {
            const nextLayers = addValuationLayer(layers, {
              productId: catalogItem.id,
              warehouseId: targetWh.id,
              purchaseDate: params.invoice.date,
              referenceType: 'purchase',
              referenceId: params.invoice.id,
              quantity: line.qty,
              unitCost: uCost,
            });
            const added = nextLayers.slice(layers.length);
            for (const nl of added) {
              await this.store.saveInventoryLayer(params.businessId, nl);
            }
            layers = nextLayers;
          }
        }
        lineCogs = round2(line.qty * uCost);
      } else {
        if (params.valuationMethod === 'fifo' && layers.length > 0 && this.store.saveInventoryLayer) {
          const fifo = consumeFIFOLayers(layers, catalogItem.id, line.qty, targetWh.id);
          lineCogs = fifo.cogsAmount > 0 ? fifo.cogsAmount : round2(line.qty * uCost);
          for (let i = 0; i < fifo.updatedLayers.length; i++) {
            const prevL = layers[i];
            const nextL = fifo.updatedLayers[i];
            if (prevL && nextL && prevL.remainingQuantity !== nextL.remainingQuantity) {
              modifiedLayersRollback.push({ ...prevL });
              await this.store.saveInventoryLayer(params.businessId, nextL);
            }
          }
          layers = fifo.updatedLayers;
          uCost = line.qty > 0 ? round2(lineCogs / line.qty) : uCost;
        } else {
          const wac = calculateCOGSWeightedAverage(line.qty, Number(catalogItem.stockQty || 0), uCost);
          lineCogs = wac.cogsAmount;
        }

        await this.store.upsertItem(params.businessId, {
          ...catalogItem,
          stockQty: round2(Number(catalogItem.stockQty || 0) + delta),
        });
      }

      totalCogs = safeAdd(totalCogs, lineCogs);

      const movementId = `sm_${crypto.randomUUID().slice(0, 12)}`;
      await this.store.saveStockMovement(params.businessId, {
        id: movementId,
        productId: catalogItem.id,
        productName: catalogItem.name,
        warehouseId: targetWh.id,
        warehouseName: targetWh.name,
        movementType: params.stockDir.movementType,
        quantityIn: isInward ? line.qty : 0,
        quantityOut: isInward ? 0 : line.qty,
        quantityChange: delta,
        unitCost: uCost,
        totalCost: round2(lineCogs),
        date: params.invoice.date,
        referenceType: params.stockDir.referenceType,
        referenceId: params.invoice.id,
        referenceNumber: params.invoice.invoiceNumber,
        notes: `${params.invoice.type} #${params.invoice.invoiceNumber} (${targetWh.name})`,
        createdAt: new Date().toISOString(),
      });
      createdMovementIds.push(movementId);
    }

    if (totalCogs > 0 && params.invoice.status === 'Active' && this.store.saveJournalEntry) {
      let accounts = await this.store.listAccounts(params.businessId);
      if (!accounts || accounts.length === 0) {
        accounts = generateDefaultAccounts(params.businessId);
      }
      if (
        params.stockDir.mode === 'outward' &&
        params.invoice.type !== 'Purchase Return' &&
        params.invoice.type !== 'Debit Note' &&
        params.invoice.type !== 'Purchase Credit Note'
      ) {
        const cogsJe = createCOGSJournalEntry({
          invoiceId: params.invoice.id,
          invoiceNumber: params.invoice.invoiceNumber,
          date: params.invoice.date,
          cogsAmount: round2(totalCogs),
          accounts,
        });
        if (cogsJe && cogsJe.lines.length >= 2) {
          await this.store.saveJournalEntry(params.businessId, cogsJe);
        }
      } else if (params.invoice.type === 'Credit Note') {
        const revCogsJe = createSalesReturnCOGSJournalEntry({
          creditNoteId: params.invoice.id,
          creditNoteNumber: params.invoice.invoiceNumber,
          date: params.invoice.date,
          returnedCostAmount: round2(totalCogs),
          accounts,
        });
        if (revCogsJe && revCogsJe.lines.length >= 2) {
          await this.store.saveJournalEntry(params.businessId, revCogsJe);
        }
      }
    }

    return { modifiedItemsRollback, createdMovementIds, modifiedLayersRollback };
  }

  private async buildValidatedCalculatedDocument(params: {
    businessId: string;
    docType: InvoiceType;
    party: Party;
    rawLines: Partial<InvoiceItem>[];
    payload: Partial<Invoice> & { items: Partial<InvoiceItem>[] };
    resolvedMode: InvoiceMode;
    checkStock: boolean;
  }) {
    const bizInfo = await this.store.getBusinessProfile(params.businessId);
    const businessProfile = bizInfo?.profile;
    const businessState = businessProfile?.state || 'Maharashtra';
    const allowNegative = businessProfile?.inventoryConfig?.allowNegativeStock === true;
    const stockDir = getDocumentStockDirection(params.docType);
    const isOutwardStock = stockDir.mode === 'outward';
    const docStatus: Invoice['status'] = params.payload.status === 'Draft' ? 'Draft' : 'Active';
    const stockActive = shouldAffectInventoryForDocument({
      id: params.payload.id,
      invoiceMode: params.resolvedMode,
      type: params.docType,
      status: docStatus,
    });

    const warehouses = this.store.listWarehouses ? await this.store.listWarehouses(params.businessId) : [];
    const reqWh = String(params.payload.warehouseId || '').trim();
    if (
      params.resolvedMode === 'inventory_linked' &&
      reqWh &&
      reqWh !== 'wh_default' &&
      reqWh !== 'wh_default_01' &&
      warehouses.length > 0 &&
      !warehouses.some((w) => w.id === reqWh)
    ) {
      throw new MobileSyncError('Selected godown/warehouse does not belong to this business.', 'WAREHOUSE_NOT_FOUND', 404);
    }
    const effectiveWarehouse = resolveEffectiveWarehouse(warehouses, params.payload.warehouseId);
    const stockMovements =
      params.checkStock && stockActive && isOutwardStock && !allowNegative
        ? await this.store.listStockMovements(params.businessId)
        : [];

    const preppedLines: any[] = [];
    for (let idx = 0; idx < params.rawLines.length; idx++) {
      const line = params.rawLines[idx];
      const itemType = line.itemType === 'service' ? 'service' : 'goods';
      const hsnCheck =
        itemType === 'service'
          ? this.hsnRepo.validateSACCode(String(line.sacCode || line.hsnCode || ''))
          : this.hsnRepo.validateHSNCode(String(line.hsnCode || ''));

      if (!hsnCheck.valid) {
        throw new MobileSyncError(
          `Line ${idx + 1} (${line.name || 'Item'}): ${hsnCheck.error}`,
          'INVALID_HSN_CODE',
          400
        );
      }

      const qty = Number(line.qty || 0);
      const entryMode = (line as any).entryMode === 'line_total' ? 'line_total' : 'rate';
      const rate = Number((line as any).rate ?? line.unitPrice ?? 0);
      const enteredLineTotal =
        entryMode === 'line_total' ? Number((line as any).enteredLineTotal ?? line.total ?? 0) : undefined;
      if (
        !Number.isFinite(qty) ||
        qty <= 0 ||
        (entryMode === 'line_total'
          ? !Number.isFinite(enteredLineTotal) || (enteredLineTotal as number) < 0
          : !Number.isFinite(rate) || rate < 0)
      ) {
        throw new MobileSyncError(
          `Line ${idx + 1}: Quantity must be > 0 and rate / line total >= 0.`,
          'INVALID_LINE_VALUES',
          400
        );
      }

      const lineWhId = (line as any).warehouseId || effectiveWarehouse.id;
      if (params.checkStock && stockActive && isOutwardStock && !allowNegative && isPhysicalGoodsLine(line)) {
        const catalogItem = await this.store.getItem(params.businessId, String(line.itemId));
        if (catalogItem) {
          const godownAvail = computeGodownStockQty({
            item: catalogItem,
            warehouseId: lineWhId,
            stockMovements,
            warehouses,
          });
          if (godownAvail < qty) {
            const whLabel = resolveEffectiveWarehouse(warehouses, lineWhId).name;
            throw new MobileSyncError(
              `Insufficient stock for "${catalogItem.name}" in ${whLabel}: available ${godownAvail}, requested ${qty}.`,
              'INSUFFICIENT_STOCK',
              409
            );
          }
        }
      }

      if (params.checkStock && stockActive && isOutwardStock && itemType === 'goods' && (line as any).batchNumber && this.store.listBatches) {
        const batches = await this.store.listBatches(params.businessId);
        const matchedBatch = batches.find(
          (b) => b.productId === line.itemId && b.batchNumber === String((line as any).batchNumber)
        );
        if (matchedBatch && matchedBatch.expiryDate < (params.payload.date || new Date().toISOString().slice(0, 10))) {
          throw new MobileSyncError(
            `Batch "${matchedBatch.batchNumber}" for "${line.name}" expired on ${matchedBatch.expiryDate}. Sales from expired batches are blocked.`,
            'BATCH_EXPIRED',
            409
          );
        }
      }

      const lineExtra = line as {
        discountAmount?: number;
        discountPercent?: number;
        cessAmount?: number;
      };
      const fixedDisc =
        lineExtra.discountAmount !== undefined
          ? Number(lineExtra.discountAmount)
          : line.discountType === 'fixed'
            ? Number(line.discount || 0)
            : undefined;
      const pctDisc = lineExtra.discountPercent ?? (line.discountType !== 'fixed' ? Number(line.discount || 0) : 0);

      preppedLines.push({
        id: line.id || `line_${crypto.randomUUID().slice(0, 10)}`,
        itemId: String(line.itemId || ''),
        warehouseId: params.resolvedMode === 'inventory_linked' ? lineWhId : undefined,
        name: String(line.name || 'Item'),
        itemType,
        hsnCode: itemType === 'goods' ? hsnCheck.code : '',
        sacCode: itemType === 'service' ? hsnCheck.code : undefined,
        classificationDescription: hsnCheck.description ?? null,
        qty,
        unit: String(line.unit || 'PCS'),
        uqc: (line as any).uqc || String(line.unit || 'NOS'),
        entryMode,
        ...(entryMode === 'line_total' ? { enteredLineTotal } : {}),
        unitPrice: rate,
        discount: fixedDisc !== undefined ? fixedDisc : pctDisc,
        discountType: fixedDisc !== undefined ? 'fixed' : 'percentage',
        gstRate: Number(line.gstRate || 0),
        cessRate: Number((line as any).cessRate || lineExtra.cessAmount || 0),
        cessType: lineExtra.cessAmount !== undefined ? 'fixed_per_unit' : ((line as any).cessType || 'percentage'),
        cessFixedPerUnit: lineExtra.cessAmount !== undefined ? round2(Number(lineExtra.cessAmount) / Math.max(qty, 1)) : Number((line as any).cessFixedPerUnit || 0),
        taxInclusive: (line as any).taxInclusive,
        supplyCategory: (line as any).supplyCategory,
        itcEligibility: (line as any).itcEligibility || params.payload.itcEligibility || 'eligible',
        batchNumber: (line as any).batchNumber,
        expiryDate: (line as any).expiryDate,
        manufacturingDate: (line as any).manufacturingDate,
      });
    }

    const isPurchaseSide =
      params.docType.includes('Purchase') || params.docType === 'Debit Note' || params.docType === 'Import Invoice';
    const explicitPos = String(params.payload.placeOfSupply || (params.payload as any).placeOfSupplyState || '').trim();
    const supplierState = isPurchaseSide ? params.party.state || businessState : businessState;
    const supplierGstin = isPurchaseSide ? params.party.gstin : businessProfile?.gstin;
    const posState = isPurchaseSide
      ? explicitPos || businessState
      : explicitPos || params.party.state || businessState;
    const posPartyGstin = explicitPos
      ? undefined
      : isPurchaseSide
        ? businessProfile?.gstin
        : params.party.gstin;

    const calc = calculateGstDocument(preppedLines, {
      businessState: supplierState,
      businessGstin: supplierGstin,
      supplierState,
      supplierGstin,
      partyState: posState,
      partyGstin: posPartyGstin,
      placeOfSupplyState: explicitPos || undefined,
      placeOfSupplyCode: params.payload.placeOfSupplyCode,
      documentType: params.docType,
      supplyCategory: params.payload.supplyCategory,
      isReverseCharge: Boolean(params.payload.isReverseCharge || params.payload.reverseChargeApplicable),
      businessRegime:
        params.payload.isComposition ?? businessProfile?.isComposition
          ? 'composition'
          : businessProfile?.gstRegime || 'regular',
      taxInclusiveDefault: Boolean(params.payload.taxInclusive ?? businessProfile?.taxInclusiveDefault),
      exportType: params.payload.exportType,
      invoiceDiscount: Number(params.payload.invoiceDiscount || 0),
      roundOffTaxMode: businessProfile?.roundOffTaxMode || 'total',
    });

    return { calc, bizInfo, stockDir, stockActive, effectiveWarehouse, warehouses };
  }

  public async createTransactionDocument(params: {
    businessId: string;
    userId: string;
    idempotencyKey?: string;
    payload: Partial<Invoice> & { partyId: string; items: Partial<InvoiceItem>[] };
  }): Promise<{ invoice: Invoice; replayed: boolean }> {
    const operation = `mobile:doc:${params.payload.type || 'Tax Invoice'}`;
    const result = await this.concurrency.runIdempotent({
      businessId: params.businessId,
      userId: params.userId,
      idempotencyKey: params.idempotencyKey,
      operation,
      execute: async () => {
        const docType: InvoiceType = params.payload.type || 'Tax Invoice';
        if (!params.payload.partyId) {
          throw new MobileSyncError('Customer or supplier is required.', 'MISSING_PARTY', 400);
        }
        const party = await this.store.getParty(params.businessId, params.payload.partyId);
        if (!party) {
          throw new MobileSyncError('Selected customer/supplier does not belong to this business.', 'PARTY_NOT_FOUND', 404);
        }

        const rawLines = Array.isArray(params.payload.items) ? params.payload.items : [];
        if (rawLines.length === 0) {
          throw new MobileSyncError('At least one line item is required.', 'EMPTY_ITEMS', 400);
        }

        const docDateCheck = params.payload.date || new Date().toISOString().slice(0, 10);
        if (this.store.listAccountingPeriods) {
          const periods = await this.store.listAccountingPeriods(params.businessId);
          if (periods.length > 0) {
            const lockCheck = canPostToDate(periods, docDateCheck);
            if (!lockCheck.allowed) {
              throw new MobileSyncError(lockCheck.reason || `Period locked for ${docDateCheck}.`, 'PERIOD_LOCKED', 423);
            }
          }
        }

        let resolvedMode = normalizeInvoiceMode(params.payload.invoiceMode);
        let inheritedWarehouseId = params.payload.warehouseId;
        let inheritedBranchId = params.payload.branchId;
        let inheritedGstRegId = params.payload.gstRegistrationId;
        const isReturnNote =
          docType === 'Credit Note' || docType === 'Purchase Return' || docType === 'Debit Note';
        if (isReturnNote && params.payload.originalInvoiceId) {
          const origInv = await this.store.getInvoice(params.businessId, params.payload.originalInvoiceId);
          if (!origInv) {
            throw new MobileSyncError(
              'Original invoice for return does not exist in this business.',
              'ORIGINAL_INVOICE_NOT_FOUND',
              404
            );
          }
          if (origInv.status === 'Cancelled' || origInv.status === 'Draft') {
            throw new MobileSyncError(
              `Cannot create a ${docType} against a ${origInv.status} document (${origInv.invoiceNumber}).`,
              'INVALID_RETURN_SOURCE',
              400
            );
          }
          if (
            origInv.type === 'Credit Note' ||
            origInv.type === 'Debit Note' ||
            origInv.type === 'Purchase Return' ||
            origInv.type === 'Purchase Order' ||
            origInv.type === 'Proforma Invoice' ||
            origInv.type === 'Delivery Challan' ||
            (origInv.type as string) === 'Quotation'
          ) {
            throw new MobileSyncError(
              `Document type "${origInv.type}" (${origInv.invoiceNumber}) cannot be returned.`,
              'INVALID_RETURN_SOURCE',
              400
            );
          }
          if (origInv.partyId && origInv.partyId !== party.id) {
            throw new MobileSyncError(
              `Return party must match the original invoice party (${origInv.invoiceNumber}).`,
              'RETURN_PARTY_MISMATCH',
              400
            );
          }
          // Enforce server-side over-return blocking across all non-cancelled return notes linked to origInv
          const existingDocs = await this.store.listInvoices(params.businessId);
          const returnTypes =
            docType === 'Credit Note'
              ? new Set(['Credit Note', 'Sales Debit Note'])
              : new Set(['Debit Note', 'Purchase Return', 'Purchase Credit Note']);
          const priorReturned = new Map<string, number>();
          for (const d of existingDocs) {
            if (d.deleted || d.status === 'Cancelled' || !returnTypes.has(d.type)) continue;
            if (d.originalInvoiceId !== origInv.id && d.originalInvoiceNumber !== origInv.invoiceNumber) continue;
            for (const li of d.items || []) {
              const key = String(li.itemId || li.name || '').trim().toLowerCase();
              if (!key) continue;
              priorReturned.set(key, Math.round(((priorReturned.get(key) || 0) + Number(li.qty || 0)) * 1000) / 1000);
            }
          }
          const reqTotals = new Map<string, number>();
          for (const reqLine of rawLines) {
            const origLine = origInv.items.find(
              (ol) =>
                (reqLine.itemId && ol.itemId === reqLine.itemId) ||
                String(ol.name || '').trim().toLowerCase() === String(reqLine.name || '').trim().toLowerCase()
            );
            if (!origLine) {
              throw new MobileSyncError(
                `Item "${reqLine.name || reqLine.itemId}" was not on original document ${origInv.invoiceNumber}.`,
                'RETURN_ITEM_NOT_FOUND',
                400
              );
            }
            const key = String(origLine.itemId || origLine.name || '').trim().toLowerCase();
            const reqQty = Math.round(Number(reqLine.qty || 0) * 1000) / 1000;
            if (reqQty <= 0) {
              throw new MobileSyncError(
                `Return quantity for "${origLine.name}" must be greater than zero.`,
                'INVALID_RETURN_QTY',
                400
              );
            }
            const cumReq = Math.round(((reqTotals.get(key) || 0) + reqQty) * 1000) / 1000;
            reqTotals.set(key, cumReq);
            const prevQty = priorReturned.get(key) || 0;
            const eligible = Math.round((Number(origLine.qty || 0) - prevQty) * 1000) / 1000;
            if (cumReq > eligible + 1e-6) {
              throw new MobileSyncError(
                `Over-return blocked for "${origLine.name}". Eligible quantity is ${Math.max(0, eligible)} (original ${origLine.qty}, previously returned ${prevQty}).`,
                'OVER_RETURN_BLOCKED',
                400
              );
            }
          }
          // Lock return inventory mode & warehouse to the original invoice (never move stock on non-inventory return)
          resolvedMode = normalizeInvoiceMode(origInv.invoiceMode) ?? 'non_inventory';
          inheritedWarehouseId = origInv.warehouseId;
          inheritedBranchId = inheritedBranchId || origInv.branchId;
          inheritedGstRegId = inheritedGstRegId || origInv.gstRegistrationId;
        }
        const invoiceMode = resolveNewInvoiceMode(resolvedMode);

        const { calc, bizInfo, stockDir, stockActive, effectiveWarehouse, warehouses } =
          await this.buildValidatedCalculatedDocument({
            businessId: params.businessId,
            docType,
            party,
            rawLines,
            payload: { ...params.payload, warehouseId: inheritedWarehouseId },
            resolvedMode: invoiceMode,
            checkStock: true,
          });

        const amountReceived = round2(Number(params.payload.amountReceived || 0));
        const balanceDue = Math.max(0, safeSub(calc.grandTotal, amountReceived));
        const paymentStatus =
          balanceDue <= 0.01 ? 'Paid' : amountReceived > 0 ? 'Partial' : 'Unpaid';
        const docStatus: Invoice['status'] = params.payload.status === 'Draft' ? 'Draft' : 'Active';

        let invoiceNumber = String(params.payload.invoiceNumber || '').trim();
        const docDate = params.payload.date || new Date().toISOString().slice(0, 10);
        if (!invoiceNumber) {
          invoiceNumber = await this.allocateSequentialNumber(
            params.businessId,
            docCodeFromInvoiceType(docType),
            docDate
          );
        }

        const invoice: Invoice = {
          id: params.payload.id || `inv_${crypto.randomUUID().slice(0, 12)}`,
          invoiceNumber,
          referenceNumber: params.payload.referenceNumber || (params.payload as any).supplierInvoiceNumber,
          poNumber: params.payload.poNumber,
          type: docType,
          invoiceMode,
          warehouseId: invoiceMode === 'inventory_linked' ? effectiveWarehouse.id : undefined,
          warehouseName: invoiceMode === 'inventory_linked' ? effectiveWarehouse.name : undefined,
          date: docDate,
          dueDate: params.payload.dueDate || docDate,
          partyId: party.id,
          partyType: isPurchaseScopeDocumentType(docType) ? 'supplier' : 'customer',
          items: calc.items,
          subtotal: calc.subtotal,
          discount: calc.discount,
          invoiceDiscount: Number(params.payload.invoiceDiscount || 0),
          taxableAmount: calc.taxableAmount,
          cgst: calc.cgst,
          sgst: calc.sgst,
          utgst: calc.utgst,
          igst: calc.igst,
          cess: calc.cess,
          roundOff: calc.roundOff,
          grandTotal: calc.grandTotal,
          amountInWords: calc.amountInWords || numberToIndianWords(calc.grandTotal),
          placeOfSupply: calc.placeOfSupplyState,
          placeOfSupplyCode: calc.placeOfSupplyCode,
          supplyType: calc.isInterstate ? 'INTER' : 'INTRA',
          supplyCategory: params.payload.supplyCategory || 'taxable',
          isReverseCharge: Boolean(params.payload.isReverseCharge || params.payload.reverseChargeApplicable),
          reverseChargeApplicable: Boolean(params.payload.isReverseCharge || params.payload.reverseChargeApplicable),
          isComposition: Boolean(params.payload.isComposition ?? bizInfo?.profile.isComposition),
          taxInclusive: Boolean(params.payload.taxInclusive ?? bizInfo?.profile.taxInclusiveDefault),
          exportType: params.payload.exportType,
          lutId: params.payload.lutId,
          lutNumber: params.payload.lutNumber,
          itcEligibility: params.payload.itcEligibility || 'eligible',
          originalInvoiceId: params.payload.originalInvoiceId,
          originalInvoiceNumber: params.payload.originalInvoiceNumber,
          originalInvoiceDate: params.payload.originalInvoiceDate,
          calculationMetadata: calc.calculationMetadata,
          paymentMode: (params.payload.paymentMode || 'Cash') as any,
          amountReceived,
          balanceDue,
          paymentStatus,
          notes: params.payload.notes,
          terms: params.payload.terms || bizInfo?.profile.termsTemplate,
          status: docStatus,
          deleted: false,
          branchId: inheritedBranchId,
          gstRegistrationId: inheritedGstRegId,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          auditTrail: [],
          version: 1,
        };

        const saved = await this.store.saveInvoiceWithItems(params.businessId, invoice);
        const modifiedItemsRollback: Item[] = [];
        const createdMovementIds: string[] = [];
        const modifiedLayersRollback: InventoryValuationLayer[] = [];

        try {
          const valMethod = bizInfo?.profile?.inventoryConfig?.defaultValuationMethod || 'weighted_average';
          await this.applyDocumentInventoryEffects({
            businessId: params.businessId,
            invoice: saved,
            stockDir,
            stockActive,
            effectiveWarehouse,
            warehouses,
            valuationMethod: valMethod,
            rollbackTracker: {
              modifiedItemsRollback,
              createdMovementIds,
              modifiedLayersRollback,
            },
          });

          await this.postJournalForDocument(params.businessId, saved, party.name);
        } catch (sideEffectErr) {
          for (const prevItem of modifiedItemsRollback) {
            await this.store.upsertItem(params.businessId, prevItem).catch(() => {});
          }
          if (this.store.saveInventoryLayer) {
            for (const prevLayer of modifiedLayersRollback) {
              await this.store.saveInventoryLayer(params.businessId, prevLayer).catch(() => {});
            }
          }
          if (this.store.deleteStockMovement) {
            for (const mId of createdMovementIds) {
              await this.store.deleteStockMovement(params.businessId, mId).catch(() => {});
            }
          }
          if (this.store.deleteJournalBySource) {
            await this.store.deleteJournalBySource(params.businessId, saved.id).catch(() => {});
          }
          if (this.store.deleteInvoice) {
            await this.store.deleteInvoice(params.businessId, saved.id).catch(() => {});
          }
          throw sideEffectErr;
        }

        await this.safeAudit(params.businessId, params.userId, 'create_document', 'invoice', saved.id, {
          type: saved.type,
          invoiceMode: saved.invoiceMode,
          warehouseId: saved.warehouseId,
          invoiceNumber: saved.invoiceNumber,
          grandTotal: saved.grandTotal,
          partyId: saved.partyId,
        });

        return { status: 201, body: { invoice: saved } };
      },
    });

    return { invoice: result.body.invoice, replayed: result.replayed };
  }

  public async cancelTransactionDocument(params: {
    businessId: string;
    invoiceId: string;
    userId?: string;
    reason?: string;
    expectedVersion?: number;
  }): Promise<Invoice> {
    const lockKey = `${params.businessId}:${params.invoiceId}`;
    if (this.inFlightCancellations.has(lockKey)) {
      throw new MobileSyncError(
        'Cancellation already in progress for this document.',
        'CANCELLATION_IN_PROGRESS',
        409
      );
    }
    this.inFlightCancellations.add(lockKey);
    try {
      const existing = await this.store.getInvoice(params.businessId, params.invoiceId);
      if (!existing) {
        throw new MobileSyncError('Invoice not found in this business.', 'INVOICE_NOT_FOUND', 404);
      }
      if (existing.status === 'Cancelled') {
        return existing;
      }
      this.concurrency.assertExpectedVersion(params.expectedVersion, existing.version);

      const nowIso = new Date().toISOString();
      const cancelReason = params.reason || 'Cancelled from mobile workspace';

      if (this.store.transitionInvoiceStatusIfMatch) {
        const transitioned = await this.store.transitionInvoiceStatusIfMatch(
          params.businessId,
          existing.id,
          'Active',
          { status: 'Cancelled', cancelReason, updatedAt: nowIso }
        );
        if (!transitioned) {
          const latest = await this.store.getInvoice(params.businessId, params.invoiceId);
          if (latest && latest.status === 'Cancelled') {
            return latest;
          }
          throw new MobileSyncError('Document was modified concurrently.', 'CONFLICT_STALE_VERSION', 409);
        }
      }

      const updated = await this.store.saveInvoiceWithItems(params.businessId, {
        ...existing,
        status: 'Cancelled',
        cancelReason,
        updatedAt: nowIso,
        version: Number(existing.version || 1) + 1,
      });

      await this.reverseDocumentInventory(params.businessId, existing, 'Cancelled');
      await this.reverseJournalForDocument(
        params.businessId,
        existing,
        params.reason || `Cancelled ${existing.type} #${existing.invoiceNumber}`
      );
      await this.safeAudit(params.businessId, params.userId, 'cancel_document', 'invoice', updated.id, {
        type: updated.type,
        invoiceNumber: updated.invoiceNumber,
        reason: cancelReason,
      });

      return updated;
    } finally {
      this.inFlightCancellations.delete(lockKey);
    }
  }

  private async reverseDocumentInventory(
    businessId: string,
    existing: Invoice,
    reasonLabel: string
  ): Promise<void> {
    const existingDir = getDocumentStockDirection(existing.type);
    if (existingDir.mode === 'none') return;
    const priorMovements = await this.store.listStockMovements(businessId);
    if (!shouldAffectInventoryForDocument(existing, priorMovements)) {
      return;
    }
    const wasOutward = existingDir.mode === 'outward';
    const warehouses = this.store.listWarehouses ? await this.store.listWarehouses(businessId) : [];

    for (const line of existing.items) {
      if (!isPhysicalGoodsLine(line)) continue;
      const catalogItem = await this.store.getItem(businessId, String(line.itemId));
      if (!catalogItem) continue;
      const delta = wasOutward ? line.qty : -line.qty;
      await this.store.upsertItem(businessId, {
        ...catalogItem,
        stockQty: round2(Number(catalogItem.stockQty || 0) + delta),
      });
      const priorLineMove = priorMovements.find(
        (m) => m.referenceId === existing.id && m.productId === catalogItem.id
      );
      const revWh = resolveEffectiveWarehouse(
        warehouses,
        line.warehouseId || existing.warehouseId || priorLineMove?.warehouseId || catalogItem.warehouseId
      );
      const uCost = priorLineMove?.unitCost || catalogItem.costPrice || catalogItem.purchasePrice || 0;
      await this.store.saveStockMovement(businessId, {
        id: `sm_${crypto.randomUUID().slice(0, 12)}`,
        productId: catalogItem.id,
        productName: catalogItem.name,
        warehouseId: revWh.id,
        warehouseName: revWh.name,
        movementType: wasOutward ? 'sales_return' : 'purchase_return',
        quantityIn: wasOutward ? line.qty : 0,
        quantityOut: wasOutward ? 0 : line.qty,
        quantityChange: delta,
        unitCost: uCost,
        totalCost: round2(line.qty * uCost),
        date: new Date().toISOString().slice(0, 10),
        referenceType: wasOutward ? 'credit_note' : 'debit_note',
        referenceId: existing.id,
        referenceNumber: existing.invoiceNumber,
        notes: `${reasonLabel} ${existing.type} #${existing.invoiceNumber} (${revWh.name})`,
        createdAt: new Date().toISOString(),
      });
    }
  }

  public async updateTransactionDocument(params: {
    businessId: string;
    invoiceId: string;
    userId?: string;
    payload: Partial<Invoice> & { partyId: string; items: Partial<InvoiceItem>[] };
  }): Promise<Invoice> {
    const existing = await this.store.getInvoice(params.businessId, params.invoiceId);
    if (!existing) {
      throw new MobileSyncError('Document not found in this business.', 'INVOICE_NOT_FOUND', 404);
    }
    this.concurrency.assertExpectedVersion(params.payload.version, existing.version);

    const docType: InvoiceType = params.payload.type || existing.type;
    if (getDocumentPermissionScope(docType) !== getDocumentPermissionScope(existing.type)) {
      throw new MobileSyncError(
        'Cannot change a document across sales and purchases scopes during an update.',
        'CROSS_SCOPE_TYPE_CHANGE',
        400
      );
    }

    const party = await this.store.getParty(params.businessId, params.payload.partyId || existing.partyId);
    if (!party) {
      throw new MobileSyncError('Selected customer/supplier does not belong to this business.', 'PARTY_NOT_FOUND', 404);
    }
    const rawLines = Array.isArray(params.payload.items) ? params.payload.items : [];
    if (rawLines.length === 0) {
      throw new MobileSyncError('At least one line item is required.', 'EMPTY_ITEMS', 400);
    }

    const nextDate = params.payload.date || existing.date;
    if (this.store.listAccountingPeriods) {
      const periods = await this.store.listAccountingPeriods(params.businessId);
      if (periods.length > 0) {
        const lockCheck = canPostToDate(periods, nextDate);
        if (!lockCheck.allowed) {
          throw new MobileSyncError(lockCheck.reason || `Period locked for ${nextDate}.`, 'PERIOD_LOCKED', 423);
        }
      }
    }

    const nextMode =
      normalizeInvoiceMode(params.payload.invoiceMode) ??
      normalizeInvoiceMode(existing.invoiceMode) ??
      'non_inventory';
    const nextWarehouseId =
      params.payload.warehouseId !== undefined ? params.payload.warehouseId : existing.warehouseId;

    const isPostedDoc = !shouldRecalculateDocument(existing);
    const linesUnchangedOnPosted =
      isPostedDoc &&
      rawLines.length === existing.items.length &&
      rawLines.every((raw, idx) => {
        const old = existing.items[idx];
        const rawMode = (raw as any).entryMode === 'line_total' ? 'line_total' : 'rate';
        const oldMode = old.entryMode === 'line_total' ? 'line_total' : 'rate';
        const rawRate = Number((raw as any).rate ?? raw.unitPrice ?? old.unitPrice);
        return (
          String(raw.name || old.name) === old.name &&
          Number(raw.qty) === Number(old.qty) &&
          rawMode === oldMode &&
          (rawMode === 'line_total'
            ? Number((raw as any).enteredLineTotal ?? old.enteredLineTotal ?? 0) ===
              Number(old.enteredLineTotal ?? 0)
            : rawRate === Number(old.unitPrice)) &&
          Number(raw.gstRate ?? old.gstRate) === Number(old.gstRate)
        );
      }) &&
      (params.payload.placeOfSupply === undefined || params.payload.placeOfSupply === existing.placeOfSupply) &&
      (params.payload.taxInclusive === undefined || Boolean(params.payload.taxInclusive) === Boolean(existing.taxInclusive)) &&
      (params.payload.isReverseCharge === undefined || Boolean(params.payload.isReverseCharge) === Boolean(existing.isReverseCharge));

    // Validate calculations and line HSN/SAC BEFORE mutating or reversing existing stock & journals
    const validated = await this.buildValidatedCalculatedDocument({
      businessId: params.businessId,
      docType,
      party,
      rawLines,
      payload: { ...params.payload, warehouseId: nextWarehouseId },
      resolvedMode: nextMode,
      checkStock: false,
    });
    const { bizInfo, stockDir, stockActive, effectiveWarehouse, warehouses } = validated;
    // Never recalculate posted invoices when line/tax inputs are unchanged or explicitly frozen
    const calc =
      isPostedDoc && ((params.payload as any).isHistoricalSnapshot || linesUnchangedOnPosted)
        ? calculationResultFromStoredInvoice(existing)
        : validated.calc;

    // Validate net stock availability in target godown considering existing active document reversal
    const allowNegative = bizInfo?.profile?.inventoryConfig?.allowNegativeStock === true;
    const priorMovements = await this.store.listStockMovements(params.businessId);
    if (stockActive && stockDir.mode === 'outward' && !allowNegative) {
      const prevWasInvOut =
        shouldAffectInventoryForDocument(existing, priorMovements) &&
        getDocumentStockDirection(existing.type).mode === 'outward';
      for (const line of calc.items) {
        if (!isPhysicalGoodsLine(line)) continue;
        const catalogItem = await this.store.getItem(params.businessId, String(line.itemId));
        if (!catalogItem) continue;
        const targetWhId = line.warehouseId || effectiveWarehouse.id;
        const currentGodownAvail = computeGodownStockQty({
          item: catalogItem,
          warehouseId: targetWhId,
          stockMovements: priorMovements,
          warehouses,
        });
        const prevWhId = resolveEffectiveWarehouse(warehouses, existing.warehouseId || catalogItem.warehouseId).id;
        const prevQty =
          prevWasInvOut && prevWhId === targetWhId
            ? existing.items
                .filter((oldLine) => oldLine.itemId === line.itemId)
                .reduce((s, oldLine) => s + Number(oldLine.qty || 0), 0)
            : 0;
        const effectiveAvail = round2(currentGodownAvail + prevQty);
        if (effectiveAvail < line.qty) {
          throw new MobileSyncError(
            `Insufficient stock for "${catalogItem.name}" in ${effectiveWarehouse.name}: available ${effectiveAvail}, requested ${line.qty}.`,
            'INSUFFICIENT_STOCK',
            409
          );
        }
      }
    }

    if (existing.status === 'Active') {
      await this.reverseDocumentInventory(params.businessId, existing, 'Edited reversal');
      if (this.store.deleteJournalBySource) {
        await this.store.deleteJournalBySource(params.businessId, existing.id);
      }
    }

    const amountReceived = round2(Number(params.payload.amountReceived ?? existing.amountReceived ?? 0));
    const balanceDue = Math.max(0, safeSub(calc.grandTotal, amountReceived));
    const paymentStatus = balanceDue <= 0.01 ? 'Paid' : amountReceived > 0 ? 'Partial' : 'Unpaid';
    const nextStatus: Invoice['status'] = params.payload.status === 'Draft' ? 'Draft' : 'Active';

    const saved = await this.store.saveInvoiceWithItems(params.businessId, {
      ...existing,
      type: docType,
      invoiceMode: nextMode,
      warehouseId: nextMode === 'inventory_linked' ? effectiveWarehouse.id : undefined,
      warehouseName: nextMode === 'inventory_linked' ? effectiveWarehouse.name : undefined,
      date: nextDate,
      dueDate: params.payload.dueDate || params.payload.date || existing.dueDate,
      partyId: party.id,
      partyType: isPurchaseScopeDocumentType(docType) ? 'supplier' : 'customer',
      items: calc.items,
      subtotal: calc.subtotal,
      discount: calc.discount,
      invoiceDiscount: Number(params.payload.invoiceDiscount ?? existing.invoiceDiscount ?? 0),
      taxableAmount: calc.taxableAmount,
      cgst: calc.cgst,
      sgst: calc.sgst,
      utgst: calc.utgst,
      igst: calc.igst,
      cess: calc.cess,
      roundOff: calc.roundOff,
      grandTotal: calc.grandTotal,
      amountInWords: calc.amountInWords || numberToIndianWords(calc.grandTotal),
      placeOfSupply: calc.placeOfSupplyState,
      placeOfSupplyCode: calc.placeOfSupplyCode,
      supplyType: calc.isInterstate ? 'INTER' : 'INTRA',
      supplyCategory: params.payload.supplyCategory ?? existing.supplyCategory,
      isReverseCharge: params.payload.isReverseCharge ?? existing.isReverseCharge,
      reverseChargeApplicable: params.payload.reverseChargeApplicable ?? params.payload.isReverseCharge ?? existing.reverseChargeApplicable,
      isComposition: params.payload.isComposition ?? existing.isComposition ?? bizInfo?.profile.isComposition,
      taxInclusive: params.payload.taxInclusive ?? existing.taxInclusive ?? bizInfo?.profile.taxInclusiveDefault,
      exportType: params.payload.exportType ?? existing.exportType,
      lutId: params.payload.lutId ?? existing.lutId,
      lutNumber: params.payload.lutNumber ?? existing.lutNumber,
      itcEligibility: params.payload.itcEligibility ?? existing.itcEligibility,
      calculationMetadata: calc.calculationMetadata,
      paymentMode: (params.payload.paymentMode || existing.paymentMode || 'Cash') as any,
      amountReceived,
      balanceDue,
      paymentStatus,
      notes: params.payload.notes ?? existing.notes,
      terms: params.payload.terms ?? existing.terms,
      status: nextStatus,
      updatedAt: new Date().toISOString(),
      version: Number(existing.version || 1) + 1,
    });

    const valMethod = bizInfo?.profile?.inventoryConfig?.defaultValuationMethod || 'weighted_average';
    await this.applyDocumentInventoryEffects({
      businessId: params.businessId,
      invoice: saved,
      stockDir,
      stockActive: shouldAffectInventoryForDocument(saved),
      effectiveWarehouse,
      warehouses,
      valuationMethod: valMethod,
    });

    await this.postJournalForDocument(params.businessId, saved, party.name);
    await this.safeAudit(params.businessId, params.userId, 'update_document', 'invoice', saved.id, {
      type: saved.type,
      invoiceMode: saved.invoiceMode,
      warehouseId: saved.warehouseId,
      invoiceNumber: saved.invoiceNumber,
      grandTotal: saved.grandTotal,
    });

    return saved;
  }

  public async deleteTransactionDocument(businessId: string, invoiceId: string, userId?: string): Promise<void> {
    const existing = await this.store.getInvoice(businessId, invoiceId);
    if (!existing) {
      throw new MobileSyncError('Document not found in this business.', 'INVOICE_NOT_FOUND', 404);
    }
    if (!this.store.deleteInvoice) {
      throw new MobileSyncError('Document deletion unavailable in current store.', 'UNSUPPORTED', 501);
    }
    if (existing.status === 'Active') {
      await this.reverseDocumentInventory(businessId, existing, 'Deleted reversal');
      if (this.store.deleteJournalBySource) {
        await this.store.deleteJournalBySource(businessId, existing.id);
      }
    }
    await this.store.deleteInvoice(businessId, invoiceId);
    await this.safeAudit(businessId, userId, 'delete_document', 'invoice', invoiceId, {
      type: existing.type,
      invoiceNumber: existing.invoiceNumber,
      grandTotal: existing.grandTotal,
    });
  }

  public async deleteParty(businessId: string, partyId: string): Promise<void> {
    const existing = await this.store.getParty(businessId, partyId);
    if (!existing) {
      throw new MobileSyncError('Party not found in this business.', 'PARTY_NOT_FOUND', 404);
    }
    const [invoices, vouchers] = await Promise.all([
      this.store.listInvoices(businessId),
      this.store.listPaymentVouchers(businessId),
    ]);
    if (invoices.some((i) => !i.deleted && i.partyId === partyId)) {
      throw new MobileSyncError('Cannot delete party linked to existing invoices. Delete or reassign those invoices first.', 'PARTY_IN_USE', 409);
    }
    if (vouchers.some((v) => v.partyId === partyId)) {
      throw new MobileSyncError('Cannot delete party linked to payment vouchers. Delete those vouchers first.', 'PARTY_IN_USE', 409);
    }
    if (!this.store.deleteParty) {
      throw new MobileSyncError('Party deletion unavailable in current store.', 'UNSUPPORTED', 501);
    }
    await this.store.deleteParty(businessId, partyId);
  }

  public async deleteItem(businessId: string, itemId: string): Promise<void> {
    const existing = await this.store.getItem(businessId, itemId);
    if (!existing) {
      throw new MobileSyncError('Item not found in this business.', 'ITEM_NOT_FOUND', 404);
    }
    const invoices = await this.store.listInvoices(businessId);
    if (invoices.some((inv) => !inv.deleted && inv.status === 'Active' && inv.items.some((l) => l.itemId === itemId))) {
      throw new MobileSyncError('Cannot delete item used on active invoices. Edit or cancel those invoices first.', 'ITEM_IN_USE', 409);
    }
    if (!this.store.deleteItem) {
      throw new MobileSyncError('Item deletion unavailable in current store.', 'UNSUPPORTED', 501);
    }
    await this.store.deleteItem(businessId, itemId);
  }

  public async deleteExpense(businessId: string, expenseId: string, userId?: string): Promise<void> {
    if (!this.store.deleteExpense) {
      throw new MobileSyncError('Expense deletion unavailable in current store.', 'UNSUPPORTED', 501);
    }
    const existingList = await this.store.listExpenses(businessId).catch(() => [] as Expense[]);
    const existing = existingList.find((e) => e.id === expenseId);
    if (!existing) {
      throw new MobileSyncError('Expense not found in this business.', 'EXPENSE_NOT_FOUND', 404);
    }
    if (this.store.listAccountingPeriods) {
      const periods = await this.store.listAccountingPeriods(businessId);
      if (periods.length > 0) {
        const lockCheck = canPostToDate(periods, existing.date);
        if (!lockCheck.allowed) {
          throw new MobileSyncError(lockCheck.reason || `Period locked for ${existing.date}.`, 'PERIOD_LOCKED', 423);
        }
      }
    }
    if (this.store.deleteJournalBySource) {
      await this.store.deleteJournalBySource(businessId, expenseId);
    }
    await this.store.deleteExpense(businessId, expenseId);
    await this.safeAudit(businessId, userId, 'delete_expense', 'expense', expenseId, {
      amount: existing?.amount,
      category: existing?.category,
    });
  }

  public async deletePaymentVoucher(businessId: string, voucherId: string, userId?: string): Promise<void> {
    const vouchers = await this.store.listPaymentVouchers(businessId);
    const target = vouchers.find((v) => v.id === voucherId);
    if (!target) {
      throw new MobileSyncError('Payment voucher not found.', 'VOUCHER_NOT_FOUND', 404);
    }
    if (this.store.listAccountingPeriods) {
      const periods = await this.store.listAccountingPeriods(businessId);
      if (periods.length > 0) {
        const lockCheck = canPostToDate(periods, target.date);
        if (!lockCheck.allowed) {
          throw new MobileSyncError(lockCheck.reason || `Period locked for ${target.date}.`, 'PERIOD_LOCKED', 423);
        }
      }
    }
    // Reverse allocations on linked invoices
    for (const alloc of target.allocations || []) {
      const inv = await this.store.getInvoice(businessId, alloc.invoiceId);
      if (inv) {
        const nextRecv = Math.max(0, safeSub(inv.amountReceived, alloc.amount));
        const nextDue = Math.max(0, safeSub(inv.grandTotal, nextRecv));
        await this.store.saveInvoiceWithItems(businessId, {
          ...inv,
          amountReceived: nextRecv,
          balanceDue: nextDue,
          paymentStatus: nextDue <= 0.01 ? 'Paid' : nextRecv > 0 ? 'Partial' : 'Unpaid',
        });
      }
    }
    // Revert party outstanding balance if tracked
    if (target.partyId) {
      const party = await this.store.getParty(businessId, target.partyId).catch(() => null);
      if (party) {
        const nextBal = target.type === 'payment_in'
          ? round2(safeAdd(party.outstandingBalance || 0, target.amount))
          : round2(safeSub(party.outstandingBalance || 0, target.amount));
        await this.store.upsertParty(businessId, { ...party, outstandingBalance: nextBal }).catch(() => {});
      }
    }
    // Delete associated payment journal entry
    if (this.store.deleteJournalBySource) {
      await this.store.deleteJournalBySource(businessId, voucherId);
    }
    if (!this.store.deletePaymentVoucher) {
      throw new MobileSyncError('Payment deletion unavailable in current store.', 'UNSUPPORTED', 501);
    }
    await this.store.deletePaymentVoucher(businessId, voucherId);
    await this.safeAudit(businessId, userId, 'delete_payment', 'payment_voucher', voucherId, {
      voucherNumber: target.voucherNumber,
      amount: target.amount,
    });
  }

  public async reversePayment(params: {
    businessId: string;
    voucherId: string;
    userId?: string;
    reason?: string;
  }): Promise<{ voucher: PaymentVoucher; reversalJournal?: JournalEntry }> {
    const existingList = await this.store.listPaymentVouchers(params.businessId);
    const target = existingList.find((v) => v.id === params.voucherId);
    if (!target) {
      throw new MobileSyncError('Payment voucher not found in this business.', 'PAYMENT_NOT_FOUND', 404);
    }
    if (target.status === 'cancelled') {
      return { voucher: target };
    }
    if (this.store.listAccountingPeriods) {
      const periods = await this.store.listAccountingPeriods(params.businessId);
      if (periods.length > 0) {
        const lockCheck = canPostToDate(periods, target.date);
        if (!lockCheck.allowed) {
          throw new MobileSyncError(lockCheck.reason || `Period locked for ${target.date}.`, 'PERIOD_LOCKED', 423);
        }
      }
    }

    const cancelReason = params.reason || `Reversed ${target.type} #${target.voucherNumber}`;

    // 1. Revert allocated invoices (amountReceived, balanceDue, paymentStatus)
    for (const alloc of target.allocations || []) {
      const inv = await this.store.getInvoice(params.businessId, alloc.invoiceId);
      if (!inv) continue;
      const nextRecv = Math.max(0, round2(safeSub(inv.amountReceived, alloc.amount)));
      const nextDue = Math.max(0, round2(safeSub(inv.grandTotal, nextRecv)));
      await this.store.saveInvoiceWithItems(params.businessId, {
        ...inv,
        amountReceived: nextRecv,
        balanceDue: nextDue,
        paymentStatus: nextDue <= 0.01 ? 'Paid' : nextRecv > 0 ? 'Partial' : 'Unpaid',
        updatedAt: new Date().toISOString(),
      });
    }

    // 2. Revert party outstanding balance
    if (target.partyId) {
      const party = await this.store.getParty(params.businessId, target.partyId).catch(() => null);
      if (party) {
        const nextBal =
          target.type === 'payment_in'
            ? round2(safeAdd(party.outstandingBalance || 0, target.amount))
            : round2(safeSub(party.outstandingBalance || 0, target.amount));
        await this.store.upsertParty(params.businessId, { ...party, outstandingBalance: nextBal });
      }
    }

    // 3. Post balanced reversal journal (guard against duplicate reversals)
    let reversalJournal: JournalEntry | undefined;
    if (this.store.saveJournalEntry) {
      const journals = await this.store.listJournalEntries(params.businessId);
      const orig = journals.find(
        (j) => (j.id === target.journalEntryId || j.sourceId === target.id) && j.status === 'posted'
      );
      if (orig && !orig.reversalEntryId && !journals.some((j) => j.reversalOf === orig.id)) {
        reversalJournal = createReversalJournalEntry(orig, cancelReason);
        await this.store.saveJournalEntry(params.businessId, reversalJournal);
        await this.store.saveJournalEntry(params.businessId, { ...orig, reversalEntryId: reversalJournal.id });
      }
    }

    const updated: PaymentVoucher = {
      ...target,
      status: 'cancelled',
      cancelledReason: cancelReason,
    };
    const saved = await this.store.savePaymentVoucher(params.businessId, updated);
    await this.safeAudit(params.businessId, params.userId, 'reverse_payment', 'payment_voucher', saved.id, {
      voucherNumber: saved.voucherNumber,
      amount: saved.amount,
      reason: cancelReason,
      reversalJournalId: reversalJournal?.id,
    });
    return { voucher: saved, reversalJournal };
  }

  public async recordPayment(params: {
    businessId: string;
    userId: string;
    idempotencyKey?: string;
    payload: {
      partyId: string;
      type: 'payment_in' | 'payment_out';
      amount: number;
      paymentMode: PaymentVoucher['paymentMode'];
      accountId?: string;
      date?: string;
      referenceNumber?: string;
      notes?: string;
      invoiceId?: string;
      allocations?: Array<{ invoiceId: string; amount: number }>;
    };
  }): Promise<{ voucher: PaymentVoucher; replayed: boolean }> {
    const result = await this.concurrency.runIdempotent({
      businessId: params.businessId,
      userId: params.userId,
      idempotencyKey: params.idempotencyKey,
      operation: `mobile:payment:${params.payload.type}`,
      execute: async () => {
        const amt = round2(Number(params.payload.amount || 0));
        if (!Number.isFinite(amt) || amt <= 0) {
          throw new MobileSyncError('Payment amount must be greater than zero.', 'INVALID_AMOUNT', 400);
        }
        const party = await this.store.getParty(params.businessId, params.payload.partyId);
        if (!party) {
          throw new MobileSyncError('Selected party does not belong to this business.', 'PARTY_NOT_FOUND', 404);
        }

        const date = params.payload.date || new Date().toISOString().slice(0, 10);
        if (this.store.listAccountingPeriods) {
          const periods = await this.store.listAccountingPeriods(params.businessId);
          if (periods.length > 0) {
            const lockCheck = canPostToDate(periods, date);
            if (!lockCheck.allowed) {
              throw new MobileSyncError(lockCheck.reason || `Period locked for ${date}.`, 'PERIOD_LOCKED', 423);
            }
          }
        }

        const cleanRef = String(params.payload.referenceNumber || (params.payload as any).supplierInvoiceNumber || '').trim();
        if (cleanRef) {
          const existingVouchers = await this.store.listPaymentVouchers(params.businessId);
          const dup = existingVouchers.find(
            (v) =>
              v.status !== 'cancelled' &&
              v.partyId === party.id &&
              v.type === params.payload.type &&
              v.date === date &&
              Math.abs(round2(v.amount) - amt) <= 0.01 &&
              String(v.referenceNumber || '').trim().toLowerCase() === cleanRef.toLowerCase()
          );
          if (dup) {
            throw new MobileSyncError(
              `Duplicate payment blocked: active voucher ${dup.voucherNumber} already recorded with reference "${cleanRef}".`,
              'DUPLICATE_PAYMENT',
              409
            );
          }
        }

        const voucherId = `pv_${crypto.randomUUID().slice(0, 12)}`;
        const allocations: PaymentVoucher['allocations'] = [];
        const previousInvoicesRollback: Invoice[] = [];
        const updatedInvoicesToSave: Invoice[] = [];
        let totalAllocated = 0;

        // Normalize requested allocations (supports multi-invoice `allocations[]` OR single `invoiceId`)
        const requestedAllocations: Array<{ invoiceId: string; amount?: number }> =
          Array.isArray(params.payload.allocations) && params.payload.allocations.length > 0
            ? params.payload.allocations
            : params.payload.invoiceId
            ? [{ invoiceId: params.payload.invoiceId }]
            : [];

        const isPaymentIn = params.payload.type === 'payment_in';
        const cumulativeByInv = new Map<string, number>();

        for (const reqAlloc of requestedAllocations) {
          const invId = String(reqAlloc?.invoiceId || '').trim();
          if (!invId) {
            throw new MobileSyncError('Allocation invoiceId is required.', 'INVALID_ALLOCATION', 400);
          }
          const targetInv = await this.store.getInvoice(params.businessId, invId);
          if (!targetInv) {
            throw new MobileSyncError(
              'Allocation target invoice does not exist in this business.',
              'INVOICE_NOT_FOUND',
              404
            );
          }
          if (targetInv.partyId !== party.id) {
            throw new MobileSyncError(
              `Invoice ${targetInv.invoiceNumber} does not belong to the selected party.`,
              'ALLOCATION_PARTY_MISMATCH',
              400
            );
          }
          if (targetInv.deleted || targetInv.status === 'Cancelled' || targetInv.status === 'Draft') {
            throw new MobileSyncError(
              'Cannot allocate payment to a Draft, Cancelled, or Deleted document.',
              'INVALID_ALLOCATION_STATE',
              400
            );
          }
          const isPurchaseDoc = isPurchaseScopeDocumentType(targetInv.type);
          if ((isPaymentIn && isPurchaseDoc) || (!isPaymentIn && !isPurchaseDoc)) {
            throw new MobileSyncError(
              `Cannot allocate ${params.payload.type} to ${targetInv.type} (${targetInv.invoiceNumber}).`,
              'ALLOCATION_TYPE_MISMATCH',
              400
            );
          }

          const invDue = round2(Number(targetInv.balanceDue || 0));
          if (invDue <= 0.01) {
            throw new MobileSyncError(
              `Invoice ${targetInv.invoiceNumber} is already fully paid (duplicate settlement prevented).`,
              'INVOICE_ALREADY_PAID',
              409
            );
          }

          const hasExplicitAmt = reqAlloc.amount !== undefined && reqAlloc.amount !== null;
          const reqAmt = hasExplicitAmt
            ? round2(Number(reqAlloc.amount))
            : round2(Math.min(safeSub(amt, totalAllocated), invDue));

          if (!Number.isFinite(reqAmt) || reqAmt <= 0) {
            throw new MobileSyncError(
              `Allocation amount for ${targetInv.invoiceNumber} must be greater than zero.`,
              'INVALID_ALLOCATION_AMOUNT',
              400
            );
          }

          const cumInv = round2((cumulativeByInv.get(invId) || 0) + reqAmt);
          if (cumInv > invDue + 0.01) {
            throw new MobileSyncError(
              `Excess allocation blocked on ${targetInv.invoiceNumber}: requested ₹${cumInv.toFixed(2)}, balance due is ₹${invDue.toFixed(2)}.`,
              'EXCESS_ALLOCATION',
              400
            );
          }
          cumulativeByInv.set(invId, cumInv);
          totalAllocated = round2(safeAdd(totalAllocated, reqAmt));

          if (totalAllocated > amt + 0.01) {
            throw new MobileSyncError(
              `Excess allocation blocked: total allocated (₹${totalAllocated.toFixed(2)}) exceeds payment amount (₹${amt.toFixed(2)}).`,
              'EXCESS_ALLOCATION',
              400
            );
          }

          allocations.push({
            id: `alloc_${crypto.randomUUID().slice(0, 10)}`,
            voucherId,
            invoiceId: targetInv.id,
            invoiceNumber: targetInv.invoiceNumber,
            amount: reqAmt,
          });
        }

        // Build final invoice states once per unique invoice ID
        for (const [invId, appliedTotal] of cumulativeByInv.entries()) {
          const targetInv = await this.store.getInvoice(params.businessId, invId);
          if (!targetInv) continue;
          previousInvoicesRollback.push({ ...targetInv });
          const nextRecv = round2(safeAdd(targetInv.amountReceived || 0, appliedTotal));
          const nextDue = Math.max(0, round2(safeSub(targetInv.grandTotal, nextRecv)));
          updatedInvoicesToSave.push({
            ...targetInv,
            amountReceived: nextRecv,
            balanceDue: nextDue,
            paymentStatus: nextDue <= 0.01 ? 'Paid' : 'Partial',
            updatedAt: new Date().toISOString(),
          });
        }

        const unallocatedAmount = Math.max(0, round2(safeSub(amt, totalAllocated)));
        const docCode: DocSequenceCode = isPaymentIn ? 'REC' : 'PAY';
        const voucherNumber = await this.allocateSequentialNumber(params.businessId, docCode, date);

        let accounts = await this.store.listAccounts(params.businessId);
        if (!accounts || accounts.length === 0) {
          accounts = generateDefaultAccounts(params.businessId);
        }
        const preferredAcc = params.payload.accountId
          ? accounts.find((a) => a.id === params.payload.accountId)
          : undefined;
        const resolvedAcc =
          preferredAcc ||
          (params.payload.paymentMode === 'Cash'
            ? accounts.find((a) => a.code === '1010')
            : accounts.find((a) => a.code === '1020'));

        const voucher: PaymentVoucher = {
          id: voucherId,
          voucherNumber,
          type: params.payload.type,
          date,
          partyId: party.id,
          partyName: party.name,
          amount: amt,
          paymentMode: params.payload.paymentMode || 'Cash',
          accountId: resolvedAcc?.id || (params.payload.paymentMode === 'Cash' ? '1010' : '1020'),
          referenceNumber: cleanRef || undefined,
          notes: params.payload.notes,
          allocations,
          unallocatedAmount,
          journalEntryId: '',
          createdAt: new Date().toISOString(),
          status: 'completed',
        };

        const paymentJournal = isPaymentIn
          ? createPaymentInJournalEntry(voucher, accounts)
          : createPaymentOutJournalEntry(voucher, accounts);
        voucher.journalEntryId = paymentJournal.id;

        const previousParty: Party = { ...party };
        try {
          for (const invToSave of updatedInvoicesToSave) {
            await this.store.saveInvoiceWithItems(params.businessId, invToSave);
          }
          const nextPartyBal = isPaymentIn
            ? round2(safeSub(party.outstandingBalance || 0, amt))
            : round2(safeAdd(party.outstandingBalance || 0, amt));
          await this.store.upsertParty(params.businessId, {
            ...party,
            outstandingBalance: nextPartyBal,
          });
          const saved = await this.store.savePaymentVoucher(params.businessId, voucher);
          if (this.store.saveJournalEntry) {
            await this.store.saveJournalEntry(params.businessId, paymentJournal);
          }
          await this.safeAudit(params.businessId, params.userId, 'record_payment', 'payment_voucher', saved.id, {
            voucherNumber: saved.voucherNumber,
            type: saved.type,
            amount: saved.amount,
            unallocatedAmount: saved.unallocatedAmount,
            allocationsCount: saved.allocations.length,
            partyId: saved.partyId,
            journalEntryId: paymentJournal.id,
          });
          return { status: 201, body: { voucher: saved } };
        } catch (saveErr) {
          for (const prevInv of previousInvoicesRollback) {
            await this.store.saveInvoiceWithItems(params.businessId, prevInv).catch(() => {});
          }
          await this.store.upsertParty(params.businessId, previousParty).catch(() => {});
          if (this.store.deleteJournalBySource) {
            await this.store.deleteJournalBySource(params.businessId, voucherId).catch(() => {});
          }
          if (this.store.deletePaymentVoucher) {
            await this.store.deletePaymentVoucher(params.businessId, voucherId).catch(() => {});
          }
          throw saveErr;
        }
      },
    });
    return { voucher: result.body.voucher, replayed: result.replayed };
  }

  public async upsertParty(
    businessId: string,
    body: Partial<Party> & { name: string },
    options?: { requireExisting?: boolean }
  ): Promise<Party> {
    const cleanName = String(body.name || '').trim();
    if (!cleanName) {
      throw new MobileSyncError('Party name is required.', 'VALIDATION_ERROR', 400);
    }
    if (body.gstin?.trim()) {
      const gst = validateGstinFormat(body.gstin.trim());
      if (!gst.valid) {
        throw new MobileSyncError(gst.error || 'Invalid GSTIN format.', 'INVALID_GSTIN', 400);
      }
    }
    const existing = body.id ? await this.store.getParty(businessId, body.id) : null;
    if (options?.requireExisting && !existing) {
      throw new MobileSyncError('Party not found in this business.', 'PARTY_NOT_FOUND', 404);
    }
    if (existing) {
      this.concurrency.assertExpectedVersion(body.version, existing.version);
    }

    const nextOpening =
      body.openingBalance !== undefined
        ? Number(body.openingBalance)
        : Number(existing?.openingBalance ?? 0);
    const prevOpening = Number(existing?.openingBalance ?? 0);
    const computedOutstanding =
      body.outstandingBalance !== undefined
        ? Number(body.outstandingBalance)
        : existing
        ? Number(existing.outstandingBalance ?? prevOpening) + (nextOpening - prevOpening)
        : nextOpening;

    const savedParty = await this.store.upsertParty(businessId, {
      ...(existing || {}),
      ...body,
      id: body.id || `pty_${crypto.randomUUID().slice(0, 12)}`,
      name: cleanName,
      phone: body.phone !== undefined ? String(body.phone) : existing?.phone || '',
      email:
        body.email !== undefined
          ? String(body.email).trim() || undefined
          : existing?.email,
      gstin:
        body.gstin !== undefined
          ? String(body.gstin).trim().toUpperCase() || undefined
          : existing?.gstin,
      billingAddress:
        body.billingAddress !== undefined
          ? String(body.billingAddress)
          : existing?.billingAddress || '',
      shippingAddress:
        body.shippingAddress !== undefined
          ? String(body.shippingAddress).trim() || undefined
          : existing?.shippingAddress,
      state:
        body.state !== undefined
          ? String(body.state).trim() || 'Maharashtra'
          : existing?.state || 'Maharashtra',
      type: body.type === 'supplier' ? 'supplier' : existing?.type === 'supplier' && body.type !== 'customer' ? 'supplier' : 'customer',
      openingBalance: Number.isFinite(nextOpening) ? nextOpening : 0,
      openingBalanceType: body.openingBalanceType || existing?.openingBalanceType || 'debit',
      outstandingBalance: Number.isFinite(computedOutstanding) ? computedOutstanding : 0,
      version: existing ? Number(existing.version || 1) + 1 : 1,
    } as Party);

    if (
      this.store.saveJournalEntry &&
      (!existing ||
        savedParty.openingBalance !== prevOpening ||
        savedParty.openingBalanceType !== existing.openingBalanceType)
    ) {
      if (existing && this.store.deleteJournalBySource) {
        await this.store.deleteJournalBySource(businessId, savedParty.id).catch(() => {});
      }
      if ((savedParty.openingBalance || 0) > 0) {
        let accounts = await this.store.listAccounts(businessId);
        if (!accounts || accounts.length === 0) {
          accounts = generateDefaultAccounts(businessId);
        }
        const opJournal = createPartyOpeningBalanceJournalEntry(savedParty, accounts);
        if (opJournal) {
          await this.store.saveJournalEntry(businessId, opJournal);
        }
      }
    }

    return savedParty;
  }

  public async upsertItem(
    businessId: string,
    body: Partial<Item> & { name: string },
    options?: { requireExisting?: boolean }
  ): Promise<Item> {
    const cleanName = String(body.name || '').trim();
    if (!cleanName) {
      throw new MobileSyncError('Product/service name is required.', 'VALIDATION_ERROR', 400);
    }
    const itemType = body.itemType === 'service' ? 'service' : 'goods';
    const check =
      itemType === 'service'
        ? this.hsnRepo.validateSACCode(String(body.sacCode || ''))
        : this.hsnRepo.validateHSNCode(String(body.hsnCode || ''));

    if (!check.valid) {
      throw new MobileSyncError(check.error || 'Invalid HSN/SAC code.', 'INVALID_HSN_CODE', 400);
    }

    const existing = body.id ? await this.store.getItem(businessId, body.id) : null;
    if (options?.requireExisting && !existing) {
      throw new MobileSyncError('Item not found in this business.', 'ITEM_NOT_FOUND', 404);
    }
    if (existing) {
      this.concurrency.assertExpectedVersion(body.version, existing.version);
    }

    return this.store.upsertItem(businessId, {
      id: body.id || `itm_${crypto.randomUUID().slice(0, 12)}`,
      name: cleanName,
      itemType,
      hsnCode: itemType === 'goods' ? check.code : '',
      sacCode: itemType === 'service' ? check.code : undefined,
      classificationDescription: check.description ?? null,
      unit: String(body.unit || existing?.unit || 'PCS'),
      unitPrice: Number(body.unitPrice ?? existing?.unitPrice ?? 0),
      purchasePrice: Number(body.purchasePrice ?? existing?.purchasePrice ?? 0),
      costPrice: Number(body.costPrice ?? body.purchasePrice ?? existing?.costPrice ?? 0),
      mrp: Number(body.mrp ?? existing?.mrp ?? 0),
      gstRate: Number(body.gstRate ?? existing?.gstRate ?? 18),
      stockQty: itemType === 'service' ? 0 : Number(body.stockQty ?? existing?.stockQty ?? 0),
      sku: body.sku ?? existing?.sku,
      barcode: body.barcode ?? existing?.barcode,
      category: body.category ?? existing?.category,
      reorderLevel: Number(body.reorderLevel ?? existing?.reorderLevel ?? 5),
      isActive: body.isActive !== undefined ? Boolean(body.isActive) : true,
      version: existing ? Number(existing.version || 1) + 1 : 1,
    });
  }

  public async recordStockAdjustment(
    businessId: string,
    payload: { itemId: string; type: 'adjustment_in' | 'adjustment_out'; qty: number; notes?: string }
  ): Promise<{ item: Item; movement: StockMovement }> {
    const item = await this.store.getItem(businessId, payload.itemId);
    if (!item) {
      throw new MobileSyncError('Item not found in this business.', 'ITEM_NOT_FOUND', 404);
    }
    const qty = Number(payload.qty || 0);
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new MobileSyncError('Adjustment quantity must be greater than zero.', 'INVALID_QTY', 400);
    }
    const delta = payload.type === 'adjustment_out' ? -qty : qty;
    const nextQty = round2(Number(item.stockQty || 0) + delta);
    if (nextQty < 0) {
      throw new MobileSyncError('Stock adjustment would result in negative inventory.', 'NEGATIVE_STOCK', 409);
    }

    const updated = await this.store.upsertItem(businessId, { ...item, stockQty: nextQty });
    const uCost = item.costPrice || item.purchasePrice || 0;
    const movement = await this.store.saveStockMovement(businessId, {
      id: `sm_${crypto.randomUUID().slice(0, 12)}`,
      productId: item.id,
      productName: item.name,
      warehouseId: item.warehouseId || 'wh_default',
      movementType: 'stock_adjustment',
      quantityIn: payload.type === 'adjustment_in' ? qty : 0,
      quantityOut: payload.type === 'adjustment_out' ? qty : 0,
      quantityChange: delta,
      unitCost: uCost,
      totalCost: round2(qty * uCost),
      date: new Date().toISOString().slice(0, 10),
      referenceType: 'adjustment',
      referenceId: item.id,
      notes: payload.notes || 'Mobile inventory adjustment',
      createdAt: new Date().toISOString(),
    });
    return { item: updated, movement };
  }

  public async recordStockAdjustmentWithAudit(
    businessId: string,
    userId: string,
    payload: { itemId: string; type: 'adjustment_in' | 'adjustment_out'; qty: number; notes?: string }
  ): Promise<{ item: Item; movement: StockMovement }> {
    const out = await this.recordStockAdjustment(businessId, payload);
    await this.safeAudit(businessId, userId, 'stock_adjustment', 'item', out.item.id, {
      type: payload.type,
      qty: payload.qty,
      newStockQty: out.item.stockQty,
      movementId: out.movement.id,
    });
    return out;
  }

  public async upsertExpense(
    businessId: string,
    body: Partial<Expense>,
    userId?: string,
    options?: { requireExisting?: boolean }
  ): Promise<Expense> {
    const rawAmount = round2(Number(body.amount || 0));
    const cess = Math.max(0, round2(Number(body.cess || 0)));
    const gstRate = Math.max(0, Number(body.gstRate || 0));
    let gstAmount = Math.max(0, round2(Number(body.gstAmount || 0)));
    if (gstAmount === 0 && gstRate > 0 && rawAmount > 0 && body.taxableAmount === undefined) {
      gstAmount = round2((rawAmount * gstRate) / (100 + gstRate));
    }

    const amountEqualsTaxable =
      typeof body.taxableAmount === 'number' &&
      Number.isFinite(body.taxableAmount) &&
      gstAmount > 0 &&
      Math.abs(safeSub(rawAmount, body.taxableAmount)) <= 0.02;
    const totalOutlay = round2(amountEqualsTaxable ? safeAdd(rawAmount, safeAdd(gstAmount, cess)) : rawAmount);
    const taxableAmount =
      typeof body.taxableAmount === 'number' && Number.isFinite(body.taxableAmount)
        ? round2(body.taxableAmount)
        : Math.max(0, round2(safeSub(totalOutlay, safeAdd(gstAmount, cess))));

    if (!body.description?.trim() || totalOutlay <= 0) {
      throw new MobileSyncError('Expense description and amount > 0 are required.', 'VALIDATION_ERROR', 400);
    }

    const cleanGstin = body.vendorGstin?.trim().toUpperCase() || '';
    if (cleanGstin) {
      const gst = validateGstinFormat(cleanGstin);
      if (!gst.valid) {
        throw new MobileSyncError(gst.error || 'Invalid Vendor GSTIN format.', 'INVALID_GSTIN', 400);
      }
    }

    const date = body.date || new Date().toISOString().slice(0, 10);
    const existingList = body.id ? await this.store.listExpenses(businessId).catch(() => [] as Expense[]) : [];
    const existing = body.id ? existingList.find((e) => e.id === body.id) || null : null;
    if (options?.requireExisting && !existing) {
      throw new MobileSyncError('Expense not found in this business.', 'EXPENSE_NOT_FOUND', 404);
    }

    if (this.store.listAccountingPeriods) {
      const periods = await this.store.listAccountingPeriods(businessId);
      if (periods.length > 0) {
        const lockNew = canPostToDate(periods, date);
        if (!lockNew.allowed) {
          throw new MobileSyncError(lockNew.reason || `Period locked for ${date}.`, 'PERIOD_LOCKED', 423);
        }
        if (existing && existing.date !== date) {
          const lockOld = canPostToDate(periods, existing.date);
          if (!lockOld.allowed) {
            throw new MobileSyncError(lockOld.reason || `Period locked for ${existing.date}.`, 'PERIOD_LOCKED', 423);
          }
        }
      }
    }

    const bizInfo = await this.store.getBusinessProfile(businessId);
    const bizState = resolveGstState(bizInfo?.profile?.state, bizInfo?.profile?.gstin);
    const posState =
      resolveGstState(body.placeOfSupplyCode || body.placeOfSupply, cleanGstin || undefined) || bizState;
    const vendorState = cleanGstin ? resolveGstState(cleanGstin.slice(0, 2)) : posState;
    const isInterstate = Boolean(vendorState && posState && vendorState.code !== posState.code);
    const isUt = !isInterstate && Boolean(posState?.isUtgstTerritory);

    let cgst = Number(body.cgst || 0);
    let sgst = Number(body.sgst || 0);
    let utgst = Number(body.utgst || 0);
    let igst = Number(body.igst || 0);
    if (gstAmount > 0 && cgst + sgst + utgst + igst === 0) {
      if (isInterstate) {
        igst = gstAmount;
      } else {
        cgst = round2(gstAmount / 2);
        const rem = round2(safeSub(gstAmount, cgst));
        if (isUt) utgst = rem;
        else sgst = rem;
      }
    }

    const expenseRecord: Expense = {
      id: body.id || existing?.id || `exp_${crypto.randomUUID().slice(0, 12)}`,
      businessId,
      category: (body.category || 'Others') as ExpenseCategory,
      date,
      amount: totalOutlay,
      taxableAmount,
      gstAmount: gstAmount > 0 ? gstAmount : undefined,
      gstRate: gstRate > 0 ? gstRate : undefined,
      cgst,
      sgst,
      utgst,
      igst,
      cess,
      placeOfSupplyCode: posState?.code || body.placeOfSupplyCode,
      placeOfSupply: posState?.name || body.placeOfSupply,
      vendorState: vendorState?.name || body.vendorState,
      hsnSacCode: body.hsnSacCode?.trim() || undefined,
      itcEligibility: body.itcEligibility || 'eligible',
      reverseChargeApplicable: Boolean(body.reverseChargeApplicable),
      paymentMode: (body.paymentMode || 'Cash') as any,
      vendorName: String(body.vendorName || 'Vendor').trim(),
      description: body.description.trim(),
      receiptUrl: body.receiptUrl || (body as { attachmentUrl?: string }).attachmentUrl,
      vendorGstin: cleanGstin || undefined,
      createdAt: body.createdAt || existing?.createdAt || new Date().toISOString(),
    };

    let accounts = await this.store.listAccounts(businessId);
    if (!accounts || accounts.length === 0) {
      accounts = generateDefaultAccounts(businessId);
    }
    const expenseJournal = createExpenseJournalEntry(expenseRecord, accounts, {
      businessState: bizInfo?.profile?.state,
      businessGstin: bizInfo?.profile?.gstin,
    });

    const saved = await this.store.upsertExpense(businessId, expenseRecord);
    try {
      if (existing && this.store.deleteJournalBySource) {
        await this.store.deleteJournalBySource(businessId, saved.id);
      }
      if (this.store.saveJournalEntry) {
        await this.store.saveJournalEntry(businessId, expenseJournal);
      }
    } catch (jeErr) {
      if (existing) {
        await this.store.upsertExpense(businessId, existing).catch(() => {});
      } else if (this.store.deleteExpense) {
        await this.store.deleteExpense(businessId, saved.id).catch(() => {});
      }
      throw jeErr;
    }

    await this.safeAudit(businessId, userId, existing ? 'update_expense' : 'create_expense', 'expense', saved.id, {
      category: saved.category,
      amount: saved.amount,
      gstAmount: saved.gstAmount || 0,
      reverseChargeApplicable: Boolean(saved.reverseChargeApplicable),
    });

    return saved;
  }

  public async updateSettings(
    businessId: string,
    ownerId: string,
    profilePatch: Partial<BusinessProfile>,
    settingsPayload?: Record<string, any> | null
  ): Promise<BusinessProfile> {
    const updated = await this.store.saveBusinessProfile(businessId, ownerId, profilePatch, settingsPayload);
    await this.safeAudit(businessId, ownerId, 'update_settings', 'business', businessId, {
      updatedFields: Object.keys(profilePatch || {}),
    });
    return updated;
  }

  public async registerPushToken(params: {
    userId: string;
    businessId: string;
    expoPushToken: string;
    platform: 'android' | 'ios' | 'web';
    deviceName?: string;
    appVersion?: string;
  }) {
    const token = String(params.expoPushToken || '').trim();
    if (!token || token.length < 10) {
      throw new MobileSyncError('Valid Expo push token is required.', 'INVALID_PUSH_TOKEN', 400);
    }
    return this.store.upsertPushToken({
      id: `dpt_${crypto.randomUUID().slice(0, 12)}`,
      userId: params.userId,
      businessId: params.businessId,
      expoPushToken: token,
      platform: params.platform || 'android',
      deviceName: params.deviceName,
      appVersion: params.appVersion,
      isActive: true,
      lastSeenAt: new Date().toISOString(),
    });
  }

  public async unregisterPushToken(userId: string, expoPushToken: string) {
    await this.store.deactivatePushToken(userId, String(expoPushToken || '').trim());
  }

  /**
   * Builds privacy-safe push notification payloads (never puts invoice totals, party names,
   * or sensitive accounting figures in lock-screen notification body text).
   */
  public buildSafePushMessage(params: {
    to: string;
    eventType: 'invoice_created' | 'payment_received' | 'low_stock' | 'team_invite' | 'portal_activity';
    businessName: string;
    entityId?: string;
  }) {
    const safeMap: Record<string, { title: string; body: string }> = {
      invoice_created: {
        title: `${params.businessName}: New Document`,
        body: 'A sales or purchase document was recorded. Open Bazaar-Guru to view details.',
      },
      payment_received: {
        title: `${params.businessName}: Payment Update`,
        body: 'A payment entry was updated. Open Bazaar-Guru to inspect the receipt.',
      },
      low_stock: {
        title: `${params.businessName}: Low Stock Alert`,
        body: 'One or more inventory items reached reorder threshold.',
      },
      team_invite: {
        title: 'Bazaar-Guru Team Activity',
        body: 'Your workspace team membership status changed.',
      },
      portal_activity: {
        title: `${params.businessName}: Client Collaboration`,
        body: 'New client document or task activity is waiting for review.',
      },
    };
    const msg = safeMap[params.eventType] || safeMap.portal_activity;
    return {
      to: params.to,
      sound: 'default',
      title: msg.title,
      body: msg.body,
      data: {
        eventType: params.eventType,
        ...(params.entityId ? { entityId: params.entityId } : {}),
      },
    };
  }

  public async requestSignedDocumentUpload(params: {
    businessId: string;
    fileName: string;
    mimeType: string;
    fileSizeBytes: number;
  }) {
    if (!ALLOWED_MOBILE_UPLOAD_MIMES.includes(params.mimeType)) {
      throw new MobileSyncError('Unsupported document file type.', 'UNSUPPORTED_MIME', 400);
    }
    if (!params.fileSizeBytes || params.fileSizeBytes <= 0 || params.fileSizeBytes > MAX_MOBILE_UPLOAD_BYTES) {
      throw new MobileSyncError('File size must be under 25 MB.', 'INVALID_FILE_SIZE', 400);
    }
    if (!this.store.createSignedDocumentUpload) {
      throw new MobileSyncError('Document upload signing unavailable.', 'STORAGE_UNCONFIGURED', 503);
    }
    const safe = sanitizeUploadFileName(params.fileName);
    const storagePath = `${params.businessId}/uploads/${Date.now()}_${safe}`;
    return this.store.createSignedDocumentUpload(params.businessId, storagePath);
  }

  public async requestSignedDocumentDownload(businessId: string, storagePath: string) {
    const raw = String(storagePath || '').trim();
    let decoded = raw;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      throw new MobileSyncError('Invalid storage path encoding.', 'STORAGE_FORBIDDEN', 403);
    }
    const clean = path.posix.normalize(decoded.replace(/\\/g, '/'));
    if (
      !raw ||
      raw.includes('..') ||
      raw.includes('\\') ||
      decoded.includes('..') ||
      decoded.includes('\\') ||
      /[\x00-\x1f]/.test(clean) ||
      !clean.startsWith(`${businessId}/`) ||
      clean.length <= `${businessId}/`.length
    ) {
      throw new MobileSyncError('Cross-business storage access denied.', 'STORAGE_FORBIDDEN', 403);
    }
    if (!this.store.createSignedDocumentDownload) {
      throw new MobileSyncError('Document download signing unavailable.', 'STORAGE_UNCONFIGURED', 503);
    }
    return this.store.createSignedDocumentDownload(businessId, clean);
  }
}
