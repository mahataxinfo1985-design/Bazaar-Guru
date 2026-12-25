import express from 'express';
import crypto from 'crypto';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import dotenv from 'dotenv';
import { createHsnRouter } from './server/routes/hsnRoutes';
import { createSacRouter } from './server/routes/sacRoutes';
import { createEntityRouter } from './server/routes/entityRoutes';
import { createAuthRouter } from './server/routes/authRoutes';
import { AuthAccountService, AuthAccountStore } from './server/services/authAccountService';
import { PasswordResetService } from './server/services/passwordResetService';
import { createBackupRouter } from './server/routes/backupRoutes';
import { createWorkspaceRouter } from './server/routes/workspaceRoutes';
import { createAuditRouter } from './server/routes/auditRoutes';
import { createBusinessRouter, BusinessDirectoryStore } from './server/routes/businessRoutes';
import { createBusinessTeamRouter, createPublicInvitationRouter } from './server/routes/teamRoutes';
import { createCustomerRouter } from './server/routes/customerRoutes';
import { CustomerHierarchyStore } from './server/services/customerHierarchyService';
import {
  AccountingHierarchyStore,
  createAccountingHierarchyRouter,
} from './server/routes/accountingHierarchyRoutes';
import {
  createExternalClientPortalRouter,
  createStaffClientRouter,
} from './server/routes/clientPortalRoutes';
import { ClientPortalStore, PortalStorageAdapter } from './server/services/clientPortalService';
import { createSequenceRouter } from './server/routes/sequenceRoutes';
import { createMobileSyncRouter, mobileOAuthBridgeMiddleware } from './server/routes/mobileSyncRoutes';
import { createParityRouter } from './server/routes/parityRoutes';
import { MobileSyncService, MobileSyncStore } from './server/services/mobileSyncService';
import { ParityOperationsService, ParityStore } from './server/services/parityOperationsService';
import { BackupPersistenceAdapter, BackupRestoreServerService, BusinessCreatorFn } from './server/services/backupRestoreServerService';
import { BackupMasterKeyProvider } from './server/services/backupKeyProvider';
import { ConcurrencyStore } from './server/services/concurrencyService';
import { TeamStore } from './server/services/teamService';
import { EmailProvider } from './server/services/emailProvider';
import { SmsProvider } from './server/services/phoneOtpService';
import { TokenVerifier, MembershipResolver } from './server/auth/authMiddleware';
import { HsnRepository } from './server/hsn/hsnRepository';
import { createGstRouter } from './server/routes/gstRoutes';
import { GstComplianceService, GstComplianceStore } from './server/services/gstComplianceService';

// Load environmental parameters
dotenv.config();

export function createApp(options?: {
  hsnRepo?: HsnRepository;
  tokenVerifier?: TokenVerifier;
  membershipResolver?: MembershipResolver;
  passwordResetService?: PasswordResetService;
  authAccountService?: AuthAccountService;
  authAccountStore?: AuthAccountStore;
  businessStore?: BusinessDirectoryStore;
  teamStore?: TeamStore;
  customerStore?: CustomerHierarchyStore;
  accountingStore?: AccountingHierarchyStore;
  portalStore?: ClientPortalStore;
  portalStorage?: PortalStorageAdapter;
  concurrencyStore?: ConcurrencyStore;
  mobileStore?: MobileSyncStore;
  mobileService?: MobileSyncService;
  parityStore?: ParityStore;
  parityService?: ParityOperationsService;
  backupAdapter?: BackupPersistenceAdapter;
  backupService?: BackupRestoreServerService;
  backupKeyProvider?: BackupMasterKeyProvider;
  businessCreator?: BusinessCreatorFn;
  gstStore?: GstComplianceStore;
  gstService?: GstComplianceService;
  emailProvider?: EmailProvider;
  smsProvider?: SmsProvider;
}) {
  const app = express();

  // Disable fingerprinting header
  app.disable('x-powered-by');

  // Attach correlation request ID for traceable server error logs
  app.use((req, res, next) => {
    const incomingId = typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'].trim() : '';
    const requestId = incomingId && incomingId.length <= 64 ? incomingId : crypto.randomUUID();
    (req as any).requestId = requestId;
    res.setHeader('x-request-id', requestId);
    next();
  });

  // Security Headers Middleware
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('X-XSS-Protection', '1; mode=block');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (process.env.NODE_ENV === 'production') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  // CORS Support for Native Mobile (Expo / React Native) & Authorized Clients
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Authorization, Content-Type, x-business-id, idempotency-key, x-admin-secret'
    );
    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    return next();
  });

  // Binary upload endpoints MUST mount before general JSON body parser or use matching Content-Type
  app.use('/api/backup', express.json({ limit: '50mb' }), createBackupRouter(options));

  app.use(express.json({ limit: '15mb' }));
  app.use(express.urlencoded({ limit: '15mb', extended: true }));

  // REST Health Check Endpoint
  app.get('/api/health', (req, res) => {
    res.status(200).json({
      status: 'ok',
      app: 'Bazaar-Guru',
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
      environment: process.env.NODE_ENV || 'development',
    });
  });

  // Public Authentication, Username Login, Race-Safe Provisioning & Email-OTP Password Reset
  app.use('/api/auth', createAuthRouter(options));

  // Authenticated Cloud Workspace Snapshot persistence (Supabase Storage backed)
  app.use('/api/workspace', express.json({ limit: '50mb' }), createWorkspaceRouter(options));

  // Multi-Business Directory, Creation, Switching & Real Team Collaboration Routes
  app.use('/api/businesses', createBusinessRouter(options));
  app.use('/api/businesses', createBusinessTeamRouter(options));
  app.use('/api/invitations', createPublicInvitationRouter(options));

  // Append-only Business Audit Trail endpoints (server-enforced actor & RBAC)
  app.use('/api/audit-events', createAuditRouter(options));

  // Phase 4 Atomic Document Sequence Numbering & Concurrency Configuration
  app.use('/api/sequences', createSequenceRouter(options));

  // Shared Mobile & Cross-Device Relational Sync, Barcode Lookup, Push Tokens & Signed Storage
  app.use('/api/mobile', createMobileSyncRouter(options));
  app.use(mobileOAuthBridgeMiddleware);

  // Complete Feature Parity Operations: Godowns, Transfers, Batches, Banking/Cheques/Recon, Journals/Periods, Reports/XLSX
  app.use('/api/operations', createParityRouter(options));

  // Customer Hierarchy, Groups, Branches, Multi-GST Registrations & Contacts
  app.use('/api/customers', createCustomerRouter(options));

  // Phase 6 Hierarchical Accounting, Branch Ledgers, Consolidated Receivables & Ageing
  app.use('/api/accounting/hierarchy', createAccountingHierarchyRouter(options));

  // Phase 7 Client Collaboration & Isolated External Client Portal
  app.use('/api/staff/clients', createStaffClientRouter(options));
  app.use('/api/portal', createExternalClientPortalRouter(options));

  // Authoritative HSN & SAC Master Validation & Search Routes
  app.use('/api/hsn', createHsnRouter({ repo: options?.hsnRepo, tokenVerifier: options?.tokenVerifier }));
  app.use('/api/sac', createSacRouter({ repo: options?.hsnRepo }));

  // Offline-first GST Compliance, Returns Preparation, GSTR-2B Recon & E-Way Bill Prep Routes
  app.use('/api/gst', createGstRouter({ ...options, hsnRepo: options?.hsnRepo }));

  // Server-side HSN/SAC-enforced Entity Write Routes (Products, Services, Bulk Import, Invoices, Purchases, Quotations, Returns)
  app.use('/api', createEntityRouter(options));

  // Terminal sanitized Express error handler: logs structured diagnostics without exposing secrets/stacks to clients
  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) {
      return next(err);
    }
    const isJsonSyntax = err instanceof SyntaxError && (err as any).status === 400 && 'body' in err;
    const status = isJsonSyntax ? 400 : Number(err?.statusCode || err?.status || 500);
    const code = isJsonSyntax ? 'INVALID_JSON' : String(err?.code || 'INTERNAL_SERVER_ERROR');
    const safeMessage = isJsonSyntax
      ? 'Malformed JSON request payload.'
      : status >= 500
        ? 'An unexpected internal error occurred. Please try again.'
        : String(err?.message || 'Request failed.');

    const businessId = typeof req.headers['x-business-id'] === 'string' ? req.headers['x-business-id'] : undefined;
    console.error('[Bazaar-Guru API Error]', JSON.stringify({
      requestId: (req as any).requestId,
      method: req.method,
      path: req.originalUrl?.split('?')[0],
      status,
      code,
      businessId,
      message: String(err?.message || 'Unknown error').replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]'),
    }));

    return res.status(status).json({
      error: safeMessage,
      code,
      requestId: (req as any).requestId,
    });
  });

  return app;
}

const PORT = Number(process.env.PORT || 3001);

async function setupViteOrStatic() {
  const app = createApp();

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(
      express.static(distPath, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('index.html')) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
          }
        },
      })
    );
    app.get('*', (req, res) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Bazaar-Guru server listening on http://localhost:${PORT} in ${process.env.NODE_ENV || 'development'} mode`);
  });

  // Graceful shutdown handling
  const shutdown = (signal: string) => {
    console.log(`\nReceived ${signal}. Shutting down Bazaar-Guru server gracefully...`);
    server.close(() => {
      console.log('HTTP server closed.');
      process.exit(0);
    });
    setTimeout(() => {
      console.error('Forcefully terminating server.');
      process.exit(1);
    }, 5000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

// Only start HTTP listener when executed as entrypoint, not when imported by automated tests
const isMainModule =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  (process.argv[1].endsWith('server.ts') || process.argv[1].endsWith('server.cjs'));

if (isMainModule) {
  setupViteOrStatic();
}
