import { Router } from 'express';
import {
  createAuthMiddleware,
  requireNonReadOnlyMember,
  requirePermission,
  AuthenticatedRequest,
  TokenVerifier,
  MembershipResolver,
} from '../auth/authMiddleware';
import { getSupabaseAdmin } from '../lib/supabaseAdmin';

const SNAPSHOT_BUCKET = 'business-documents';

/**
 * Shared business snapshot path keyed by verified `businessId`,
 * enabling all active members of a business to collaborate on the same cloud state.
 */
export function buildSharedSnapshotPath(businessId: string): string {
  const safeBiz = String(businessId).replace(/[^a-zA-Z0-9_-]/g, '');
  return `workspace-snapshots/biz/${safeBiz}.json`;
}

/**
 * Legacy per-user snapshot path retained strictly as a read/cleanup fallback
 * so pre-Phase-2 user snapshots migrate cleanly on next save without data loss.
 */
export function buildLegacyUserSnapshotPath(userId: string, businessId?: string): string {
  const safeUser = String(userId).replace(/[^a-zA-Z0-9_-]/g, '');
  const safeBiz = String(businessId || userId).replace(/[^a-zA-Z0-9_-]/g, '');
  return `workspace-snapshots/${safeUser}/${safeBiz}.json`;
}

export function createWorkspaceRouter(options?: {
  tokenVerifier?: TokenVerifier;
  membershipResolver?: MembershipResolver;
}) {
  const router = Router();
  const requireAuth = createAuthMiddleware(options?.tokenVerifier, options?.membershipResolver);

  router.get('/snapshot', requireAuth, async (req: AuthenticatedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      const admin = getSupabaseAdmin();
      const sharedPath = buildSharedSnapshotPath(req.businessId!);
      let { data, error } = await admin.storage.from(SNAPSHOT_BUCKET).download(sharedPath);

      // Seamless legacy read fallback if shared business snapshot hasn't been written yet
      if (error || !data) {
        const legacyBizPath = buildLegacyUserSnapshotPath(req.userId!, req.businessId);
        const legacySelfPath = buildLegacyUserSnapshotPath(req.userId!, req.userId);
        const fallbackPaths = Array.from(new Set([legacyBizPath, legacySelfPath]));
        for (const p of fallbackPaths) {
          const resFallback = await admin.storage.from(SNAPSHOT_BUCKET).download(p);
          if (!resFallback.error && resFallback.data) {
            data = resFallback.data;
            error = null;
            break;
          }
        }
      }

      if (error || !data) {
        return res.status(200).json({ exists: false, snapshot: null });
      }

      const rawText = await data.text();
      const parsed = JSON.parse(rawText);
      return res.status(200).json({ exists: true, snapshot: parsed });
    } catch (err: any) {
      return res.status(200).json({ exists: false, snapshot: null, warning: err?.message });
    }
  });

  router.put('/snapshot', requireAuth, requireNonReadOnlyMember(), async (req: AuthenticatedRequest, res) => {
    try {
      const payload = req.body?.data;
      if (!payload || typeof payload !== 'object') {
        return res.status(400).json({ success: false, error: 'Missing workspace data payload.' });
      }

      const admin = getSupabaseAdmin();
      const sharedPath = buildSharedSnapshotPath(req.businessId!);
      const envelope = {
        userId: req.userId,
        lastModifiedBy: req.userId,
        businessId: req.businessId,
        updatedAt: new Date().toISOString(),
        data: payload,
      };

      const { error } = await admin.storage
        .from(SNAPSHOT_BUCKET)
        .upload(sharedPath, Buffer.from(JSON.stringify(envelope), 'utf8'), {
          contentType: 'application/json',
          cacheControl: '0',
          upsert: true,
        });

      if (error) {
        return res.status(500).json({ success: false, error: error.message });
      }

      return res.status(200).json({
        success: true,
        businessId: req.businessId,
        updatedAt: envelope.updatedAt,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Failed to save workspace snapshot.',
      });
    }
  });

  router.delete(
    '/snapshot',
    requireAuth,
    requirePermission('manage_settings', 'settings'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const admin = getSupabaseAdmin();
        const sharedPath = buildSharedSnapshotPath(req.businessId!);
        const legacyPath = buildLegacyUserSnapshotPath(req.userId!, req.businessId);
        await admin.storage.from(SNAPSHOT_BUCKET).remove([sharedPath, legacyPath]);
        return res.status(200).json({ success: true });
      } catch (err: any) {
        return res.status(500).json({ success: false, error: err?.message });
      }
    }
  );

  return router;
}
