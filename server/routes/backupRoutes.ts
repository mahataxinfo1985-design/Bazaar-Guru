import { Router, raw } from 'express';
import {
  createAuthMiddleware,
  requirePermission,
  AuthenticatedRequest,
  TokenVerifier,
  MembershipResolver,
} from '../auth/authMiddleware';
import { inspectVybArchive, parseAndImportVybArchive } from '../vyb/adapters/adapterRegistry';
import { exportBusinessDataToVyb } from '../vyb/vybExporter';
import { VybSecurityError, VYB_LIMITS } from '../vyb/vybArchiveParser';
import { HsnRepository, getHsnRepository } from '../hsn/hsnRepository';

function extractUploadBuffer(req: any): Buffer {
  if (Buffer.isBuffer(req.body)) {
    return req.body;
  }
  if (req.body && typeof req.body.contentBase64 === 'string') {
    return Buffer.from(req.body.contentBase64, 'base64');
  }
  throw new VybSecurityError('MISSING_FILE', 'No .vyb archive binary or base64 payload provided.', 400);
}

export function createBackupRouter(options?: {
  hsnRepo?: HsnRepository;
  tokenVerifier?: TokenVerifier;
  membershipResolver?: MembershipResolver;
}) {
  const router = Router();
  const hsnRepo = options?.hsnRepo || getHsnRepository();
  const requireAuth = createAuthMiddleware(options?.tokenVerifier, options?.membershipResolver);

  const rawParser = raw({
    limit: VYB_LIMITS.MAX_ARCHIVE_BYTES,
    type: ['application/octet-stream', 'application/zip', 'application/x-vyb'],
  });

  // Preview / inspect .vyb archive structure and schema safely without persisting data
  router.post(
    '/vyb/inspect',
    requireAuth,
    requirePermission('view', 'settings'),
    rawParser,
    async (req: AuthenticatedRequest, res) => {
      try {
        const buf = extractUploadBuffer(req);
        const inspection = await inspectVybArchive(buf);
        return res.status(200).json(inspection);
      } catch (err: any) {
        const status = err instanceof VybSecurityError ? err.statusCode : 400;
        return res.status(status).json({
          valid: false,
          code: err?.code || 'VYB_INSPECT_FAILED',
          error: err?.message || 'Failed to inspect .vyb archive.',
        });
      }
    }
  );

  // Parse and transform a .vyb backup archive into a validated BusinessBackupV3 restoration bundle
  router.post(
    '/vyb/import',
    requireAuth,
    requirePermission('manage_settings', 'settings'),
    rawParser,
    async (req: AuthenticatedRequest, res) => {
      try {
        const buf = extractUploadBuffer(req);
        const result = await parseAndImportVybArchive(buf, req.businessId!, hsnRepo);
        return res.status(200).json(result);
      } catch (err: any) {
        const status = err instanceof VybSecurityError ? err.statusCode : 400;
        return res.status(status).json({
          success: false,
          code: err?.code || 'VYB_IMPORT_FAILED',
          error: err?.message || 'Failed to import .vyb backup.',
        });
      }
    }
  );

  // Generate and download a genuine SQLite-backed .vyb backup archive from user business data
  router.post(
    '/vyb/export',
    requireAuth,
    requirePermission('export', 'documents'),
    async (req: AuthenticatedRequest, res) => {
    try {
      const { data, businessName, responseFormat } = req.body || {};
      if (!data || typeof data !== 'object') {
        return res.status(400).json({ error: 'Missing business data payload for .vyb export.' });
      }

      const exported = await exportBusinessDataToVyb(data, { businessName });

      if (responseFormat === 'json') {
        return res.status(200).json({
          filename: exported.filename,
          metadata: exported.metadata,
          contentBase64: exported.buffer.toString('base64'),
        });
      }

      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
      res.setHeader('X-Backup-Metadata', JSON.stringify(exported.metadata));
      return res.status(200).send(exported.buffer);
    } catch (err: any) {
      return res.status(500).json({
        error: err?.message || 'Failed to export .vyb archive.',
        code: 'VYB_EXPORT_FAILED',
      });
    }
  });

  return router;
}
