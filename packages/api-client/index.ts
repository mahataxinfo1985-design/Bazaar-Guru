import type {
  BusinessProfile,
  Expense,
  Invoice,
  InvoiceItem,
  Item,
  Party,
  StockMovement,
} from '../shared-types';
import type { PaymentVoucher } from '../shared-types';
import type { BusinessRole } from '../shared-types';
import type {
  ClientBusinessAccess,
  ClientDocumentRecord,
  ClientPortalRole,
  CommentVisibility,
  DocumentRequestRecord,
  PortalCommentRecord,
  PortalEntityType,
  PortalNotificationRecord,
  PortalTaskRecord,
  PortalTaskStatus,
  StaffClientAssignment,
} from '../shared-types';
import type {
  CustomerBranch,
  CustomerGroup,
  PartyContact,
  PartyGstRegistration,
} from '../shared-types';

export interface ApiClientConfig {
  baseUrl: string;
  getAccessToken: () => Promise<string | null>;
  getBusinessId: () => string | null;
}

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
  }
}

export interface MobileDashboardSummary {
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

export interface MobileBootstrapPayload {
  businessId: string;
  profile: BusinessProfile;
  settingsPayload: Record<string, any> | null;
  parties: Party[];
  items: Item[];
  invoices: Invoice[];
  expenses: Expense[];
  paymentVouchers: PaymentVoucher[];
  accounts: any[];
  journalEntries: any[];
  stockMovements: StockMovement[];
  bankAccounts: any[];
  dashboard: MobileDashboardSummary;
  source: 'relational' | 'snapshot_fallback';
  syncedAt: string;
}

export interface TeamOverviewPayload {
  members: Array<{
    id: string;
    businessId: string;
    userId: string;
    name?: string;
    email?: string;
    role: BusinessRole;
    isActive: boolean;
    createdAt: string;
  }>;
  invitations: Array<{
    id: string;
    businessId: string;
    invitedName?: string;
    invitedEmail?: string;
    assignedRole: BusinessRole;
    status: string;
    deliveryStatus: string;
    deliveryError?: string | null;
    expiresAt: string;
    createdAt: string;
  }>;
  assignableRoles: BusinessRole[];
}

export interface HsnSearchItem {
  code: string;
  codeType: 'HSN' | 'SAC';
  description: string | null;
  isActive: boolean;
}

export function generateIdempotencyKey(prefix = 'mob'): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now()}_${rand}`;
}

export function createBazaarApiClient(config: ApiClientConfig) {
  const cleanBase = config.baseUrl.replace(/\/+$/, '');

  async function request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    endpoint: string,
    options?: {
      body?: any;
      businessIdOverride?: string | null;
      idempotencyKey?: string;
      skipAuth?: boolean;
      timeoutMs?: number;
    }
  ): Promise<T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    if (!options?.skipAuth) {
      const token = await config.getAccessToken();
      if (!token) {
        throw new ApiClientError('Authentication session is missing or expired.', 401, 'UNAUTHORIZED');
      }
      headers.Authorization = `Bearer ${token}`;
    }

    const bizId =
      options?.businessIdOverride !== undefined
        ? options.businessIdOverride
        : config.getBusinessId();
    if (bizId) {
      headers['x-business-id'] = bizId;
    }
    if (options?.idempotencyKey) {
      headers['idempotency-key'] = options.idempotencyKey;
    }

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeout = controller
      ? setTimeout(() => controller.abort(), options?.timeoutMs ?? 20000)
      : null;

    try {
      const res = await fetch(`${cleanBase}${endpoint}`, {
        method,
        headers,
        body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
        ...(controller ? { signal: controller.signal } : {}),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new ApiClientError(
          json?.error || `Request failed with HTTP ${res.status}`,
          res.status,
          json?.code
        );
      }
      return json as T;
    } catch (err: any) {
      if (err instanceof ApiClientError) throw err;
      if (err?.name === 'AbortError') {
        throw new ApiClientError('Request timed out. Check your internet connection.', 408, 'TIMEOUT');
      }
      throw new ApiClientError(err?.message || 'Network connection failed.', 0, 'NETWORK_ERROR');
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  return {
    // Business Directory & Switching
    listBusinesses: () =>
      request<{
        businesses: Array<{
          businessId: string;
          name: string;
          role: BusinessRole;
          isOwner: boolean;
          isActiveContext: boolean;
        }>;
      }>('GET', '/api/businesses'),

    createBusiness: (name: string) =>
      request<{ business: { businessId: string; name: string; role: BusinessRole } }>(
        'POST',
        '/api/businesses',
        { body: { name } }
      ),

    switchBusiness: (businessId: string) =>
      request<{ business: { businessId: string; name: string; role: BusinessRole } }>(
        'POST',
        '/api/businesses/switch',
        { body: { businessId } }
      ),

    // Shared Workspace Bootstrap & Dashboard
    getBootstrap: (businessId?: string) =>
      request<MobileBootstrapPayload>('GET', '/api/mobile/bootstrap', {
        businessIdOverride: businessId,
      }),

    // Barcode, Items & Inventory
    lookupItemByBarcode: (barcode: string) =>
      request<{ item: Item }>('GET', `/api/mobile/items/barcode/${encodeURIComponent(barcode)}`),

    saveItem: (item: Partial<Item> & { name: string }) =>
      item.id
        ? request<{ success: boolean; item: Item }>(
            'PUT',
            `/api/mobile/items/${encodeURIComponent(item.id)}`,
            { body: item }
          )
        : request<{ success: boolean; item: Item }>('POST', '/api/mobile/items', { body: item }),

    adjustStock: (payload: {
      itemId: string;
      type: 'adjustment_in' | 'adjustment_out';
      qty: number;
      notes?: string;
    }) =>
      request<{ success: boolean; item: Item; movement: StockMovement }>(
        'POST',
        '/api/mobile/stock-adjustments',
        { body: payload }
      ),

    // HSN / SAC Search
    searchHsn: (q: string) =>
      request<{ results: HsnSearchItem[] }>('GET', `/api/hsn/search?q=${encodeURIComponent(q)}&limit=25`, {
        skipAuth: true,
      }),

    searchSac: (q: string) =>
      request<{ results: HsnSearchItem[] }>('GET', `/api/sac/search?q=${encodeURIComponent(q)}&limit=25`, {
        skipAuth: true,
      }),

    // Parties & Hierarchy
    saveParty: (party: Partial<Party> & { name: string }) =>
      party.id
        ? request<{ success: boolean; party: Party }>(
            'PUT',
            `/api/mobile/parties/${encodeURIComponent(party.id)}`,
            { body: party }
          )
        : request<{ success: boolean; party: Party }>('POST', '/api/mobile/parties', { body: party }),

    getCustomerDetail: (partyId: string) =>
      request<{
        party: any;
        branches: CustomerBranch[];
        gstRegistrations: PartyGstRegistration[];
        contacts: PartyContact[];
        groups: CustomerGroup[];
        children: any[];
      }>('GET', `/api/customers/${encodeURIComponent(partyId)}`),

    listCustomerGroups: () =>
      request<{ groups: CustomerGroup[] }>('GET', '/api/customers/groups'),

    addCustomerBranch: (
      partyId: string,
      payload: { branchName: string; address: string; state: string; pincode?: string }
    ) =>
      request<{ branch: CustomerBranch }>('POST', `/api/customers/${encodeURIComponent(partyId)}/branches`, {
        body: payload,
      }),

    // Invoices, Purchases & Notes (Idempotent)
    createDocument: (
      payload: Omit<Partial<Invoice>, 'items'> & {
        partyId: string;
        items: (Partial<InvoiceItem> & { rate?: number })[];
      },
      idempotencyKey = generateIdempotencyKey('doc')
    ) =>
      request<{ success: boolean; invoice: Invoice; replayed: boolean }>('POST', '/api/mobile/invoices', {
        body: payload,
        idempotencyKey,
      }),

    cancelDocument: (invoiceId: string, reason?: string, version?: number) =>
      request<{ success: boolean; invoice: Invoice }>(
        'POST',
        `/api/mobile/invoices/${encodeURIComponent(invoiceId)}/cancel`,
        { body: { reason, version } }
      ),

    // Payments & Expenses
    recordPayment: (
      payload: {
        partyId: string;
        type: 'payment_in' | 'payment_out';
        amount: number;
        paymentMode: PaymentVoucher['paymentMode'];
        date?: string;
        referenceNumber?: string;
        notes?: string;
        invoiceId?: string;
      },
      idempotencyKey = generateIdempotencyKey('pay')
    ) =>
      request<{ success: boolean; voucher: PaymentVoucher; replayed: boolean }>(
        'POST',
        '/api/mobile/payments',
        { body: payload, idempotencyKey }
      ),

    saveExpense: (payload: Partial<Expense>) =>
      request<{ success: boolean; expense: Expense }>('POST', '/api/mobile/expenses', {
        body: payload,
      }),

    // Hierarchical Accounting & Ageing Reports
    getAccountingOverview: () =>
      request<any>('GET', '/api/accounting/hierarchy/overview'),

    getPartyHierarchicalLedger: (
      partyId: string,
      mode: 'child_only' | 'parent_consolidated' | 'branch_only' = 'child_only'
    ) =>
      request<any>(
        'GET',
        `/api/accounting/hierarchy/parties/${encodeURIComponent(partyId)}/ledger?mode=${encodeURIComponent(mode)}`
      ),

    // Settings
    updateSettings: (profile: Partial<BusinessProfile>, settingsPayload?: Record<string, any> | null) =>
      request<{ success: boolean; profile: BusinessProfile }>('PUT', '/api/mobile/settings', {
        body: { profile, settingsPayload },
      }),

    // Team Members (Email-only via Brevo)
    getTeamOverview: (businessId: string) =>
      request<TeamOverviewPayload>('GET', `/api/businesses/${encodeURIComponent(businessId)}/team`, {
        businessIdOverride: businessId,
      }),

    inviteMemberByEmail: (
      businessId: string,
      payload: { invitedName: string; email: string; assignedRole: BusinessRole }
    ) =>
      request<{ invitation: any; delivery: { ok: boolean; error?: string; provider: string } }>(
        'POST',
        `/api/businesses/${encodeURIComponent(businessId)}/invitations`,
        { body: { ...payload, invitationMethod: 'email' }, businessIdOverride: businessId }
      ),

    resendInvitation: (businessId: string, invitationId: string) =>
      request<{ invitation: any; delivery: { ok: boolean; error?: string } }>(
        'POST',
        `/api/businesses/${encodeURIComponent(businessId)}/invitations/${encodeURIComponent(invitationId)}/resend`,
        { businessIdOverride: businessId }
      ),

    revokeInvitation: (businessId: string, invitationId: string) =>
      request('DELETE', `/api/businesses/${encodeURIComponent(businessId)}/invitations/${encodeURIComponent(invitationId)}`, {
        businessIdOverride: businessId,
      }),

    changeMemberRole: (businessId: string, memberId: string, role: BusinessRole) =>
      request('PATCH', `/api/businesses/${encodeURIComponent(businessId)}/members/${encodeURIComponent(memberId)}/role`, {
        body: { role },
        businessIdOverride: businessId,
      }),

    revokeMember: (businessId: string, memberId: string) =>
      request('DELETE', `/api/businesses/${encodeURIComponent(businessId)}/members/${encodeURIComponent(memberId)}`, {
        businessIdOverride: businessId,
      }),

    previewInvitation: (rawToken: string) =>
      request<{
        valid: boolean;
        status: string;
        businessName: string;
        assignedRole: BusinessRole;
        invitationMethod: 'email' | 'phone';
        maskedContact: string;
        expiresAt: string;
      }>('GET', `/api/invitations/${encodeURIComponent(rawToken)}/preview`, { skipAuth: true }),

    acceptInvitation: (rawToken: string) =>
      request<{ success: boolean; businessId: string; businessName: string; role: BusinessRole }>(
        'POST',
        `/api/invitations/${encodeURIComponent(rawToken)}/accept`
      ),

    // Client Collaboration (Staff & External Portal)
    getStaffCollaborationOverview: () =>
      request<{
        clientAccess: ClientBusinessAccess[];
        staffAssignments: StaffClientAssignment[];
        requests: DocumentRequestRecord[];
        documents: ClientDocumentRecord[];
        tasks: PortalTaskRecord[];
        comments: PortalCommentRecord[];
      }>('GET', '/api/staff/clients/overview'),

    grantClientAccess: (payload: {
      clientName: string;
      clientEmail: string;
      accessRole: ClientPortalRole;
    }) =>
      request<{ access: ClientBusinessAccess }>('POST', '/api/staff/clients/access', {
        body: payload,
      }),

    revokeClientAccess: (accessId: string) =>
      request<{ access: ClientBusinessAccess }>(
        'DELETE',
        `/api/staff/clients/access/${encodeURIComponent(accessId)}`
      ),

    createDocumentRequest: (payload: {
      title: string;
      description?: string;
      category?: string;
      periodLabel?: string;
    }) =>
      request<{ request: DocumentRequestRecord }>('POST', '/api/staff/clients/requests', {
        body: payload,
      }),

    reviewDocumentRequest: (
      requestId: string,
      payload: { status: 'under_review' | 'approved' | 'rejected'; reviewNotes?: string }
    ) =>
      request<{ request: DocumentRequestRecord }>(
        'PATCH',
        `/api/staff/clients/requests/${encodeURIComponent(requestId)}/review`,
        { body: payload }
      ),

    createPortalTask: (payload: { title: string; isInternalOnly?: boolean; dueDate?: string | null }) =>
      request<{ task: PortalTaskRecord }>('POST', '/api/staff/clients/tasks', { body: payload }),

    updatePortalTaskStatus: (taskId: string, status: PortalTaskStatus) =>
      request<{ task: PortalTaskRecord }>(
        'PATCH',
        `/api/staff/clients/tasks/${encodeURIComponent(taskId)}`,
        { body: { status } }
      ),

    addStaffPortalComment: (payload: {
      entityType: PortalEntityType;
      entityId: string;
      visibility: CommentVisibility;
      body: string;
    }) =>
      request<{ comment: PortalCommentRecord }>('POST', '/api/staff/clients/comments', {
        body: payload,
      }),

    getStaffDocumentSignedUrl: (docId: string) =>
      request<{ signedUrl: string }>(
        'GET',
        `/api/staff/clients/documents/${encodeURIComponent(docId)}/download`
      ),

    // External Client Portal views
    getClientPortalBusinesses: () =>
      request<{ accesses: ClientBusinessAccess[] }>('GET', '/api/portal/businesses'),

    getClientPortalWorkspace: (businessId: string) =>
      request<{
        access: ClientBusinessAccess;
        requests: DocumentRequestRecord[];
        documents: ClientDocumentRecord[];
        tasks: PortalTaskRecord[];
        comments: PortalCommentRecord[];
        notifications: PortalNotificationRecord[];
      }>('GET', `/api/portal/businesses/${encodeURIComponent(businessId)}/overview`, {
        businessIdOverride: businessId,
      }),

    // Mobile Push Tokens & Private Document Signing
    registerPushToken: (payload: {
      expoPushToken: string;
      platform: 'android' | 'ios' | 'web';
      deviceName?: string;
      appVersion?: string;
    }) => request('POST', '/api/mobile/push-tokens', { body: payload }),

    unregisterPushToken: (expoPushToken: string) =>
      request('DELETE', '/api/mobile/push-tokens', { body: { expoPushToken } }),

    requestDocumentUploadUrl: (payload: {
      fileName: string;
      mimeType: string;
      fileSizeBytes: number;
    }) =>
      request<{ signedUrl: string; token: string; path: string }>(
        'POST',
        '/api/mobile/documents/upload-url',
        { body: payload }
      ),

    requestDocumentDownloadUrl: (storagePath: string) =>
      request<{ signedUrl: string }>('POST', '/api/mobile/documents/sign-download', {
        body: { storagePath },
      }),
  };
}
