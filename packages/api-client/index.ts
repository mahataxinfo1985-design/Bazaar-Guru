import type {
  BusinessProfile,
  Expense,
  Invoice,
  InvoiceItem,
  Item,
  Party,
  StockMovement,
} from '../shared-types';
import type { PaymentVoucher, Warehouse } from '../shared-types';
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
  public readonly code: string;
  public readonly isAuthError: boolean;
  public readonly isPermissionError: boolean;
  public readonly isConflictError: boolean;
  public readonly isValidationError: boolean;
  public readonly isNetworkError: boolean;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code || ApiClientError.deriveCode(status);
    this.isAuthError = status === 401 || this.code === 'UNAUTHORIZED';
    this.isPermissionError = status === 403 || this.code === 'PERMISSION_DENIED';
    this.isConflictError = status === 409 || this.code === 'CONFLICT_STALE_VERSION' || this.code === 'ALREADY_REVERSED';
    this.isValidationError = status === 400 || status === 422 || this.code === 'VALIDATION_ERROR';
    this.isNetworkError = status === 0 || status === 408 || this.code === 'NETWORK_ERROR' || this.code === 'TIMEOUT';
  }

  private static deriveCode(status: number): string {
    if (status === 401) return 'UNAUTHORIZED';
    if (status === 403) return 'PERMISSION_DENIED';
    if (status === 404) return 'NOT_FOUND';
    if (status === 408) return 'TIMEOUT';
    if (status === 409) return 'CONFLICT';
    if (status === 422) return 'VALIDATION_ERROR';
    if (status === 423) return 'PERIOD_LOCKED';
    if (status === 0) return 'NETWORK_ERROR';
    return status >= 500 ? 'SERVER_ERROR' : 'HTTP_ERROR';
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
  warehouses?: Warehouse[];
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

    const maxAttempts = method === 'GET' || Boolean(options?.idempotencyKey) ? 2 : 1;
    let lastError: ApiClientError | null = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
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
          const apiErr = new ApiClientError(
            json?.error || `Request failed with HTTP ${res.status}`,
            res.status,
            json?.code
          );
          if ((res.status === 502 || res.status === 503) && attempt < maxAttempts) {
            lastError = apiErr;
            await new Promise((r) => setTimeout(r, 300 * attempt));
            continue;
          }
          throw apiErr;
        }
        return json as T;
      } catch (err: any) {
        const mapped =
          err instanceof ApiClientError
            ? err
            : err?.name === 'AbortError'
              ? new ApiClientError('Request timed out. Check your internet connection.', 408, 'TIMEOUT')
              : new ApiClientError(err?.message || 'Network connection failed.', 0, 'NETWORK_ERROR');
        lastError = mapped;
        if (mapped.isNetworkError && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 300 * attempt));
          continue;
        }
        throw mapped;
      } finally {
        if (timeout) clearTimeout(timeout);
      }
    }
    throw lastError || new ApiClientError('Request failed.', 0, 'NETWORK_ERROR');
  }

  return {
    // Authentication, Username Resolution & Workspace Provisioning
    loginWithIdentifier: (identifier: string, password: string) =>
      request<{
        session: {
          access_token: string;
          refresh_token: string;
          expires_at?: number;
          expires_in?: number;
          token_type?: string;
        };
        user: { id: string; email?: string | null };
      }>('POST', '/api/auth/login', {
        body: { identifier, password },
        skipAuth: true,
      }),

    checkUsernameAvailability: (username: string) =>
      request<{ username: string; valid: boolean; available: boolean; error?: string }>(
        'GET',
        `/api/auth/check-username?username=${encodeURIComponent(username)}`,
        { skipAuth: true }
      ),

    ensureWorkspace: (payload?: {
      fullName?: string;
      businessName?: string;
      username?: string;
      inviteToken?: string | null;
    }) =>
      request<{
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
        username?: string | null;
      }>('POST', '/api/auth/ensure-workspace', { body: payload || {} }),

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

    deleteItem: (itemId: string) =>
      request<{ success: boolean }>('DELETE', `/api/mobile/items/${encodeURIComponent(itemId)}`),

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

    deleteParty: (partyId: string) =>
      request<{ success: boolean }>('DELETE', `/api/mobile/parties/${encodeURIComponent(partyId)}`),

    getCustomerDetail: (partyId: string) =>
      request<{
        party: any;
        branches: CustomerBranch[];
        gstRegistrations: PartyGstRegistration[];
        contacts: PartyContact[];
        groups: CustomerGroup[];
        children: any[];
      }>('GET', `/api/customers/${encodeURIComponent(partyId)}`),

    getCustomerWorkspace: (
      partyId: string,
      options?: {
        scope?: 'entity' | 'branch' | 'parent_consolidated';
        branchId?: string;
        gstRegistrationId?: string;
      }
    ) => {
      const qs = new URLSearchParams();
      if (options?.scope) qs.set('scope', options.scope);
      if (options?.branchId) qs.set('branchId', options.branchId);
      if (options?.gstRegistrationId) qs.set('gstRegistrationId', options.gstRegistrationId);
      const q = qs.toString();
      return request<{
        party: any;
        parent: any;
        branches: CustomerBranch[];
        gstRegistrations: PartyGstRegistration[];
        contacts: PartyContact[];
        groups: CustomerGroup[];
        children: any[];
        invoices: Invoice[];
        paymentVouchers: PaymentVoucher[];
        ledger: any;
        outstandingSummary: any;
      }>('GET', `/api/customers/${encodeURIComponent(partyId)}/workspace${q ? `?${q}` : ''}`);
    },

    listCustomerGroups: () =>
      request<{ groups: CustomerGroup[] }>('GET', '/api/customers/groups'),

    addCustomerBranch: (
      partyId: string,
      payload: { branchName: string; address: string; state: string; pincode?: string; city?: string }
    ) =>
      request<{ branch: CustomerBranch }>('POST', `/api/customers/${encodeURIComponent(partyId)}/branches`, {
        body: payload,
      }),

    deleteCustomerBranch: (partyId: string, branchId: string) =>
      request<{ deleted: boolean }>(
        'DELETE',
        `/api/customers/${encodeURIComponent(partyId)}/branches/${encodeURIComponent(branchId)}`
      ),

    addCustomerGstRegistration: (
      partyId: string,
      payload: { gstin: string; registrationType?: string; branchId?: string; isDefault?: boolean }
    ) =>
      request<{ registration: PartyGstRegistration }>(
        'POST',
        `/api/customers/${encodeURIComponent(partyId)}/gst-registrations`,
        { body: payload }
      ),

    deleteCustomerGstRegistration: (partyId: string, regId: string) =>
      request<{ deleted: boolean }>(
        'DELETE',
        `/api/customers/${encodeURIComponent(partyId)}/gst-registrations/${encodeURIComponent(regId)}`
      ),

    addCustomerContact: (
      partyId: string,
      payload: { contactName: string; phone?: string; email?: string; role?: string; branchId?: string }
    ) =>
      request<{ contact: PartyContact }>(
        'POST',
        `/api/customers/${encodeURIComponent(partyId)}/contacts`,
        { body: payload }
      ),

    createCustomerGroup: (payload: { name: string; description?: string }) =>
      request<{ group: CustomerGroup }>('POST', '/api/customers/groups', { body: payload }),

    assignCustomerToGroup: (groupId: string, partyId: string) =>
      request<{ assigned: boolean }>(
        'POST',
        `/api/customers/groups/${encodeURIComponent(groupId)}/members`,
        { body: { partyId } }
      ),

    removeCustomerFromGroup: (groupId: string, partyId: string) =>
      request<{ removed: boolean }>(
        'DELETE',
        `/api/customers/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(partyId)}`
      ),

    setParentCustomer: (partyId: string, parentPartyId: string | null) =>
      parentPartyId
        ? request<{ party: any }>('PUT', `/api/customers/${encodeURIComponent(partyId)}/parent`, {
            body: { parentPartyId },
          })
        : request<{ party: any }>('DELETE', `/api/customers/${encodeURIComponent(partyId)}/parent`),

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

    updateDocument: (
      invoiceId: string,
      payload: Omit<Partial<Invoice>, 'items'> & {
        partyId: string;
        items: (Partial<InvoiceItem> & { rate?: number })[];
      }
    ) =>
      request<{ success: boolean; invoice: Invoice }>(
        'PUT',
        `/api/mobile/invoices/${encodeURIComponent(invoiceId)}`,
        { body: payload }
      ),

    deleteDocument: (invoiceId: string) =>
      request<{ success: boolean }>('DELETE', `/api/mobile/invoices/${encodeURIComponent(invoiceId)}`),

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
      payload.id
        ? request<{ success: boolean; expense: Expense }>(
            'PUT',
            `/api/mobile/expenses/${encodeURIComponent(payload.id)}`,
            { body: payload }
          )
        : request<{ success: boolean; expense: Expense }>('POST', '/api/mobile/expenses', {
            body: payload,
          }),

    deletePayment: (voucherId: string) =>
      request<{ success: boolean }>('DELETE', `/api/mobile/payments/${encodeURIComponent(voucherId)}`),

    deleteExpense: (expenseId: string) =>
      request<{ success: boolean }>('DELETE', `/api/mobile/expenses/${encodeURIComponent(expenseId)}`),

    // Hierarchical Accounting & Ageing Reports
    getAccountingOverview: () =>
      request<any>('GET', '/api/accounting/hierarchy/overview'),

    getPartyHierarchicalLedger: async (
      partyId: string,
      modeOrScope: 'child_only' | 'parent_consolidated' | 'branch_only' | 'entity' | 'branch' = 'entity',
      branchId?: string
    ) => {
      const scope =
        modeOrScope === 'child_only'
          ? 'entity'
          : modeOrScope === 'branch_only'
            ? 'branch'
            : modeOrScope;
      const qs = new URLSearchParams({ scope });
      if (branchId) qs.set('branchId', branchId);
      const res = await request<{ ledger: any }>(
        'GET',
        `/api/accounting/hierarchy/ledger/${encodeURIComponent(partyId)}?${qs.toString()}`
      );
      const ledger = res?.ledger || res;
      return {
        ledger,
        entries: ledger?.entries || [],
        closingBalance: ledger?.closingBalance ?? 0,
        closingBalanceType: ledger?.closingBalanceType || 'Dr',
        openingBalance: ledger?.openingBalance ?? 0,
        openingBalanceType: ledger?.openingBalanceType || 'Dr',
        totalInvoiced: ledger?.totalInvoiced ?? 0,
        totalCredited: ledger?.totalCredited ?? 0,
        totalPaid: ledger?.totalPaid ?? 0,
        netReceivableSigned: ledger?.netReceivableSigned ?? 0,
      };
    },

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

    declineInvitation: (rawToken: string) =>
      request<{ success: boolean; invitation: any }>(
        'POST',
        `/api/invitations/${encodeURIComponent(rawToken)}/decline`,
        { skipAuth: true }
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
        `/api/staff/clients/documents/${encodeURIComponent(docId)}/signed-url`
      ),

    // External Client Portal views
    getClientPortalBusinesses: () =>
      request<{ businesses: ClientBusinessAccess[] }>('GET', '/api/portal/businesses'),

    getClientPortalWorkspace: (businessId: string) =>
      request<{
        access: ClientBusinessAccess;
        businessName?: string;
        requests: DocumentRequestRecord[];
        documents: ClientDocumentRecord[];
        tasks: PortalTaskRecord[];
        comments: PortalCommentRecord[];
        notifications: PortalNotificationRecord[];
      }>('GET', `/api/portal/${encodeURIComponent(businessId)}/workspace`, {
        businessIdOverride: businessId,
      }),

    addClientPortalComment: (
      businessId: string,
      payload: { entityType: PortalEntityType; entityId: string; body: string }
    ) =>
      request<{ comment: PortalCommentRecord }>(
        'POST',
        `/api/portal/${encodeURIComponent(businessId)}/comments`,
        { body: payload, businessIdOverride: businessId }
      ),

    uploadClientPortalDocument: (
      businessId: string,
      payload: { requestId?: string | null; fileName: string; mimeType: string; contentBase64: string }
    ) =>
      request<{ document: ClientDocumentRecord }>(
        'POST',
        `/api/portal/${encodeURIComponent(businessId)}/documents`,
        { body: payload, businessIdOverride: businessId }
      ),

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

    // =========================================================================
    // FULL DESKTOP-PARITY OPERATIONS (INVENTORY, BANKING, ACCOUNTING, REPORTS)
    // =========================================================================

    // 1. Advanced Inventory: Godowns, Transfers, Batches & Expiry
    getGodowns: () =>
      request<{ warehouses: any[] }>('GET', '/api/operations/godowns'),

    saveGodown: (payload: {
      id?: string;
      name: string;
      code: string;
      address?: string;
      contactNumber?: string;
      isDefault?: boolean;
      isActive?: boolean;
    }) => request<{ success: boolean; warehouse: any }>('POST', '/api/operations/godowns', { body: payload }),

    getGodownHistory: (warehouseId: string) =>
      request<{ movements: any[] }>('GET', `/api/operations/godowns/${encodeURIComponent(warehouseId)}/history`),

    getStockTransfers: () =>
      request<{ transfers: any[] }>('GET', '/api/operations/transfers'),

    createStockTransfer: (
      payload: {
        sourceWarehouseId: string;
        destinationWarehouseId: string;
        date?: string;
        notes?: string;
        lines: Array<{ productId: string; quantity: number; batchNumber?: string }>;
      },
      idempotencyKey?: string
    ) =>
      request<{ transfer: any; replayed: boolean }>('POST', '/api/operations/transfers', {
        body: payload,
        idempotencyKey,
      }),

    cancelStockTransfer: (transferId: string, reason: string) =>
      request<{ success: boolean; transfer: any }>(
        'POST',
        `/api/operations/transfers/${encodeURIComponent(transferId)}/cancel`,
        { body: { reason } }
      ),

    getBatches: (params?: { warningDays?: number; productId?: string }) => {
      const qs = new URLSearchParams();
      if (params?.warningDays !== undefined) qs.set('warningDays', String(params.warningDays));
      if (params?.productId) qs.set('productId', params.productId);
      const q = qs.toString();
      return request<{ warningDays: number; batches: any[]; summary: any }>(
        'GET',
        `/api/operations/batches${q ? `?${q}` : ''}`
      );
    },

    saveBatch: (payload: {
      id?: string;
      productId: string;
      productName?: string;
      warehouseId?: string;
      batchNumber: string;
      manufacturingDate?: string;
      expiryDate: string;
      purchaseReference?: string;
      quantityReceived?: number;
      remainingQuantity?: number;
      unitCost?: number;
      mrp?: number;
    }) => request<{ success: boolean; batch: any }>('POST', '/api/operations/batches', { body: payload }),

    getBatchHistory: (batchId: string) =>
      request<{ batch: any; movements: any[] }>('GET', `/api/operations/batches/${encodeURIComponent(batchId)}/history`),

    // 2. Advanced Banking: Accounts, Cheques, Bounce, Fund Transfers, Statements & Recon
    getBankingOverview: () =>
      request<{
        bankAccounts: any[];
        cashAccounts: any[];
        cheques: any[];
        fundTransfers: any[];
        statements: any[];
        reconciliations: any[];
      }>('GET', '/api/operations/banking/overview'),

    saveBankAccount: (payload: any) =>
      request<{ success: boolean; bankAccount: any }>('POST', '/api/operations/banking/bank-accounts', { body: payload }),

    saveCashAccount: (payload: any) =>
      request<{ success: boolean; cashAccount: any }>('POST', '/api/operations/banking/cash-accounts', { body: payload }),

    createCheque: (payload: {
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
    }) => request<{ success: boolean; cheque: any }>('POST', '/api/operations/banking/cheques', { body: payload }),

    transitionCheque: (chequeId: string, status: string, details?: any) =>
      request<{ success: boolean; cheque: any }>(
        'POST',
        `/api/operations/banking/cheques/${encodeURIComponent(chequeId)}/transition`,
        { body: { status, ...details } }
      ),

    bounceCheque: (
      chequeId: string,
      payload: { reason: string; bankCharges?: number; bounceDate?: string },
      idempotencyKey?: string
    ) =>
      request<{ success: boolean; cheque: any; bounceJournal: any }>(
        'POST',
        `/api/operations/banking/cheques/${encodeURIComponent(chequeId)}/bounce`,
        { body: payload, idempotencyKey }
      ),

    createFundTransfer: (
      payload: {
        sourceAccountId: string;
        sourceAccountType: 'bank' | 'cash';
        destinationAccountId: string;
        destinationAccountType: 'bank' | 'cash';
        amount: number;
        date?: string;
        transferMode?: string;
        referenceNumber?: string;
        narration?: string;
      },
      idempotencyKey?: string
    ) =>
      request<{ success: boolean; transfer: any; journal: any; replayed: boolean }>(
        'POST',
        '/api/operations/banking/fund-transfers',
        { body: payload, idempotencyKey }
      ),

    importBankStatement: (payload: { bankAccountId: string; fileName: string; csvContent: string }) =>
      request<{ success: boolean; statement: any; importedLines: any[]; duplicateRowsSkipped: number }>(
        'POST',
        '/api/operations/banking/statements/import',
        { body: payload }
      ),

    getReconciliationWorkspace: (bankAccountId: string) =>
      request<{
        bankAccount: any;
        statementLines: any[];
        bookTransactions: any[];
        suggestedMatches: any[];
        reconciliations: any[];
      }>('GET', `/api/operations/banking/reconciliation/${encodeURIComponent(bankAccountId)}`),

    matchStatementLine: (
      lineId: string,
      payload: { action: 'match' | 'unmatch' | 'ignore'; bookTransactionId?: string; matchedType?: string }
    ) =>
      request<{ success: boolean; line: any }>(
        'POST',
        `/api/operations/banking/reconciliation/lines/${encodeURIComponent(lineId)}/match`,
        { body: payload }
      ),

    completeReconciliation: (payload: {
      bankAccountId: string;
      reconciliationDate?: string;
      statementClosingBalance: number;
      notes?: string;
    }) =>
      request<{ success: boolean; reconciliation: any }>(
        'POST',
        '/api/operations/banking/reconciliation/complete',
        { body: payload }
      ),

    // 3. Advanced Accounting: Manual Journal Vouchers & Financial Periods
    getAccounts: () => request<{ accounts: any[] }>('GET', '/api/operations/accounting/accounts'),

    getJournalEntries: () => request<{ journals: any[] }>('GET', '/api/operations/accounting/journals'),

    createManualJournal: (
      payload: {
        date: string;
        narration: string;
        status?: 'draft' | 'posted';
        lines: Array<{ accountId: string; debit: number; credit: number; partyId?: string; description?: string }>;
      },
      idempotencyKey?: string
    ) =>
      request<{ success: boolean; journal: any; replayed: boolean }>('POST', '/api/operations/accounting/journals', {
        body: payload,
        idempotencyKey,
      }),

    updateDraftJournal: (journalId: string, payload: any) =>
      request<{ success: boolean; journal: any }>(
        'PUT',
        `/api/operations/accounting/journals/${encodeURIComponent(journalId)}`,
        { body: payload }
      ),

    postDraftJournal: (journalId: string) =>
      request<{ success: boolean; journal: any }>(
        'POST',
        `/api/operations/accounting/journals/${encodeURIComponent(journalId)}/post`
      ),

    reverseJournal: (journalId: string, reason: string) =>
      request<{ success: boolean; original: any; reversal: any }>(
        'POST',
        `/api/operations/accounting/journals/${encodeURIComponent(journalId)}/reverse`,
        { body: { reason } }
      ),

    getFinancialPeriods: () => request<{ periods: any[] }>('GET', '/api/operations/accounting/periods'),

    lockFinancialPeriod: (periodId: string, reason?: string) =>
      request<{ success: boolean; period: any }>(
        'POST',
        `/api/operations/accounting/periods/${encodeURIComponent(periodId)}/lock`,
        { body: { reason } }
      ),

    unlockFinancialPeriod: (periodId: string, reason: string) =>
      request<{ success: boolean; period: any }>(
        'POST',
        `/api/operations/accounting/periods/${encodeURIComponent(periodId)}/unlock`,
        { body: { reason } }
      ),

    // 4. Complete 10-Category Reports & Real Exports (.xlsx & .csv)
    getFinancialReport: (
      category: string,
      filters?: {
        dateFrom?: string;
        dateTo?: string;
        preset?: string;
        accountId?: string;
        partyId?: string;
        branchId?: string;
        groupBy?: string;
        registerType?: string;
      }
    ) => {
      const qs = new URLSearchParams();
      if (filters) {
        for (const [k, v] of Object.entries(filters)) {
          if (v) qs.set(k, String(v));
        }
      }
      const q = qs.toString();
      return request<{ category: string; dateRange: any; data: any; accounts?: any[] }>(
        'GET',
        `/api/operations/reports/${encodeURIComponent(category)}${q ? `?${q}` : ''}`
      );
    },

    exportFinancialReport: (category: string, format: 'csv' | 'xlsx', filters?: any) =>
      request<{ filename: string; mimeType: string; format: 'csv' | 'xlsx'; contentBase64: string; rowCount: number }>(
        'POST',
        `/api/operations/reports/${encodeURIComponent(category)}/export`,
        { body: { format, filters } }
      ),

    // 5. Complete Server Backup & Restore
    // Export: .invbak, .json, .csv ONLY
    // Restore: .json, .vyb, .invbak, .csv ONLY
    exportFullBackup: (format: 'invbak' | 'json' | 'csv') =>
      request<{ id: string; filename: string; mimeType: string; format: string; metadata: any; contentBase64: string }>(
        'POST',
        '/api/backup/full/export',
        { body: { format }, timeoutMs: 45000 }
      ),

    previewFullRestore: (payload: {
      format?: 'invbak' | 'json' | 'vyb' | 'csv';
      contentBase64?: string;
      backupJson?: any;
      createNewBusiness?: boolean;
      remapIds?: boolean;
    }) =>
      request<{
        valid: boolean;
        detectedFormat: string;
        checksumMatch: boolean;
        schemaCompatible: boolean;
        validationErrors: string[];
        warnings: string[];
        skippedRecords?: Array<{ collection: string; recordId: string; reason: string }>;
        unmappedTables?: string[];
        unmappedFields?: Array<{ table: string; field: string; reason: string }>;
        attachmentsReport?: {
          declaredCount: number;
          metadataPreservedCount: number;
          missingBinariesCount: number;
          note: string;
        };
        idMappingsCount?: number;
        remapsIds?: boolean;
        supportsNewBusiness?: boolean;
        metadata: any;
        existingCounts: Record<string, number>;
        incomingCounts: Record<string, number>;
        conflicts: Record<string, number>;
        totalConflicts: number;
      }>('POST', '/api/backup/full/preview', { body: payload, timeoutMs: 45000 }),

    executeFullRestore: (payload: {
      format?: 'invbak' | 'json' | 'vyb' | 'csv';
      contentBase64?: string;
      backupJson?: any;
      mode: 'skip_duplicates' | 'overwrite_existing' | 'replace_all' | 'new_business';
      confirmed: boolean;
      fileName?: string;
      createNewBusiness?: boolean;
      newBusinessName?: string;
      remapIds?: boolean;
    }) =>
      request<{
        success: boolean;
        restoreId: string;
        restoredBusinessId?: string;
        preRestoreSnapshotId: string;
        format: string;
        mode: string;
        appliedCounts: Record<string, number>;
        skippedCounts: Record<string, number>;
        skippedRecords?: Array<{ collection: string; recordId: string; reason: string }>;
        unmappedTables?: string[];
        unmappedFields?: Array<{ table: string; field: string; reason: string }>;
        attachmentsReport?: {
          declaredCount: number;
          metadataPreservedCount: number;
          missingBinariesCount: number;
          note: string;
        };
        idMappingsCount?: number;
        warnings: string[];
      }>('POST', '/api/backup/full/restore', { body: payload, timeoutMs: 60000 }),

    getBackupHistory: () =>
      request<{ history: any[] }>('GET', '/api/backup/history'),

    // 6. In-App Email-OTP Password Reset (Brevo)
    sendPasswordResetOtp: (email: string) =>
      request<{ sent: boolean; email: string; expiresInSeconds: number }>(
        'POST',
        '/api/auth/forgot-password/send-otp',
        { body: { email }, timeoutMs: 25000 }
      ),

    verifyPasswordResetOtp: (email: string, otp: string) =>
      request<{ verified: boolean; email: string; resetToken: string }>(
        'POST',
        '/api/auth/forgot-password/verify-otp',
        { body: { email, otp } }
      ),

    completePasswordReset: (email: string, resetToken: string, newPassword: string) =>
      request<{ success: boolean; message: string }>(
        'POST',
        '/api/auth/forgot-password/reset-password',
        { body: { email, resetToken, newPassword } }
      ),

    // 7. Offline-first GST Compliance, Returns Preparation, GSTR-2B & E-Way Prep
    downloadGstBinary: async (relativePath: string): Promise<{ filename: string; mimeType: string; bytes: Uint8Array }> => {
      const token = await config.getAccessToken();
      if (!token) throw new ApiClientError('Authentication token is missing or expired.', 401, 'NO_SESSION');
      const bizId = config.getBusinessId();
      const baseUrl = config.baseUrl.replace(/\/$/, '');
      const cleanPath = relativePath.startsWith('/') ? relativePath : `/${relativePath}`;
      const res = await fetch(`${baseUrl}${cleanPath}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          ...(bizId ? { 'x-business-id': bizId } : {}),
        },
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new ApiClientError(err?.error || `Export failed (${res.status})`, res.status, err?.code);
      }
      const ab = await res.arrayBuffer();
      const disp = res.headers.get('content-disposition') || '';
      const match = disp.match(/filename="([^"]+)"/);
      return {
        filename: match?.[1] || `GST_Export_${Date.now()}`,
        mimeType: res.headers.get('content-type') || 'application/octet-stream',
        bytes: new Uint8Array(ab),
      };
    },
    getGstDashboard: (params?: { period?: string; dateFrom?: string; dateTo?: string; registrationGstin?: string }) => {
      const qs = new URLSearchParams();
      if (params?.period) qs.set('period', params.period);
      if (params?.dateFrom) qs.set('dateFrom', params.dateFrom);
      if (params?.dateTo) qs.set('dateTo', params.dateTo);
      if (params?.registrationGstin) qs.set('registrationGstin', params.registrationGstin);
      const q = qs.toString();
      return request<any>('GET', `/api/gst/dashboard${q ? `?${q}` : ''}`);
    },
    listGstRegistrations: () => request<{ registrations: any[] }>('GET', '/api/gst/registrations'),
    saveGstRegistration: (payload: Record<string, any>) =>
      request<{ registration: any }>('POST', '/api/gst/registrations', { body: payload }),
    deleteGstRegistration: (id: string) =>
      request<{ deleted: boolean }>('DELETE', `/api/gst/registrations/${encodeURIComponent(id)}`),
    previewGstReturn: (
      returnType: 'GSTR1' | 'GSTR3B' | 'GSTR4' | 'GSTR9' | 'GSTR9C',
      params?: {
        period?: string;
        dateFrom?: string;
        dateTo?: string;
        financialYear?: string;
        registrationGstin?: string;
      }
    ) => {
      const qs = new URLSearchParams();
      if (params?.period) qs.set('period', params.period);
      if (params?.dateFrom) qs.set('dateFrom', params.dateFrom);
      if (params?.dateTo) qs.set('dateTo', params.dateTo);
      if (params?.financialYear) qs.set('financialYear', params.financialYear);
      if (params?.registrationGstin) qs.set('registrationGstin', params.registrationGstin);
      const q = qs.toString();
      return request<{ returnType: string; preparationOnly: boolean; data: any }>(
        'GET',
        `/api/gst/returns/preview/${returnType}${q ? `?${q}` : ''}`
      );
    },
    listGstReturnDrafts: () => request<{ drafts: any[] }>('GET', '/api/gst/returns/drafts'),
    saveGstReturnDraft: (payload: Record<string, any>) =>
      request<{ draft: any }>('POST', '/api/gst/returns/drafts', { body: payload }),
    transitionGstReturnStatus: (id: string, status: 'draft' | 'reviewed' | 'locked') =>
      request<{ draft: any }>('POST', `/api/gst/returns/drafts/${encodeURIComponent(id)}/status`, {
        body: { status },
      }),
    getGstRegisters: (
      type: string,
      params?: { dateFrom?: string; dateTo?: string; partyId?: string; registrationGstin?: string }
    ) => {
      const qs = new URLSearchParams({ type });
      if (params?.dateFrom) qs.set('dateFrom', params.dateFrom);
      if (params?.dateTo) qs.set('dateTo', params.dateTo);
      if (params?.partyId) qs.set('partyId', params.partyId);
      if (params?.registrationGstin) qs.set('registrationGstin', params.registrationGstin);
      return request<{ registerType: string; rows: any[]; summary: any }>(
        'GET',
        `/api/gst/registers?${qs.toString()}`
      );
    },
    listGstLuts: () => request<{ luts: any[] }>('GET', '/api/gst/luts'),
    saveGstLut: (payload: Record<string, any>) =>
      request<{ lut: any }>('POST', '/api/gst/luts', { body: payload }),
    deleteGstLut: (id: string) =>
      request<{ deleted: boolean }>('DELETE', `/api/gst/luts/${encodeURIComponent(id)}`),
    listGstChallans: () => request<{ challans: any[] }>('GET', '/api/gst/challans'),
    saveGstChallan: (payload: Record<string, any>) =>
      request<{ challan: any }>('POST', '/api/gst/challans', { body: payload }),
    deleteGstChallan: (id: string) =>
      request<{ deleted: boolean }>('DELETE', `/api/gst/challans/${encodeURIComponent(id)}`),
    listEwayBills: () => request<{ ewayBills: any[] }>('GET', '/api/gst/eway-bills'),
    saveEwayBillPrep: (payload: Record<string, any>) =>
      request<{ ewayBill: any }>('POST', '/api/gst/eway-bills', { body: payload }),
    deleteEwayBillPrep: (id: string) =>
      request<{ deleted: boolean }>('DELETE', `/api/gst/eway-bills/${encodeURIComponent(id)}`),
    listGstMasterRates: () => request<{ rates: any[] }>('GET', '/api/gst/master/rates'),
    saveGstMasterRate: (payload: Record<string, any>) =>
      request<{ rate: any }>('POST', '/api/gst/master/rates', { body: payload }),
    validateGstinOffline: (gstin: string, strictChecksum = true) =>
      request<any>('POST', '/api/gst/validate-gstin', { body: { gstin, strictChecksum } }),
    listGstr2bBatches: () => request<{ batches: any[] }>('GET', '/api/gst/gstr2b/batches'),
    getGstr2bBatch: (id: string) =>
      request<{ batch: any }>('GET', `/api/gst/gstr2b/batches/${encodeURIComponent(id)}`),
    importGstr2b: (payload: Record<string, any>) =>
      request<any>('POST', '/api/gst/gstr2b/import', { body: payload, timeoutMs: 45000 }),
    resolveGstr2bMatch: (matchId: string, patch: Record<string, any>) =>
      request<{ match: any }>('PATCH', `/api/gst/gstr2b/matches/${encodeURIComponent(matchId)}`, {
        body: patch,
      }),
  };
}
