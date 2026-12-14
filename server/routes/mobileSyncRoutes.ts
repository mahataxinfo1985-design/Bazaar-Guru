import { Router, Response } from 'express';
import {
  AuthenticatedRequest,
  MembershipResolver,
  TokenVerifier,
  createAuthMiddleware,
  requirePermission,
} from '../auth/authMiddleware';
import { ConcurrencyError } from '../services/concurrencyService';
import {
  MobileSyncError,
  MobileSyncService,
  MobileSyncStore,
} from '../services/mobileSyncService';
import { HsnRepository } from '../hsn/hsnRepository';

function handleMobileError(res: Response, err: any) {
  if (err instanceof MobileSyncError || err instanceof ConcurrencyError) {
    return res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
    });
  }
  return res.status(500).json({
    error: err?.message || 'Mobile synchronization operation failed.',
    code: 'MOBILE_SYNC_ERROR',
  });
}

export function createMobileSyncRouter(options?: {
  tokenVerifier?: TokenVerifier;
  membershipResolver?: MembershipResolver;
  mobileStore?: MobileSyncStore;
  hsnRepo?: HsnRepository;
  mobileService?: MobileSyncService;
}) {
  const router = Router();
  const requireAuth = createAuthMiddleware(options?.tokenVerifier, options?.membershipResolver);
  const service =
    options?.mobileService || new MobileSyncService(options?.mobileStore, options?.hsnRepo);

  // GET /api/mobile/bootstrap — Full authorized relational dataset + KPI summary for active business
  router.get('/bootstrap', requireAuth, async (req: AuthenticatedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const data = await service.getWorkspaceBootstrap(req.businessId!);
      return res.status(200).json(data);
    } catch (err) {
      return handleMobileError(res, err);
    }
  });

  // GET /api/mobile/dashboard — Server-computed dashboard KPIs
  router.get('/dashboard', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const data = await service.getWorkspaceBootstrap(req.businessId!);
      return res.status(200).json({
        businessId: req.businessId,
        dashboard: data.dashboard,
        syncedAt: data.syncedAt,
      });
    } catch (err) {
      return handleMobileError(res, err);
    }
  });

  // GET /api/mobile/items/barcode/:code — Exact barcode/SKU lookup without auto-deducting stock
  router.get(
    '/items/barcode/:code',
    requireAuth,
    requirePermission('view', 'inventory'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const item = await service.lookupByBarcode(req.businessId!, req.params.code);
        if (!item) {
          return res.status(404).json({
            error: `No catalog item matched barcode "${req.params.code}".`,
            code: 'BARCODE_NOT_FOUND',
          });
        }
        return res.status(200).json({ item });
      } catch (err) {
        return handleMobileError(res, err);
      }
    }
  );

  // POST /api/mobile/items — Create/update product or service with backend HSN/SAC validation
  router.post(
    '/items',
    requireAuth,
    requirePermission('create', 'inventory'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const item = await service.upsertItem(req.businessId!, req.body || {});
        return res.status(201).json({ success: true, item });
      } catch (err) {
        return handleMobileError(res, err);
      }
    }
  );

  // PUT /api/mobile/items/:id
  router.put(
    '/items/:id',
    requireAuth,
    requirePermission('edit', 'inventory'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const item = await service.upsertItem(req.businessId!, {
          ...(req.body || {}),
          id: req.params.id,
        });
        return res.status(200).json({ success: true, item });
      } catch (err) {
        return handleMobileError(res, err);
      }
    }
  );

  // POST /api/mobile/stock-adjustments
  router.post(
    '/stock-adjustments',
    requireAuth,
    requirePermission('edit', 'inventory'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const result = await service.recordStockAdjustment(req.businessId!, req.body || {});
        return res.status(201).json({ success: true, ...result });
      } catch (err) {
        return handleMobileError(res, err);
      }
    }
  );

  // POST /api/mobile/parties — Create or update customer/supplier
  router.post(
    '/parties',
    requireAuth,
    requirePermission('create', 'parties'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const party = await service.upsertParty(req.businessId!, req.body || {});
        return res.status(201).json({ success: true, party });
      } catch (err) {
        return handleMobileError(res, err);
      }
    }
  );

  router.put(
    '/parties/:id',
    requireAuth,
    requirePermission('edit', 'parties'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const party = await service.upsertParty(req.businessId!, {
          ...(req.body || {}),
          id: req.params.id,
        });
        return res.status(200).json({ success: true, party });
      } catch (err) {
        return handleMobileError(res, err);
      }
    }
  );

  // POST /api/mobile/invoices — Atomic invoice / purchase / note creation with Idempotency-Key + HSN validation
  router.post('/invoices', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const docType = String(req.body?.type || 'Tax Invoice');
      const scope =
        docType === 'Purchase Invoice' || docType === 'Debit Note' ? 'purchases' : 'sales';
      // Enforce exact RBAC permission via pre-imported check via authMiddleware style
      const { hasPermission } = await import('../../src/services/auth/rbacService');
      if (!hasPermission(req.businessRole, 'create', scope)) {
        return res.status(403).json({
          error: `Role '${req.businessRole}' lacks permission to create '${scope}' documents.`,
          code: 'PERMISSION_DENIED',
        });
      }

      const idempotencyKey =
        typeof req.headers['idempotency-key'] === 'string'
          ? req.headers['idempotency-key']
          : undefined;

      const out = await service.createTransactionDocument({
        businessId: req.businessId!,
        userId: req.userId!,
        idempotencyKey,
        payload: req.body || {},
      });
      return res.status(out.replayed ? 200 : 201).json({ success: true, ...out });
    } catch (err) {
      return handleMobileError(res, err);
    }
  });

  // POST /api/mobile/invoices/:id/cancel
  router.post(
    '/invoices/:id/cancel',
    requireAuth,
    requirePermission('cancel', 'sales'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const invoice = await service.cancelTransactionDocument({
          businessId: req.businessId!,
          invoiceId: req.params.id,
          reason: req.body?.reason,
          expectedVersion: req.body?.version,
        });
        return res.status(200).json({ success: true, invoice });
      } catch (err) {
        return handleMobileError(res, err);
      }
    }
  );

  // POST /api/mobile/payments
  router.post(
    '/payments',
    requireAuth,
    requirePermission('create', 'banking'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const idempotencyKey =
          typeof req.headers['idempotency-key'] === 'string'
            ? req.headers['idempotency-key']
            : undefined;
        const out = await service.recordPayment({
          businessId: req.businessId!,
          userId: req.userId!,
          idempotencyKey,
          payload: req.body || {},
        });
        return res.status(out.replayed ? 200 : 201).json({ success: true, ...out });
      } catch (err) {
        return handleMobileError(res, err);
      }
    }
  );

  // POST /api/mobile/expenses
  router.post(
    '/expenses',
    requireAuth,
    requirePermission('create', 'expenses'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const expense = await service.upsertExpense(req.businessId!, req.body || {});
        return res.status(201).json({ success: true, expense });
      } catch (err) {
        return handleMobileError(res, err);
      }
    }
  );

  // PUT /api/mobile/settings
  router.put(
    '/settings',
    requireAuth,
    requirePermission('manage_settings', 'settings'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const profile = await service.updateSettings(
          req.businessId!,
          req.userId!,
          req.body?.profile || {},
          req.body?.settingsPayload
        );
        return res.status(200).json({ success: true, profile });
      } catch (err) {
        return handleMobileError(res, err);
      }
    }
  );

  // POST /api/mobile/push-tokens
  router.post('/push-tokens', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const token = await service.registerPushToken({
        userId: req.userId!,
        businessId: req.businessId!,
        expoPushToken: req.body?.expoPushToken,
        platform: req.body?.platform || 'android',
        deviceName: req.body?.deviceName,
        appVersion: req.body?.appVersion,
      });
      return res.status(201).json({ success: true, token });
    } catch (err) {
      return handleMobileError(res, err);
    }
  });

  // DELETE /api/mobile/push-tokens
  router.delete('/push-tokens', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      await service.unregisterPushToken(req.userId!, String(req.body?.expoPushToken || ''));
      return res.status(200).json({ success: true });
    } catch (err) {
      return handleMobileError(res, err);
    }
  });

  // POST /api/mobile/documents/upload-url & sign-download (private storage only)
  router.post(
    '/documents/upload-url',
    requireAuth,
    requirePermission('create', 'documents'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const signed = await service.requestSignedDocumentUpload({
          businessId: req.businessId!,
          fileName: req.body?.fileName,
          mimeType: req.body?.mimeType,
          fileSizeBytes: Number(req.body?.fileSizeBytes || 0),
        });
        return res.status(200).json(signed);
      } catch (err) {
        return handleMobileError(res, err);
      }
    }
  );

  router.post(
    '/documents/sign-download',
    requireAuth,
    requirePermission('view', 'documents'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const signedUrl = await service.requestSignedDocumentDownload(
          req.businessId!,
          String(req.body?.storagePath || '')
        );
        return res.status(200).json({ signedUrl });
      } catch (err) {
        return handleMobileError(res, err);
      }
    }
  );

  return router;
}
