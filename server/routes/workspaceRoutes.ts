import { Router } from 'express';
import { createAuthMiddleware, AuthenticatedRequest, TokenVerifier } from '../auth/authMiddleware';
import { getSupabaseAdmin } from '../lib/supabaseAdmin';

const SNAPSHOT_BUCKET = 'business-documents';

function buildSnapshotPath(userId: string, businessId?: string): string {
  const safeUser = String(userId).replace(/[^a-zA-Z0-9_-]/g, '');
  const safeBiz = String(businessId || userId).replace(/[^a-zA-Z0-9_-]/g, '');
  return `workspace-snapshots/${safeUser}/${safeBiz}.json`;
}

export function createWorkspaceRouter(options?: { tokenVerifier?: TokenVerifier }) {
  const router = Router();
  const requireAuth = createAuthMiddleware(options?.tokenVerifier);

  router.get('/snapshot', requireAuth, async (req: AuthenticatedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      const admin = getSupabaseAdmin();
      const objectPath = buildSnapshotPath(req.userId!, req.businessId);
      const { data, error } = await admin.storage.from(SNAPSHOT_BUCKET).download(objectPath);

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

  router.put('/snapshot', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const payload = req.body?.data;
      if (!payload || typeof payload !== 'object') {
        return res.status(400).json({ success: false, error: 'Missing workspace data payload.' });
      }

      const admin = getSupabaseAdmin();
      const objectPath = buildSnapshotPath(req.userId!, req.businessId);
      const envelope = {
        userId: req.userId,
        businessId: req.businessId || req.userId,
        updatedAt: new Date().toISOString(),
        data: payload,
      };

      const { error } = await admin.storage
        .from(SNAPSHOT_BUCKET)
        .upload(objectPath, Buffer.from(JSON.stringify(envelope), 'utf8'), {
          contentType: 'application/json',
          cacheControl: '0',
          upsert: true,
        });

      if (error) {
        return res.status(500).json({ success: false, error: error.message });
      }

      return res.status(200).json({
        success: true,
        updatedAt: envelope.updatedAt,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Failed to save workspace snapshot.',
      });
    }
  });

  router.delete('/snapshot', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const admin = getSupabaseAdmin();
      const objectPath = buildSnapshotPath(req.userId!, req.businessId);
      await admin.storage.from(SNAPSHOT_BUCKET).remove([objectPath]);
      return res.status(200).json({ success: true });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message });
    }
  });

  return router;
}
