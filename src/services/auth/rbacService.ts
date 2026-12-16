import { BusinessRole, ActionPermission, ResourceScope, BusinessUser } from '../../types/workspace';

/**
 * Authoritative list of canonical BusinessRole identifiers stored in Postgres and enforced by Express/React.
 */
export const CANONICAL_ROLES: readonly BusinessRole[] = [
  'owner',
  'admin',
  'accountant',
  'sales_manager',
  'sales_staff',
  'purchase_manager',
  'inventory_manager',
  'cashier',
  'viewer',
] as const;

/**
 * Legacy SQL/external role aliases safely mapped to canonical roles.
 * Unknown or unmapped values resolve strictly to `null` (fail closed).
 */
export const LEGACY_ROLE_ALIASES: Readonly<Record<string, BusinessRole>> = {
  salesperson: 'sales_staff',
  sales_rep: 'sales_staff',
  administrator: 'admin',
  staff: 'sales_staff',
  read_only: 'viewer',
};

export interface RoleMetadata {
  role: BusinessRole;
  label: string;
  description: string;
  rank: number; // Higher rank denotes broader administrative authority
}

export const ROLE_METADATA: Readonly<Record<BusinessRole, RoleMetadata>> = {
  owner: {
    role: 'owner',
    label: 'Business Owner',
    description: 'Full control over business identity, banking, financial ledgers, team access, and ownership.',
    rank: 100,
  },
  admin: {
    role: 'admin',
    label: 'Administrator',
    description: 'Full operational and settings control; can manage operational team members below owner/admin.',
    rank: 90,
  },
  accountant: {
    role: 'accountant',
    label: 'Accountant / CA',
    description: 'Posting, reconciliation, expenses, ledgers, GST reports, and audit review; no team or settings control.',
    rank: 70,
  },
  sales_manager: {
    role: 'sales_manager',
    label: 'Sales Manager',
    description: 'Full sales lifecycle, customer management, approvals, and sales reporting.',
    rank: 60,
  },
  purchase_manager: {
    role: 'purchase_manager',
    label: 'Purchase Manager',
    description: 'Purchase orders/bills, supplier management, GRN/inventory intake, and expenses.',
    rank: 60,
  },
  inventory_manager: {
    role: 'inventory_manager',
    label: 'Inventory Manager',
    description: 'Product master, stock adjustments, transfers, warehouses, and stock valuation.',
    rank: 55,
  },
  sales_staff: {
    role: 'sales_staff',
    label: 'Sales Staff / Biller',
    description: 'Create quotations and sales invoices, manage basic customers, and view stock availability.',
    rank: 40,
  },
  cashier: {
    role: 'cashier',
    label: 'Cashier',
    description: 'Create counter sales bills, record receipts/banking entries, and view customers.',
    rank: 35,
  },
  viewer: {
    role: 'viewer',
    label: 'Viewer (Read-Only)',
    description: 'Read-only visibility into operational and financial screens without create, edit, delete, or admin actions.',
    rank: 10,
  },
};

/**
 * Explicit error thrown on authorization or RBAC failures across frontend and Express middleware.
 */
export class AuthorizationError extends Error {
  public readonly statusCode = 403;
  public readonly code = 'PERMISSION_DENIED';
  public readonly role: BusinessRole | string;
  public readonly action: ActionPermission;
  public readonly resource: ResourceScope;

  constructor(role: BusinessRole | string, action: ActionPermission, resource: ResourceScope) {
    super(`Unauthorized: Role '${role}' lacks permission to perform '${action}' on '${resource}'.`);
    this.name = 'AuthorizationError';
    this.role = role;
    this.action = action;
    this.resource = resource;
  }
}

/**
 * Canonical single-source-of-truth RBAC permission matrix across Frontend UI, Express API, and DB policies.
 * Covers: Business settings, Team/membership, Customers, Suppliers, Sales, Purchases, Payments/Banking,
 * Inventory, Expenses, Reports, Accounting/Ledgers, Data export, and Audit log access.
 */
export const ROLE_PERMISSIONS: Readonly<
  Record<BusinessRole, Partial<Record<ResourceScope, readonly ActionPermission[]>>>
> = {
  owner: {
    sales: ['view', 'create', 'edit', 'delete_draft', 'approve', 'post', 'cancel', 'export'],
    purchases: ['view', 'create', 'edit', 'delete_draft', 'approve', 'post', 'cancel', 'export'],
    inventory: ['view', 'create', 'edit', 'delete_draft', 'approve', 'post', 'cancel', 'export'],
    banking: ['view', 'create', 'edit', 'delete_draft', 'approve', 'post', 'cancel', 'export'],
    accounting: ['view', 'create', 'edit', 'delete_draft', 'approve', 'post', 'cancel', 'export'],
    parties: ['view', 'create', 'edit', 'delete_draft', 'export'],
    customers: ['view', 'create', 'edit', 'delete_draft', 'export'],
    suppliers: ['view', 'create', 'edit', 'delete_draft', 'export'],
    expenses: ['view', 'create', 'edit', 'delete_draft', 'approve', 'post', 'cancel', 'export'],
    reports: ['view', 'export'],
    settings: ['view', 'manage_settings', 'manage_users'],
    team: ['view', 'manage_users'],
    documents: ['view', 'create', 'edit', 'delete_draft', 'export'],
    // Append-only audit events: no ordinary role (even owner) has edit/delete permission via RBAC
    audit: ['view', 'create'],
  },
  admin: {
    sales: ['view', 'create', 'edit', 'delete_draft', 'approve', 'post', 'cancel', 'export'],
    purchases: ['view', 'create', 'edit', 'delete_draft', 'approve', 'post', 'cancel', 'export'],
    inventory: ['view', 'create', 'edit', 'delete_draft', 'approve', 'post', 'cancel', 'export'],
    banking: ['view', 'create', 'edit', 'delete_draft', 'approve', 'post', 'cancel', 'export'],
    accounting: ['view', 'create', 'edit', 'delete_draft', 'approve', 'post', 'cancel', 'export'],
    parties: ['view', 'create', 'edit', 'delete_draft', 'export'],
    customers: ['view', 'create', 'edit', 'delete_draft', 'export'],
    suppliers: ['view', 'create', 'edit', 'delete_draft', 'export'],
    expenses: ['view', 'create', 'edit', 'delete_draft', 'approve', 'post', 'cancel', 'export'],
    reports: ['view', 'export'],
    settings: ['view', 'manage_settings'],
    team: ['view', 'manage_users'], // Guarded by canManageRole('admin', targetRole): cannot touch owner/admin
    documents: ['view', 'create', 'edit', 'delete_draft', 'export'],
    audit: ['view', 'create'],
  },
  accountant: {
    sales: ['view', 'post', 'export'],
    purchases: ['view', 'post', 'export'],
    inventory: ['view', 'export'],
    banking: ['view', 'create', 'edit', 'post', 'export'],
    accounting: ['view', 'create', 'edit', 'post', 'export'],
    parties: ['view', 'edit', 'export'],
    customers: ['view', 'edit', 'export'],
    suppliers: ['view', 'edit', 'export'],
    expenses: ['view', 'create', 'edit', 'post', 'export'],
    reports: ['view', 'export'],
    documents: ['view', 'create', 'export'],
    audit: ['view', 'create'],
  },
  sales_manager: {
    sales: ['view', 'create', 'edit', 'delete_draft', 'approve', 'post', 'cancel', 'export'],
    parties: ['view', 'create', 'edit', 'export'],
    customers: ['view', 'create', 'edit', 'export'],
    inventory: ['view'],
    reports: ['view', 'export'],
    documents: ['view', 'create', 'export'],
    audit: ['create'],
  },
  sales_staff: {
    sales: ['view', 'create'],
    parties: ['view', 'create'],
    customers: ['view', 'create'],
    inventory: ['view'],
    audit: ['create'],
  },
  purchase_manager: {
    purchases: ['view', 'create', 'edit', 'delete_draft', 'approve', 'post', 'cancel', 'export'],
    parties: ['view', 'create', 'edit', 'export'],
    suppliers: ['view', 'create', 'edit', 'export'],
    inventory: ['view', 'create', 'edit'],
    expenses: ['view', 'create', 'edit'],
    reports: ['view', 'export'],
    documents: ['view', 'create'],
    audit: ['create'],
  },
  inventory_manager: {
    inventory: ['view', 'create', 'edit', 'post', 'export'],
    purchases: ['view'],
    sales: ['view'],
    suppliers: ['view'],
    reports: ['view', 'export'],
    audit: ['create'],
  },
  cashier: {
    sales: ['view', 'create'],
    banking: ['view', 'create'],
    parties: ['view'],
    customers: ['view'],
    expenses: ['view', 'create'],
    audit: ['create'],
  },
  viewer: {
    sales: ['view'],
    purchases: ['view'],
    inventory: ['view'],
    banking: ['view'],
    accounting: ['view'],
    parties: ['view'],
    customers: ['view'],
    suppliers: ['view'],
    expenses: ['view'],
    reports: ['view'],
    documents: ['view'],
  },
};

/**
 * Normalizes a persisted or external role string into a canonical BusinessRole.
 * Maps legacy aliases (e.g., 'salesperson' -> 'sales_staff') and returns null for unknown roles.
 */
export function normalizeBusinessRole(rawRole?: string | null): BusinessRole | null {
  if (!rawRole || typeof rawRole !== 'string') return null;
  const cleaned = rawRole.trim().toLowerCase();
  if ((CANONICAL_ROLES as readonly string[]).includes(cleaned)) {
    return cleaned as BusinessRole;
  }
  if (cleaned in LEGACY_ROLE_ALIASES) {
    return LEGACY_ROLE_ALIASES[cleaned];
  }
  return null;
}

const PURCHASE_SCOPE_DOCUMENT_TYPES = new Set([
  'purchase invoice',
  'purchase',
  'purchase order',
  'purchase return',
  'debit note',
  'purchase credit note',
]);

/**
 * Returns true if the transaction document type belongs to the Purchase authorization domain.
 */
export function isPurchaseScopeDocumentType(docType?: string | null): boolean {
  const cleaned = String(docType || '').trim().toLowerCase();
  return PURCHASE_SCOPE_DOCUMENT_TYPES.has(cleaned);
}

/**
 * Maps any invoice/purchase/return/order document type to its canonical RBAC resource scope.
 */
export function getDocumentPermissionScope(docType?: string | null): 'purchases' | 'sales' {
  return isPurchaseScopeDocumentType(docType) ? 'purchases' : 'sales';
}

/**
 * Checks whether a given role has permission to perform an action on a resource.
 * Enforces explicit permission lookup (does not grant audit tampering or unknown actions).
 */
export function hasPermission(
  role: BusinessRole | string | null | undefined,
  action: ActionPermission,
  resource: ResourceScope
): boolean {
  const canonical = normalizeBusinessRole(role);
  if (!canonical) return false;
  const resourcePerms = ROLE_PERMISSIONS[canonical]?.[resource];
  if (!resourcePerms) return false;
  return resourcePerms.includes(action);
}

/**
 * Asserts that the role has permission, throwing an AuthorizationError if denied.
 */
export function assertPermission(
  role: BusinessRole | string | null | undefined,
  action: ActionPermission,
  resource: ResourceScope
): void {
  const canonical = normalizeBusinessRole(role);
  if (!canonical || !hasPermission(canonical, action, resource)) {
    throw new AuthorizationError(String(role || 'unknown'), action, resource);
  }
}

/**
 * Validates whether an actor role may assign, modify, or revoke a target membership role.
 * - Owners may manage any non-owner role.
 * - Admins may manage operational roles below admin (cannot assign/modify/revoke owner or admin).
 * - Other roles cannot manage team memberships.
 */
export function canManageRole(
  actorRole: BusinessRole | string | null | undefined,
  targetRole: BusinessRole | string | null | undefined,
  isSelfTarget = false
): boolean {
  const actor = normalizeBusinessRole(actorRole);
  const target = normalizeBusinessRole(targetRole);
  if (!actor || !target) return false;
  if (isSelfTarget) return false; // Prevent self-promotion or self-lockout

  if (actor === 'owner') {
    return target !== 'owner';
  }
  if (actor === 'admin') {
    return target !== 'owner' && target !== 'admin';
  }
  return false;
}

/**
 * Authorizes a BusinessUser record strictly against active status and canonical role permissions.
 */
export function authorizeBusinessMembership(
  member: Pick<BusinessUser, 'role' | 'isActive'> | null | undefined,
  action: ActionPermission,
  resource: ResourceScope
): boolean {
  if (!member || !member.isActive) return false;
  return hasPermission(member.role, action, resource);
}
