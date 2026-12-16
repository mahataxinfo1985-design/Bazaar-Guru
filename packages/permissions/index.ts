export {
  CANONICAL_ROLES,
  LEGACY_ROLE_ALIASES,
  ROLE_METADATA,
  ROLE_PERMISSIONS,
  AuthorizationError,
  normalizeBusinessRole,
  isPurchaseScopeDocumentType,
  getDocumentPermissionScope,
  hasPermission,
  assertPermission,
  canManageRole,
  type RoleMetadata,
} from '../../src/services/auth/rbacService';
