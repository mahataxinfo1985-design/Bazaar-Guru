import { Request, Response, NextFunction } from 'express';
import { getSupabaseAdmin } from '../lib/supabaseAdmin';
import { BusinessRole, ActionPermission, ResourceScope } from '../../src/types/workspace';
import {
  hasPermission,
  normalizeBusinessRole,
  ROLE_PERMISSIONS,
} from '../../src/services/auth/rbacService';

export interface AuthenticatedRequest extends Request {
  userId?: string;
  userEmail?: string;
  userPhone?: string;
  businessId?: string;
  businessRole?: BusinessRole;
}

export type TokenVerifier = (token: string) => Promise<{ id: string; email?: string; phone?: string } | null>;

export type MembershipLookupResult =
  | {
      found: true;
      businessId: string;
      role: BusinessRole;
      isActive: true;
    }
  | {
      found: false;
      reason:
        | 'MISSING_BUSINESS_CONTEXT'
        | 'NOT_FOUND'
        | 'REVOKED'
        | 'INVALID_ROLE'
        | 'SCHEMA_ERROR';
      detail?: string;
    };

export type MembershipResolver = (
  userId: string,
  requestedBusinessId?: string | null
) => Promise<MembershipLookupResult>;

const defaultVerifier: TokenVerifier = async (token: string) => {
  const admin = getSupabaseAdmin();
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user) {
    return null;
  }
  return {
    id: data.user.id,
    email: data.user.email,
    phone: data.user.phone,
  };
};

/**
 * Queries authoritative PostgreSQL `profiles` + `business_members` via Admin client.
 * Never falls back to `userId` as `businessId` and never creates a business automatically.
 */
export const defaultMembershipResolver: MembershipResolver = async (
  userId: string,
  requestedBusinessId?: string | null
): Promise<MembershipLookupResult> => {
  try {
    const admin = getSupabaseAdmin();
    let targetBusinessId = requestedBusinessId?.trim() || '';

    // When client omits explicit x-business-id, resolve ONLY via verified profiles.active_business_id
    if (!targetBusinessId) {
      const { data: profile, error: profErr } = await admin
        .from('profiles')
        .select('active_business_id')
        .eq('id', userId)
        .maybeSingle();

      if (profErr) {
        return {
          found: false,
          reason: 'SCHEMA_ERROR',
          detail: profErr.message,
        };
      }

      targetBusinessId = profile?.active_business_id ? String(profile.active_business_id).trim() : '';
      if (!targetBusinessId) {
        return {
          found: false,
          reason: 'MISSING_BUSINESS_CONTEXT',
          detail: 'No active business selected or authorized for this user.',
        };
      }
    }

    const { data: membership, error: memErr } = await admin
      .from('business_members')
      .select('business_id, role, is_active, revoked_at')
      .eq('business_id', targetBusinessId)
      .eq('user_id', userId)
      .maybeSingle();

    if (memErr) {
      return {
        found: false,
        reason: 'SCHEMA_ERROR',
        detail: memErr.message,
      };
    }

    if (!membership) {
      return {
        found: false,
        reason: 'NOT_FOUND',
      };
    }

    if (!membership.is_active || membership.revoked_at) {
      return {
        found: false,
        reason: 'REVOKED',
      };
    }

    const canonicalRole = normalizeBusinessRole(membership.role);
    if (!canonicalRole) {
      return {
        found: false,
        reason: 'INVALID_ROLE',
        detail: `Unrecognized membership role "${membership.role}".`,
      };
    }

    return {
      found: true,
      businessId: String(membership.business_id),
      role: canonicalRole,
      isActive: true,
    };
  } catch (err: any) {
    return {
      found: false,
      reason: 'SCHEMA_ERROR',
      detail: err?.message || 'Unexpected error resolving business membership.',
    };
  }
};

/**
 * Extracts requested business identifier from headers or request payload,
 * rejecting conflicting values across headers, query, and body.
 */
function extractRequestedBusinessId(req: AuthenticatedRequest): {
  value?: string;
  conflict?: boolean;
} {
  const headerVal =
    typeof req.headers['x-business-id'] === 'string' ? req.headers['x-business-id'].trim() : '';
  const queryVal =
    typeof req.query?.businessId === 'string' ? req.query.businessId.trim() : '';
  const bodyVal =
    req.body && !Buffer.isBuffer(req.body) && typeof req.body.businessId === 'string'
      ? req.body.businessId.trim()
      : '';

  const provided = Array.from(new Set([headerVal, queryVal, bodyVal].filter(Boolean)));
  if (provided.length > 1) {
    return { conflict: true };
  }
  return { value: provided[0] || undefined };
}

/**
 * Step 1 Middleware: Verifies Supabase Bearer JWT strictly (returns 401 when missing/invalid).
 */
export function requireAuthentication(verifier: TokenVerifier = defaultVerifier) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const authHeader = req.headers.authorization || '';
      const match = authHeader.match(/^Bearer\s+(.+)$/i);
      if (!match) {
        return res.status(401).json({
          error: 'Authentication required. Missing Bearer token.',
          code: 'UNAUTHORIZED',
        });
      }

      const token = match[1].trim();
      if (!token) {
        return res.status(401).json({
          error: 'Authentication required. Empty Bearer token.',
          code: 'UNAUTHORIZED',
        });
      }

      const user = await verifier(token);
      if (!user) {
        return res.status(401).json({
          error: 'Invalid or expired authentication session.',
          code: 'INVALID_SESSION',
        });
      }

      req.userId = user.id;
      req.userEmail = user.email;
      req.userPhone = user.phone;
      return next();
    } catch (err: any) {
      return res.status(401).json({
        error: err?.message || 'Authentication failed.',
        code: 'AUTH_ERROR',
      });
    }
  };
}

/**
 * Step 2 Middleware: Resolves requested business context and verifies active membership + canonical role.
 * Never trusts client businessId blindly and never falls back to userId.
 */
export function requireBusinessMembership(
  membershipResolver: MembershipResolver = defaultMembershipResolver
) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.userId) {
      return res.status(401).json({
        error: 'Authentication required before resolving business membership.',
        code: 'UNAUTHORIZED',
      });
    }

    const extracted = extractRequestedBusinessId(req);
    if (extracted.conflict) {
      return res.status(400).json({
        error: 'Conflicting business identifiers supplied in header and body.',
        code: 'BUSINESS_CONTEXT_CONFLICT',
      });
    }

    const result = await membershipResolver(req.userId, extracted.value);
    if (result.found === false) {
      if (result.reason === 'SCHEMA_ERROR') {
        return res.status(503).json({
          error:
            result.detail ||
            'Workspace database permissions or schema are not initialized yet.',
          code: 'TENANT_AUTHORIZATION_FAILED',
        });
      }
      const codeMap: Record<string, string> = {
        MISSING_BUSINESS_CONTEXT: 'BUSINESS_CONTEXT_REQUIRED',
        REVOKED: 'MEMBERSHIP_REVOKED',
        INVALID_ROLE: 'INVALID_ROLE',
        NOT_FOUND: 'TENANT_FORBIDDEN',
      };
      return res.status(403).json({
        error:
          result.reason === 'REVOKED'
            ? 'Access denied: your membership for this business has been revoked.'
            : result.reason === 'MISSING_BUSINESS_CONTEXT'
            ? 'Access denied: no authorized active business context was resolved.'
            : 'Access denied: you do not have active membership for this business tenant.',
        code: codeMap[result.reason] || 'TENANT_FORBIDDEN',
      });
    }

    req.businessId = result.businessId;
    req.businessRole = result.role;
    return next();
  };
}

/**
 * Alias preserving semantic naming for callers distinguishing context + membership checks.
 */
export const requireBusinessContext = requireBusinessMembership;

/**
 * Step 3 Middleware: Enforces canonical RBAC permissions from resolved server membership role.
 * Never reads role from request headers, request body, or frontend claims.
 */
export function requirePermission(action: ActionPermission, resource: ResourceScope) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.businessId || !req.businessRole) {
      return res.status(403).json({
        error: 'Access denied: verified business role is required.',
        code: 'TENANT_FORBIDDEN',
      });
    }

    if (!hasPermission(req.businessRole, action, resource)) {
      return res.status(403).json({
        error: `Forbidden: Role '${req.businessRole}' lacks permission to perform '${action}' on '${resource}'.`,
        code: 'PERMISSION_DENIED',
        role: req.businessRole,
        action,
        resource,
      });
    }

    return next();
  };
}

/**
 * Guard requiring at least one mutating business permission (blocks read-only roles such as 'viewer').
 */
export function requireNonReadOnlyMember() {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.businessId || !req.businessRole) {
      return res.status(403).json({
        error: 'Access denied: verified business role is required.',
        code: 'TENANT_FORBIDDEN',
      });
    }

    const perms = ROLE_PERMISSIONS[req.businessRole];
    const hasAnyWriteAction = Object.values(perms || {}).some((actions) =>
      actions?.some((a) => a !== 'view' && a !== 'export')
    );
    if (!hasAnyWriteAction) {
      return res.status(403).json({
        error: `Forbidden: Read-only role '${req.businessRole}' cannot modify workspace data.`,
        code: 'PERMISSION_DENIED',
        role: req.businessRole,
      });
    }
    return next();
  };
}

/**
 * Combined middleware factory verifying JWT + active business membership + canonical role attachment.
 */
export function createAuthMiddleware(
  verifier: TokenVerifier = defaultVerifier,
  membershipResolver: MembershipResolver = defaultMembershipResolver
) {
  const authStep = requireAuthentication(verifier);
  const membershipStep = requireBusinessMembership(membershipResolver);

  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    authStep(req, res, (err?: any) => {
      if (err) return next(err);
      membershipStep(req, res, next);
    });
  };
}
