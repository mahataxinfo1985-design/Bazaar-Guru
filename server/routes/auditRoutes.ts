import { Router } from 'express';
import {
  createAuthMiddleware,
  requirePermission,
  AuthenticatedRequest,
  TokenVerifier,
  MembershipResolver,
} from '../auth/authMiddleware';
import { getSupabaseAdmin } from '../lib/supabaseAdmin';

/**
 * Append-only Business Audit Events router.
 * - Actor (`user_id`) and tenant (`business_id`) are ALWAYS derived server-side from verified auth context.
 * - Reads require `'view'` permission on `'audit'` (owner, admin, accountant).
 * - Updates and deletes are NOT exposed by the API and are blocked at database RLS/privilege level.
 */
export function createAuditRouter(options?: {
  tokenVerifier?: TokenVerifier;
  membershipResolver?: MembershipResolver;
}) {
  const router = Router();
  const requireAuth = createAuthMiddleware(options?.tokenVerifier, options?.membershipResolver);

  // GET /api/audit-events — privileged roles only (owner, admin, accountant)
  router.get(
    '/',
    requireAuth,
    requirePermission('view', 'audit'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const limitRaw = req.query.limit !== undefined ? Number(req.query.limit) : 100;
        const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 500) : 100;

        const admin = getSupabaseAdmin();
        let query = admin
          .from('audit_events')
          .select('id, business_id, user_id, action, entity_type, entity_id, details, timestamp')
          .eq('business_id', req.businessId!)
          .order('timestamp', { ascending: false })
          .limit(limit);

        if (typeof req.query.entityType === 'string' && req.query.entityType.trim()) {
          query = query.eq('entity_type', req.query.entityType.trim());
        }
        if (typeof req.query.entityId === 'string' && req.query.entityId.trim()) {
          query = query.eq('entity_id', req.query.entityId.trim());
        }

        const { data, error } = await query;
        if (error) {
          return res.status(500).json({ error: error.message, code: 'AUDIT_READ_FAILED' });
        }

        return res.status(200).json({ events: data || [] });
      } catch (err: any) {
        return res.status(500).json({ error: err?.message || 'Failed to load audit events.' });
      }
    }
  );

  // POST /api/audit-events — append-only insert; actor identity strictly overwritten from verified JWT
  router.post(
    '/',
    requireAuth,
    requirePermission('create', 'audit'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const { action, entityType, entityId, details } = req.body || {};
        if (
          typeof action !== 'string' ||
          !action.trim() ||
          typeof entityType !== 'string' ||
          !entityType.trim() ||
          typeof entityId !== 'string' ||
          !entityId.trim()
        ) {
          return res.status(400).json({
            error: 'Missing required fields: action, entityType, and entityId.',
            code: 'INVALID_AUDIT_EVENT',
          });
        }

        const sanitizedRecord = {
          id: `audit_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          business_id: req.businessId!, // Strictly server-resolved tenant
          user_id: req.userId!, // Strictly server-resolved actor (never trust body userId)
          action: action.trim().slice(0, 100),
          entity_type: entityType.trim().slice(0, 64),
          entity_id: entityId.trim().slice(0, 128),
          details: details && typeof details === 'object' ? details : {},
          timestamp: new Date().toISOString(),
        };

        const admin = getSupabaseAdmin();
        const { error } = await admin.from('audit_events').insert(sanitizedRecord);
        if (error) {
          return res.status(500).json({ error: error.message, code: 'AUDIT_WRITE_FAILED' });
        }

        return res.status(201).json({ success: true, event: sanitizedRecord });
      } catch (err: any) {
        return res.status(500).json({ error: err?.message || 'Failed to record audit event.' });
      }
    }
  );

  // Explicitly block PUT/PATCH/DELETE on audit events at router level
  router.all(['/', '/:id'], (_req, res) => {
    return res.status(405).json({
      error: 'Audit events are append-only; updates and deletions are prohibited.',
      code: 'AUDIT_IMMUTABLE',
    });
  });

  return router;
}
