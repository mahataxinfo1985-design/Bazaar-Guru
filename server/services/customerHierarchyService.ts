import crypto from 'crypto';
import { getSupabaseAdmin } from '../lib/supabaseAdmin';
import {
  CustomerBranch,
  CustomerGroup,
  CustomerGroupMember,
  DuplicateAndNameLinkedReport,
  DuplicatePartyGroup,
  GstRegistrationStatus,
  HierarchicalParty,
  HierarchyMigrationPreview,
  NameLinkedRecordIssue,
  PartyContact,
  PartyCreditPolicy,
  PartyGstRegistration,
  PartyHierarchyKind,
  PartyStatus,
} from '../../src/types/hierarchy';
import { Invoice } from '../../src/types';
import { JournalEntry, PaymentVoucher } from '../../src/types/accounting';
import { ChequeRecord } from '../../src/types/banking';
import {
  HierarchicalLedgerResult,
  HierarchicalOutstandingSummary,
  LedgerScopeMode,
  buildHierarchicalLedger,
  computeHierarchicalOutstanding,
} from '../../src/services/accounting/hierarchicalLedger';
import { GSTRegistrationType } from '../../src/types/workspace';
import { GST_STATE_CODES } from '../../src/services/gst/gstConstants';
import { validateGstinDetails } from '../../packages/validation/index';

export const GST_STATE_CODE_MAP: Readonly<Record<string, string>> = Object.fromEntries(
  GST_STATE_CODES.map((s) => [s.code, s.name])
);

const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const PIN_REGEX = /^[1-9][0-9]{5}$/;

export class CustomerHierarchyError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(message: string, code: string, statusCode = 400, details?: unknown) {
    super(message);
    this.name = 'CustomerHierarchyError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export interface GstinFormatCheckResult {
  valid: boolean;
  gstin: string;
  stateCode?: string;
  stateName?: string;
  pan?: string;
  checksumValid?: boolean;
  checksumWarning?: string;
  expectedCheckDigit?: string;
  validationStatus?: 'empty' | 'format_and_checksum_validated' | 'format_only_checksum_mismatch' | 'invalid';
  error?: string;
  governmentVerified: false; // Honest boundary: no live GSTN verification API configured
}

export function validateGstinFormat(
  rawGstin: string,
  options?: { strictChecksum?: boolean }
): GstinFormatCheckResult {
  const details = validateGstinDetails(rawGstin, {
    required: true,
    strictChecksum: Boolean(options?.strictChecksum),
  });
  return {
    valid: details.valid,
    gstin: details.gstin,
    stateCode: details.stateCode,
    stateName: details.stateName,
    pan: details.pan,
    checksumValid: details.checksumValid,
    checksumWarning: details.checksumWarning,
    expectedCheckDigit: details.expectedCheckDigit,
    validationStatus: details.validationStatus,
    error: details.error,
    governmentVerified: false,
  };
}

export interface CustomerSummaryItem {
  party: HierarchicalParty;
  parentName?: string;
  childCount: number;
  groupIds: string[];
  groupNames: string[];
  branchCount: number;
  gstRegistrationCount: number;
  contactCount: number;
}

export interface CustomerDetailBundle {
  party: HierarchicalParty;
  parent: HierarchicalParty | null;
  children: HierarchicalParty[];
  groups: CustomerGroup[];
  branches: CustomerBranch[];
  gstRegistrations: PartyGstRegistration[];
  contacts: PartyContact[];
}

export interface CustomerWorkspaceBundle extends CustomerDetailBundle {
  invoices: Invoice[];
  paymentVouchers: PaymentVoucher[];
  ledger: HierarchicalLedgerResult;
  outstandingSummary: HierarchicalOutstandingSummary;
  appliedFilter: {
    scope: LedgerScopeMode;
    branchId: string | null;
    gstRegistrationId: string | null;
    financialYear?: string;
    asOfDate?: string;
  };
}

export interface CustomerHierarchyImportRow {
  id?: string;
  name: string;
  legalName?: string;
  displayName?: string;
  type?: 'customer' | 'supplier';
  dualRole?: boolean;
  phone: string;
  email?: string;
  billingAddress: string;
  shippingAddress?: string;
  state: string;
  gstin?: string;
  pan?: string;
  registrationType?: GSTRegistrationType;
  parentPartyId?: string | null;
  parentPartyName?: string | null;
  groupNames?: string[];
  branches?: Array<Partial<CustomerBranch>>;
  gstRegistrations?: Array<Partial<PartyGstRegistration>>;
  contacts?: Array<Partial<PartyContact>>;
}

export interface CustomerHierarchyStore {
  listParties(businessId: string): Promise<HierarchicalParty[]>;
  getParty(businessId: string, partyId: string): Promise<HierarchicalParty | null>;
  createParty(businessId: string, party: HierarchicalParty): Promise<HierarchicalParty>;
  updateParty(
    businessId: string,
    partyId: string,
    patch: Partial<HierarchicalParty>
  ): Promise<HierarchicalParty>;
  deleteParty(businessId: string, partyId: string): Promise<void>;
  countPartyInvoices(businessId: string, partyId: string): Promise<number>;
  countBranchInvoices(businessId: string, branchId: string): Promise<number>;

  listGroups(businessId: string): Promise<CustomerGroup[]>;
  getGroup(businessId: string, groupId: string): Promise<CustomerGroup | null>;
  createGroup(businessId: string, group: CustomerGroup): Promise<CustomerGroup>;
  updateGroup(
    businessId: string,
    groupId: string,
    patch: Partial<CustomerGroup>
  ): Promise<CustomerGroup>;

  listGroupMembers(businessId: string): Promise<CustomerGroupMember[]>;
  addGroupMember(businessId: string, groupId: string, partyId: string): Promise<CustomerGroupMember>;
  removeGroupMember(businessId: string, groupId: string, partyId: string): Promise<void>;

  listBranches(businessId: string, partyId?: string): Promise<CustomerBranch[]>;
  getBranch(businessId: string, branchId: string): Promise<CustomerBranch | null>;
  createBranch(businessId: string, branch: CustomerBranch): Promise<CustomerBranch>;
  updateBranch(
    businessId: string,
    branchId: string,
    patch: Partial<CustomerBranch>
  ): Promise<CustomerBranch>;

  listGstRegistrations(businessId: string, partyId?: string): Promise<PartyGstRegistration[]>;
  findGstRegistrationByGstin(
    businessId: string,
    gstin: string
  ): Promise<PartyGstRegistration | null>;
  getGstRegistration(businessId: string, regId: string): Promise<PartyGstRegistration | null>;
  createGstRegistration(
    businessId: string,
    reg: PartyGstRegistration
  ): Promise<PartyGstRegistration>;
  updateGstRegistration(
    businessId: string,
    regId: string,
    patch: Partial<PartyGstRegistration>
  ): Promise<PartyGstRegistration>;

  listContacts(businessId: string, partyId?: string): Promise<PartyContact[]>;
  getContact(businessId: string, contactId: string): Promise<PartyContact | null>;
  createContact(businessId: string, contact: PartyContact): Promise<PartyContact>;
  updateContact(
    businessId: string,
    contactId: string,
    patch: Partial<PartyContact>
  ): Promise<PartyContact>;

  // Optional workspace financial queries (strictly filtered by business_id + party_id)
  listInvoices?(businessId: string, partyId?: string): Promise<Invoice[]>;
  listPaymentVouchers?(businessId: string, partyId?: string): Promise<PaymentVoucher[]>;
  listJournalEntries?(businessId: string): Promise<JournalEntry[]>;
  listChequeRecords?(businessId: string): Promise<ChequeRecord[]>;
}

function mapPartyRow(row: any): HierarchicalParty {
  return {
    id: String(row.id),
    businessId: row.business_id ? String(row.business_id) : undefined,
    parentPartyId: row.parent_party_id ? String(row.parent_party_id) : null,
    name: String(row.name || ''),
    legalName: row.legal_name ? String(row.legal_name) : undefined,
    displayName: row.display_name ? String(row.display_name) : undefined,
    partyKind: (row.party_kind as PartyHierarchyKind) || (row.parent_party_id ? 'child_entity' : 'standalone'),
    type: row.type === 'supplier' ? 'supplier' : 'customer',
    dualRole: Boolean(row.dual_role),
    registrationType: (row.registration_type as GSTRegistrationType) || 'regular',
    gstin: row.gstin ? String(row.gstin) : undefined,
    pan: row.pan ? String(row.pan) : undefined,
    phone: String(row.phone || ''),
    email: row.email ? String(row.email) : undefined,
    billingAddress: String(row.billing_address || ''),
    shippingAddress: row.shipping_address ? String(row.shipping_address) : undefined,
    state: String(row.state || 'Maharashtra'),
    outstandingBalance: Number(row.outstanding_balance ?? 0),
    openingBalance: row.opening_balance !== undefined && row.opening_balance !== null ? Number(row.opening_balance) : undefined,
    openingBalanceType: row.opening_balance_type === 'credit' ? 'credit' : 'debit',
    creditLimit: row.credit_limit !== undefined && row.credit_limit !== null ? Number(row.credit_limit) : undefined,
    creditPeriodDays: row.credit_period_days !== undefined && row.credit_period_days !== null ? Number(row.credit_period_days) : undefined,
    creditPolicy: (row.credit_policy as PartyCreditPolicy) || undefined,
    status: (row.status as PartyStatus) || (row.is_active === false ? 'inactive' : 'active'),
    isActive: row.status ? row.status !== 'inactive' : row.is_active !== false,
    createdAt: row.created_at ? String(row.created_at) : undefined,
    updatedAt: row.updated_at ? String(row.updated_at) : undefined,
  };
}

function mapGroupRow(row: any): CustomerGroup {
  return {
    id: String(row.id),
    businessId: String(row.business_id),
    name: String(row.name),
    description: row.description ? String(row.description) : undefined,
    status: row.status === 'inactive' ? 'inactive' : 'active',
    createdAt: row.created_at ? String(row.created_at) : undefined,
    updatedAt: row.updated_at ? String(row.updated_at) : undefined,
  };
}

function mapBranchRow(row: any): CustomerBranch {
  return {
    id: String(row.id),
    businessId: String(row.business_id),
    partyId: String(row.party_id),
    branchName: String(row.branch_name),
    branchCode: row.branch_code ? String(row.branch_code) : undefined,
    address: String(row.address || ''),
    city: row.city ? String(row.city) : undefined,
    state: String(row.state || ''),
    pincode: row.pincode ? String(row.pincode) : undefined,
    phone: row.phone ? String(row.phone) : undefined,
    email: row.email ? String(row.email) : undefined,
    creditLimit: row.credit_limit !== undefined && row.credit_limit !== null ? Number(row.credit_limit) : undefined,
    isDefault: Boolean(row.is_default),
    isActive: row.is_active !== false,
    createdAt: row.created_at ? String(row.created_at) : undefined,
    updatedAt: row.updated_at ? String(row.updated_at) : undefined,
  };
}

function mapGstRegRow(row: any): PartyGstRegistration {
  return {
    id: String(row.id),
    businessId: String(row.business_id),
    partyId: String(row.party_id),
    branchId: row.branch_id ? String(row.branch_id) : null,
    gstin: String(row.gstin),
    legalName: row.legal_name ? String(row.legal_name) : undefined,
    tradeName: row.trade_name ? String(row.trade_name) : undefined,
    registrationType: row.registration_type || 'regular',
    stateCode: String(row.state_code),
    status: (row.status as GstRegistrationStatus) || 'active',
    effectiveFrom: row.effective_from ? String(row.effective_from) : null,
    effectiveTo: row.effective_to ? String(row.effective_to) : null,
    isPrimary: Boolean(row.is_primary),
    createdAt: row.created_at ? String(row.created_at) : undefined,
    updatedAt: row.updated_at ? String(row.updated_at) : undefined,
  };
}

function mapContactRow(row: any): PartyContact {
  return {
    id: String(row.id),
    businessId: String(row.business_id),
    partyId: String(row.party_id),
    branchId: row.branch_id ? String(row.branch_id) : null,
    contactName: String(row.contact_name),
    designation: row.designation ? String(row.designation) : undefined,
    email: row.email ? String(row.email) : undefined,
    phone: row.phone ? String(row.phone) : undefined,
    alternatePhone: row.alternate_phone ? String(row.alternate_phone) : undefined,
    isPrimary: Boolean(row.is_primary),
    isActive: row.is_active !== false,
    createdAt: row.created_at ? String(row.created_at) : undefined,
    updatedAt: row.updated_at ? String(row.updated_at) : undefined,
  };
}

export class SupabaseCustomerHierarchyStore implements CustomerHierarchyStore {
  public async listParties(businessId: string): Promise<HierarchicalParty[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('parties')
      .select('*')
      .eq('business_id', businessId)
      .order('name', { ascending: true });
    if (error) throw new Error(error.message);
    return (data || []).map(mapPartyRow);
  }

  public async getParty(businessId: string, partyId: string): Promise<HierarchicalParty | null> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('parties')
      .select('*')
      .eq('business_id', businessId)
      .eq('id', partyId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data ? mapPartyRow(data) : null;
  }

  public async createParty(businessId: string, party: HierarchicalParty): Promise<HierarchicalParty> {
    const admin = getSupabaseAdmin();
    const payload = {
      id: party.id,
      business_id: businessId,
      parent_party_id: party.parentPartyId ?? null,
      name: party.name,
      legal_name: party.legalName || null,
      display_name: party.displayName || null,
      party_kind: party.partyKind || 'standalone',
      type: party.type,
      dual_role: Boolean(party.dualRole),
      registration_type: party.registrationType || 'regular',
      gstin: party.gstin || null,
      pan: party.pan || null,
      phone: party.phone,
      email: party.email || null,
      billing_address: party.billingAddress,
      shipping_address: party.shippingAddress || null,
      state: party.state,
      outstanding_balance: party.outstandingBalance ?? 0,
      opening_balance: party.openingBalance ?? 0,
      opening_balance_type: party.openingBalanceType || 'debit',
      status: party.status || 'active',
    };
    const { data, error } = await admin.from('parties').insert(payload).select('*').single();
    if (error) throw new Error(error.message);
    return mapPartyRow(data);
  }

  public async updateParty(
    businessId: string,
    partyId: string,
    patch: Partial<HierarchicalParty>
  ): Promise<HierarchicalParty> {
    const admin = getSupabaseAdmin();
    const dbPatch: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (patch.parentPartyId !== undefined) dbPatch.parent_party_id = patch.parentPartyId;
    if (patch.name !== undefined) dbPatch.name = patch.name;
    if (patch.legalName !== undefined) dbPatch.legal_name = patch.legalName || null;
    if (patch.displayName !== undefined) dbPatch.display_name = patch.displayName || null;
    if (patch.partyKind !== undefined) dbPatch.party_kind = patch.partyKind;
    if (patch.type !== undefined) dbPatch.type = patch.type;
    if (patch.dualRole !== undefined) dbPatch.dual_role = patch.dualRole;
    if (patch.registrationType !== undefined) dbPatch.registration_type = patch.registrationType;
    if (patch.gstin !== undefined) dbPatch.gstin = patch.gstin || null;
    if (patch.pan !== undefined) dbPatch.pan = patch.pan || null;
    if (patch.phone !== undefined) dbPatch.phone = patch.phone;
    if (patch.email !== undefined) dbPatch.email = patch.email || null;
    if (patch.billingAddress !== undefined) dbPatch.billing_address = patch.billingAddress;
    if (patch.shippingAddress !== undefined) dbPatch.shipping_address = patch.shippingAddress || null;
    if (patch.state !== undefined) dbPatch.state = patch.state;
    if (patch.status !== undefined) dbPatch.status = patch.status;

    const { data, error } = await admin
      .from('parties')
      .update(dbPatch)
      .eq('business_id', businessId)
      .eq('id', partyId)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return mapPartyRow(data);
  }

  public async deleteParty(businessId: string, partyId: string): Promise<void> {
    const admin = getSupabaseAdmin();
    const { error } = await admin
      .from('parties')
      .delete()
      .eq('business_id', businessId)
      .eq('id', partyId);
    if (error) throw new Error(error.message);
  }

  public async countPartyInvoices(businessId: string, partyId: string): Promise<number> {
    const admin = getSupabaseAdmin();
    const { count, error } = await admin
      .from('invoices')
      .select('id', { count: 'exact', head: true })
      .eq('business_id', businessId)
      .eq('party_id', partyId);
    if (error) throw new Error(error.message);
    return Number(count || 0);
  }

  public async countBranchInvoices(businessId: string, branchId: string): Promise<number> {
    const admin = getSupabaseAdmin();
    const { count, error } = await admin
      .from('invoices')
      .select('id', { count: 'exact', head: true })
      .eq('business_id', businessId)
      .eq('branch_id', branchId);
    if (error) {
      // Phase 6 adds branch_id column to invoices; before Phase 6 migration runs, gracefully treat as 0
      if (String(error.message).includes('branch_id')) return 0;
      throw new Error(error.message);
    }
    return Number(count || 0);
  }

  public async listGroups(businessId: string): Promise<CustomerGroup[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('customer_groups')
      .select('*')
      .eq('business_id', businessId)
      .order('name', { ascending: true });
    if (error) throw new Error(error.message);
    return (data || []).map(mapGroupRow);
  }

  public async getGroup(businessId: string, groupId: string): Promise<CustomerGroup | null> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('customer_groups')
      .select('*')
      .eq('business_id', businessId)
      .eq('id', groupId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data ? mapGroupRow(data) : null;
  }

  public async createGroup(businessId: string, group: CustomerGroup): Promise<CustomerGroup> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('customer_groups')
      .insert({
        id: group.id,
        business_id: businessId,
        name: group.name,
        description: group.description || null,
        status: group.status,
      })
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return mapGroupRow(data);
  }

  public async updateGroup(
    businessId: string,
    groupId: string,
    patch: Partial<CustomerGroup>
  ): Promise<CustomerGroup> {
    const admin = getSupabaseAdmin();
    const dbPatch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (patch.name !== undefined) dbPatch.name = patch.name;
    if (patch.description !== undefined) dbPatch.description = patch.description || null;
    if (patch.status !== undefined) dbPatch.status = patch.status;
    const { data, error } = await admin
      .from('customer_groups')
      .update(dbPatch)
      .eq('business_id', businessId)
      .eq('id', groupId)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return mapGroupRow(data);
  }

  public async listGroupMembers(businessId: string): Promise<CustomerGroupMember[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('customer_group_members')
      .select('*')
      .eq('business_id', businessId);
    if (error) throw new Error(error.message);
    return (data || []).map((r: any) => ({
      id: String(r.id),
      businessId: String(r.business_id),
      groupId: String(r.group_id),
      partyId: String(r.party_id),
      createdAt: r.created_at ? String(r.created_at) : undefined,
    }));
  }

  public async addGroupMember(
    businessId: string,
    groupId: string,
    partyId: string
  ): Promise<CustomerGroupMember> {
    const admin = getSupabaseAdmin();
    const id = `cgm_${crypto.randomUUID()}`;
    const { data, error } = await admin
      .from('customer_group_members')
      .insert({
        id,
        business_id: businessId,
        group_id: groupId,
        party_id: partyId,
      })
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return {
      id: String(data.id),
      businessId: String(data.business_id),
      groupId: String(data.group_id),
      partyId: String(data.party_id),
      createdAt: data.created_at ? String(data.created_at) : undefined,
    };
  }

  public async removeGroupMember(
    businessId: string,
    groupId: string,
    partyId: string
  ): Promise<void> {
    const admin = getSupabaseAdmin();
    const { error } = await admin
      .from('customer_group_members')
      .delete()
      .eq('business_id', businessId)
      .eq('group_id', groupId)
      .eq('party_id', partyId);
    if (error) throw new Error(error.message);
  }

  public async listBranches(businessId: string, partyId?: string): Promise<CustomerBranch[]> {
    const admin = getSupabaseAdmin();
    let q = admin.from('customer_branches').select('*').eq('business_id', businessId);
    if (partyId) q = q.eq('party_id', partyId);
    const { data, error } = await q.order('branch_name', { ascending: true });
    if (error) throw new Error(error.message);
    return (data || []).map(mapBranchRow);
  }

  public async getBranch(businessId: string, branchId: string): Promise<CustomerBranch | null> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('customer_branches')
      .select('*')
      .eq('business_id', businessId)
      .eq('id', branchId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data ? mapBranchRow(data) : null;
  }

  public async createBranch(businessId: string, branch: CustomerBranch): Promise<CustomerBranch> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('customer_branches')
      .insert({
        id: branch.id,
        business_id: businessId,
        party_id: branch.partyId,
        branch_name: branch.branchName,
        branch_code: branch.branchCode || null,
        address: branch.address,
        city: branch.city || null,
        state: branch.state,
        pincode: branch.pincode || null,
        phone: branch.phone || null,
        email: branch.email || null,
        is_default: branch.isDefault,
        is_active: branch.isActive,
      })
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return mapBranchRow(data);
  }

  public async updateBranch(
    businessId: string,
    branchId: string,
    patch: Partial<CustomerBranch>
  ): Promise<CustomerBranch> {
    const admin = getSupabaseAdmin();
    const dbPatch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (patch.branchName !== undefined) dbPatch.branch_name = patch.branchName;
    if (patch.branchCode !== undefined) dbPatch.branch_code = patch.branchCode || null;
    if (patch.address !== undefined) dbPatch.address = patch.address;
    if (patch.city !== undefined) dbPatch.city = patch.city || null;
    if (patch.state !== undefined) dbPatch.state = patch.state;
    if (patch.pincode !== undefined) dbPatch.pincode = patch.pincode || null;
    if (patch.phone !== undefined) dbPatch.phone = patch.phone || null;
    if (patch.email !== undefined) dbPatch.email = patch.email || null;
    if (patch.isDefault !== undefined) dbPatch.is_default = patch.isDefault;
    if (patch.isActive !== undefined) dbPatch.is_active = patch.isActive;
    const { data, error } = await admin
      .from('customer_branches')
      .update(dbPatch)
      .eq('business_id', businessId)
      .eq('id', branchId)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return mapBranchRow(data);
  }

  public async listGstRegistrations(
    businessId: string,
    partyId?: string
  ): Promise<PartyGstRegistration[]> {
    const admin = getSupabaseAdmin();
    let q = admin.from('party_gst_registrations').select('*').eq('business_id', businessId);
    if (partyId) q = q.eq('party_id', partyId);
    const { data, error } = await q.order('is_primary', { ascending: false });
    if (error) throw new Error(error.message);
    return (data || []).map(mapGstRegRow);
  }

  public async findGstRegistrationByGstin(
    businessId: string,
    gstin: string
  ): Promise<PartyGstRegistration | null> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('party_gst_registrations')
      .select('*')
      .eq('business_id', businessId)
      .eq('gstin', gstin.trim().toUpperCase())
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data ? mapGstRegRow(data) : null;
  }

  public async getGstRegistration(
    businessId: string,
    regId: string
  ): Promise<PartyGstRegistration | null> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('party_gst_registrations')
      .select('*')
      .eq('business_id', businessId)
      .eq('id', regId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data ? mapGstRegRow(data) : null;
  }

  public async createGstRegistration(
    businessId: string,
    reg: PartyGstRegistration
  ): Promise<PartyGstRegistration> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('party_gst_registrations')
      .insert({
        id: reg.id,
        business_id: businessId,
        party_id: reg.partyId,
        branch_id: reg.branchId || null,
        gstin: reg.gstin,
        legal_name: reg.legalName || null,
        trade_name: reg.tradeName || null,
        registration_type: reg.registrationType,
        state_code: reg.stateCode,
        status: reg.status,
        effective_from: reg.effectiveFrom || null,
        effective_to: reg.effectiveTo || null,
        is_primary: reg.isPrimary,
      })
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return mapGstRegRow(data);
  }

  public async updateGstRegistration(
    businessId: string,
    regId: string,
    patch: Partial<PartyGstRegistration>
  ): Promise<PartyGstRegistration> {
    const admin = getSupabaseAdmin();
    const dbPatch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (patch.branchId !== undefined) dbPatch.branch_id = patch.branchId || null;
    if (patch.legalName !== undefined) dbPatch.legal_name = patch.legalName || null;
    if (patch.tradeName !== undefined) dbPatch.trade_name = patch.tradeName || null;
    if (patch.registrationType !== undefined) dbPatch.registration_type = patch.registrationType;
    if (patch.status !== undefined) dbPatch.status = patch.status;
    if (patch.effectiveFrom !== undefined) dbPatch.effective_from = patch.effectiveFrom || null;
    if (patch.effectiveTo !== undefined) dbPatch.effective_to = patch.effectiveTo || null;
    if (patch.isPrimary !== undefined) dbPatch.is_primary = patch.isPrimary;
    const { data, error } = await admin
      .from('party_gst_registrations')
      .update(dbPatch)
      .eq('business_id', businessId)
      .eq('id', regId)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return mapGstRegRow(data);
  }

  public async listContacts(businessId: string, partyId?: string): Promise<PartyContact[]> {
    const admin = getSupabaseAdmin();
    let q = admin.from('party_contacts').select('*').eq('business_id', businessId);
    if (partyId) q = q.eq('party_id', partyId);
    const { data, error } = await q.order('is_primary', { ascending: false });
    if (error) throw new Error(error.message);
    return (data || []).map(mapContactRow);
  }

  public async getContact(businessId: string, contactId: string): Promise<PartyContact | null> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('party_contacts')
      .select('*')
      .eq('business_id', businessId)
      .eq('id', contactId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data ? mapContactRow(data) : null;
  }

  public async createContact(businessId: string, contact: PartyContact): Promise<PartyContact> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('party_contacts')
      .insert({
        id: contact.id,
        business_id: businessId,
        party_id: contact.partyId,
        branch_id: contact.branchId || null,
        contact_name: contact.contactName,
        designation: contact.designation || null,
        email: contact.email || null,
        phone: contact.phone || null,
        alternate_phone: contact.alternatePhone || null,
        is_primary: contact.isPrimary,
        is_active: contact.isActive,
      })
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return mapContactRow(data);
  }

  public async updateContact(
    businessId: string,
    contactId: string,
    patch: Partial<PartyContact>
  ): Promise<PartyContact> {
    const admin = getSupabaseAdmin();
    const dbPatch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (patch.branchId !== undefined) dbPatch.branch_id = patch.branchId || null;
    if (patch.contactName !== undefined) dbPatch.contact_name = patch.contactName;
    if (patch.designation !== undefined) dbPatch.designation = patch.designation || null;
    if (patch.email !== undefined) dbPatch.email = patch.email || null;
    if (patch.phone !== undefined) dbPatch.phone = patch.phone || null;
    if (patch.alternatePhone !== undefined) dbPatch.alternate_phone = patch.alternatePhone || null;
    if (patch.isPrimary !== undefined) dbPatch.is_primary = patch.isPrimary;
    if (patch.isActive !== undefined) dbPatch.is_active = patch.isActive;
    const { data, error } = await admin
      .from('party_contacts')
      .update(dbPatch)
      .eq('business_id', businessId)
      .eq('id', contactId)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return mapContactRow(data);
  }

  public async listInvoices(businessId: string, partyId?: string): Promise<Invoice[]> {
    const admin = getSupabaseAdmin();
    let q = admin.from('invoices').select('*, invoice_items(*)').eq('business_id', businessId);
    if (partyId) q = q.eq('party_id', partyId);
    const { data, error } = await q.order('date', { ascending: false });
    if (error) throw new Error(error.message);
    return (data || []).map((r: any) => ({
      id: String(r.id),
      invoiceNumber: String(r.invoice_number),
      type: r.type,
      date: String(r.date),
      dueDate: String(r.due_date || r.date),
      partyId: String(r.party_id || ''),
      partyType: r.party_type || 'customer',
      originalInvoiceId: r.original_invoice_id ? String(r.original_invoice_id) : undefined,
      invoiceMode: r.invoice_mode === 'inventory_linked' ? 'inventory_linked' : r.invoice_mode === 'non_inventory' ? 'non_inventory' : undefined,
      warehouseId: r.warehouse_id ? String(r.warehouse_id) : undefined,
      warehouseName: r.warehouse_name ? String(r.warehouse_name) : undefined,
      items: Array.isArray(r.invoice_items) && r.invoice_items.length > 0
        ? r.invoice_items.map((it: any) => ({
            id: String(it.id),
            itemId: it.item_id || it.id,
            name: String(it.name || ''),
            hsn: String(it.hsn || ''),
            type: it.type || 'goods',
            quantity: Number(it.quantity ?? 0),
            unit: String(it.unit || 'PCS'),
            rate: Number(it.rate ?? 0),
            discount: Number(it.discount ?? 0),
            gstRate: Number(it.gst_rate ?? 0),
            taxableValue: Number(it.taxable_value ?? 0),
            cgstAmount: Number(it.cgst_amount ?? 0),
            sgstAmount: Number(it.sgst_amount ?? 0),
            igstAmount: Number(it.igst_amount ?? 0),
            total: Number(it.total ?? 0),
            taxInclusive: Boolean(it.tax_inclusive),
            entryMode: it.entry_mode || undefined,
            enteredLineTotal: it.entered_line_total !== null && it.entered_line_total !== undefined ? Number(it.entered_line_total) : undefined,
          }))
        : Array.isArray(r.items)
        ? r.items
        : [],
      subtotal: Number(r.subtotal ?? 0),
      discount: Number(r.discount ?? 0),
      taxableAmount: Number(r.taxable_amount ?? 0),
      cgst: Number(r.cgst ?? 0),
      sgst: Number(r.sgst ?? 0),
      igst: Number(r.igst ?? 0),
      cess: Number(r.cess ?? 0),
      roundOff: Number(r.round_off ?? 0),
      grandTotal: Number(r.grand_total ?? 0),
      amountInWords: String(r.amount_in_words || ''),
      paymentMode: r.payment_mode || 'Cash',
      amountReceived: Number(r.amount_received ?? 0),
      balanceDue: Number(r.balance_due ?? 0),
      paymentStatus: r.payment_status || 'Unpaid',
      status: r.status || 'Active',
      deleted: Boolean(r.deleted),
      createdAt: String(r.created_at || ''),
      updatedAt: String(r.updated_at || ''),
      auditTrail: [],
      parentPartyIdSnapshot: r.parent_party_id_snapshot || null,
      branchId: r.branch_id || null,
      gstRegistrationId: r.gst_registration_id || null,
      billedGstinSnapshot: r.billed_gstin_snapshot || undefined,
      billedAddressSnapshot: r.billed_address_snapshot || undefined,
      billedStateSnapshot: r.billed_state_snapshot || undefined,
      financialYear: r.financial_year || undefined,
    }));
  }

  public async listPaymentVouchers(businessId: string, partyId?: string): Promise<PaymentVoucher[]> {
    const admin = getSupabaseAdmin();
    let q = admin.from('payment_vouchers').select('*, payment_allocations(*)').eq('business_id', businessId);
    if (partyId) q = q.eq('party_id', partyId);
    const { data, error } = await q.order('date', { ascending: false });
    if (error) throw new Error(error.message);
    return (data || []).map((r: any) => ({
      id: String(r.id),
      businessId: String(r.business_id),
      voucherNumber: String(r.voucher_number),
      type: r.type,
      partyId: r.party_id ? String(r.party_id) : undefined,
      partyName: r.party_name || undefined,
      branchId: r.branch_id || null,
      gstRegistrationId: r.gst_registration_id || null,
      parentPartyIdSnapshot: r.parent_party_id_snapshot || null,
      date: String(r.date),
      paymentMode: r.payment_mode || 'Cash',
      amount: Number(r.amount ?? 0),
      referenceNumber: r.reference_number || undefined,
      notes: r.notes || undefined,
      allocations: Array.isArray(r.payment_allocations)
        ? r.payment_allocations.map((a: any) => ({
            id: String(a.id),
            invoiceId: String(a.invoice_id),
            invoiceNumber: String(a.invoice_number || ''),
            amount: Number(a.amount ?? 0),
          }))
        : [],
      status: r.status || 'completed',
      createdAt: String(r.created_at || ''),
    }));
  }

  public async listJournalEntries(businessId: string): Promise<JournalEntry[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.from('journal_entries').select('*').eq('business_id', businessId);
    if (error) throw new Error(error.message);
    return (data || []).map((r: any) => ({
      id: String(r.id),
      businessId: String(r.business_id),
      entryNumber: String(r.entry_number || ''),
      date: String(r.date),
      sourceType: r.source_type || 'manual',
      sourceId: r.source_id || undefined,
      partyId: r.party_id || undefined,
      branchId: r.branch_id || null,
      status: r.status || 'posted',
      lines: Array.isArray(r.lines) ? r.lines : [],
      createdAt: String(r.created_at || ''),
    }));
  }

  public async listChequeRecords(businessId: string): Promise<ChequeRecord[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.from('cheque_records').select('*').eq('business_id', businessId);
    if (error) return [];
    return (data || []).map((r: any) => ({
      id: String(r.id),
      direction: r.direction || 'received',
      partyId: String(r.party_id || ''),
      partyName: String(r.party_name || ''),
      invoiceId: r.invoice_id || undefined,
      paymentVoucherId: r.payment_voucher_id || undefined,
      bankAccountId: String(r.bank_account_id || ''),
      bankName: String(r.bank_name || ''),
      chequeNumber: String(r.cheque_number || ''),
      chequeDate: String(r.cheque_date || ''),
      amount: Number(r.amount ?? 0),
      status: r.status || 'in_hand',
      issuedOrReceivedDate: String(r.issued_or_received_date || r.cheque_date || ''),
      clearedDate: r.cleared_date || undefined,
      bounceReason: r.bounce_reason || undefined,
      createdAt: String(r.created_at || ''),
    }));
  }
}

export class CustomerHierarchyService {
  constructor(private readonly store: CustomerHierarchyStore = new SupabaseCustomerHierarchyStore()) {}

  private validateBasicFields(input: Partial<HierarchicalParty>, isCreate: boolean) {
    if (isCreate && (!input.name || !input.name.trim())) {
      throw new CustomerHierarchyError('Customer name is required.', 'VALIDATION_ERROR', 400);
    }
    if (isCreate && (!input.phone || !input.phone.trim())) {
      throw new CustomerHierarchyError('Phone number is required.', 'VALIDATION_ERROR', 400);
    }
    if (input.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email.trim())) {
      throw new CustomerHierarchyError('Invalid email address format.', 'VALIDATION_ERROR', 400);
    }
    if (input.pan && input.pan.trim() && !PAN_REGEX.test(input.pan.trim().toUpperCase())) {
      throw new CustomerHierarchyError('Invalid PAN format (expected 10 characters, e.g. ABCDE1234F).', 'INVALID_PAN', 400);
    }
    if (input.gstin && input.gstin.trim()) {
      const check = validateGstinFormat(input.gstin);
      if (!check.valid) {
        throw new CustomerHierarchyError(check.error || 'Invalid GSTIN format.', 'INVALID_GSTIN', 400);
      }
    }
  }

  private async validateParentAssignment(
    businessId: string,
    partyId: string,
    parentPartyId: string | null
  ): Promise<void> {
    if (!parentPartyId) return;
    if (parentPartyId === partyId) {
      throw new CustomerHierarchyError(
        'A customer cannot be assigned as its own parent.',
        'HIERARCHY_SELF_PARENT',
        400
      );
    }

    const parent = await this.store.getParty(businessId, parentPartyId);
    if (!parent) {
      throw new CustomerHierarchyError(
        'Parent customer was not found in this business.',
        'HIERARCHY_PARENT_NOT_FOUND',
        404
      );
    }

    if (parent.parentPartyId) {
      throw new CustomerHierarchyError(
        'Maximum hierarchy depth is 1 parent level: selected parent is already a child customer.',
        'HIERARCHY_MAX_DEPTH',
        409
      );
    }

    const allParties = await this.store.listParties(businessId);
    const hasChildren = allParties.some((p) => p.parentPartyId === partyId);
    if (hasChildren) {
      throw new CustomerHierarchyError(
        'Cannot assign a parent to a customer that already has child customers (circular/multi-level hierarchy rejected).',
        'HIERARCHY_CYCLE_OR_DEPTH',
        409
      );
    }
  }

  public async listCustomers(
    businessId: string,
    filters?: {
      type?: 'customer' | 'supplier' | 'all';
      groupId?: string;
      status?: PartyStatus | 'all';
      parentPartyId?: string;
    }
  ): Promise<{ items: CustomerSummaryItem[]; groups: CustomerGroup[] }> {
    const [parties, groups, members, branches, regs, contacts] = await Promise.all([
      this.store.listParties(businessId),
      this.store.listGroups(businessId),
      this.store.listGroupMembers(businessId),
      this.store.listBranches(businessId),
      this.store.listGstRegistrations(businessId),
      this.store.listContacts(businessId),
    ]);

    const partyById = new Map(parties.map((p) => [p.id, p]));
    const groupById = new Map(groups.map((g) => [g.id, g]));

    let items: CustomerSummaryItem[] = parties.map((p) => {
      const partyMembers = members.filter((m) => m.partyId === p.id);
      const groupIds = partyMembers.map((m) => m.groupId);
      const groupNames = partyMembers
        .map((m) => groupById.get(m.groupId)?.name)
        .filter((x): x is string => Boolean(x));
      const childCount = parties.filter((c) => c.parentPartyId === p.id).length;
      const parentName = p.parentPartyId ? partyById.get(p.parentPartyId)?.name : undefined;
      return {
        party: p,
        parentName,
        childCount,
        groupIds,
        groupNames,
        branchCount: branches.filter((b) => b.partyId === p.id && b.isActive).length,
        gstRegistrationCount: regs.filter((r) => r.partyId === p.id).length,
        contactCount: contacts.filter((c) => c.partyId === p.id && c.isActive).length,
      };
    });

    if (filters?.type && filters.type !== 'all') {
      items = items.filter((i) => i.party.type === filters.type || i.party.dualRole);
    }
    if (filters?.status && filters.status !== 'all') {
      items = items.filter((i) => (i.party.status || 'active') === filters.status);
    }
    if (filters?.groupId) {
      items = items.filter((i) => i.groupIds.includes(filters.groupId!));
    }
    if (filters?.parentPartyId) {
      items = items.filter((i) => i.party.parentPartyId === filters.parentPartyId);
    }

    return { items, groups };
  }

  public async getCustomerDetail(businessId: string, partyId: string): Promise<CustomerDetailBundle> {
    const party = await this.store.getParty(businessId, partyId);
    if (!party) {
      throw new CustomerHierarchyError('Customer not found.', 'PARTY_NOT_FOUND', 404);
    }

    const [allParties, allGroups, members, branches, gstRegistrations, contacts] = await Promise.all([
      this.store.listParties(businessId),
      this.store.listGroups(businessId),
      this.store.listGroupMembers(businessId),
      this.store.listBranches(businessId, partyId),
      this.store.listGstRegistrations(businessId, partyId),
      this.store.listContacts(businessId, partyId),
    ]);

    const parent = party.parentPartyId
      ? allParties.find((p) => p.id === party.parentPartyId) || null
      : null;
    const children = allParties.filter((p) => p.parentPartyId === partyId);
    const memberGroupIds = new Set(members.filter((m) => m.partyId === partyId).map((m) => m.groupId));
    const groups = allGroups.filter((g) => memberGroupIds.has(g.id));

    return {
      party,
      parent,
      children,
      groups,
      branches,
      gstRegistrations,
      contacts,
    };
  }

  /**
   * Returns a complete Customer Workspace bundle strictly scoped by `businessId` + `partyId`
   * (plus optional `branchId` / `gstRegistrationId`). Never matches or leaks records by party name.
   */
  public async getCustomerWorkspace(
    businessId: string,
    partyId: string,
    options?: {
      scope?: LedgerScopeMode;
      branchId?: string;
      gstRegistrationId?: string;
      financialYear?: string;
      asOfDate?: string;
    }
  ): Promise<CustomerWorkspaceBundle> {
    const detail = await this.getCustomerDetail(businessId, partyId);
    const scope: LedgerScopeMode = options?.branchId
      ? 'branch'
      : options?.scope || 'entity';

    if (options?.branchId) {
      const targetBranch = detail.branches.find((b) => b.id === options.branchId);
      if (!targetBranch || targetBranch.partyId !== partyId) {
        throw new CustomerHierarchyError(
          'Selected branch does not belong to this customer.',
          'BRANCH_PARTY_MISMATCH',
          403
        );
      }
    }

    if (options?.gstRegistrationId) {
      const targetGst = detail.gstRegistrations.find((g) => g.id === options.gstRegistrationId);
      if (!targetGst || targetGst.partyId !== partyId) {
        throw new CustomerHierarchyError(
          'Selected GST registration does not belong to this customer.',
          'GST_REG_PARTY_MISMATCH',
          403
        );
      }
    }

    const [allParties, allBranches, rawInvoices, rawVouchers, journalEntries] = await Promise.all([
      this.store.listParties(businessId),
      this.store.listBranches(businessId),
      this.store.listInvoices
        ? this.store.listInvoices(businessId, scope === 'parent_consolidated' ? undefined : partyId)
        : Promise.resolve([]),
      this.store.listPaymentVouchers
        ? this.store.listPaymentVouchers(businessId, scope === 'parent_consolidated' ? undefined : partyId)
        : Promise.resolve([]),
      this.store.listJournalEntries
        ? this.store.listJournalEntries(businessId)
        : Promise.resolve([]),
    ]);

    const includedPartyIds = new Set<string>(
      scope === 'parent_consolidated'
        ? [partyId, ...detail.children.map((c) => c.id)]
        : [partyId]
    );

    // Strictly ID-scoped filtering (never match by partyName)
    const scopedInvoices = rawInvoices.filter((inv) => {
      if (!inv.partyId || !includedPartyIds.has(inv.partyId)) return false;
      if (options?.branchId && inv.branchId !== options.branchId) return false;
      if (options?.gstRegistrationId && inv.gstRegistrationId !== options.gstRegistrationId) return false;
      return true;
    });

    const scopedVouchers = rawVouchers.filter((v) => {
      if (!v.partyId || !includedPartyIds.has(v.partyId)) return false;
      if (options?.branchId && v.branchId !== options.branchId) return false;
      if (options?.gstRegistrationId && v.gstRegistrationId !== options.gstRegistrationId) return false;
      return true;
    });

    const ledger = buildHierarchicalLedger({
      filter: {
        scope,
        partyId,
        branchId: options?.branchId,
        financialYear: options?.financialYear,
        asOfDate: options?.asOfDate,
      },
      parties: allParties,
      branches: allBranches,
      invoices: scopedInvoices,
      vouchers: scopedVouchers,
      journalEntries,
    });

    const outstandingSummary = computeHierarchicalOutstanding({
      partyId,
      parties: allParties,
      branches: allBranches,
      invoices: rawInvoices.filter(
        (inv) =>
          inv.partyId === partyId ||
          inv.parentPartyIdSnapshot === partyId ||
          detail.children.some((c) => c.id === inv.partyId) ||
          (detail.party.parentPartyId ? inv.partyId === detail.party.parentPartyId : false)
      ),
      vouchers: rawVouchers.filter(
        (v) =>
          v.partyId === partyId ||
          v.parentPartyIdSnapshot === partyId ||
          detail.children.some((c) => c.id === v.partyId) ||
          (detail.party.parentPartyId ? v.partyId === detail.party.parentPartyId : false)
      ),
      journalEntries,
      financialYear: options?.financialYear,
      asOfDate: options?.asOfDate,
    });

    return {
      ...detail,
      invoices: scopedInvoices,
      paymentVouchers: scopedVouchers,
      ledger,
      outstandingSummary,
      appliedFilter: {
        scope,
        branchId: options?.branchId || null,
        gstRegistrationId: options?.gstRegistrationId || null,
        financialYear: options?.financialYear,
        asOfDate: options?.asOfDate,
      },
    };
  }

  public async createCustomer(
    businessId: string,
    input: Partial<HierarchicalParty>
  ): Promise<HierarchicalParty> {
    this.validateBasicFields(input, true);
    const id = input.id?.trim() || `pty_${crypto.randomUUID()}`;
    const parentPartyId = input.parentPartyId ? input.parentPartyId.trim() : null;

    await this.validateParentAssignment(businessId, id, parentPartyId);

    const normalizedGstin = input.gstin?.trim() ? input.gstin.trim().toUpperCase() : undefined;
    if (normalizedGstin) {
      const duplicate = await this.store.findGstRegistrationByGstin(businessId, normalizedGstin);
      if (duplicate) {
        throw new CustomerHierarchyError(
          `GSTIN ${normalizedGstin} is already registered on another customer in this business.`,
          'DUPLICATE_GSTIN',
          409
        );
      }
    }

    const partyKind: PartyHierarchyKind = parentPartyId
      ? 'child_entity'
      : input.partyKind === 'parent_group'
      ? 'parent_group'
      : 'standalone';

    const created = await this.store.createParty(businessId, {
      id,
      businessId,
      parentPartyId,
      name: input.name!.trim(),
      legalName: input.legalName?.trim() || input.name!.trim(),
      displayName: input.displayName?.trim() || input.name!.trim(),
      partyKind,
      type: input.type === 'supplier' ? 'supplier' : 'customer',
      dualRole: Boolean(input.dualRole),
      registrationType: input.registrationType || (normalizedGstin ? 'regular' : 'unregistered'),
      gstin: normalizedGstin,
      pan: input.pan?.trim().toUpperCase() || (normalizedGstin ? normalizedGstin.slice(2, 12) : undefined),
      phone: input.phone!.trim(),
      email: input.email?.trim() || undefined,
      billingAddress: input.billingAddress?.trim() || '',
      shippingAddress: input.shippingAddress?.trim() || undefined,
      state: input.state?.trim() || 'Maharashtra',
      outstandingBalance: Number(input.openingBalance || 0),
      openingBalance: Number(input.openingBalance || 0),
      openingBalanceType: input.openingBalanceType || 'debit',
      status: input.status || 'active',
      isActive: (input.status || 'active') === 'active',
    });

    if (parentPartyId) {
      const parent = await this.store.getParty(businessId, parentPartyId);
      if (parent && parent.partyKind === 'standalone') {
        await this.store.updateParty(businessId, parentPartyId, { partyKind: 'parent_group' });
      }
    }

    if (normalizedGstin) {
      await this.addGstRegistration(businessId, created.id, {
        gstin: normalizedGstin,
        legalName: created.legalName,
        tradeName: created.displayName,
        registrationType: created.registrationType || 'regular',
        status: 'active',
        isPrimary: true,
      });
    }

    return created;
  }

  public async updateCustomer(
    businessId: string,
    partyId: string,
    patch: Partial<HierarchicalParty>
  ): Promise<HierarchicalParty> {
    const existing = await this.store.getParty(businessId, partyId);
    if (!existing) {
      throw new CustomerHierarchyError('Customer not found.', 'PARTY_NOT_FOUND', 404);
    }
    this.validateBasicFields(patch, false);

    if (patch.parentPartyId !== undefined && patch.parentPartyId !== existing.parentPartyId) {
      await this.validateParentAssignment(businessId, partyId, patch.parentPartyId || null);
    }

    const updated = await this.store.updateParty(businessId, partyId, {
      ...patch,
      gstin: patch.gstin !== undefined ? patch.gstin.trim().toUpperCase() || undefined : undefined,
      pan: patch.pan !== undefined ? patch.pan.trim().toUpperCase() || undefined : undefined,
    });

    if (patch.parentPartyId) {
      const parent = await this.store.getParty(businessId, patch.parentPartyId);
      if (parent && parent.partyKind === 'standalone') {
        await this.store.updateParty(businessId, parent.id, { partyKind: 'parent_group' });
      }
    }

    return updated;
  }

  public async assignParentCustomer(
    businessId: string,
    partyId: string,
    parentPartyId: string
  ): Promise<HierarchicalParty> {
    return this.updateCustomer(businessId, partyId, {
      parentPartyId,
      partyKind: 'child_entity',
    });
  }

  public async removeParentRelationship(businessId: string, partyId: string): Promise<HierarchicalParty> {
    const existing = await this.store.getParty(businessId, partyId);
    if (!existing) {
      throw new CustomerHierarchyError('Customer not found.', 'PARTY_NOT_FOUND', 404);
    }
    return this.store.updateParty(businessId, partyId, {
      parentPartyId: null,
      partyKind: 'standalone',
    });
  }

  public async listChildCustomers(businessId: string, parentPartyId: string): Promise<HierarchicalParty[]> {
    const parent = await this.store.getParty(businessId, parentPartyId);
    if (!parent) {
      throw new CustomerHierarchyError('Parent customer not found.', 'PARTY_NOT_FOUND', 404);
    }
    const all = await this.store.listParties(businessId);
    return all.filter((p) => p.parentPartyId === parentPartyId);
  }

  public async deleteOrDeactivateCustomer(
    businessId: string,
    partyId: string,
    mode: 'deactivate' | 'delete' = 'deactivate'
  ): Promise<{ action: 'deactivated' | 'deleted' }> {
    const party = await this.store.getParty(businessId, partyId);
    if (!party) {
      throw new CustomerHierarchyError('Customer not found.', 'PARTY_NOT_FOUND', 404);
    }

    const children = (await this.store.listParties(businessId)).filter(
      (p) => p.parentPartyId === partyId
    );

    if (mode === 'delete') {
      if (children.length > 0) {
        throw new CustomerHierarchyError(
          `Cannot delete customer because it has ${children.length} linked child customer(s). Remove or reassign child links first.`,
          'PARENT_HAS_CHILDREN',
          409
        );
      }
      const invoiceCount = await this.store.countPartyInvoices(businessId, partyId);
      if (invoiceCount > 0) {
        throw new CustomerHierarchyError(
          `Cannot delete customer with ${invoiceCount} existing invoice(s); deactivate the customer instead.`,
          'PARTY_HAS_TRANSACTIONS',
          409
        );
      }
      await this.store.deleteParty(businessId, partyId);
      return { action: 'deleted' };
    }

    await this.store.updateParty(businessId, partyId, { status: 'inactive' });
    return { action: 'deactivated' };
  }

  // ---- Customer Groups ----

  public async listGroups(businessId: string): Promise<CustomerGroup[]> {
    return this.store.listGroups(businessId);
  }

  public async createGroup(
    businessId: string,
    input: { name: string; description?: string; status?: 'active' | 'inactive' }
  ): Promise<CustomerGroup> {
    if (!input.name || !input.name.trim()) {
      throw new CustomerHierarchyError('Customer group name is required.', 'VALIDATION_ERROR', 400);
    }
    const existing = await this.store.listGroups(businessId);
    if (existing.some((g) => g.name.trim().toLowerCase() === input.name.trim().toLowerCase())) {
      throw new CustomerHierarchyError('A customer group with this name already exists.', 'DUPLICATE_GROUP', 409);
    }
    return this.store.createGroup(businessId, {
      id: `grp_${crypto.randomUUID()}`,
      businessId,
      name: input.name.trim(),
      description: input.description?.trim() || undefined,
      status: input.status === 'inactive' ? 'inactive' : 'active',
    });
  }

  public async updateGroup(
    businessId: string,
    groupId: string,
    patch: { name?: string; description?: string; status?: 'active' | 'inactive' }
  ): Promise<CustomerGroup> {
    const group = await this.store.getGroup(businessId, groupId);
    if (!group) {
      throw new CustomerHierarchyError('Customer group not found.', 'GROUP_NOT_FOUND', 404);
    }
    return this.store.updateGroup(businessId, groupId, {
      name: patch.name?.trim(),
      description: patch.description?.trim(),
      status: patch.status,
    });
  }

  public async assignCustomerToGroup(
    businessId: string,
    groupId: string,
    partyId: string
  ): Promise<CustomerGroupMember> {
    const [group, party, members] = await Promise.all([
      this.store.getGroup(businessId, groupId),
      this.store.getParty(businessId, partyId),
      this.store.listGroupMembers(businessId),
    ]);
    if (!group) {
      throw new CustomerHierarchyError('Customer group not found.', 'GROUP_NOT_FOUND', 404);
    }
    if (!party) {
      throw new CustomerHierarchyError('Customer not found.', 'PARTY_NOT_FOUND', 404);
    }
    const duplicate = members.find((m) => m.groupId === groupId && m.partyId === partyId);
    if (duplicate) {
      return duplicate;
    }
    return this.store.addGroupMember(businessId, groupId, partyId);
  }

  public async removeCustomerFromGroup(
    businessId: string,
    groupId: string,
    partyId: string
  ): Promise<void> {
    await this.store.removeGroupMember(businessId, groupId, partyId);
  }

  // ---- Branches ----

  public async listBranches(businessId: string, partyId: string): Promise<CustomerBranch[]> {
    const party = await this.store.getParty(businessId, partyId);
    if (!party) throw new CustomerHierarchyError('Customer not found.', 'PARTY_NOT_FOUND', 404);
    return this.store.listBranches(businessId, partyId);
  }

  public async createBranch(
    businessId: string,
    partyId: string,
    input: Partial<CustomerBranch>
  ): Promise<CustomerBranch> {
    const party = await this.store.getParty(businessId, partyId);
    if (!party) throw new CustomerHierarchyError('Customer not found.', 'PARTY_NOT_FOUND', 404);
    if (!input.branchName || !input.branchName.trim()) {
      throw new CustomerHierarchyError('Branch name is required.', 'VALIDATION_ERROR', 400);
    }
    if (!input.state || !input.state.trim()) {
      throw new CustomerHierarchyError('Branch state is required.', 'VALIDATION_ERROR', 400);
    }
    if (input.pincode && input.pincode.trim() && !PIN_REGEX.test(input.pincode.trim())) {
      throw new CustomerHierarchyError('Invalid 6-digit PIN code.', 'INVALID_PINCODE', 400);
    }

    const existingBranches = await this.store.listBranches(businessId, partyId);
    if (input.branchCode?.trim()) {
      const dupCode = existingBranches.find(
        (b) => (b.branchCode || '').toUpperCase() === input.branchCode!.trim().toUpperCase()
      );
      if (dupCode) {
        throw new CustomerHierarchyError('Branch code already exists for this customer.', 'DUPLICATE_BRANCH_CODE', 409);
      }
    }

    if (input.isDefault) {
      for (const b of existingBranches.filter((x) => x.isDefault)) {
        await this.store.updateBranch(businessId, b.id, { isDefault: false });
      }
    }

    return this.store.createBranch(businessId, {
      id: input.id?.trim() || `br_${crypto.randomUUID()}`,
      businessId,
      partyId,
      branchName: input.branchName.trim(),
      branchCode: input.branchCode?.trim() || undefined,
      address: input.address?.trim() || '',
      city: input.city?.trim() || undefined,
      state: input.state.trim(),
      pincode: input.pincode?.trim() || undefined,
      phone: input.phone?.trim() || undefined,
      email: input.email?.trim() || undefined,
      creditLimit: input.creditLimit !== undefined ? Number(input.creditLimit) : undefined,
      isDefault: Boolean(input.isDefault ?? existingBranches.length === 0),
      isActive: input.isActive !== false,
    });
  }

  public async updateBranch(
    businessId: string,
    partyId: string,
    branchId: string,
    patch: Partial<CustomerBranch>
  ): Promise<CustomerBranch> {
    const branch = await this.store.getBranch(businessId, branchId);
    if (!branch || branch.partyId !== partyId) {
      throw new CustomerHierarchyError('Branch not found for this customer.', 'BRANCH_NOT_FOUND', 404);
    }
    if (patch.pincode && patch.pincode.trim() && !PIN_REGEX.test(patch.pincode.trim())) {
      throw new CustomerHierarchyError('Invalid 6-digit PIN code.', 'INVALID_PINCODE', 400);
    }
    if (patch.isDefault) {
      const siblings = await this.store.listBranches(businessId, partyId);
      for (const s of siblings.filter((x) => x.id !== branchId && x.isDefault)) {
        await this.store.updateBranch(businessId, s.id, { isDefault: false });
      }
    }
    return this.store.updateBranch(businessId, branchId, patch);
  }

  public async archiveBranch(
    businessId: string,
    partyId: string,
    branchId: string
  ): Promise<{ branch: CustomerBranch; linkedInvoicesCount: number }> {
    const branch = await this.store.getBranch(businessId, branchId);
    if (!branch || branch.partyId !== partyId) {
      throw new CustomerHierarchyError('Branch not found for this customer.', 'BRANCH_NOT_FOUND', 404);
    }
    const linkedInvoicesCount = await this.store.countBranchInvoices(businessId, branchId);
    const updated = await this.store.updateBranch(businessId, branchId, {
      isActive: false,
      isDefault: false,
    });
    return { branch: updated, linkedInvoicesCount };
  }

  // ---- Multiple GST Registrations ----

  public async listGstRegistrations(
    businessId: string,
    partyId: string
  ): Promise<PartyGstRegistration[]> {
    const party = await this.store.getParty(businessId, partyId);
    if (!party) throw new CustomerHierarchyError('Customer not found.', 'PARTY_NOT_FOUND', 404);
    return this.store.listGstRegistrations(businessId, partyId);
  }

  public async addGstRegistration(
    businessId: string,
    partyId: string,
    input: Partial<PartyGstRegistration>
  ): Promise<PartyGstRegistration> {
    const party = await this.store.getParty(businessId, partyId);
    if (!party) throw new CustomerHierarchyError('Customer not found.', 'PARTY_NOT_FOUND', 404);

    const check = validateGstinFormat(input.gstin || '');
    if (!check.valid || !check.stateCode) {
      throw new CustomerHierarchyError(check.error || 'Invalid GSTIN.', 'INVALID_GSTIN', 400);
    }

    if (input.stateCode && input.stateCode.trim() !== check.stateCode) {
      throw new CustomerHierarchyError(
        `State code '${input.stateCode}' does not match GSTIN prefix '${check.stateCode}'.`,
        'GSTIN_STATE_MISMATCH',
        400
      );
    }

    if (input.branchId) {
      const branch = await this.store.getBranch(businessId, input.branchId);
      if (!branch || branch.partyId !== partyId) {
        throw new CustomerHierarchyError(
          'Associated branch does not belong to this customer.',
          'GST_REG_BRANCH_MISMATCH',
          400
        );
      }
    }

    const existingDup = await this.store.findGstRegistrationByGstin(businessId, check.gstin);
    if (existingDup) {
      throw new CustomerHierarchyError(
        `GSTIN ${check.gstin} is already registered in this business.`,
        'DUPLICATE_GSTIN',
        409
      );
    }

    const partyRegs = await this.store.listGstRegistrations(businessId, partyId);
    const shouldBePrimary = Boolean(input.isPrimary ?? partyRegs.length === 0);
    if (shouldBePrimary) {
      for (const r of partyRegs.filter((x) => x.isPrimary)) {
        await this.store.updateGstRegistration(businessId, r.id, { isPrimary: false });
      }
    }

    const created = await this.store.createGstRegistration(businessId, {
      id: input.id?.trim() || `gst_${crypto.randomUUID()}`,
      businessId,
      partyId,
      branchId: input.branchId || null,
      gstin: check.gstin,
      legalName: input.legalName?.trim() || party.legalName || party.name,
      tradeName: input.tradeName?.trim() || party.displayName || party.name,
      registrationType: (input.registrationType as any) || 'regular',
      stateCode: check.stateCode,
      status: (input.status as GstRegistrationStatus) || 'active',
      effectiveFrom: input.effectiveFrom || null,
      effectiveTo: input.effectiveTo || null,
      isPrimary: shouldBePrimary,
    });

    if (shouldBePrimary && created.status === 'active') {
      await this.store.updateParty(businessId, partyId, {
        gstin: created.gstin,
        registrationType:
          created.registrationType === 'uin_holder' ? 'regular' : created.registrationType,
      });
    }

    return created;
  }

  public async updateGstRegistration(
    businessId: string,
    partyId: string,
    regId: string,
    patch: Partial<PartyGstRegistration>
  ): Promise<PartyGstRegistration> {
    const reg = await this.store.getGstRegistration(businessId, regId);
    if (!reg || reg.partyId !== partyId) {
      throw new CustomerHierarchyError('GST registration not found for this customer.', 'GST_REG_NOT_FOUND', 404);
    }

    if (patch.branchId) {
      const branch = await this.store.getBranch(businessId, patch.branchId);
      if (!branch || branch.partyId !== partyId) {
        throw new CustomerHierarchyError(
          'Associated branch does not belong to this customer.',
          'GST_REG_BRANCH_MISMATCH',
          400
        );
      }
    }

    if (patch.isPrimary) {
      const partyRegs = await this.store.listGstRegistrations(businessId, partyId);
      for (const r of partyRegs.filter((x) => x.id !== regId && x.isPrimary)) {
        await this.store.updateGstRegistration(businessId, r.id, { isPrimary: false });
      }
    }

    return this.store.updateGstRegistration(businessId, regId, patch);
  }

  public async deactivateGstRegistration(
    businessId: string,
    partyId: string,
    regId: string
  ): Promise<PartyGstRegistration> {
    return this.updateGstRegistration(businessId, partyId, regId, {
      status: 'inactive',
      isPrimary: false,
    });
  }

  // ---- Party Contacts ----

  public async listContacts(businessId: string, partyId: string): Promise<PartyContact[]> {
    const party = await this.store.getParty(businessId, partyId);
    if (!party) throw new CustomerHierarchyError('Customer not found.', 'PARTY_NOT_FOUND', 404);
    return this.store.listContacts(businessId, partyId);
  }

  public async addContact(
    businessId: string,
    partyId: string,
    input: Partial<PartyContact>
  ): Promise<PartyContact> {
    const party = await this.store.getParty(businessId, partyId);
    if (!party) throw new CustomerHierarchyError('Customer not found.', 'PARTY_NOT_FOUND', 404);
    if (!input.contactName || !input.contactName.trim()) {
      throw new CustomerHierarchyError('Contact person name is required.', 'VALIDATION_ERROR', 400);
    }
    if (input.branchId) {
      const branch = await this.store.getBranch(businessId, input.branchId);
      if (!branch || branch.partyId !== partyId) {
        throw new CustomerHierarchyError(
          'Associated branch does not belong to this customer.',
          'CONTACT_BRANCH_MISMATCH',
          400
        );
      }
    }
    const existing = await this.store.listContacts(businessId, partyId);
    if (input.isPrimary) {
      for (const c of existing.filter((x) => x.isPrimary)) {
        await this.store.updateContact(businessId, c.id, { isPrimary: false });
      }
    }
    return this.store.createContact(businessId, {
      id: input.id?.trim() || `cnt_${crypto.randomUUID()}`,
      businessId,
      partyId,
      branchId: input.branchId || null,
      contactName: input.contactName.trim(),
      designation: input.designation?.trim() || undefined,
      email: input.email?.trim() || undefined,
      phone: input.phone?.trim() || undefined,
      alternatePhone: input.alternatePhone?.trim() || undefined,
      isPrimary: Boolean(input.isPrimary ?? existing.length === 0),
      isActive: input.isActive !== false,
    });
  }

  public async updateContact(
    businessId: string,
    partyId: string,
    contactId: string,
    patch: Partial<PartyContact>
  ): Promise<PartyContact> {
    const contact = await this.store.getContact(businessId, contactId);
    if (!contact || contact.partyId !== partyId) {
      throw new CustomerHierarchyError('Contact not found for this customer.', 'CONTACT_NOT_FOUND', 404);
    }
    if (patch.branchId) {
      const branch = await this.store.getBranch(businessId, patch.branchId);
      if (!branch || branch.partyId !== partyId) {
        throw new CustomerHierarchyError(
          'Associated branch does not belong to this customer.',
          'CONTACT_BRANCH_MISMATCH',
          400
        );
      }
    }
    if (patch.isPrimary) {
      const existing = await this.store.listContacts(businessId, partyId);
      for (const c of existing.filter((x) => x.id !== contactId && x.isPrimary)) {
        await this.store.updateContact(businessId, c.id, { isPrimary: false });
      }
    }
    return this.store.updateContact(businessId, contactId, patch);
  }

  // ---- Legacy Migration Preview (Non-destructive; zero inferred branches or parents) ----

  public async previewLegacyMigration(businessId: string): Promise<HierarchyMigrationPreview> {
    const [parties, existingRegs, existingContacts] = await Promise.all([
      this.store.listParties(businessId),
      this.store.listGstRegistrations(businessId),
      this.store.listContacts(businessId),
    ]);

    const regKeys = new Set(existingRegs.map((r) => `${r.partyId}::${r.gstin}`));
    const partiesWithContacts = new Set(existingContacts.map((c) => c.partyId));

    const gstToParties = new Map<string, string[]>();
    const invalidRelationships: Array<{ partyId: string; reason: string }> = [];
    const partyById = new Map(parties.map((p) => [p.id, p]));

    let newGstRegistrationsCount = 0;
    let newContactsCount = 0;

    for (const p of parties) {
      if (p.gstin && p.gstin.trim()) {
        const clean = p.gstin.trim().toUpperCase();
        const arr = gstToParties.get(clean) || [];
        arr.push(p.id);
        gstToParties.set(clean, arr);

        if (!regKeys.has(`${p.id}::${clean}`) && validateGstinFormat(clean).valid) {
          newGstRegistrationsCount += 1;
        } else if (!validateGstinFormat(clean).valid) {
          invalidRelationships.push({
            partyId: p.id,
            reason: `Malformed legacy GSTIN '${clean}' cannot be migrated automatically.`,
          });
        }
      }

      if (!partiesWithContacts.has(p.id) && (p.phone || p.email)) {
        newContactsCount += 1;
      }

      if (p.parentPartyId) {
        const parent = partyById.get(p.parentPartyId);
        if (!parent) {
          invalidRelationships.push({
            partyId: p.id,
            reason: `Orphaned parent reference '${p.parentPartyId}'.`,
          });
        } else if (parent.parentPartyId) {
          invalidRelationships.push({
            partyId: p.id,
            reason: `Depth violation: parent '${parent.name}' also has parent '${parent.parentPartyId}'.`,
          });
        }
      }
    }

    const duplicateGstins = Array.from(gstToParties.entries())
      .filter(([, ids]) => ids.length > 1)
      .map(([gstin, partyIds]) => ({ gstin, partyIds }));

    const duplicateAndNameLinkedReport = await this.getDuplicateAndNameLinkedReport(businessId);

    return {
      existingPartiesCount: parties.length,
      updatedPartiesCount: parties.filter((p) => !p.legalName || !p.displayName).length,
      newGstRegistrationsCount,
      newContactsCount,
      duplicateGstins,
      invalidRelationships,
      branchesAutoCreated: 0, // Strictly zero: shipping addresses must never become branches automatically
      duplicateAndNameLinkedReport,
    };
  }

  /**
   * Non-destructive diagnostic reporting duplicate parties (e.g. customer + supplier entered separately)
   * and unlinked or name-linked financial records. Never merges or mutates records without explicit approval.
   */
  public async getDuplicateAndNameLinkedReport(
    businessId: string
  ): Promise<DuplicateAndNameLinkedReport> {
    const [parties, invoices, vouchers, cheques] = await Promise.all([
      this.store.listParties(businessId),
      this.store.listInvoices ? this.store.listInvoices(businessId) : Promise.resolve([]),
      this.store.listPaymentVouchers ? this.store.listPaymentVouchers(businessId) : Promise.resolve([]),
      this.store.listChequeRecords ? this.store.listChequeRecords(businessId) : Promise.resolve([]),
    ]);

    const partyById = new Map(parties.map((p) => [p.id, p]));
    const byNormalizedName = new Map<string, HierarchicalParty[]>();
    const byGstin = new Map<string, HierarchicalParty[]>();
    const byPan = new Map<string, HierarchicalParty[]>();
    const byPhone = new Map<string, HierarchicalParty[]>();

    for (const p of parties) {
      const nName = String(p.name || '').trim().toLowerCase().replace(/\s+/g, ' ');
      if (nName) {
        const list = byNormalizedName.get(nName) || [];
        list.push(p);
        byNormalizedName.set(nName, list);
      }
      const g = String(p.gstin || '').trim().toUpperCase();
      if (g) {
        const list = byGstin.get(g) || [];
        list.push(p);
        byGstin.set(g, list);
      }
      const pan = String(p.pan || '').trim().toUpperCase();
      if (pan) {
        const list = byPan.get(pan) || [];
        list.push(p);
        byPan.set(pan, list);
      }
      const phone = String(p.phone || '').replace(/\D/g, '');
      if (phone.length >= 10) {
        const list = byPhone.get(phone.slice(-10)) || [];
        list.push(p);
        byPhone.set(phone.slice(-10), list);
      }
    }

    const duplicatePartyGroups: DuplicatePartyGroup[] = [];
    const seenGroupSignatures = new Set<string>();

    const pushGroup = (
      matchKey: string,
      matchReason: DuplicatePartyGroup['matchReason'],
      matched: HierarchicalParty[]
    ) => {
      if (matched.length < 2) return;
      const sig = matched.map((m) => m.id).sort().join('|');
      if (seenGroupSignatures.has(sig)) return;
      seenGroupSignatures.add(sig);

      const hasCustomer = matched.some((m) => m.type === 'customer' || m.dualRole);
      const hasSupplier = matched.some((m) => m.type === 'supplier' || m.dualRole);
      const suggestedDualRole = hasCustomer && hasSupplier;
      const sorted = [...matched].sort((a, b) =>
        (a.createdAt || a.id).localeCompare(b.createdAt || b.id)
      );
      const canonical = sorted[0];

      duplicatePartyGroups.push({
        matchKey,
        matchReason,
        parties: matched.map((m) => ({
          id: m.id,
          name: m.name,
          type: m.type,
          dualRole: Boolean(m.dualRole),
          gstin: m.gstin,
          pan: m.pan,
          phone: m.phone,
          status: m.status,
        })),
        suggestedCanonicalPartyId: canonical.id,
        suggestedDualRole,
        requiresUserApproval: true,
        proposedAction: suggestedDualRole
          ? `Propose merging ${matched.map((m) => m.id).join(', ')} into '${canonical.name}' (${canonical.id}) with dualRole=true after explicit user approval.`
          : `Propose consolidating duplicate party records into canonical ID '${canonical.id}' after explicit user approval.`,
      });
    };

    for (const [k, list] of byGstin.entries()) pushGroup(k, 'gstin', list);
    for (const [k, list] of byPan.entries()) pushGroup(k, 'pan', list);
    for (const [k, list] of byPhone.entries()) pushGroup(k, 'phone', list);
    for (const [k, list] of byNormalizedName.entries()) pushGroup(k, 'normalized_name', list);

    const nameLinkedOrUnlinkedRecords: NameLinkedRecordIssue[] = [];
    const placeholderIds = new Set(['', 'walkin', 'walk-in', 'cash_party', 'cash', 'unknown']);

    const checkRecord = (
      recordType: NameLinkedRecordIssue['recordType'],
      recordId: string,
      referenceNumber: string,
      date: string,
      amount: number,
      recordedPartyId?: string | null,
      recordedPartyName?: string | null
    ) => {
      const pid = String(recordedPartyId || '').trim();
      const pNameClean = String(recordedPartyName || '').trim().toLowerCase().replace(/\s+/g, ' ');
      const byNameMatches = pNameClean ? byNormalizedName.get(pNameClean) || [] : [];
      const suggested = byNameMatches.length === 1 ? byNameMatches[0] : undefined;

      if (!pid || placeholderIds.has(pid.toLowerCase())) {
        nameLinkedOrUnlinkedRecords.push({
          recordType,
          recordId,
          referenceNumber,
          date,
          amount,
          recordedPartyId: recordedPartyId || null,
          recordedPartyName: recordedPartyName || null,
          issueType: 'missing_or_placeholder_party_id',
          suggestedPartyId: suggested?.id || null,
          suggestedPartyName: suggested?.name || null,
          requiresUserApproval: true,
        });
        return;
      }

      const linkedParty = partyById.get(pid);
      if (!linkedParty) {
        nameLinkedOrUnlinkedRecords.push({
          recordType,
          recordId,
          referenceNumber,
          date,
          amount,
          recordedPartyId: pid,
          recordedPartyName: recordedPartyName || null,
          issueType: 'dangling_party_id',
          suggestedPartyId: suggested?.id || null,
          suggestedPartyName: suggested?.name || null,
          requiresUserApproval: true,
        });
        return;
      }

      if (
        pNameClean &&
        linkedParty.name.trim().toLowerCase().replace(/\s+/g, ' ') !== pNameClean &&
        (!linkedParty.legalName || linkedParty.legalName.trim().toLowerCase().replace(/\s+/g, ' ') !== pNameClean)
      ) {
        nameLinkedOrUnlinkedRecords.push({
          recordType,
          recordId,
          referenceNumber,
          date,
          amount,
          recordedPartyId: pid,
          recordedPartyName: recordedPartyName || null,
          issueType: 'party_name_mismatch',
          suggestedPartyId: suggested?.id || linkedParty.id,
          suggestedPartyName: suggested?.name || linkedParty.name,
          requiresUserApproval: true,
        });
      }
    };

    for (const inv of invoices) {
      checkRecord(
        'invoice',
        inv.id,
        inv.invoiceNumber,
        inv.date,
        Number(inv.grandTotal || 0),
        inv.partyId,
        (inv as any).party?.name || (inv as any).partyName || null
      );
    }

    for (const v of vouchers) {
      checkRecord(
        'payment_voucher',
        v.id,
        v.voucherNumber,
        v.date,
        Number(v.amount || 0),
        v.partyId,
        v.partyName || null
      );
    }

    for (const ch of cheques) {
      checkRecord(
        'cheque_record',
        ch.id,
        ch.chequeNumber,
        ch.chequeDate,
        Number(ch.amount || 0),
        ch.partyId,
        ch.partyName || null
      );
    }

    const crossRoleDuplicateCount = duplicatePartyGroups.filter((g) => g.suggestedDualRole).length;

    return {
      businessId,
      generatedAt: new Date().toISOString(),
      autoMergedCount: 0,
      duplicatePartyGroups,
      nameLinkedOrUnlinkedRecords,
      summary: {
        duplicateGroupCount: duplicatePartyGroups.length,
        crossRoleDuplicateCount,
        unlinkedOrNameLinkedRecordCount: nameLinkedOrUnlinkedRecords.length,
      },
    };
  }

  // ---- Structured Hierarchy Import & Export ----

  public async exportCustomersHierarchy(businessId: string) {
    const [parties, groups, members, branches, gstRegistrations, contacts] = await Promise.all([
      this.store.listParties(businessId),
      this.store.listGroups(businessId),
      this.store.listGroupMembers(businessId),
      this.store.listBranches(businessId),
      this.store.listGstRegistrations(businessId),
      this.store.listContacts(businessId),
    ]);

    return {
      schemaVersion: 'phase5.customer_hierarchy.v1',
      exportedAt: new Date().toISOString(),
      businessId,
      groups,
      customers: parties.map((p) => ({
        ...p,
        groupIds: members.filter((m) => m.partyId === p.id).map((m) => m.groupId),
        branches: branches.filter((b) => b.partyId === p.id),
        gstRegistrations: gstRegistrations.filter((r) => r.partyId === p.id),
        contacts: contacts.filter((c) => c.partyId === p.id),
      })),
    };
  }

  public async importCustomersHierarchy(
    businessId: string,
    rows: CustomerHierarchyImportRow[]
  ): Promise<{ createdCount: number; errors: Array<{ rowIndex: number; name: string; error: string }> }> {
    if (!Array.isArray(rows) || rows.length === 0) {
      throw new CustomerHierarchyError('Import payload must contain at least one customer record.', 'EMPTY_IMPORT', 400);
    }

    const existingParties = await this.store.listParties(businessId);
    const existingByName = new Map(existingParties.map((p) => [p.name.trim().toLowerCase(), p]));
    const existingGroups = await this.store.listGroups(businessId);
    const groupByName = new Map(existingGroups.map((g) => [g.name.trim().toLowerCase(), g]));

    // Phase 1 pre-validation: reject malformed GSTINs, missing names, or intra-batch cycle references before committing
    const validationErrors: Array<{ rowIndex: number; name: string; error: string }> = [];
    const seenGstins = new Set(
      (await this.store.listGstRegistrations(businessId)).map((r) => r.gstin.toUpperCase())
    );

    rows.forEach((row, idx) => {
      const label = row.name || `Row ${idx + 1}`;
      if (!row.name || !row.name.trim()) {
        validationErrors.push({ rowIndex: idx, name: label, error: 'Customer name is required.' });
        return;
      }
      if (!row.phone || !row.phone.trim()) {
        validationErrors.push({ rowIndex: idx, name: label, error: 'Phone number is required.' });
      }
      if (row.gstin?.trim()) {
        const g = validateGstinFormat(row.gstin);
        if (!g.valid) {
          validationErrors.push({ rowIndex: idx, name: label, error: g.error || 'Invalid GSTIN.' });
        } else if (seenGstins.has(g.gstin)) {
          validationErrors.push({ rowIndex: idx, name: label, error: `Duplicate GSTIN '${g.gstin}'.` });
        } else {
          seenGstins.add(g.gstin);
        }
      }
      for (const extraGst of row.gstRegistrations || []) {
        const g = validateGstinFormat(extraGst.gstin || '');
        if (!g.valid) {
          validationErrors.push({
            rowIndex: idx,
            name: label,
            error: `Invalid additional GSTIN '${extraGst.gstin || ''}': ${g.error}`,
          });
        } else if (seenGstins.has(g.gstin)) {
          validationErrors.push({ rowIndex: idx, name: label, error: `Duplicate GSTIN '${g.gstin}'.` });
        } else {
          seenGstins.add(g.gstin);
        }
      }
    });

    if (validationErrors.length > 0) {
      throw new CustomerHierarchyError(
        `Import rejected due to ${validationErrors.length} validation error(s).`,
        'IMPORT_VALIDATION_FAILED',
        400,
        validationErrors
      );
    }

    // Create standalone/parents first, then children referencing parents by id or name
    const sorted = [...rows].sort((a, b) => {
      const aHasParent = Boolean(a.parentPartyId || a.parentPartyName);
      const bHasParent = Boolean(b.parentPartyId || b.parentPartyName);
      return Number(aHasParent) - Number(bHasParent);
    });

    let createdCount = 0;
    for (let i = 0; i < sorted.length; i += 1) {
      const row = sorted[i];
      let resolvedParentId = row.parentPartyId || null;
      if (!resolvedParentId && row.parentPartyName) {
        const match = existingByName.get(row.parentPartyName.trim().toLowerCase());
        if (!match) {
          throw new CustomerHierarchyError(
            `Parent customer '${row.parentPartyName}' referenced by '${row.name}' was not found.`,
            'IMPORT_PARENT_NOT_FOUND',
            400
          );
        }
        resolvedParentId = match.id;
      }

      const created = await this.createCustomer(businessId, {
        id: row.id,
        name: row.name,
        legalName: row.legalName,
        displayName: row.displayName,
        type: row.type || 'customer',
        dualRole: row.dualRole,
        phone: row.phone,
        email: row.email,
        billingAddress: row.billingAddress,
        shippingAddress: row.shippingAddress,
        state: row.state,
        gstin: row.gstin,
        pan: row.pan,
        registrationType: row.registrationType,
        parentPartyId: resolvedParentId,
      });

      existingByName.set(created.name.trim().toLowerCase(), created);
      createdCount += 1;

      for (const gName of row.groupNames || []) {
        const cleanGroupName = gName.trim();
        if (!cleanGroupName) continue;
        let grp = groupByName.get(cleanGroupName.toLowerCase());
        if (!grp) {
          grp = await this.createGroup(businessId, { name: cleanGroupName });
          groupByName.set(cleanGroupName.toLowerCase(), grp);
        }
        await this.assignCustomerToGroup(businessId, grp.id, created.id);
      }

      for (const br of row.branches || []) {
        if (!br.branchName) continue;
        await this.createBranch(businessId, created.id, {
          ...br,
          state: br.state || created.state,
        });
      }

      for (const reg of row.gstRegistrations || []) {
        if (!reg.gstin) continue;
        const cleanRegGstin = reg.gstin.trim().toUpperCase();
        if (cleanRegGstin === created.gstin) continue;
        await this.addGstRegistration(businessId, created.id, reg);
      }

      for (const cnt of row.contacts || []) {
        if (!cnt.contactName) continue;
        await this.addContact(businessId, created.id, cnt);
      }
    }

    return { createdCount, errors: [] };
  }
}
