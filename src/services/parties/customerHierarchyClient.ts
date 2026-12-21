import { supabase } from '../../lib/supabase';
import { getCachedBusinessId } from '../../lib/db';
import {
  CustomerBranch,
  CustomerGroup,
  CustomerGroupMember,
  DuplicateAndNameLinkedReport,
  HierarchicalParty,
  HierarchyMigrationPreview,
  PartyContact,
  PartyGstRegistration,
  PartyStatus,
} from '../../types/hierarchy';
import { Invoice } from '../../types';
import { PaymentVoucher } from '../../types/accounting';
import {
  HierarchicalLedgerResult,
  HierarchicalOutstandingSummary,
  LedgerScopeMode,
} from '../accounting/hierarchicalLedger';

export interface CustomerSummaryDTO {
  party: HierarchicalParty;
  parentName?: string;
  childCount: number;
  groupIds: string[];
  groupNames: string[];
  branchCount: number;
  gstRegistrationCount: number;
  contactCount: number;
}

export interface CustomerDetailDTO {
  party: HierarchicalParty;
  parent: HierarchicalParty | null;
  children: HierarchicalParty[];
  groups: CustomerGroup[];
  branches: CustomerBranch[];
  gstRegistrations: PartyGstRegistration[];
  contacts: PartyContact[];
}

export interface CustomerWorkspaceDTO extends CustomerDetailDTO {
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

async function getAuthHeaders(businessIdOverride?: string): Promise<Record<string, string>> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) {
    throw new Error('Authentication session is missing or expired.');
  }
  const bizId = businessIdOverride || getCachedBusinessId(session.user?.id);
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${session.access_token}`,
    ...(bizId ? { 'x-business-id': bizId } : {}),
  };
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json?.error || `Request failed with HTTP ${res.status}`);
  }
  return json as T;
}

export async function listCustomerHierarchy(filters?: {
  type?: 'customer' | 'supplier' | 'all';
  groupId?: string;
  status?: PartyStatus | 'all';
}): Promise<{ items: CustomerSummaryDTO[]; groups: CustomerGroup[] }> {
  const headers = await getAuthHeaders();
  const params = new URLSearchParams();
  if (filters?.type) params.set('type', filters.type);
  if (filters?.groupId) params.set('groupId', filters.groupId);
  if (filters?.status) params.set('status', filters.status);
  const res = await fetch(`/api/customers?${params.toString()}`, { headers });
  return parseJsonOrThrow(res);
}

export async function getCustomerHierarchyDetail(partyId: string): Promise<CustomerDetailDTO> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/customers/${encodeURIComponent(partyId)}`, { headers });
  return parseJsonOrThrow(res);
}

export async function getCustomerWorkspace(
  partyId: string,
  options?: {
    scope?: LedgerScopeMode;
    branchId?: string;
    gstRegistrationId?: string;
    financialYear?: string;
    asOfDate?: string;
  }
): Promise<CustomerWorkspaceDTO> {
  const headers = await getAuthHeaders();
  const params = new URLSearchParams();
  if (options?.scope) params.set('scope', options.scope);
  if (options?.branchId) params.set('branchId', options.branchId);
  if (options?.gstRegistrationId) params.set('gstRegistrationId', options.gstRegistrationId);
  if (options?.financialYear) params.set('fy', options.financialYear);
  if (options?.asOfDate) params.set('asOfDate', options.asOfDate);
  const qs = params.toString();
  const res = await fetch(
    `/api/customers/${encodeURIComponent(partyId)}/workspace${qs ? `?${qs}` : ''}`,
    { headers }
  );
  return parseJsonOrThrow(res);
}

export async function getCustomerDuplicatesReport(): Promise<DuplicateAndNameLinkedReport> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/customers/duplicates-report', { headers });
  const data = await parseJsonOrThrow<{ report: DuplicateAndNameLinkedReport }>(res);
  return data.report;
}

export async function createHierarchicalCustomer(
  payload: Partial<HierarchicalParty>
): Promise<HierarchicalParty> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/customers', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{ customer: HierarchicalParty }>(res);
  return data.customer;
}

export async function updateHierarchicalCustomer(
  partyId: string,
  patch: Partial<HierarchicalParty>
): Promise<HierarchicalParty> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/customers/${encodeURIComponent(partyId)}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify(patch),
  });
  const data = await parseJsonOrThrow<{ customer: HierarchicalParty }>(res);
  return data.customer;
}

export async function assignCustomerParent(
  partyId: string,
  parentPartyId: string | null
): Promise<HierarchicalParty> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/customers/${encodeURIComponent(partyId)}/parent`, {
    method: parentPartyId ? 'PUT' : 'DELETE',
    headers,
    ...(parentPartyId ? { body: JSON.stringify({ parentPartyId }) } : {}),
  });
  const data = await parseJsonOrThrow<{ customer: HierarchicalParty }>(res);
  return data.customer;
}

export async function listCustomerGroups(): Promise<CustomerGroup[]> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/customers/groups', { headers });
  const data = await parseJsonOrThrow<{ groups: CustomerGroup[] }>(res);
  return data.groups || [];
}

export async function createCustomerGroup(payload: {
  name: string;
  description?: string;
}): Promise<CustomerGroup> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/customers/groups', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{ group: CustomerGroup }>(res);
  return data.group;
}

export async function assignPartyToGroup(
  groupId: string,
  partyId: string
): Promise<CustomerGroupMember> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/customers/groups/${encodeURIComponent(groupId)}/members`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ partyId }),
  });
  const data = await parseJsonOrThrow<{ member: CustomerGroupMember }>(res);
  return data.member;
}

export async function removePartyFromGroup(groupId: string, partyId: string): Promise<void> {
  const headers = await getAuthHeaders();
  const res = await fetch(
    `/api/customers/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(partyId)}`,
    { method: 'DELETE', headers }
  );
  await parseJsonOrThrow(res);
}

export async function createCustomerBranch(
  partyId: string,
  payload: Partial<CustomerBranch>
): Promise<CustomerBranch> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/customers/${encodeURIComponent(partyId)}/branches`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{ branch: CustomerBranch }>(res);
  return data.branch;
}

export async function updateCustomerBranch(
  partyId: string,
  branchId: string,
  patch: Partial<CustomerBranch>
): Promise<CustomerBranch> {
  const headers = await getAuthHeaders();
  const res = await fetch(
    `/api/customers/${encodeURIComponent(partyId)}/branches/${encodeURIComponent(branchId)}`,
    {
      method: 'PATCH',
      headers,
      body: JSON.stringify(patch),
    }
  );
  const data = await parseJsonOrThrow<{ branch: CustomerBranch }>(res);
  return data.branch;
}

export async function archiveCustomerBranch(
  partyId: string,
  branchId: string
): Promise<{ branch: CustomerBranch; linkedInvoicesCount: number }> {
  const headers = await getAuthHeaders();
  const res = await fetch(
    `/api/customers/${encodeURIComponent(partyId)}/branches/${encodeURIComponent(branchId)}`,
    { method: 'DELETE', headers }
  );
  return parseJsonOrThrow(res);
}

export async function addPartyGstRegistration(
  partyId: string,
  payload: Partial<PartyGstRegistration>
): Promise<PartyGstRegistration> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/customers/${encodeURIComponent(partyId)}/gst-registrations`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{ gstRegistration: PartyGstRegistration }>(res);
  return data.gstRegistration;
}

export async function updatePartyGstRegistration(
  partyId: string,
  regId: string,
  patch: Partial<PartyGstRegistration>
): Promise<PartyGstRegistration> {
  const headers = await getAuthHeaders();
  const res = await fetch(
    `/api/customers/${encodeURIComponent(partyId)}/gst-registrations/${encodeURIComponent(regId)}`,
    {
      method: 'PATCH',
      headers,
      body: JSON.stringify(patch),
    }
  );
  const data = await parseJsonOrThrow<{ gstRegistration: PartyGstRegistration }>(res);
  return data.gstRegistration;
}

export async function addPartyContact(
  partyId: string,
  payload: Partial<PartyContact>
): Promise<PartyContact> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/customers/${encodeURIComponent(partyId)}/contacts`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{ contact: PartyContact }>(res);
  return data.contact;
}

export async function updatePartyContact(
  partyId: string,
  contactId: string,
  patch: Partial<PartyContact>
): Promise<PartyContact> {
  const headers = await getAuthHeaders();
  const res = await fetch(
    `/api/customers/${encodeURIComponent(partyId)}/contacts/${encodeURIComponent(contactId)}`,
    {
      method: 'PATCH',
      headers,
      body: JSON.stringify(patch),
    }
  );
  const data = await parseJsonOrThrow<{ contact: PartyContact }>(res);
  return data.contact;
}

export async function previewCustomerLegacyMigration(): Promise<HierarchyMigrationPreview> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/customers/migration-preview', { headers });
  const data = await parseJsonOrThrow<{ preview: HierarchyMigrationPreview }>(res);
  return data.preview;
}

export async function exportCustomerHierarchy(): Promise<any> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/customers/export', { headers });
  return parseJsonOrThrow(res);
}
