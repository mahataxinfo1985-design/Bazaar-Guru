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
import {
  BackupFormat,
  BackupPersistenceAdapter,
  BackupRestoreServerService,
  BusinessCreatorFn,
} from '../services/backupRestoreServerService';
import { BackupCryptoConfigError, BackupMasterKeyProvider } from '../services/backupKeyProvider';
import { ParityError } from '../services/parityOperationsService';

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
  backupAdapter?: BackupPersistenceAdapter;
  backupService?: BackupRestoreServerService;
  backupKeyProvider?: BackupMasterKeyProvider;
  businessCreator?: BusinessCreatorFn;
}) {
  const router = Router();
  const hsnRepo = options?.hsnRepo || getHsnRepository();
  const requireAuth = createAuthMiddleware(options?.tokenVerifier, options?.membershipResolver);
  const fullBackupService =
    options?.backupService ||
    new BackupRestoreServerService(
      options?.backupAdapter,
      hsnRepo,
      options?.backupKeyProvider,
      options?.membershipResolver,
      options?.businessCreator
    );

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

  // =========================================================================
  // SERVER-AUTHORITATIVE FULL BUSINESS BACKUP & RESTORE (MOBILE & WEB)
  // =========================================================================

  // GET /api/backup/invbak/status — Reports sanitized KMS / server keyring status without exposing secrets
  router.get(
    '/invbak/status',
    requireAuth,
    requirePermission('view', 'settings'),
    async (_req: AuthenticatedRequest, res) => {
      try {
        return res.status(200).json(fullBackupService.getKeyProviderStatus());
      } catch (err: any) {
        return res.status(500).json({ error: err?.message || 'Unable to read key status.' });
      }
    }
  );

  // POST /api/backup/full/export — Collects complete business records from DB & exports .invbak / .json / .csv
  router.post(
    '/full/export',
    requireAuth,
    requirePermission('export', 'documents'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const format = (req.body?.format || 'invbak') as BackupFormat;
        if (!['invbak', 'json', 'csv', 'vyb'].includes(format)) {
          return res.status(400).json({ error: 'Unsupported backup format. Allowed: .invbak, .json, .csv', code: 'UNSUPPORTED_FORMAT' });
        }
        const exported = await fullBackupService.exportBackup(req.businessId!, req.userId!, format);
        if (req.body?.responseFormat === 'binary' && format === 'invbak') {
          const buf = Buffer.from(exported.contentBase64, 'base64');
          res.setHeader('Content-Type', 'application/octet-stream');
          res.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
          return res.status(200).send(buf);
        }
        return res.status(200).json(exported);
      } catch (err: any) {
        if (err instanceof BackupCryptoConfigError) {
          return res.status(err.statusCode).json({ error: err.message, code: err.code });
        }
        const status = err instanceof ParityError ? err.statusCode : 500;
        return res.status(status).json({ error: err?.message || 'Backup export failed.', code: err?.code || 'BACKUP_EXPORT_ERROR' });
      }
    }
  );

  // POST /api/backup/full/preview — Non-destructive inspection, SHA-256 verification & conflict check
  router.post(
    '/full/preview',
    requireAuth,
    requirePermission('manage_settings', 'settings'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const preview = await fullBackupService.previewRestore(req.businessId!, req.body || {}, req.userId!);
        return res.status(200).json(preview);
      } catch (err: any) {
        if (err instanceof BackupCryptoConfigError) {
          return res.status(err.statusCode).json({ error: err.message, code: err.code });
        }
        const status = err instanceof ParityError ? err.statusCode : 400;
        return res.status(status).json({ error: err?.message || 'Backup preview failed.', code: err?.code || 'BACKUP_PREVIEW_ERROR' });
      }
    }
  );

  // POST /api/backup/full/restore — Verified atomic restoration with pre-restore safety snapshot
  router.post(
    '/full/restore',
    requireAuth,
    requirePermission('manage_settings', 'settings'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const result = await fullBackupService.executeRestore(req.businessId!, req.userId!, {
          ...(req.body || {}),
          userEmail: req.userEmail,
        });
        return res.status(200).json(result);
      } catch (err: any) {
        const status = err instanceof ParityError ? err.statusCode : 500;
        return res.status(status).json({
          error: err?.message || 'Restore failed.',
          code: err?.code || 'BACKUP_RESTORE_ERROR',
          details: err?.details,
        });
      }
    }
  );

  // GET /api/backup/history — Lists export & restore audit log entries (owner, admin, accountant aligned with RLS)
  router.get(
    '/history',
    requireAuth,
    requirePermission('view', 'audit'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const history = await fullBackupService.listHistory(req.businessId!);
        return res.status(200).json({ history });
      } catch (err: any) {
        return res.status(500).json({ error: err?.message || 'Failed to load backup history.', code: 'BACKUP_HISTORY_ERROR' });
      }
    }
  );

  return router;
}
