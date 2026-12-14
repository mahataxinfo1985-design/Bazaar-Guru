import crypto from 'crypto';
import { getSupabaseAdmin } from '../lib/supabaseAdmin';
import {
  CustomerBranch,
  CustomerGroup,
  CustomerGroupMember,
  GstRegistrationStatus,
  HierarchicalParty,
  HierarchyMigrationPreview,
  PartyContact,
  PartyCreditPolicy,
  PartyGstRegistration,
  PartyHierarchyKind,
  PartyStatus,
} from '../../src/types/hierarchy';
import { GSTRegistrationType } from '../../src/types/workspace';

export const GST_STATE_CODE_MAP: Readonly<Record<string, string>> = {
  '01': 'Jammu and Kashmir',
  '02': 'Himachal Pradesh',
  '03': 'Punjab',
  '04': 'Chandigarh',
  '05': 'Uttarakhand',
  '06': 'Haryana',
  '07': 'Delhi',
  '08': 'Rajasthan',
  '09': 'Uttar Pradesh',
  '10': 'Bihar',
  '11': 'Sikkim',
  '12': 'Arunachal Pradesh',
  '13': 'Nagaland',
  '14': 'Manipur',
  '15': 'Mizoram',
  '16': 'Tripura',
  '17': 'Meghalaya',
  '18': 'Assam',
  '19': 'West Bengal',
  '20': 'Jharkhand',
  '21': 'Odisha',
  '22': 'Chhattisgarh',
  '23': 'Madhya Pradesh',
  '24': 'Gujarat',
  '26': 'Dadra and Nagar Haveli and Daman and Diu',
  '27': 'Maharashtra',
  '28': 'Andhra Pradesh',
  '29': 'Karnataka',
  '30': 'Goa',
  '31': 'Lakshadweep',
  '32': 'Kerala',
  '33': 'Tamil Nadu',
  '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands',
  '36': 'Telangana',
  '37': 'Andhra Pradesh',
  '38': 'Ladakh',
  '97': 'Other Territory',
};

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
  error?: string;
  governmentVerified: false; // Honest boundary: no live GSTN verification API configured
}

export function validateGstinFormat(rawGstin: string): GstinFormatCheckResult {
  const gstin = String(rawGstin || '').trim().toUpperCase();
  if (!GSTIN_REGEX.test(gstin)) {
    return {
      valid: false,
      gstin,
      error: 'Invalid 15-character GSTIN format (expected e.g. 27AAAAA0000A1Z5).',
      governmentVerified: false,
    };
  }
  const stateCode = gstin.slice(0, 2);
  const stateName = GST_STATE_CODE_MAP[stateCode];
  if (!stateName) {
    return {
      valid: false,
      gstin,
      stateCode,
      error: `Invalid GST state code prefix '${stateCode}'.`,
      governmentVerified: false,
    };
  }
  return {
    valid: true,
    gstin,
    stateCode,
    stateName,
    pan: gstin.slice(2, 12),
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

    return {
      existingPartiesCount: parties.length,
      updatedPartiesCount: parties.filter((p) => !p.legalName || !p.displayName).length,
      newGstRegistrationsCount,
      newContactsCount,
      duplicateGstins,
      invalidRelationships,
      branchesAutoCreated: 0, // Strictly zero: shipping addresses must never become branches automatically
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
