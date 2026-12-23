import { supabase } from './supabase';
import { BusinessProfile, Party, Item, Invoice, InvoiceItem, Expense } from '../types';
import { BusinessRole } from '../types/workspace';
import { normalizeBusinessRole } from '../services/auth/rbacService';
import { prepareBackupForRestore } from '../services/backup/backupRestoreIdMapper';
export type { Expense };

export interface ActiveBusinessContext {
  businessId: string;
  role: BusinessRole;
}

export type BusinessResolutionErrorCode =
  | 'UNAUTHENTICATED'
  | 'INVALID_ACTIVE_BUSINESS'
  | 'NO_ACTIVE_MEMBERSHIP'
  | 'MEMBERSHIP_REVOKED'
  | 'MULTIPLE_MEMBERSHIPS_UNSELECTED'
  | 'PENDING_INVITATION'
  | 'SCHEMA_NOT_READY'
  | 'DATABASE_ERROR'
  | 'BUSINESS_CREATION_FAILED';

export class BusinessResolutionError extends Error {
  public readonly code: BusinessResolutionErrorCode;

  constructor(code: BusinessResolutionErrorCode, message: string) {
    super(message);
    this.name = 'BusinessResolutionError';
    this.code = code;
  }
}

const businessContextCache = new Map<string, ActiveBusinessContext>();
const MISSING_TABLE_CODES = new Set(['42P01', 'PGRST205']);

function extractMissingColumn(error: any): string | null {
  if (!error) return null;
  const code = String(error.code || '');
  const msg = String(error.message || '');
  if (code !== 'PGRST204' && code !== '42703' && !msg.includes('Could not find the') && !msg.includes('column')) {
    return null;
  }
  const pgrstMatch = msg.match(/Could not find the '([^']+)' column/);
  if (pgrstMatch?.[1]) return pgrstMatch[1];
  const pgMatch = msg.match(/column "([^"]+)" (?:of relation|does not exist)/);
  if (pgMatch?.[1]) return pgMatch[1];
  return null;
}

async function writeWithColumnFallback(
  exec: (rows: Record<string, any>[]) => PromiseLike<{ error: any }>,
  rows: Record<string, any>[]
): Promise<{ error: any }> {
  let current = rows.map((r) => ({ ...r }));
  const maxRetries = Math.max(Object.keys(current[0] || {}).length, 1);
  for (let i = 0; i < maxRetries; i++) {
    const res = await exec(current);
    if (!res.error) return res;
    const missingCol = extractMissingColumn(res.error);
    if (!missingCol || !(missingCol in (current[0] || {}))) return res;
    current = current.map((r) => {
      const next = { ...r };
      delete next[missingCol];
      return next;
    });
  }
  return exec(current);
}

export function isMissingTableError(error: any): boolean {
  if (!error) return false;
  return (
    MISSING_TABLE_CODES.has(error.code || '') ||
    String(error.message || '').includes('schema cache') ||
    String(error.message || '').includes('does not exist')
  );
}

export function getCachedBusinessId(userId?: string): string | undefined {
  if (!userId) return undefined;
  return businessContextCache.get(userId)?.businessId;
}

export function getCachedBusinessRole(userId?: string): BusinessRole | undefined {
  if (!userId) return undefined;
  return businessContextCache.get(userId)?.role;
}

async function getBearerHeaders(): Promise<Record<string, string>> {
  const { data: { session } } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (session?.access_token) {
    headers['Authorization'] = `Bearer ${session.access_token}`;
    const cachedBizId = getCachedBusinessId(session.user?.id);
    if (cachedBizId) {
      headers['x-business-id'] = cachedBizId;
    }
  }
  return headers;
}

export async function fetchCloudWorkspaceSnapshot(): Promise<any | null> {
  try {
    const headers = await getBearerHeaders();
    if (!headers.Authorization) return null;
    const res = await fetch('/api/workspace/snapshot', { method: 'GET', headers });
    if (!res.ok) return null;
    const json = await res.json();
    return json?.exists ? json.snapshot?.data || null : null;
  } catch {
    return null;
  }
}

export async function saveCloudWorkspaceSnapshot(data: any): Promise<{ success: boolean; error?: string }> {
  try {
    const headers = await getBearerHeaders();
    if (!headers.Authorization) {
      return { success: false, error: 'Authentication required to persist cloud snapshot.' };
    }
    const res = await fetch('/api/workspace/snapshot', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ data }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json?.success) {
      return { success: false, error: json?.error || `HTTP ${res.status}` };
    }
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Network error while saving workspace snapshot.' };
  }
}

export async function deleteCloudWorkspaceSnapshot(): Promise<void> {
  try {
    const headers = await getBearerHeaders();
    if (!headers.Authorization) return;
    await fetch('/api/workspace/snapshot', { method: 'DELETE', headers });
  } catch {
    // ignore
  }
}

export function clearBusinessIdCache(userId?: string): void {
  if (userId) businessContextCache.delete(userId);
  else businessContextCache.clear();
}

export function toCloudScopedId(rawId: string | undefined | null, businessId: string): string {
  const clean = String(rawId || '').trim();
  if (!clean) return '';
  if (!businessId || clean === businessId) return clean;
  const prefix = `${businessId.slice(0, 8)}_`;
  return clean.startsWith(prefix) ? clean : `${prefix}${clean}`;
}

/**
 * Resolves and verifies the active `businesses.id` UUID + canonical role for a signed-in user.
 * SECURITY INVARIANTS (Phase 1C):
 * - NEVER falls back to `userId` as `businessId`.
 * - NEVER creates a business automatically when lookup or schema checks fail.
 * - Rejects unverified or revoked `profiles.active_business_id` explicitly.
 */
export async function resolveActiveBusinessContext(
  userId: string,
  client: any = supabase
): Promise<ActiveBusinessContext> {
  if (!userId || typeof userId !== 'string' || !userId.trim()) {
    throw new BusinessResolutionError('UNAUTHENTICATED', 'Authenticated user ID is required to resolve business context.');
  }

  const cached = businessContextCache.get(userId);
  if (cached) return cached;

  const { data: prof, error: profErr } = await client
    .from('profiles')
    .select('active_business_id')
    .eq('id', userId)
    .maybeSingle();

  if (profErr) {
    if (isMissingTableError(profErr)) {
      throw new BusinessResolutionError(
        'SCHEMA_NOT_READY',
        'Required relational database schema is not deployed on the cloud project.'
      );
    }
    throw new BusinessResolutionError('DATABASE_ERROR', profErr.message || 'Failed to read user profile.');
  }

  // Case 1: Profile specifies an active_business_id -> must strictly verify active membership
  if (prof?.active_business_id) {
    const requestedBizId = String(prof.active_business_id).trim();
    const { data: member, error: memErr } = await client
      .from('business_members')
      .select('business_id, role, is_active, revoked_at')
      .eq('business_id', requestedBizId)
      .eq('user_id', userId)
      .maybeSingle();

    if (memErr) {
      if (isMissingTableError(memErr)) {
        throw new BusinessResolutionError(
          'SCHEMA_NOT_READY',
          'Business membership table is not available in the cloud schema.'
        );
      }
      throw new BusinessResolutionError('DATABASE_ERROR', memErr.message || 'Failed to verify business membership.');
    }

    if (!member) {
      throw new BusinessResolutionError(
        'INVALID_ACTIVE_BUSINESS',
        'Selected active business is invalid or you do not have membership access.'
      );
    }

    if (!member.is_active || member.revoked_at) {
      throw new BusinessResolutionError(
        'MEMBERSHIP_REVOKED',
        'Your access to the selected business workspace has been deactivated or revoked.'
      );
    }

    const role = normalizeBusinessRole(member.role);
    if (!role) {
      throw new BusinessResolutionError(
        'INVALID_ACTIVE_BUSINESS',
        `Unrecognized membership role "${member.role}" on this business.`
      );
    }

    const ctx: ActiveBusinessContext = { businessId: String(member.business_id), role };
    businessContextCache.set(userId, ctx);
    return ctx;
  }

  // Case 2: active_business_id is null -> permit deterministic resolution ONLY when exactly 1 active membership exists
  const { data: memberships, error: listErr } = await client
    .from('business_members')
    .select('business_id, role, is_active, revoked_at')
    .eq('user_id', userId)
    .eq('is_active', true)
    .limit(2);

  if (listErr) {
    if (isMissingTableError(listErr)) {
      throw new BusinessResolutionError(
        'SCHEMA_NOT_READY',
        'Business membership table is not available in the cloud schema.'
      );
    }
    throw new BusinessResolutionError('DATABASE_ERROR', listErr.message || 'Failed to inspect business memberships.');
  }

  const activeRows = (memberships || []).filter((m: any) => m.is_active && !m.revoked_at);
  if (activeRows.length === 0) {
    throw new BusinessResolutionError(
      'NO_ACTIVE_MEMBERSHIP',
      'No active business workspace membership is associated with this account.'
    );
  }
  if (activeRows.length > 1) {
    throw new BusinessResolutionError(
      'MULTIPLE_MEMBERSHIPS_UNSELECTED',
      'Multiple active business memberships exist; please choose an active business explicitly.'
    );
  }

  const single = activeRows[0];
  const role = normalizeBusinessRole(single.role);
  if (!role) {
    throw new BusinessResolutionError(
      'INVALID_ACTIVE_BUSINESS',
      `Unrecognized membership role "${single.role}".`
    );
  }

  const ctx: ActiveBusinessContext = { businessId: String(single.business_id), role };
  businessContextCache.set(userId, ctx);
  return ctx;
}

/**
 * Resolves the authoritative `businesses.id` UUID for an authenticated user.
 * Throws explicit BusinessResolutionError rather than falling back to userId or auto-creating records.
 */
export async function resolveActiveBusinessId(
  userId: string,
  _fallbackBusinessName?: string,
  client: any = supabase
): Promise<string> {
  const ctx = await resolveActiveBusinessContext(userId, client);
  return ctx.businessId;
}

export interface EnsureWorkspaceResponse {
  status: 'ready' | 'pending_invitation' | 'requires_selection';
  created: boolean;
  businesses: Array<{
    businessId: string;
    name: string;
    role: BusinessRole;
    isOwner: boolean;
    isActiveContext: boolean;
  }>;
  activeBusinessId: string | null;
  role: BusinessRole | null;
  pendingInvitations: Array<{
    id: string;
    businessId: string;
    businessName: string;
    assignedRole: string;
    expiresAt: string;
  }>;
}

/**
 * Calls server-side race-safe provisioning/reconciliation after signup or login.
 * Never creates a stray workspace when a pending team invitation or client portal grant exists.
 */
export async function ensureUserWorkspace(payload?: {
  fullName?: string;
  businessName?: string;
  username?: string;
  inviteToken?: string | null;
}): Promise<EnsureWorkspaceResponse | null> {
  try {
    const headers = await getBearerHeaders();
    if (!headers.Authorization) return null;
    const res = await fetch('/api/auth/ensure-workspace', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload || {}),
    });
    if (!res.ok) return null;
    return (await res.json()) as EnsureWorkspaceResponse;
  } catch {
    return null;
  }
}

/**
 * Intentional, user-initiated business workspace creation (calls validated RPC `create_business_with_owner`).
 * NEVER invoked automatically after schema or membership errors.
 */
export async function createIntentionalBusiness(
  businessName: string,
  client: any = supabase
): Promise<ActiveBusinessContext> {
  const cleanName = businessName.trim();
  if (!cleanName) {
    throw new BusinessResolutionError('BUSINESS_CREATION_FAILED', 'Business name is required.');
  }
  const { data, error } = await client.rpc('create_business_with_owner', { p_name: cleanName });
  if (error || !data) {
    throw new BusinessResolutionError(
      'BUSINESS_CREATION_FAILED',
      error?.message || 'Failed to create business workspace.'
    );
  }
  const ctx: ActiveBusinessContext = { businessId: String(data), role: 'owner' };
  const { data: userRes } = await client.auth.getUser().catch(() => ({ data: { user: null } }));
  if (userRes?.user?.id) {
    businessContextCache.set(userRes.user.id, ctx);
  }
  return ctx;
}

/**
 * Loads authorized members of a business directly from Postgres `business_members`.
 */
export async function fetchBusinessMembers(businessId: string): Promise<Array<{
  id: string;
  businessId: string;
  userId: string;
  role: BusinessRole;
  isActive: boolean;
  createdAt: string;
}>> {
  if (!businessId) return [];
  const { data, error } = await supabase
    .from('business_members')
    .select('id, business_id, user_id, role, is_active, revoked_at, created_at')
    .eq('business_id', businessId)
    .order('created_at', { ascending: true });

  if (error) {
    if (isMissingTableError(error)) return [];
    throw error;
  }
  return (data || [])
    .map((m: any) => {
      const normalized = normalizeBusinessRole(m.role) || 'viewer';
      return {
        id: String(m.id),
        businessId: String(m.business_id),
        userId: String(m.user_id),
        role: normalized,
        isActive: Boolean(m.is_active) && !m.revoked_at,
        createdAt: m.created_at,
      };
    });
}

// MAPPING HELPERS

// Profiles / Businesses
function mapProfileToBusinessDb(profile: BusinessProfile, userId: string, bizId: string) {
  const rawRegime = String(profile.registrationType || 'regular');
  const validRegimes = new Set(['regular', 'composition', 'sez_unit', 'sez_developer', 'unregistered']);
  const normalizedRegime = validRegimes.has(rawRegime) ? rawRegime : 'regular';
  const validCompCategories = new Set(['trader_1pct', 'manufacturer_1pct', 'restaurant_5pct', 'service_6pct']);
  const normalizedCompCategory =
    profile.compositionCategory && validCompCategories.has(profile.compositionCategory)
      ? profile.compositionCategory
      : normalizedRegime === 'composition'
        ? 'trader_1pct'
        : null;

  return {
    id: bizId,
    owner_id: userId,
    name: profile.name || 'My Business',
    trade_name: profile.name || 'My Business',
    gstin: profile.gstin || '',
    address: profile.address || '',
    state: profile.state || 'Maharashtra',
    phone: profile.phone || '',
    email: profile.email || '',
    logo_url: profile.logoUrl || null,
    signature_url: profile.signatureUrl || null,
    bank_name: profile.bankName || '',
    bank_account: profile.bankAccount || '',
    bank_ifsc: profile.bankIFSC || '',
    bank_branch: profile.bankBranch || '',
    terms_template: profile.termsTemplate || null,
    upi_id: profile.upiId || null,
    gst_regime: normalizedRegime,
    gst_registration_type: profile.registrationType || 'regular',
    is_composition: Boolean(profile.isComposition || profile.registrationType === 'composition'),
    composition_category: normalizedCompCategory,
    composition_rate: profile.compositionRate ?? 1.0,
    default_gst_rate: profile.defaultGstRate ?? 18,
    tax_inclusive_default: Boolean(profile.taxInclusiveDefault),
    gst_round_off_mode: profile.roundOffTaxMode || 'total',
    eway_bill_threshold: profile.ewayBillThreshold ?? 50000,
    qrmp_opted: Boolean(profile.qrmpOpted),
    updated_at: new Date().toISOString(),
  };
}

function mapProfileFromDb(db: any): BusinessProfile {
  return {
    name: db.trade_name || db.name || '',
    gstin: db.gstin || '',
    address: db.address || '',
    state: db.state || 'Maharashtra',
    phone: db.phone || '',
    email: db.email || '',
    logoUrl: db.logo_url || undefined,
    signatureUrl: db.signature_url || undefined,
    bankName: db.bank_name || '',
    bankAccount: db.bank_account || '',
    bankIFSC: db.bank_ifsc || '',
    bankBranch: db.bank_branch || '',
    termsTemplate: db.terms_template || undefined,
    upiId: db.upi_id || undefined,
    registrationType: db.gst_registration_type || undefined,
    isComposition: db.is_composition !== undefined ? Boolean(db.is_composition) : undefined,
    compositionCategory: db.composition_category || undefined,
    compositionRate: db.composition_rate !== undefined && db.composition_rate !== null ? Number(db.composition_rate) : undefined,
    defaultGstRate: db.default_gst_rate !== undefined && db.default_gst_rate !== null ? Number(db.default_gst_rate) : undefined,
    taxInclusiveDefault: db.tax_inclusive_default !== undefined ? Boolean(db.tax_inclusive_default) : undefined,
    roundOffTaxMode: db.gst_round_off_mode || undefined,
    ewayBillThreshold: db.eway_bill_threshold !== undefined && db.eway_bill_threshold !== null ? Number(db.eway_bill_threshold) : undefined,
    qrmpOpted: db.qrmp_opted !== undefined ? Boolean(db.qrmp_opted) : undefined,
  };
}

// Parties
function mapPartyToDb(party: Party & Record<string, any>, bizId: string) {
  return {
    id: toCloudScopedId(party.id, bizId),
    business_id: bizId,
    name: party.name || 'Party',
    legal_name: party.legalName || party.name || 'Party',
    display_name: party.displayName || party.name || 'Party',
    parent_party_id: party.parentPartyId ? toCloudScopedId(party.parentPartyId, bizId) : null,
    party_kind: party.parentPartyId ? 'child_entity' : party.partyKind || 'standalone',
    dual_role: Boolean(party.dualRole),
    pan: party.pan || null,
    registration_type: party.registrationType || (party.gstin ? 'regular' : 'unregistered'),
    credit_limit: party.creditLimit !== undefined && party.creditLimit !== null ? Number(party.creditLimit) : null,
    credit_period_days: party.creditPeriodDays !== undefined && party.creditPeriodDays !== null ? Number(party.creditPeriodDays) : 30,
    credit_policy: party.creditPolicy || 'child_independent',
    status: party.status === 'inactive' || party.isActive === false ? 'inactive' : 'active',
    phone: party.phone || '',
    email: party.email || null,
    gstin: party.gstin || null,
    billing_address: party.billingAddress || party.state || 'India',
    shipping_address: party.shippingAddress || null,
    state: party.state || 'Maharashtra',
    opening_balance: Number(party.openingBalance || 0),
    opening_balance_type: party.openingBalanceType === 'credit' ? 'credit' : 'debit',
    outstanding_balance: Number(party.outstandingBalance || 0),
    type: party.type === 'supplier' ? 'supplier' : 'customer',
  };
}

function mapPartyFromDb(db: any): Party & Record<string, any> {
  return {
    id: db.id,
    businessId: db.business_id || undefined,
    parentPartyId: db.parent_party_id || null,
    name: db.name,
    legalName: db.legal_name || undefined,
    displayName: db.display_name || undefined,
    partyKind: db.party_kind || (db.parent_party_id ? 'child_entity' : 'standalone'),
    dualRole: Boolean(db.dual_role),
    pan: db.pan || undefined,
    registrationType: db.registration_type || (db.gstin ? 'regular' : 'unregistered'),
    creditLimit: db.credit_limit !== null && db.credit_limit !== undefined ? Number(db.credit_limit) : undefined,
    creditPeriodDays: db.credit_period_days !== null && db.credit_period_days !== undefined ? Number(db.credit_period_days) : undefined,
    creditPolicy: db.credit_policy || undefined,
    status: db.status === 'inactive' ? 'inactive' : 'active',
    isActive: db.status !== 'inactive',
    phone: db.phone,
    email: db.email || undefined,
    gstin: db.gstin || undefined,
    billingAddress: db.billing_address,
    shippingAddress: db.shipping_address || undefined,
    state: db.state,
    openingBalance: db.opening_balance !== null && db.opening_balance !== undefined ? Number(db.opening_balance) : undefined,
    openingBalanceType: db.opening_balance_type === 'credit' ? 'credit' : 'debit',
    outstandingBalance: Number(db.outstanding_balance || 0),
    type: db.type as any,
  };
}

// Items
function mapItemToDb(item: Item, bizId: string) {
  return {
    id: toCloudScopedId(item.id, bizId),
    business_id: bizId,
    name: item.name || 'Item',
    item_type: item.itemType === 'service' ? 'service' : 'goods',
    hsn_code: item.itemType === 'service' ? null : (item.hsnCode || null),
    sac_code: item.itemType === 'service' ? (item.sacCode || item.hsnCode || null) : null,
    classification_description: item.classificationDescription || null,
    unit: item.unit || 'PCS',
    unit_price: Number(item.unitPrice || 0),
    purchase_price: Number((item as any).purchasePrice || 0),
    cost_price: Number((item as any).costPrice || (item as any).purchasePrice || 0),
    mrp: item.mrp !== undefined ? Number(item.mrp) : 0,
    gst_rate: Number(item.gstRate || 0),
    cess: Number(item.cess || 0),
    cess_type: item.cessType || 'percentage',
    cess_fixed_per_unit: Number(item.cessFixedPerUnit || 0),
    tax_inclusive: Boolean(item.taxInclusive),
    supply_category: item.supplyCategory || 'taxable',
    uqc: item.uqc || item.unit || 'NOS',
    stock_qty: Number(item.stockQty || 0),
  };
}

function mapItemFromDb(db: any): Item {
  return {
    id: db.id,
    name: db.name,
    itemType: db.item_type === 'service' ? 'service' : 'goods',
    hsnCode: db.hsn_code || '',
    sacCode: db.sac_code || undefined,
    classificationDescription: db.classification_description || null,
    unit: db.unit,
    unitPrice: Number(db.unit_price || 0),
    purchasePrice: Number(db.purchase_price || 0),
    costPrice: Number(db.cost_price || 0),
    mrp: Number(db.mrp || 0),
    gstRate: Number(db.gst_rate || 0),
    cess: db.cess !== undefined && db.cess !== null ? Number(db.cess) : undefined,
    cessType: db.cess_type || undefined,
    cessFixedPerUnit: db.cess_fixed_per_unit !== undefined && db.cess_fixed_per_unit !== null ? Number(db.cess_fixed_per_unit) : undefined,
    taxInclusive: db.tax_inclusive !== undefined ? Boolean(db.tax_inclusive) : undefined,
    supplyCategory: db.supply_category || undefined,
    uqc: db.uqc || undefined,
    stockQty: Number(db.stock_qty || 0),
  };
}

// Invoices
function normalizePaymentStatus(s: any): 'Paid' | 'Unpaid' | 'Partial' {
  if (s === 'Paid' || s === 'Partial' || s === 'Unpaid') return s;
  return 'Unpaid';
}

function mapInvoiceToDb(invoice: Invoice, bizId: string) {
  const safeDate = invoice.date || new Date().toISOString().split('T')[0];
  return {
    id: toCloudScopedId(invoice.id, bizId),
    business_id: bizId,
    invoice_number: invoice.invoiceNumber || `DOC-${invoice.id}`,
    reference_number: invoice.referenceNumber || null,
    po_number: invoice.poNumber || null,
    type: invoice.type || 'Tax Invoice',
    invoice_mode: invoice.invoiceMode || null,
    warehouse_id: invoice.warehouseId ? toCloudScopedId(invoice.warehouseId, bizId) : null,
    warehouse_name: invoice.warehouseName || null,
    date: safeDate,
    due_date: invoice.dueDate || safeDate,
    party_id: invoice.partyId ? toCloudScopedId(invoice.partyId, bizId) : 'cash_party',
    party_type: invoice.partyType || 'customer',
    branch_id: invoice.branchId ? toCloudScopedId(invoice.branchId, bizId) : null,
    gst_registration_id: invoice.gstRegistrationId ? toCloudScopedId(invoice.gstRegistrationId, bizId) : null,
    subtotal: Number(invoice.subtotal || 0),
    discount: Number(invoice.discount || 0),
    invoice_discount: Number(invoice.invoiceDiscount || 0),
    taxable_amount: Number(invoice.taxableAmount || 0),
    cgst: Number(invoice.cgst || 0),
    sgst: Number(invoice.sgst || 0),
    utgst: Number(invoice.utgst || 0),
    igst: Number(invoice.igst || 0),
    cess: Number(invoice.cess || 0),
    round_off: Number(invoice.roundOff || 0),
    grand_total: Number(invoice.grandTotal || 0),
    amount_in_words: invoice.amountInWords || '',
    payment_mode: invoice.paymentMode || 'Cash',
    amount_received: Number(invoice.amountReceived || 0),
    balance_due: Number(invoice.balanceDue || 0),
    payment_status: normalizePaymentStatus(invoice.paymentStatus),
    notes: invoice.notes || null,
    terms: invoice.terms || null,
    status: invoice.status || 'Active',
    cancel_reason: invoice.cancelReason || null,
    deleted: Boolean(invoice.deleted),
    place_of_supply: invoice.placeOfSupply || null,
    place_of_supply_code: invoice.placeOfSupplyCode || null,
    supply_type: invoice.supplyType || null,
    supply_category: invoice.supplyCategory || 'taxable',
    is_reverse_charge: Boolean(invoice.isReverseCharge || invoice.reverseChargeApplicable),
    reverse_charge_applicable: Boolean(invoice.isReverseCharge || invoice.reverseChargeApplicable),
    is_composition: Boolean(invoice.isComposition),
    tax_inclusive: Boolean(invoice.taxInclusive),
    export_type: invoice.exportType || 'none',
    lut_id: invoice.lutId || null,
    lut_number: invoice.lutNumber || null,
    shipping_bill_number: invoice.shippingBillNumber || null,
    shipping_bill_date: invoice.shippingBillDate || null,
    port_code: invoice.portCode || null,
    destination_country: invoice.destinationCountry || null,
    currency_code: invoice.currencyCode || 'INR',
    exchange_rate: invoice.exchangeRate !== undefined ? Number(invoice.exchangeRate) : 1,
    original_invoice_id: invoice.originalInvoiceId ? toCloudScopedId(invoice.originalInvoiceId, bizId) : null,
    original_invoice_number: invoice.originalInvoiceNumber || null,
    original_invoice_date: invoice.originalInvoiceDate || null,
    return_reason: invoice.returnReason || null,
    itc_eligibility: invoice.itcEligibility || 'eligible',
    bill_of_entry_number: invoice.billOfEntryNumber || null,
    port_details: invoice.portDetails || null,
    calculation_metadata: invoice.calculationMetadata || null,
    seller_snapshot: invoice.sellerSnapshot || null,
    buyer_snapshot: invoice.buyerSnapshot || null,
    created_at: invoice.createdAt || new Date().toISOString(),
    updated_at: invoice.updatedAt || new Date().toISOString(),
    audit_trail: invoice.auditTrail || [],
  };
}

function mapInvoiceFromDb(db: any, dbItems: any[]): Invoice {
  return {
    id: db.id,
    invoiceNumber: db.invoice_number,
    referenceNumber: db.reference_number || undefined,
    poNumber: db.po_number || undefined,
    type: db.type as any,
    invoiceMode: db.invoice_mode === 'non_inventory' || db.invoice_mode === 'inventory_linked' ? db.invoice_mode : undefined,
    warehouseId: db.warehouse_id || undefined,
    warehouseName: db.warehouse_name || undefined,
    date: db.date,
    dueDate: db.due_date,
    partyId: db.party_id,
    partyType: db.party_type as any,
    branchId: db.branch_id || undefined,
    gstRegistrationId: db.gst_registration_id || undefined,
    subtotal: Number(db.subtotal || 0),
    discount: Number(db.discount || 0),
    invoiceDiscount: db.invoice_discount !== undefined && db.invoice_discount !== null ? Number(db.invoice_discount) : undefined,
    taxableAmount: Number(db.taxable_amount || 0),
    cgst: Number(db.cgst || 0),
    sgst: Number(db.sgst || 0),
    utgst: db.utgst !== undefined && db.utgst !== null ? Number(db.utgst) : undefined,
    igst: Number(db.igst || 0),
    cess: Number(db.cess || 0),
    roundOff: Number(db.round_off || 0),
    grandTotal: Number(db.grand_total || 0),
    amountInWords: db.amount_in_words,
    paymentMode: db.payment_mode as any,
    amountReceived: Number(db.amount_received || 0),
    balanceDue: Number(db.balance_due || 0),
    paymentStatus: db.payment_status as any,
    notes: db.notes || undefined,
    terms: db.terms || undefined,
    status: db.status as any,
    cancelReason: db.cancel_reason || undefined,
    deleted: db.deleted,
    createdAt: db.created_at,
    updatedAt: db.updated_at,
    auditTrail: db.audit_trail || [],
    autoStockAddition: db.auto_stock_addition !== null ? db.auto_stock_addition : undefined,
    placeOfSupply: db.place_of_supply || undefined,
    placeOfSupplyCode: db.place_of_supply_code || undefined,
    supplyType: db.supply_type || undefined,
    supplyCategory: db.supply_category || undefined,
    isReverseCharge: db.is_reverse_charge !== undefined && db.is_reverse_charge !== null ? Boolean(db.is_reverse_charge) : undefined,
    isComposition: db.is_composition !== undefined && db.is_composition !== null ? Boolean(db.is_composition) : undefined,
    taxInclusive: db.tax_inclusive !== undefined && db.tax_inclusive !== null ? Boolean(db.tax_inclusive) : undefined,
    exportType: db.export_type || undefined,
    lutId: db.lut_id || undefined,
    lutNumber: db.lut_number || undefined,
    shippingBillNumber: db.shipping_bill_number || undefined,
    shippingBillDate: db.shipping_bill_date || undefined,
    portCode: db.port_code || undefined,
    destinationCountry: db.destination_country || undefined,
    currencyCode: db.currency_code || undefined,
    exchangeRate: db.exchange_rate !== undefined && db.exchange_rate !== null ? Number(db.exchange_rate) : undefined,
    originalInvoiceId: db.original_invoice_id || undefined,
    originalInvoiceNumber: db.original_invoice_number || undefined,
    originalInvoiceDate: db.original_invoice_date || undefined,
    returnReason: db.return_reason || undefined,
    itcEligibility: db.itc_eligibility || undefined,
    calculationMetadata: db.calculation_metadata || undefined,
    sellerSnapshot: db.seller_snapshot || undefined,
    buyerSnapshot: db.buyer_snapshot || undefined,

    // Phase 1 specific fields
    billOfEntryNumber: db.bill_of_entry_number || undefined,
    portDetails: db.port_details || undefined,
    reverseChargeApplicable: db.reverse_charge_applicable !== null ? db.reverse_charge_applicable : (db.is_reverse_charge ?? undefined),
    deliveryDate: db.delivery_date || undefined,
    expectedReturnDate: db.expected_return_date || undefined,
    challanStatus: db.challan_status || undefined,

    items: dbItems.map(mapInvoiceItemFromDb),
  };
}

// Invoice Items
function mapInvoiceItemToDb(item: InvoiceItem, invoiceId: string, bizId: string) {
  return {
    id: toCloudScopedId(item.id, bizId),
    invoice_id: toCloudScopedId(invoiceId, bizId),
    item_id: item.itemId ? toCloudScopedId(item.itemId, bizId) : null,
    warehouse_id: item.warehouseId ? toCloudScopedId(item.warehouseId, bizId) : null,
    name: item.name || 'Item',
    item_type: item.itemType === 'service' ? 'service' : 'goods',
    hsn_code: item.hsnCode || '',
    sac_code: item.sacCode || null,
    classification_description: item.classificationDescription || null,
    qty: Number(item.qty || 0),
    unit: item.unit || 'PCS',
    uqc: item.uqc || item.unit || 'NOS',
    entry_mode: item.entryMode === 'line_total' ? 'line_total' : 'rate',
    entered_line_total:
      item.entryMode === 'line_total' && item.enteredLineTotal !== undefined
        ? Number(item.enteredLineTotal)
        : null,
    unit_price: Number(item.unitPrice || 0),
    mrp: item.mrp !== undefined && item.mrp !== null ? Number(item.mrp) : null,
    discount: Number(item.discount || 0),
    discount_type: item.discountType || 'percentage',
    taxable_value: Number(item.taxableValue || 0),
    gst_rate: Number(item.gstRate || 0),
    supply_category: item.supplyCategory || 'taxable',
    tax_inclusive: Boolean(item.taxInclusive),
    cgst: Number(item.cgst || 0),
    sgst: Number(item.sgst || 0),
    utgst: Number(item.utgst || 0),
    igst: Number(item.igst || 0),
    cess: Number(item.cess || 0),
    cess_type: item.cessType || 'percentage',
    cess_rate: Number(item.cessRate || 0),
    itc_eligibility: item.itcEligibility || 'eligible',
    total: Number(item.total || 0),
    batch_number: item.batchNumber || null,
    expiry_date: item.expiryDate || null,
    manufacturing_date: item.manufacturingDate || null,
  };
}

function mapInvoiceItemFromDb(db: any): InvoiceItem {
  return {
    id: db.id,
    itemId: db.item_id || undefined,
    warehouseId: db.warehouse_id || undefined,
    name: db.name,
    itemType: db.item_type === 'service' ? 'service' : 'goods',
    hsnCode: db.hsn_code || '',
    sacCode: db.sac_code || undefined,
    classificationDescription: db.classification_description || null,
    qty: Number(db.qty || 0),
    unit: db.unit,
    uqc: db.uqc || undefined,
    entryMode: db.entry_mode === 'line_total' ? 'line_total' : db.entry_mode === 'rate' ? 'rate' : undefined,
    enteredLineTotal:
      db.entered_line_total !== undefined && db.entered_line_total !== null
        ? Number(db.entered_line_total)
        : undefined,
    unitPrice: Number(db.unit_price || 0),
    mrp: db.mrp ? Number(db.mrp) : undefined,
    discount: Number(db.discount || 0),
    discountType: db.discount_type as any,
    taxableValue: Number(db.taxable_value || 0),
    gstRate: Number(db.gst_rate || 0),
    supplyCategory: db.supply_category || undefined,
    taxInclusive: db.tax_inclusive !== undefined && db.tax_inclusive !== null ? Boolean(db.tax_inclusive) : undefined,
    cgst: Number(db.cgst || 0),
    sgst: Number(db.sgst || 0),
    utgst: db.utgst !== undefined && db.utgst !== null ? Number(db.utgst) : undefined,
    igst: Number(db.igst || 0),
    cess: db.cess !== undefined && db.cess !== null ? Number(db.cess) : undefined,
    cessType: db.cess_type || undefined,
    cessRate: db.cess_rate !== undefined && db.cess_rate !== null ? Number(db.cess_rate) : undefined,
    itcEligibility: db.itc_eligibility || undefined,
    total: Number(db.total || 0),
    batchNumber: db.batch_number || undefined,
    expiryDate: db.expiry_date || undefined,
    manufacturingDate: db.manufacturing_date || undefined,
  };
}

// Expenses
function mapExpenseToDb(expense: Expense, bizId: string) {
  return {
    id: toCloudScopedId(expense.id, bizId),
    business_id: bizId,
    date: expense.date || new Date().toISOString().split('T')[0],
    category: expense.category || 'Others',
    amount: Math.max(Number(expense.amount || 0), 0.01),
    payment_mode: expense.paymentMode || 'Cash',
    vendor_name: expense.vendorName || 'Vendor',
    description: expense.description || null,
    receipt_url: expense.receiptUrl || null,
    gst_amount: Number(expense.gstAmount || 0),
    taxable_amount: expense.taxableAmount !== undefined ? Number(expense.taxableAmount) : null,
    gst_rate: expense.gstRate !== undefined ? Number(expense.gstRate) : null,
    cgst: Number(expense.cgst || 0),
    sgst: Number(expense.sgst || 0),
    utgst: Number(expense.utgst || 0),
    igst: Number(expense.igst || 0),
    cess: Number(expense.cess || 0),
    vendor_gstin: expense.vendorGstin || null,
    vendor_state: expense.vendorState || null,
    place_of_supply: expense.placeOfSupply || null,
    hsn_sac_code: expense.hsnSacCode || null,
    itc_eligibility: expense.itcEligibility || 'eligible',
    reverse_charge_applicable: Boolean(expense.reverseChargeApplicable),
    created_at: expense.createdAt || new Date().toISOString(),
  };
}

function mapExpenseFromDb(db: any): Expense {
  return {
    id: db.id,
    businessId: db.business_id,
    date: db.date,
    category: db.category,
    amount: Number(db.amount || 0),
    paymentMode: db.payment_mode,
    vendorName: db.vendor_name,
    description: db.description || undefined,
    receiptUrl: db.receipt_url || undefined,
    gstAmount: db.gst_amount !== undefined && db.gst_amount !== null ? Number(db.gst_amount) : undefined,
    taxableAmount: db.taxable_amount !== undefined && db.taxable_amount !== null ? Number(db.taxable_amount) : undefined,
    gstRate: db.gst_rate !== undefined && db.gst_rate !== null ? Number(db.gst_rate) : undefined,
    cgst: db.cgst !== undefined && db.cgst !== null ? Number(db.cgst) : undefined,
    sgst: db.sgst !== undefined && db.sgst !== null ? Number(db.sgst) : undefined,
    utgst: db.utgst !== undefined && db.utgst !== null ? Number(db.utgst) : undefined,
    igst: db.igst !== undefined && db.igst !== null ? Number(db.igst) : undefined,
    cess: db.cess !== undefined && db.cess !== null ? Number(db.cess) : undefined,
    vendorGstin: db.vendor_gstin || undefined,
    vendorState: db.vendor_state || undefined,
    placeOfSupply: db.place_of_supply || undefined,
    hsnSacCode: db.hsn_sac_code || undefined,
    itcEligibility: db.itc_eligibility || undefined,
    reverseChargeApplicable: db.reverse_charge_applicable !== undefined && db.reverse_charge_applicable !== null ? Boolean(db.reverse_charge_applicable) : undefined,
    createdAt: db.created_at,
  };
}

// CRUD OPERATORS

// Business Profile (Strictly resolved via authorized active membership — no userId fallback)
export async function fetchProfile(userId: string): Promise<BusinessProfile | null> {
  const bizId = await resolveActiveBusinessId(userId);
  const { data: biz, error: bizErr } = await supabase
    .from('businesses')
    .select('*')
    .eq('id', bizId)
    .maybeSingle();

  if (bizErr) {
    if (isMissingTableError(bizErr)) return null;
    throw bizErr;
  }
  if (!biz) return null;
  return mapProfileFromDb(biz);
}

export async function upsertProfile(profile: BusinessProfile, userId: string): Promise<void> {
  const bizId = await resolveActiveBusinessId(userId);
  const { data: existingBiz, error: fetchErr } = await supabase
    .from('businesses')
    .select('owner_id')
    .eq('id', bizId)
    .maybeSingle();
  if (fetchErr) {
    if (isMissingTableError(fetchErr)) return;
    throw fetchErr;
  }

  // Never overwrite owner_id from a member profile update!
  const dbBiz = mapProfileToBusinessDb(profile, existingBiz?.owner_id || userId, bizId);
  const { owner_id: _omitOwnerOnUpdate, ...updatableBizFields } = dbBiz;

  const { error: bizErr } = await writeWithColumnFallback(
    (rows) => supabase.from('businesses').update(rows[0]).eq('id', bizId),
    [updatableBizFields]
  );
  if (bizErr) {
    if (isMissingTableError(bizErr)) return;
    throw bizErr;
  }
}

// Parties
export async function fetchParties(): Promise<Party[]> {
  const { data, error } = await supabase
    .from('parties')
    .select('*')
    .order('name', { ascending: true });

  if (error) {
    if (isMissingTableError(error)) return [];
    throw error;
  }
  return (data || []).map(mapPartyFromDb);
}

export async function upsertParty(party: Party, userId: string): Promise<void> {
  const bizId = await resolveActiveBusinessId(userId);
  const dbParty = mapPartyToDb(party, bizId);
  const { error } = await supabase
    .from('parties')
    .upsert(dbParty);

  if (error && !isMissingTableError(error)) throw error;
}

export async function deleteParty(id: string): Promise<void> {
  const { error } = await supabase
    .from('parties')
    .delete()
    .eq('id', id);

  if (error && !isMissingTableError(error)) throw error;
}

// Items
export async function fetchItems(): Promise<Item[]> {
  const { data, error } = await supabase
    .from('items')
    .select('*')
    .order('name', { ascending: true });

  if (error) {
    if (isMissingTableError(error)) return [];
    throw error;
  }
  return (data || []).map(mapItemFromDb);
}

export async function upsertItem(item: Item, userId: string): Promise<void> {
  const bizId = await resolveActiveBusinessId(userId);
  const dbItem = mapItemToDb(item, bizId);
  const { error } = await writeWithColumnFallback(
    (rows) => supabase.from('items').upsert(rows[0]),
    [dbItem]
  );

  if (error && !isMissingTableError(error)) throw error;
}

export async function deleteItem(id: string): Promise<void> {
  const { error } = await supabase
    .from('items')
    .delete()
    .eq('id', id);

  if (error && !isMissingTableError(error)) throw error;
}

// Invoices
export async function fetchInvoices(): Promise<Invoice[]> {
  // Fetch both invoices and all invoice items (raise limit above default 1000 rows)
  const { data: invData, error: invError } = await supabase
    .from('invoices')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(5000);

  if (invError) {
    if (isMissingTableError(invError)) return [];
    throw invError;
  }

  const { data: itemsData, error: itemsError } = await supabase
    .from('invoice_items')
    .select('*')
    .limit(10000);

  if (itemsError) {
    if (isMissingTableError(itemsError)) return [];
    throw itemsError;
  }

  const invoiceItemsMap: Record<string, any[]> = {};
  (itemsData || []).forEach(item => {
    if (!invoiceItemsMap[item.invoice_id]) {
      invoiceItemsMap[item.invoice_id] = [];
    }
    invoiceItemsMap[item.invoice_id].push(item);
  });

  return (invData || []).map(dbInv => {
    const items = invoiceItemsMap[dbInv.id] || [];
    return mapInvoiceFromDb(dbInv, items);
  });
}

export async function upsertInvoice(invoice: Invoice, userId: string): Promise<void> {
  const bizId = await resolveActiveBusinessId(userId);
  const dbInvoice = mapInvoiceToDb(invoice, bizId);
  const scopedInvId = dbInvoice.id;
  
  // Upsert the main invoice
  const { error: invError } = await writeWithColumnFallback(
    (rows) => supabase.from('invoices').upsert(rows[0]),
    [dbInvoice]
  );

  if (invError) throw invError;

  // Delete existing items for this invoice
  const { error: delError } = await supabase
    .from('invoice_items')
    .delete()
    .eq('invoice_id', scopedInvId);

  if (delError) throw delError;

  // Insert current items
  if (invoice.items && invoice.items.length > 0) {
    const dbItems = invoice.items.map(item => mapInvoiceItemToDb(item, invoice.id, bizId));
    const { error: itemsError } = await writeWithColumnFallback(
      (rows) => supabase.from('invoice_items').insert(rows),
      dbItems
    );

    if (itemsError) throw itemsError;
  }
}

export async function softDeleteInvoice(id: string): Promise<void> {
  const { error } = await supabase
    .from('invoices')
    .update({ deleted: true, updated_at: new Date().toISOString() })
    .eq('id', id);

  if (error) throw error;
}

// Expenses
export async function fetchExpenses(): Promise<Expense[]> {
  const { data, error } = await supabase
    .from('expenses')
    .select('*')
    .order('date', { ascending: false });

  if (error) {
    if (isMissingTableError(error)) return [];
    throw error;
  }
  return (data || []).map(mapExpenseFromDb);
}

export async function upsertExpense(expense: Expense, userId: string): Promise<void> {
  const bizId = await resolveActiveBusinessId(userId);
  const dbExpense = mapExpenseToDb(expense, bizId);
  const { error } = await writeWithColumnFallback(
    (rows) => supabase.from('expenses').upsert(rows[0]),
    [dbExpense]
  );

  if (error && !isMissingTableError(error)) throw error;
}

export async function deleteExpense(id: string): Promise<void> {
  const { error } = await supabase
    .from('expenses')
    .delete()
    .eq('id', id);

  if (error && !isMissingTableError(error)) throw error;
}

// Asset upload (Storage)
export async function uploadAsset(bucket: string, path: string, file: File): Promise<string> {
  const { error } = await supabase.storage
    .from(bucket)
    .upload(path, file, {
      upsert: true,
      cacheControl: '3600',
    });

  if (error) throw error;

  const { data: { publicUrl } } = supabase.storage
    .from(bucket)
    .getPublicUrl(path);

  return publicUrl;
}


// ====================================================================
// ACCOUNTING ENTITIES CLOUD ACCESS
// ====================================================================

import { Account, JournalEntry, PaymentVoucher } from '../types/accounting';

export async function fetchAccounts(): Promise<Account[]> {
  const { data, error } = await supabase
    .from('accounts')
    .select('*')
    .order('code', { ascending: true });

  if (error) {
    // If table doesn't exist yet, return empty list safely
    if (isMissingTableError(error)) return [];
    throw error;
  }
  return (data || []).map((db: any) => ({
    id: db.id,
    businessId: db.business_id,
    code: db.code,
    name: db.name,
    type: db.type,
    subtype: db.subtype,
    openingBalance: Number(db.opening_balance || 0),
    currentBalance: Number(db.current_balance || 0),
    isSystem: Boolean(db.is_system),
    isActive: Boolean(db.is_active),
    createdAt: db.created_at,
  }));
}

export async function upsertAccount(account: Account, userId: string): Promise<void> {
  const bizId = await resolveActiveBusinessId(userId);
  const { error } = await supabase
    .from('accounts')
    .upsert({
      id: toCloudScopedId(account.id, bizId),
      business_id: bizId,
      code: account.code,
      name: account.name,
      type: account.type,
      subtype: account.subtype,
      parent_id: account.parentId ? toCloudScopedId(account.parentId, bizId) : null,
      opening_balance: account.openingBalance,
      current_balance: account.currentBalance,
      is_system: account.isSystem,
      is_active: account.isActive,
      created_at: account.createdAt,
    }, { onConflict: 'business_id,code' });

  if (error) throw error;
}

export async function fetchJournalEntries(): Promise<JournalEntry[]> {
  const { data: entriesData, error: entriesError } = await supabase
    .from('journal_entries')
    .select('*')
    .order('date', { ascending: false });

  if (entriesError) {
    if (isMissingTableError(entriesError)) return [];
    throw entriesError;
  }

  const { data: linesData, error: linesError } = await supabase
    .from('journal_lines')
    .select('*');

  if (linesError) {
    if (isMissingTableError(linesError)) return [];
    throw linesError;
  }

  const linesMap: Record<string, any[]> = {};
  (linesData || []).forEach((l) => {
    if (!linesMap[l.entry_id]) linesMap[l.entry_id] = [];
    linesMap[l.entry_id].push({
      id: l.id,
      entryId: l.entry_id,
      accountId: l.account_id,
      partyId: l.party_id,
      description: l.description,
      debit: Number(l.debit || 0),
      credit: Number(l.credit || 0),
    });
  });

  return (entriesData || []).map((e: any) => ({
    id: e.id,
    businessId: e.business_id,
    entryNumber: e.entry_number,
    date: e.date,
    sourceType: e.source_type,
    sourceId: e.source_id,
    partyId: e.party_id,
    narration: e.narration,
    totalDebit: Number(e.total_debit || 0),
    totalCredit: Number(e.total_credit || 0),
    status: e.status,
    createdAt: e.created_at,
    lines: linesMap[e.id] || [],
  }));
}

export async function insertJournalEntry(entry: JournalEntry, userId: string): Promise<void> {
  const bizId = await resolveActiveBusinessId(userId);
  const scopedId = toCloudScopedId(entry.id, bizId);
  const { error: entryErr } = await supabase
    .from('journal_entries')
    .upsert({
      id: scopedId,
      business_id: bizId,
      entry_number: entry.entryNumber,
      date: entry.date,
      source_type: entry.sourceType,
      source_id: toCloudScopedId(entry.sourceId, bizId) || entry.sourceId,
      party_id: entry.partyId ? toCloudScopedId(entry.partyId, bizId) : null,
      narration: entry.narration,
      total_debit: entry.totalDebit,
      total_credit: entry.totalCredit,
      status: entry.status,
      created_at: entry.createdAt,
      created_by: userId,
    });

  if (entryErr) throw entryErr;

  if (entry.lines && entry.lines.length > 0) {
    await supabase.from('journal_lines').delete().eq('entry_id', scopedId);
    const dbLines = entry.lines.map((l) => ({
      id: toCloudScopedId(l.id, bizId),
      entry_id: scopedId,
      business_id: bizId,
      account_id: toCloudScopedId(l.accountId, bizId),
      party_id: l.partyId ? toCloudScopedId(l.partyId, bizId) : null,
      description: l.description || null,
      debit: l.debit,
      credit: l.credit,
    }));
    const { error: lineErr } = await supabase.from('journal_lines').insert(dbLines);
    if (lineErr) throw lineErr;
  }
}

export async function fetchPaymentVouchers(): Promise<PaymentVoucher[]> {
  const { data, error } = await supabase
    .from('payment_vouchers')
    .select('*')
    .order('date', { ascending: false });

  if (error) {
    if (isMissingTableError(error)) return [];
    throw error;
  }

  const { data: allocData, error: allocError } = await supabase
    .from('payment_allocations')
    .select('*');

  if (allocError) {
    if (isMissingTableError(allocError)) return [];
    throw allocError;
  }

  const allocMap: Record<string, any[]> = {};
  (allocData || []).forEach((a) => {
    if (!allocMap[a.voucher_id]) allocMap[a.voucher_id] = [];
    allocMap[a.voucher_id].push({
      id: a.id,
      voucherId: a.voucher_id,
      invoiceId: a.invoice_id,
      amount: Number(a.amount || 0),
    });
  });

  return (data || []).map((pv: any) => ({
    id: pv.id,
    businessId: pv.business_id,
    voucherNumber: pv.voucher_number,
    type: pv.type,
    partyId: pv.party_id,
    date: pv.date,
    paymentMode: pv.payment_mode,
    accountId: pv.account_id,
    amount: Number(pv.amount || 0),
    referenceNumber: pv.reference_number,
    notes: pv.notes,
    status: pv.status,
    allocations: allocMap[pv.id] || [],
    createdAt: pv.created_at,
  }));
}

export async function insertPaymentVoucher(voucher: PaymentVoucher, userId: string): Promise<void> {
  const bizId = await resolveActiveBusinessId(userId);
  const scopedId = toCloudScopedId(voucher.id, bizId);
  const { error: vError } = await supabase
    .from('payment_vouchers')
    .upsert({
      id: scopedId,
      business_id: bizId,
      voucher_number: voucher.voucherNumber,
      type: voucher.type,
      party_id: toCloudScopedId(voucher.partyId, bizId) || voucher.partyId,
      date: voucher.date,
      payment_mode: voucher.paymentMode,
      account_id: toCloudScopedId(voucher.accountId, bizId) || voucher.accountId,
      amount: Math.max(Number(voucher.amount || 0), 0.01),
      reference_number: voucher.referenceNumber || null,
      notes: voucher.notes || null,
      status: voucher.status,
      created_at: voucher.createdAt,
    });

  if (vError) throw vError;

  if (voucher.allocations && voucher.allocations.length > 0) {
    const dbAlloc = voucher.allocations.map((a) => ({
      id: toCloudScopedId(a.id, bizId),
      voucher_id: scopedId,
      invoice_id: toCloudScopedId(a.invoiceId, bizId) || a.invoiceId,
      business_id: bizId,
      amount: Math.max(Number(a.amount || 0), 0.01),
      created_at: voucher.createdAt,
    }));
    await supabase.from('payment_allocations').delete().eq('voucher_id', scopedId);
    const { error: aError } = await supabase.from('payment_allocations').insert(dbAlloc);
    if (aError) throw aError;
  }
}

// Atomic Stored Procedure RPC Wrappers
function isMissingRpcFunctionError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    error.code === '42883' ||
    error.code === 'PGRST202' ||
    /could not find the function/i.test(error.message || '')
  );
}

export async function dbCreateSalesInvoiceAtomic(
  invoice: Invoice,
  userId: string
): Promise<void> {
  const bizId = await resolveActiveBusinessId(userId);
  const { error } = await supabase.rpc('create_sales_invoice_atomic', {
    p_invoice: { ...invoice, id: toCloudScopedId(invoice.id, bizId) },
    p_items: (invoice.items || []).map(it => ({ ...it, id: toCloudScopedId(it.id, bizId) })),
    p_business_id: bizId,
  });

  if (error) {
    if (isMissingRpcFunctionError(error)) {
      console.warn('create_sales_invoice_atomic RPC unavailable, falling back to standard upsert:', error.message);
      await upsertInvoice(invoice, userId);
      return;
    }
    throw error;
  }
}

export async function dbRecordPaymentVoucherAtomic(
  voucher: PaymentVoucher,
  userId: string
): Promise<void> {
  const bizId = await resolveActiveBusinessId(userId);
  const { error } = await supabase.rpc('record_payment_voucher_atomic', {
    p_voucher: { ...voucher, id: toCloudScopedId(voucher.id, bizId) },
    p_allocations: (voucher.allocations || []).map(a => ({ ...a, id: toCloudScopedId(a.id, bizId) })),
    p_business_id: bizId,
  });

  if (error) {
    if (isMissingRpcFunctionError(error)) {
      console.warn('record_payment_voucher_atomic RPC unavailable, falling back to standard insert:', error.message);
      await insertPaymentVoucher(voucher, userId);
      return;
    }
    throw error;
  }
}

export async function fetchBankAccounts(): Promise<any[]> {
  const { data, error } = await supabase
    .from('bank_accounts')
    .select('*')
    .order('created_at', { ascending: false });

  if (error) {
    if (MISSING_TABLE_CODES.has(error.code || '')) return [];
    throw error;
  }
  return (data || []).map((b: any) => ({
    id: b.id,
    businessId: b.business_id,
    accountName: b.account_name,
    bankName: b.bank_name,
    accountHolderName: b.account_holder_name || '',
    accountNumber: b.account_number,
    ifscCode: b.ifsc_code || '',
    branchName: b.branch_name || '',
    accountType: b.account_type || 'current',
    openingBalance: Number(b.opening_balance || 0),
    openingBalanceDate: b.opening_balance_date,
    currentBalance: Number(b.current_balance || 0),
    upiId: b.upi_id || undefined,
    isDefault: Boolean(b.is_default),
    isActive: b.is_active !== false,
    createdAt: b.created_at,
  }));
}

export async function fetchWarehouses(): Promise<any[]> {
  const { data, error } = await supabase
    .from('warehouses')
    .select('*');

  if (error) {
    if (MISSING_TABLE_CODES.has(error.code || '')) return [];
    throw error;
  }
  return (data || []).map((w: any) => ({
    id: w.id,
    businessId: w.business_id,
    name: w.name,
    code: w.code,
    address: w.address || '',
    isDefault: Boolean(w.is_default),
    isActive: w.is_active !== false,
    createdAt: w.created_at,
    updatedAt: w.updated_at,
  }));
}

export async function upsertBankAccount(bankAccount: any, userId: string): Promise<void> {
  const bizId = await resolveActiveBusinessId(userId);
  const { error } = await supabase.from('bank_accounts').upsert({
    id: toCloudScopedId(bankAccount.id, bizId),
    business_id: bizId,
    account_name: bankAccount.accountName || bankAccount.bankName || 'Bank Account',
    bank_name: bankAccount.bankName || 'Bank',
    account_holder_name: bankAccount.accountHolderName || null,
    account_number: bankAccount.accountNumber || '',
    ifsc_code: bankAccount.ifscCode || null,
    branch_name: bankAccount.branchName || null,
    account_type: ['savings', 'current', 'overdraft', 'cash_credit'].includes(bankAccount.accountType)
      ? bankAccount.accountType
      : 'current',
    opening_balance: Number(bankAccount.openingBalance || 0),
    opening_balance_date: bankAccount.openingBalanceDate || new Date().toISOString().split('T')[0],
    current_balance: Number(bankAccount.currentBalance || 0),
    is_default: Boolean(bankAccount.isDefault),
    is_active: bankAccount.isActive !== false,
    created_at: bankAccount.createdAt || new Date().toISOString()
  });
  if (error && !MISSING_TABLE_CODES.has(error.code || '')) throw error;
}

export async function insertFundTransfer(transfer: any, userId: string): Promise<void> {
  const bizId = await resolveActiveBusinessId(userId);
  const { error } = await supabase.from('fund_transfers').insert({
    id: toCloudScopedId(transfer.id, bizId),
    business_id: bizId,
    transfer_number: transfer.transferNumber,
    date: transfer.date,
    source_account_id: toCloudScopedId(transfer.sourceAccountId, bizId) || transfer.sourceAccountId,
    source_account_type: transfer.sourceAccountType || 'bank',
    destination_account_id: toCloudScopedId(transfer.destinationAccountId, bizId) || transfer.destinationAccountId,
    destination_account_type: transfer.destinationAccountType || 'bank',
    amount: transfer.amount,
    transfer_mode: transfer.transferMode || 'internal',
    reference_number: transfer.referenceNumber || null,
    narration: transfer.narration || null,
    status: transfer.status || 'completed',
    created_by: userId,
    created_at: transfer.createdAt || new Date().toISOString()
  });
  if (error && !MISSING_TABLE_CODES.has(error.code || '')) throw error;
}

export async function insertChequeRecord(cheque: any, userId: string): Promise<void> {
  const bizId = await resolveActiveBusinessId(userId);
  const { error } = await supabase.from('cheque_records').upsert({
    id: toCloudScopedId(cheque.id, bizId),
    business_id: bizId,
    cheque_number: cheque.chequeNumber,
    cheque_date: cheque.chequeDate,
    amount: cheque.amount,
    party_id: cheque.partyId ? toCloudScopedId(cheque.partyId, bizId) : 'cash_party',
    type: cheque.type || cheque.chequeType || 'received',
    bank_name: cheque.bankName || 'Bank',
    status: cheque.status || 'received',
    deposit_date: cheque.depositDate || null,
    clearing_date: cheque.clearingDate || null,
    bounce_reason: cheque.bounceReason || null,
    bounce_charges: cheque.bounceCharges || 0,
    voucher_id: cheque.voucherId ? toCloudScopedId(cheque.voucherId, bizId) : null,
    created_at: cheque.createdAt || new Date().toISOString()
  });
  if (error && !MISSING_TABLE_CODES.has(error.code || '')) throw error;
}

/**
 * High-speed chunked batch restore directly into Supabase PostgreSQL.
 * Replaces hundreds of sequential HTTP requests with batched parallel upserts.
 */
export async function bulkRestoreToCloud(
  data: any,
  userId: string,
  mode: 'empty_business' | 'safe_merge' = 'empty_business'
): Promise<{
  success: boolean;
  businessId: string;
  syncedCounts: Record<string, number>;
  errors: string[];
}> {
  const errors: string[] = [];
  const syncedCounts: Record<string, number> = {};

  // 1. Always persist full cloud workspace snapshot via authenticated backend Storage route (<400ms)
  const snapshotRes = await saveCloudWorkspaceSnapshot(data);
  if (!snapshotRes.success) {
    errors.push(`workspace snapshot: ${snapshotRes.error}`);
  } else {
    syncedCounts.parties = (data?.parties || []).length;
    syncedCounts.items = (data?.items || []).length;
    syncedCounts.invoices = (data?.invoices || []).length;
    syncedCounts.accounts = (data?.accounts || []).length;
    syncedCounts.expenses = (data?.expenses || []).length;
    syncedCounts.paymentVouchers = (data?.paymentVouchers || []).length;
    syncedCounts.bankAccounts = (data?.bankAccounts || []).length;
    syncedCounts.warehouses = (data?.warehouses || []).length;
  }

  // 2. Probe whether relational PostgreSQL tables have been deployed; if missing (PGRST205), stop cleanly
  const { error: schemaProbeErr } = await supabase.from('businesses').select('id').limit(1);
  if (isMissingTableError(schemaProbeErr)) {
    return {
      success: snapshotRes.success,
      businessId: '',
      syncedCounts,
      errors: [...errors, 'Relational schema not yet deployed to Supabase; saved via storage snapshot only.'],
    };
  }

  const bizId = await resolveActiveBusinessId(userId);
  const prepared = prepareBackupForRestore({
    incoming: data || {},
    targetBusinessId: bizId,
    remapIds: false,
  });
  const norm = prepared.data;
  if (prepared.skippedRecords.length > 0) {
    syncedCounts.skippedOrphans = prepared.skippedRecords.length;
  }

  async function chunkedUpsert(
    table: string,
    rows: any[],
    onConflict?: string,
    chunkSize = 100
  ): Promise<number> {
    if (!rows || rows.length === 0) return 0;
    const chunks: any[][] = [];
    for (let i = 0; i < rows.length; i += chunkSize) {
      chunks.push(rows.slice(i, i + chunkSize));
    }
    let inserted = 0;
    for (let idx = 0; idx < chunks.length; idx++) {
      const chunk = chunks[idx];
      const res = onConflict
        ? await supabase.from(table).upsert(chunk, { onConflict })
        : await supabase.from(table).upsert(chunk);
      if (res.error) {
        if (!isMissingTableError(res.error)) {
          errors.push(`${table}[${idx}]: ${res.error.message}`);
        }
      } else {
        inserted += chunk.length;
      }
    }
    return inserted;
  }

  // Update business profile
  if (norm.profile) {
    try {
      await upsertProfile(norm.profile, userId);
      syncedCounts.profile = 1;
    } catch (err: any) {
      if (!isMissingTableError(err)) {
        errors.push(`profile: ${err.message}`);
      }
    }
  }

  // If Clean Workspace Replace, clear existing cloud tables strictly child -> parent order
  if (mode === 'empty_business') {
    const orderedDeletes = [
      'payment_allocations',
      'invoice_items',
      'journal_lines',
      'bank_statement_lines',
      'stock_movements',
      'inventory_valuation_layers',
      'product_batches',
      'stock_transfers',
      'stock_adjustments',
      'cheque_records',
      'fund_transfers',
      'bank_reconciliations',
      'bank_statements',
      'invoices',
      'expenses',
      'payment_vouchers',
      'journal_entries',
      'customer_group_members',
      'customer_branches',
      'party_gst_registrations',
      'party_contacts',
      'customer_groups',
      'parties',
      'items',
      'bank_accounts',
      'cash_accounts',
      'accounts',
      'accounting_periods',
      'warehouses',
    ];
    for (const tbl of orderedDeletes) {
      const r = await supabase.from(tbl).delete().eq('business_id', bizId);
      if (r.error && !isMissingTableError(r.error)) {
        errors.push(`clear ${tbl}: ${r.error.message}`);
      }
    }
  }

  // Wave 1: Independent root configuration tables (warehouses, periods, accounts, bank/cash, groups)
  const whRows = (norm.warehouses || []).map((w: any, idx: number) => ({
    id: toCloudScopedId(w.id || `wh_${idx + 1}`, bizId),
    business_id: bizId,
    name: w.name || 'Main Warehouse',
    code: w.code || `WH${idx + 1}`,
    address: w.address || '',
    is_default: Boolean(w.isDefault),
    is_active: w.isActive !== false,
    created_at: w.createdAt || new Date().toISOString(),
    updated_at: w.updatedAt || new Date().toISOString(),
  }));

  const periodRows = (norm.accountingPeriods || []).map((ap: any, idx: number) => ({
    id: toCloudScopedId(ap.id || `per_${idx + 1}`, bizId),
    business_id: bizId,
    name: ap.name || `FY ${ap.startDate || ''}`,
    start_date: ap.startDate,
    end_date: ap.endDate,
    is_locked: Boolean(ap.isLocked),
    status: ap.status || (ap.isLocked ? 'closed' : 'open'),
    created_at: ap.createdAt || new Date().toISOString(),
  }));

  const accByCode = new Map<string, any>();
  for (const acc of norm.accounts || []) {
    if (!acc?.code || accByCode.has(acc.code)) continue;
    accByCode.set(acc.code, {
      id: toCloudScopedId(acc.id || `acc_${acc.code}`, bizId),
      business_id: bizId,
      code: acc.code,
      name: acc.name || acc.code,
      type: ['asset', 'liability', 'equity', 'income', 'expense'].includes(acc.type)
        ? acc.type
        : 'asset',
      subtype: acc.subtype || 'other',
      parent_id: null,
      opening_balance: Number(acc.openingBalance || 0),
      opening_balance_type: acc.openingBalanceType === 'credit' ? 'credit' : 'debit',
      current_balance: Number(acc.currentBalance || 0),
      is_system: Boolean(acc.isSystem),
      is_active: acc.isActive !== false,
      created_at: acc.createdAt || new Date().toISOString(),
    });
  }
  const accRows = Array.from(accByCode.values());

  const bankRows = (norm.bankAccounts || []).map((b: any) => ({
    id: toCloudScopedId(b.id, bizId),
    business_id: bizId,
    account_name: b.accountName || b.bankName || 'Bank Account',
    bank_name: b.bankName || 'Bank',
    account_holder_name: b.accountHolderName || null,
    account_number: b.accountNumber || '',
    ifsc_code: b.ifscCode || null,
    branch_name: b.branchName || null,
    account_type: ['savings', 'current', 'overdraft', 'cash_credit'].includes(b.accountType)
      ? b.accountType
      : 'current',
    opening_balance: Number(b.openingBalance || 0),
    opening_balance_date: b.openingBalanceDate || new Date().toISOString().split('T')[0],
    current_balance: Number(b.currentBalance || 0),
    is_default: Boolean(b.isDefault),
    is_active: b.isActive !== false,
    created_at: b.createdAt || new Date().toISOString(),
  }));

  const cashRows = (norm.cashAccounts || []).map((c: any, idx: number) => ({
    id: toCloudScopedId(c.id || `cash_${idx + 1}`, bizId),
    business_id: bizId,
    name: c.name || 'Cash in Hand',
    opening_balance: Number(c.openingBalance || 0),
    current_balance: Number(c.currentBalance || 0),
    is_default: Boolean(c.isDefault),
    is_active: c.isActive !== false,
    created_at: c.createdAt || new Date().toISOString(),
  }));

  const groupRows = (norm.customerGroups || []).map((g: any, idx: number) => ({
    id: toCloudScopedId(g.id || `grp_${idx + 1}`, bizId),
    business_id: bizId,
    name: g.name || `Group ${idx + 1}`,
    description: g.description || null,
    discount_percent: g.discountPercent != null ? Number(g.discountPercent) : null,
    is_active: g.isActive !== false,
    created_at: g.createdAt || new Date().toISOString(),
  }));

  syncedCounts.warehouses = await chunkedUpsert('warehouses', whRows, 'business_id,code');
  syncedCounts.accountingPeriods = await chunkedUpsert('accounting_periods', periodRows);
  syncedCounts.accounts = await chunkedUpsert('accounts', accRows, 'business_id,code');
  syncedCounts.bankAccounts = await chunkedUpsert('bank_accounts', bankRows);
  syncedCounts.cashAccounts = await chunkedUpsert('cash_accounts', cashRows);
  syncedCounts.customerGroups = await chunkedUpsert('customer_groups', groupRows);

  // Wave 2: Root parties FIRST -> child parties -> party sub-collections -> items -> product batches
  const partyRows = (norm.parties || []).map((p: any) => mapPartyToDb(p, bizId));
  const rootPartyRows = partyRows.filter((p) => !p.parent_party_id);
  const childPartyRows = partyRows.filter((p) => Boolean(p.parent_party_id));
  const rootPartyCnt = await chunkedUpsert('parties', rootPartyRows);
  const childPartyCnt = await chunkedUpsert('parties', childPartyRows);
  syncedCounts.parties = rootPartyCnt + childPartyCnt;

  const groupMemberRows = (norm.customerGroupMembers || []).map((m: any) => ({
    business_id: bizId,
    group_id: toCloudScopedId(m.groupId, bizId),
    party_id: toCloudScopedId(m.partyId, bizId),
    created_at: m.createdAt || new Date().toISOString(),
  }));
  const branchRows = (norm.customerBranches || []).map((b: any) => ({
    id: toCloudScopedId(b.id, bizId),
    business_id: bizId,
    party_id: toCloudScopedId(b.partyId, bizId),
    branch_name: b.branchName || 'Branch',
    branch_code: b.branchCode || null,
    gstin: b.gstin || null,
    address: b.address || null,
    city: b.city || null,
    state: b.state || null,
    pincode: b.pincode || null,
    phone: b.phone || null,
    email: b.email || null,
    is_default: Boolean(b.isDefault),
    is_active: b.isActive !== false,
    created_at: b.createdAt || new Date().toISOString(),
  }));
  const partyGstRows = (norm.partyGstRegistrations || []).map((g: any) => ({
    id: toCloudScopedId(g.id, bizId),
    business_id: bizId,
    party_id: toCloudScopedId(g.partyId, bizId),
    gstin: g.gstin,
    state: g.state || null,
    registration_type: g.registrationType || 'regular',
    is_default: Boolean(g.isDefault),
    created_at: g.createdAt || new Date().toISOString(),
  }));
  const partyContactRows = (norm.partyContacts || []).map((c: any) => ({
    id: toCloudScopedId(c.id, bizId),
    business_id: bizId,
    party_id: toCloudScopedId(c.partyId, bizId),
    name: c.name || 'Contact',
    role: c.role || null,
    phone: c.phone || null,
    email: c.email || null,
    is_primary: Boolean(c.isPrimary),
    created_at: c.createdAt || new Date().toISOString(),
  }));

  syncedCounts.customerGroupMembers = await chunkedUpsert('customer_group_members', groupMemberRows, 'group_id,party_id');
  syncedCounts.customerBranches = await chunkedUpsert('customer_branches', branchRows);
  syncedCounts.partyGstRegistrations = await chunkedUpsert('party_gst_registrations', partyGstRows);
  syncedCounts.partyContacts = await chunkedUpsert('party_contacts', partyContactRows);

  const itemRows = (norm.items || []).map((it: any) => mapItemToDb(it, bizId));
  syncedCounts.items = await chunkedUpsert('items', itemRows);

  const batchRows = (norm.productBatches || []).map((b: any) => ({
    id: toCloudScopedId(b.id, bizId),
    business_id: bizId,
    item_id: toCloudScopedId(b.itemId, bizId),
    batch_number: b.batchNumber || 'DEFAULT',
    manufacturing_date: b.manufacturingDate || null,
    expiry_date: b.expiryDate || null,
    purchase_rate: Number(b.purchaseRate || 0),
    sale_rate: Number(b.saleRate || 0),
    mrp: Number(b.mrp || 0),
    opening_stock: Number(b.openingStock || b.quantity || 0),
    current_stock: Number(b.currentStock ?? b.remainingQuantity ?? b.quantity ?? 0),
    created_at: b.createdAt || new Date().toISOString(),
  }));
  syncedCounts.productBatches = await chunkedUpsert('product_batches', batchRows);

  // Wave 3: Financial documents -> line items, expenses, vouchers -> payment allocations, journals -> lines
  const seenInvNumbers = new Set<string>();
  const invoiceRows: any[] = [];
  const invoiceItemRows: any[] = [];
  (norm.invoices || []).forEach((inv: any, idx: number) => {
    let invNum = String(inv.invoiceNumber || '').trim() || `DOC-${idx + 1}`;
    if (seenInvNumbers.has(invNum)) {
      invNum = `${invNum}-${idx + 1}`;
    }
    seenInvNumbers.add(invNum);

    const mappedInv = mapInvoiceToDb({ ...inv, invoiceNumber: invNum }, bizId);
    invoiceRows.push(mappedInv);

    if (Array.isArray(inv.items) && inv.items.length > 0) {
      inv.items.forEach((li: any, liIdx: number) => {
        const liWithId = li.id ? li : { ...li, id: `${inv.id}_li_${liIdx}` };
        invoiceItemRows.push(mapInvoiceItemToDb(liWithId, inv.id, bizId));
      });
    }
  });
  syncedCounts.invoices = await chunkedUpsert('invoices', invoiceRows, 'business_id,invoice_number');

  if (invoiceItemRows.length > 0) {
    if (mode === 'safe_merge') {
      const invIds = invoiceRows.map((i) => i.id);
      for (let i = 0; i < invIds.length; i += 100) {
        await supabase.from('invoice_items').delete().in('invoice_id', invIds.slice(i, i + 100));
      }
    }
    syncedCounts.invoiceItems = await chunkedUpsert('invoice_items', invoiceItemRows, undefined, 150);
  }

  const expenseRows = (norm.expenses || []).map((e: any) => mapExpenseToDb(e, bizId));
  syncedCounts.expenses = await chunkedUpsert('expenses', expenseRows);

  const pvList = norm.paymentVouchers || [];
  if (pvList.length > 0) {
    const pvRows = pvList.map((pv: any) => ({
      id: toCloudScopedId(pv.id, bizId),
      business_id: bizId,
      voucher_number: pv.voucherNumber,
      type: pv.type === 'payment_out' ? 'payment_out' : 'payment_in',
      party_id: pv.partyId ? toCloudScopedId(pv.partyId, bizId) : toCloudScopedId('walk-in', bizId),
      date: pv.date || new Date().toISOString().split('T')[0],
      payment_mode: pv.paymentMode || 'cash',
      account_id: toCloudScopedId(pv.accountId || 'acc_1010', bizId),
      amount: Math.max(Number(pv.amount || 0), 0.01),
      reference_number: pv.referenceNumber || null,
      notes: pv.notes || null,
      status: pv.status || 'posted',
      created_at: pv.createdAt || new Date().toISOString(),
    }));
    syncedCounts.paymentVouchers = await chunkedUpsert('payment_vouchers', pvRows);

    const allocRows: any[] = [];
    for (const pv of pvList) {
      for (const al of pv.allocations || []) {
        if (!al?.invoiceId) continue;
        allocRows.push({
          id: toCloudScopedId(al.id || `${pv.id}_${al.invoiceId}`, bizId),
          voucher_id: toCloudScopedId(pv.id, bizId),
          invoice_id: toCloudScopedId(al.invoiceId, bizId),
          business_id: bizId,
          allocated_amount: Number(al.allocatedAmount || al.amount || 0),
          created_at: pv.createdAt || new Date().toISOString(),
        });
      }
    }
    if (allocRows.length > 0) {
      syncedCounts.paymentAllocations = await chunkedUpsert('payment_allocations', allocRows, undefined, 150);
    }
  }

  const jeList = norm.journalEntries || [];
  if (jeList.length > 0) {
    const jeRows = jeList.map((e: any) => ({
      id: toCloudScopedId(e.id, bizId),
      business_id: bizId,
      entry_number: e.entryNumber,
      date: e.date || new Date().toISOString().split('T')[0],
      source_type: e.sourceType || 'manual',
      source_id: toCloudScopedId(e.sourceId || e.id, bizId),
      party_id: e.partyId ? toCloudScopedId(e.partyId, bizId) : null,
      narration: e.narration || '',
      total_debit: Number(e.totalDebit || 0),
      total_credit: Number(e.totalCredit || 0),
      status: e.status || 'posted',
      created_at: e.createdAt || new Date().toISOString(),
      created_by: userId,
    }));
    syncedCounts.journalEntries = await chunkedUpsert('journal_entries', jeRows);

    const accIdSet = new Set(accRows.map((a) => a.id));
    const lineRows: any[] = [];
    for (const e of jeList) {
      for (const l of e.lines || []) {
        const mappedAccId = toCloudScopedId(l.accountId, bizId);
        if (!accIdSet.has(mappedAccId)) continue;
        lineRows.push({
          id: toCloudScopedId(l.id, bizId),
          entry_id: toCloudScopedId(e.id, bizId),
          business_id: bizId,
          account_id: mappedAccId,
          party_id: l.partyId ? toCloudScopedId(l.partyId, bizId) : null,
          description: l.description || null,
          debit: Number(l.debit || 0),
          credit: Number(l.credit || 0),
        });
      }
    }
    if (lineRows.length > 0) {
      syncedCounts.journalLines = await chunkedUpsert('journal_lines', lineRows, undefined, 150);
    }
  }

  // Wave 4: Treasury (transfers, cheques, statements, reconciliations) & Inventory movements/layers/transfers/adjustments
  const ftRows = (norm.fundTransfers || []).map((ft: any) => ({
    id: toCloudScopedId(ft.id, bizId),
    business_id: bizId,
    date: ft.date || new Date().toISOString().split('T')[0],
    from_account_id: toCloudScopedId(ft.fromAccountId, bizId),
    from_account_type: ft.fromAccountType || 'cash',
    to_account_id: toCloudScopedId(ft.toAccountId, bizId),
    to_account_type: ft.toAccountType || 'bank',
    amount: Number(ft.amount || 0),
    mode: ft.mode || 'cash_deposit',
    reference_number: ft.referenceNumber || null,
    notes: ft.notes || null,
    created_at: ft.createdAt || new Date().toISOString(),
  }));
  syncedCounts.fundTransfers = await chunkedUpsert('fund_transfers', ftRows);

  const chequeRows = (norm.chequeRecords || []).map((ch: any) => ({
    id: toCloudScopedId(ch.id, bizId),
    business_id: bizId,
    cheque_number: ch.chequeNumber || '',
    type: ch.type || 'received',
    party_id: ch.partyId ? toCloudScopedId(ch.partyId, bizId) : null,
    bank_account_id: toCloudScopedId(ch.bankAccountId, bizId),
    amount: Number(ch.amount || 0),
    issue_date: ch.issueDate || new Date().toISOString().split('T')[0],
    cheque_date: ch.chequeDate || ch.issueDate || new Date().toISOString().split('T')[0],
    status: ch.status || 'received',
    deposit_date: ch.depositDate || null,
    clearing_date: ch.clearingDate || null,
    bounce_reason: ch.bounceReason || null,
    bounce_charges: Number(ch.bounceCharges || 0),
    voucher_id: ch.voucherId ? toCloudScopedId(ch.voucherId, bizId) : null,
    created_at: ch.createdAt || new Date().toISOString(),
  }));
  syncedCounts.chequeRecords = await chunkedUpsert('cheque_records', chequeRows);

  const stmtRows = (norm.bankStatements || []).map((st: any) => ({
    id: toCloudScopedId(st.id, bizId),
    business_id: bizId,
    bank_account_id: toCloudScopedId(st.bankAccountId, bizId),
    file_name: st.fileName || 'statement.csv',
    imported_at: st.importedAt || new Date().toISOString(),
    period_from: st.periodFrom || null,
    period_to: st.periodTo || null,
    opening_balance: Number(st.openingBalance || 0),
    closing_balance: Number(st.closingBalance || 0),
    total_lines: Number(st.totalLines || 0),
    matched_lines: Number(st.matchedLines || 0),
  }));
  syncedCounts.bankStatements = await chunkedUpsert('bank_statements', stmtRows);

  const stmtLineRows = (norm.bankStatementLines || []).map((ln: any) => ({
    id: toCloudScopedId(ln.id, bizId),
    statement_id: toCloudScopedId(ln.statementId, bizId),
    business_id: bizId,
    bank_account_id: toCloudScopedId(ln.bankAccountId, bizId),
    date: ln.date,
    value_date: ln.valueDate || ln.date,
    description: ln.description || '',
    reference_number: ln.referenceNumber || null,
    debit: Number(ln.debit || 0),
    credit: Number(ln.credit || 0),
    running_balance: ln.runningBalance != null ? Number(ln.runningBalance) : null,
    match_status: ln.matchStatus || 'unmatched',
    matched_voucher_id: ln.matchedVoucherId ? toCloudScopedId(ln.matchedVoucherId, bizId) : null,
    matched_at: ln.matchedAt || null,
  }));
  syncedCounts.bankStatementLines = await chunkedUpsert('bank_statement_lines', stmtLineRows, undefined, 150);

  const recRows = (norm.bankReconciliations || []).map((r: any) => ({
    id: toCloudScopedId(r.id, bizId),
    business_id: bizId,
    bank_account_id: toCloudScopedId(r.bankAccountId, bizId),
    statement_id: r.statementId ? toCloudScopedId(r.statementId, bizId) : null,
    as_of_date: r.asOfDate,
    statement_balance: Number(r.statementBalance || 0),
    book_balance: Number(r.bookBalance || 0),
    unreconciled_deposits: Number(r.unreconciledDeposits || 0),
    unreconciled_withdrawals: Number(r.unreconciledWithdrawals || 0),
    difference: Number(r.difference || 0),
    status: r.status || 'completed',
    reconciled_at: r.reconciledAt || new Date().toISOString(),
  }));
  syncedCounts.bankReconciliations = await chunkedUpsert('bank_reconciliations', recRows);

  const movRows = (norm.stockMovements || []).map((sm: any) => ({
    id: toCloudScopedId(sm.id, bizId),
    business_id: bizId,
    item_id: toCloudScopedId(sm.itemId, bizId),
    warehouse_id: sm.warehouseId ? toCloudScopedId(sm.warehouseId, bizId) : null,
    date: sm.date,
    movement_type: sm.movementType || 'adjustment',
    source_type: sm.sourceType || null,
    source_id: sm.sourceId ? toCloudScopedId(sm.sourceId, bizId) : null,
    quantity_change: Number(sm.quantityChange || 0),
    balance_after: Number(sm.balanceAfter || 0),
    unit_cost: Number(sm.unitCost || 0),
    total_cost: Number(sm.totalCost || 0),
    batch_number: sm.batchNumber || null,
    notes: sm.notes || null,
    created_at: sm.createdAt || new Date().toISOString(),
  }));
  syncedCounts.stockMovements = await chunkedUpsert('stock_movements', movRows, undefined, 150);

  const layerRows = (norm.inventoryLayers || []).map((ly: any) => ({
    id: toCloudScopedId(ly.id, bizId),
    business_id: bizId,
    item_id: toCloudScopedId(ly.itemId, bizId),
    warehouse_id: ly.warehouseId ? toCloudScopedId(ly.warehouseId, bizId) : null,
    date: ly.date,
    source_type: ly.sourceType || 'opening',
    source_id: ly.sourceId ? toCloudScopedId(ly.sourceId, bizId) : null,
    quantity_received: Number(ly.quantityReceived || 0),
    remaining_quantity: Number(ly.remainingQuantity || 0),
    unit_cost: Number(ly.unitCost || 0),
    created_at: ly.createdAt || new Date().toISOString(),
  }));
  syncedCounts.inventoryLayers = await chunkedUpsert('inventory_valuation_layers', layerRows, undefined, 150);

  const transferRows = (norm.stockTransfers || []).map((st: any) => ({
    id: toCloudScopedId(st.id, bizId),
    business_id: bizId,
    transfer_number: st.transferNumber || st.id,
    date: st.date,
    from_warehouse_id: toCloudScopedId(st.fromWarehouseId, bizId),
    to_warehouse_id: toCloudScopedId(st.toWarehouseId, bizId),
    items: st.items || [],
    notes: st.notes || null,
    status: st.status || 'completed',
    created_at: st.createdAt || new Date().toISOString(),
  }));
  syncedCounts.stockTransfers = await chunkedUpsert('stock_transfers', transferRows);

  const adjRows = (norm.stockAdjustments || []).map((sa: any) => ({
    id: toCloudScopedId(sa.id, bizId),
    business_id: bizId,
    adjustment_number: sa.adjustmentNumber || sa.id,
    date: sa.date,
    warehouse_id: toCloudScopedId(sa.warehouseId, bizId),
    item_id: toCloudScopedId(sa.itemId, bizId),
    adjustment_type: sa.adjustmentType || 'increase',
    quantity: Number(sa.quantity || 0),
    reason: sa.reason || 'Opening/Restore Adjustment',
    notes: sa.notes || null,
    created_at: sa.createdAt || new Date().toISOString(),
  }));
  syncedCounts.stockAdjustments = await chunkedUpsert('stock_adjustments', adjRows);

  return {
    success: errors.length === 0,
    businessId: bizId,
    syncedCounts,
    errors,
  };
}
