import { Request, Response, NextFunction } from 'express';
import { getSupabaseAdmin } from '../../src/lib/supabase';

export interface AuthenticatedRequest extends Request {
  userId?: string;
  userEmail?: string;
  businessId?: string;
}

export type TokenVerifier = (token: string) => Promise<{ id: string; email?: string } | null>;

const defaultVerifier: TokenVerifier = async (token: string) => {
  const admin = getSupabaseAdmin();
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user) {
    return null;
  }
  return {
    id: data.user.id,
    email: data.user.email,
  };
};

/**
 * Verifies Supabase Bearer JWT and validates tenant membership if x-business-id differs from user.id.
 * Rejects unauthenticated requests with 401 and cross-tenant spoofing attempts with 403.
 */
export function createAuthMiddleware(verifier: TokenVerifier = defaultVerifier) {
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

      const requestedBusinessId =
        (typeof req.headers['x-business-id'] === 'string' && req.headers['x-business-id'].trim()) ||
        (req.body && typeof req.body.businessId === 'string' && req.body.businessId.trim()) ||
        user.id;

      // Enforce strict tenant isolation when a different businessId is requested
      if (requestedBusinessId !== user.id) {
        try {
          const admin = getSupabaseAdmin();
          const { data: membership, error: memErr } = await admin
            .from('business_members')
            .select('id, is_active')
            .eq('business_id', requestedBusinessId)
            .eq('user_id', user.id)
            .eq('is_active', true)
            .maybeSingle();

          if (memErr || !membership) {
            return res.status(403).json({
              error: 'Access denied: you do not have active membership for this business tenant.',
              code: 'TENANT_FORBIDDEN',
            });
          }
        } catch {
          return res.status(403).json({
            error: 'Access denied: tenant authorization check failed.',
            code: 'TENANT_FORBIDDEN',
          });
        }
      }

      req.userId = user.id;
      req.userEmail = user.email;
      req.businessId = requestedBusinessId;
      return next();
    } catch (err: any) {
      return res.status(401).json({
        error: err?.message || 'Authentication failed.',
        code: 'AUTH_ERROR',
      });
    }
  };
}
