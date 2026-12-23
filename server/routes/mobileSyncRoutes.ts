import { Router, Request, Response, NextFunction } from 'express';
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
import { getDocumentPermissionScope, hasPermission } from '../../src/services/auth/rbacService';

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

export function isAllowedMobileOAuthReturn(rawReturnTo: string): boolean {
  const clean = String(rawReturnTo || '').trim();
  return /^(bazaarguru:\/\/|exps?:\/\/)/i.test(clean) && !/[\r\n<>"'`]/.test(clean);
}

function parseCookies(header?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Intercepts Supabase OAuth redirects back to `/` when Chrome Custom Tab holds `bg_mob_oauth_return`,
 * handing off both `?code=` and `#access_token=` to the native Expo Go / Standalone app cleanly.
 */
export function mobileOAuthBridgeMiddleware(req: Request, res: Response, next: NextFunction) {
  if (req.method !== 'GET' || (req.path !== '/' && req.path !== '/auth/callback')) {
    return next();
  }
  const cookies = parseCookies(req.headers.cookie);
  const returnTo = cookies.bg_mob_oauth_return;
  if (!returnTo || !isAllowedMobileOAuthReturn(returnTo)) {
    return next();
  }

  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader(
    'Set-Cookie',
    `bg_mob_oauth_return=; Path=/; Max-Age=0; HttpOnly; ${isHttps ? 'SameSite=None; Secure' : 'SameSite=Lax'}`
  );

  // When Supabase PKCE returns ?code=... or ?error=... on query string, issue a direct HTTP 302
  // so Android/iOS Custom Tabs return immediately to the mobile app without rendering any HTML page.
  const qIdx = req.originalUrl.indexOf('?');
  const rawQuery = qIdx >= 0 ? req.originalUrl.slice(qIdx) : '';
  if (rawQuery && (/[?&](code|error)=/i.test(rawQuery))) {
    const sep = returnTo.includes('?') ? '&' + rawQuery.slice(1) : rawQuery;
    return res.redirect(302, returnTo + sep);
  }

  const safeTargetJson = JSON.stringify(returnTo);
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Returning to Bazaar-Guru...</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #FFF8EC; color: #12263A; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 24px; }
    .card { background: #fff; border: 1px solid #E8DFCF; border-radius: 16px; padding: 24px; max-width: 360px; width: 100%; text-align: center; box-shadow: 0 8px 24px rgba(18,38,58,0.08); }
    p { font-size: 13px; color: #3E5368; margin: 0 0 16px; }
    a.btn { display: inline-block; background: #E0771A; color: #fff; text-decoration: none; font-weight: 700; font-size: 14px; padding: 11px 18px; border-radius: 10px; }
  </style>
</head>
<body>
  <div class="card">
    <p>Redirecting back to Bazaar-Guru Mobile...</p>
    <a id="openBtn" class="btn" href="#">Open Bazaar-Guru App</a>
  </div>
  <script>
    (function () {
      try { localStorage.removeItem('bg_mob_oauth_return'); sessionStorage.removeItem('bg_mob_oauth_return'); } catch (e) {}
      var base = ${safeTargetJson};
      var q = window.location.search || '';
      var h = window.location.hash || '';
      var sep = (q && base.indexOf('?') !== -1) ? '&' + q.slice(1) : q;
      var target = base + sep + h;
      var navTarget = target;
      if (/android/i.test(navigator.userAgent || '')) {
        if (/^exp:\\/\\//i.test(target)) {
          navTarget = target.replace(/^exp:\\/\\//i, 'intent://') + '#Intent;scheme=exp;package=host.exp.exponent;end';
        } else if (/^bazaarguru:\\/\\//i.test(target)) {
          navTarget = target.replace(/^bazaarguru:\\/\\//i, 'intent://') + '#Intent;scheme=bazaarguru;package=com.bazaarguru.app;end';
        }
      }
      var btn = document.getElementById('openBtn');
      if (btn) btn.setAttribute('href', navTarget);
      window.location.replace(target);
      if (navTarget !== target) {
        setTimeout(function () { window.location.replace(navTarget); }, 250);
      }
    })();
  </script>
</body>
</html>`;
  return res.status(200).type('html').send(html);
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

  // GET /api/mobile/oauth-start — Starts mobile OAuth via HTTPS relay so Chrome Custom Tab always returns cleanly
  router.get('/oauth-start', (req, res) => {
    const returnTo = String(req.query.return_to || '').trim();
    const authUrlRaw = String(req.query.auth_url || '').trim();
    if (!isAllowedMobileOAuthReturn(returnTo)) {
      return res.status(400).json({ error: 'Invalid mobile return_to URI scheme.', code: 'INVALID_RETURN_TO' });
    }
    try {
      const parsedAuth = new URL(authUrlRaw);
      const supaOrigin = new URL(
        process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || 'https://lftbzabnaxvnhbamyhot.supabase.co'
      ).origin;
      if (parsedAuth.protocol !== 'https:' || parsedAuth.origin !== supaOrigin) {
        return res.status(400).json({ error: 'Invalid OAuth authorization origin.', code: 'INVALID_OAUTH_ORIGIN' });
      }
      const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.setHeader(
        'Set-Cookie',
        `bg_mob_oauth_return=${encodeURIComponent(returnTo)}; Path=/; Max-Age=600; HttpOnly; ${isHttps ? 'SameSite=None; Secure' : 'SameSite=Lax'}`
      );
      const safeReturnJson = JSON.stringify(returnTo);
      const safeAuthJson = JSON.stringify(parsedAuth.toString());
      const startHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Connecting to Google...</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #FFF8EC; color: #3E5368; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; font-size: 13px; }
  </style>
</head>
<body>
  <div>Redirecting to Google Sign-In...</div>
  <script>
    (function () {
      var payload = JSON.stringify({ returnTo: ${safeReturnJson}, exp: Date.now() + 600000 });
      try { localStorage.setItem('bg_mob_oauth_return', payload); } catch (e) {}
      try { sessionStorage.setItem('bg_mob_oauth_return', payload); } catch (e) {}
      window.location.replace(${safeAuthJson});
    })();
  </script>
</body>
</html>`;
      return res.status(200).type('html').send(startHtml);
    } catch {
      return res.status(400).json({ error: 'Malformed auth_url.', code: 'INVALID_AUTH_URL' });
    }
  });

  // GET /api/mobile/bootstrap — Full authorized relational dataset + KPI summary for active business
  router.get('/bootstrap', requireAuth, requirePermission('view', 'sales'), async (req: AuthenticatedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const data = await service.getWorkspaceBootstrap(req.businessId!);
      return res.status(200).json(data);
    } catch (err) {
      return handleMobileError(res, err);
    }
  });

  // GET /api/mobile/dashboard — Server-computed dashboard KPIs
  router.get('/dashboard', requireAuth, requirePermission('view', 'sales'), async (req: AuthenticatedRequest, res) => {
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
        const item = await service.upsertItem(
          req.businessId!,
          {
            ...(req.body || {}),
            id: req.params.id,
          },
          { requireExisting: true }
        );
        return res.status(200).json({ success: true, item });
      } catch (err) {
        return handleMobileError(res, err);
      }
    }
  );

  router.delete(
    '/items/:id',
    requireAuth,
    requirePermission('delete_draft', 'inventory'),
    async (req: AuthenticatedRequest, res) => {
      try {
        await service.deleteItem(req.businessId!, req.params.id);
        return res.status(200).json({ success: true });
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
        const result = await service.recordStockAdjustmentWithAudit(req.businessId!, req.userId!, req.body || {});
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
        const party = await service.upsertParty(
          req.businessId!,
          {
            ...(req.body || {}),
            id: req.params.id,
          },
          { requireExisting: true }
        );
        return res.status(200).json({ success: true, party });
      } catch (err) {
        return handleMobileError(res, err);
      }
    }
  );

  router.delete(
    '/parties/:id',
    requireAuth,
    requirePermission('delete_draft', 'parties'),
    async (req: AuthenticatedRequest, res) => {
      try {
        await service.deleteParty(req.businessId!, req.params.id);
        return res.status(200).json({ success: true });
      } catch (err) {
        return handleMobileError(res, err);
      }
    }
  );

  // POST /api/mobile/invoices — Atomic invoice / purchase / note creation with Idempotency-Key + HSN validation
  router.post('/invoices', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const docType = String(req.body?.type || 'Tax Invoice');
      const scope = getDocumentPermissionScope(docType);
      if (!hasPermission(req.businessRole, 'create', scope)) {
        return res.status(403).json({
          error: `Role '${req.businessRole || 'unknown'}' lacks permission to create '${scope}' documents (${docType}).`,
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
    async (req: AuthenticatedRequest, res) => {
      try {
        const existing = await service.getTransactionDocument(req.businessId!, req.params.id);
        if (!existing) {
          return res.status(404).json({ error: 'Invoice not found in this business.', code: 'INVOICE_NOT_FOUND' });
        }
        const scope = getDocumentPermissionScope(existing.type);
        if (!hasPermission(req.businessRole, 'cancel', scope)) {
          return res.status(403).json({
            error: `Role '${req.businessRole || 'unknown'}' lacks permission to cancel '${scope}' documents (${existing.type}).`,
            code: 'PERMISSION_DENIED',
          });
        }
        const invoice = await service.cancelTransactionDocument({
          businessId: req.businessId!,
          invoiceId: req.params.id,
          userId: req.userId!,
          reason: req.body?.reason,
          expectedVersion: req.body?.version,
        });
        return res.status(200).json({ success: true, invoice });
      } catch (err) {
        return handleMobileError(res, err);
      }
    }
  );

  // PUT /api/mobile/invoices/:id
  router.put(
    '/invoices/:id',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const existing = await service.getTransactionDocument(req.businessId!, req.params.id);
        if (!existing) {
          return res.status(404).json({ error: 'Document not found in this business.', code: 'INVOICE_NOT_FOUND' });
        }
        const existingScope = getDocumentPermissionScope(existing.type);
        if (!hasPermission(req.businessRole, 'edit', existingScope)) {
          return res.status(403).json({
            error: `Role '${req.businessRole || 'unknown'}' lacks permission to edit '${existingScope}' documents (${existing.type}).`,
            code: 'PERMISSION_DENIED',
          });
        }
        if (req.body?.type) {
          const targetScope = getDocumentPermissionScope(String(req.body.type));
          if (targetScope !== existingScope) {
            return res.status(400).json({
              error: 'Cannot convert a document across sales and purchases scopes during update.',
              code: 'CROSS_SCOPE_TYPE_CHANGE',
            });
          }
        }
        const invoice = await service.updateTransactionDocument({
          businessId: req.businessId!,
          invoiceId: req.params.id,
          userId: req.userId!,
          payload: req.body || {},
        });
        return res.status(200).json({ success: true, invoice });
      } catch (err) {
        return handleMobileError(res, err);
      }
    }
  );

  // DELETE /api/mobile/invoices/:id
  router.delete(
    '/invoices/:id',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const existing = await service.getTransactionDocument(req.businessId!, req.params.id);
        if (!existing) {
          return res.status(404).json({ error: 'Document not found in this business.', code: 'INVOICE_NOT_FOUND' });
        }
        const scope = getDocumentPermissionScope(existing.type);
        if (!hasPermission(req.businessRole, 'delete_draft', scope)) {
          return res.status(403).json({
            error: `Role '${req.businessRole || 'unknown'}' lacks permission to delete '${scope}' documents (${existing.type}).`,
            code: 'PERMISSION_DENIED',
          });
        }
        await service.deleteTransactionDocument(req.businessId!, req.params.id, req.userId!);
        return res.status(200).json({ success: true });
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

  // POST /api/mobile/payments/:id/reverse
  router.post(
    '/payments/:id/reverse',
    requireAuth,
    requirePermission('cancel', 'banking'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const out = await service.reversePayment({
          businessId: req.businessId!,
          voucherId: req.params.id,
          userId: req.userId!,
          reason: typeof req.body?.reason === 'string' ? req.body.reason : undefined,
        });
        return res.status(200).json({ success: true, ...out });
      } catch (err) {
        return handleMobileError(res, err);
      }
    }
  );

  // DELETE /api/mobile/payments/:id
  router.delete(
    '/payments/:id',
    requireAuth,
    requirePermission('delete_draft', 'banking'),
    async (req: AuthenticatedRequest, res) => {
      try {
        await service.deletePaymentVoucher(req.businessId!, req.params.id, req.userId!);
        return res.status(200).json({ success: true });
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
        const expense = await service.upsertExpense(req.businessId!, req.body || {}, req.userId!);
        return res.status(201).json({ success: true, expense });
      } catch (err) {
        return handleMobileError(res, err);
      }
    }
  );

  // PUT /api/mobile/expenses/:id
  router.put(
    '/expenses/:id',
    requireAuth,
    requirePermission('edit', 'expenses'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const expense = await service.upsertExpense(
          req.businessId!,
          {
            ...(req.body || {}),
            id: req.params.id,
          },
          req.userId!,
          { requireExisting: true }
        );
        return res.status(200).json({ success: true, expense });
      } catch (err) {
        return handleMobileError(res, err);
      }
    }
  );

  // DELETE /api/mobile/expenses/:id
  router.delete(
    '/expenses/:id',
    requireAuth,
    requirePermission('delete_draft', 'expenses'),
    async (req: AuthenticatedRequest, res) => {
      try {
        await service.deleteExpense(req.businessId!, req.params.id, req.userId!);
        return res.status(200).json({ success: true });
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
