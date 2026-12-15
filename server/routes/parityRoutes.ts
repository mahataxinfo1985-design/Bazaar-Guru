import { Router, Response } from 'express';
import {
  AuthenticatedRequest,
  MembershipResolver,
  TokenVerifier,
  createAuthMiddleware,
  requirePermission,
} from '../auth/authMiddleware';
import { ConcurrencyError, ConcurrencyService } from '../services/concurrencyService';
import {
  ParityError,
  ParityOperationsService,
  ParityStore,
  ReportCategory,
} from '../services/parityOperationsService';

function handleParityError(res: Response, err: any) {
  if (err instanceof ParityError || err instanceof ConcurrencyError) {
    return res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
      details: (err as ParityError).details,
    });
  }
  return res.status(500).json({
    error: err?.message || 'Operation failed.',
    code: 'PARITY_OPERATION_ERROR',
  });
}

function getIdempotencyKey(req: AuthenticatedRequest): string | undefined {
  const hdr = req.headers['idempotency-key'];
  if (typeof hdr === 'string' && hdr.trim()) return hdr.trim();
  if (typeof req.body?.idempotencyKey === 'string' && req.body.idempotencyKey.trim()) {
    return req.body.idempotencyKey.trim();
  }
  return undefined;
}

export function createParityRouter(options?: {
  tokenVerifier?: TokenVerifier;
  membershipResolver?: MembershipResolver;
  parityStore?: ParityStore;
  parityService?: ParityOperationsService;
  concurrencyService?: ConcurrencyService;
}) {
  const router = Router();
  const requireAuth = createAuthMiddleware(options?.tokenVerifier, options?.membershipResolver);
  const service =
    options?.parityService ||
    new ParityOperationsService(options?.parityStore, options?.concurrencyService);

  // =========================================================================
  // 1. ADVANCED INVENTORY: GODOWNS, TRANSFERS, BATCHES & EXPIRY
  // =========================================================================
  router.get('/godowns', requireAuth, requirePermission('view', 'inventory'), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await service.getGodownOverview(req.businessId!);
      return res.status(200).json(result);
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  router.post('/godowns', requireAuth, requirePermission('create', 'inventory'), async (req: AuthenticatedRequest, res) => {
    try {
      const warehouse = await service.upsertGodown(req.businessId!, req.userId!, req.body || {});
      return res.status(201).json({ success: true, warehouse });
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  router.get('/godowns/:warehouseId/history', requireAuth, requirePermission('view', 'inventory'), async (req: AuthenticatedRequest, res) => {
    try {
      const movements = await service.getGodownHistory(req.businessId!, req.params.warehouseId);
      return res.status(200).json({ movements });
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  router.get('/transfers', requireAuth, requirePermission('view', 'inventory'), async (req: AuthenticatedRequest, res) => {
    try {
      const transfers = await service.listStockTransfers(req.businessId!);
      return res.status(200).json({ transfers });
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  router.post('/transfers', requireAuth, requirePermission('edit', 'inventory'), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await service.createStockTransfer(
        req.businessId!,
        req.userId!,
        getIdempotencyKey(req),
        req.body || {}
      );
      return res.status(result.replayed ? 200 : 201).json(result);
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  router.post('/transfers/:id/cancel', requireAuth, requirePermission('edit', 'inventory'), async (req: AuthenticatedRequest, res) => {
    try {
      const transfer = await service.cancelStockTransfer(
        req.businessId!,
        req.userId!,
        req.params.id,
        req.body?.reason || 'Cancelled'
      );
      return res.status(200).json({ success: true, transfer });
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  router.get('/batches', requireAuth, requirePermission('view', 'inventory'), async (req: AuthenticatedRequest, res) => {
    try {
      const warningDays = req.query.warningDays ? Number(req.query.warningDays) : undefined;
      const productId = typeof req.query.productId === 'string' ? req.query.productId : undefined;
      const result = await service.listBatchesWithExpiry(req.businessId!, { warningDays, productId });
      return res.status(200).json(result);
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  router.post('/batches', requireAuth, requirePermission('create', 'inventory'), async (req: AuthenticatedRequest, res) => {
    try {
      const batch = await service.upsertBatch(req.businessId!, req.userId!, req.body || {});
      return res.status(201).json({ success: true, batch });
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  router.get('/batches/:batchId/history', requireAuth, requirePermission('view', 'inventory'), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await service.getBatchHistory(req.businessId!, req.params.batchId);
      return res.status(200).json(result);
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  // =========================================================================
  // 2. ADVANCED BANKING: ACCOUNTS, CHEQUES & BOUNCE, TRANSFERS, STATEMENTS, RECON
  // =========================================================================
  router.get('/banking/overview', requireAuth, requirePermission('view', 'banking'), async (req: AuthenticatedRequest, res) => {
    try {
      const overview = await service.getBankingOverview(req.businessId!);
      return res.status(200).json(overview);
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  router.post('/banking/bank-accounts', requireAuth, requirePermission('create', 'banking'), async (req: AuthenticatedRequest, res) => {
    try {
      const bankAccount = await service.upsertBankAccount(req.businessId!, req.userId!, req.body || {});
      return res.status(201).json({ success: true, bankAccount });
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  router.post('/banking/cash-accounts', requireAuth, requirePermission('create', 'banking'), async (req: AuthenticatedRequest, res) => {
    try {
      const cashAccount = await service.upsertCashAccount(req.businessId!, req.userId!, req.body || {});
      return res.status(201).json({ success: true, cashAccount });
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  router.post('/banking/cheques', requireAuth, requirePermission('create', 'banking'), async (req: AuthenticatedRequest, res) => {
    try {
      const cheque = await service.createCheque(req.businessId!, req.userId!, req.body || {});
      return res.status(201).json({ success: true, cheque });
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  router.post('/banking/cheques/:chequeId/transition', requireAuth, requirePermission('edit', 'banking'), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await service.transitionCheque(
        req.businessId!,
        req.userId!,
        req.params.chequeId,
        req.body?.status,
        req.body || {}
      );
      return res.status(200).json({ success: true, ...result });
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  router.post('/banking/cheques/:chequeId/bounce', requireAuth, requirePermission('edit', 'banking'), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await service.bounceCheque(
        req.businessId!,
        req.userId!,
        getIdempotencyKey(req),
        req.params.chequeId,
        req.body || {}
      );
      return res.status(200).json({ success: true, ...result });
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  router.post('/banking/fund-transfers', requireAuth, requirePermission('create', 'banking'), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await service.createFundTransfer(
        req.businessId!,
        req.userId!,
        getIdempotencyKey(req),
        req.body || {}
      );
      return res.status(result.replayed ? 200 : 201).json({ success: true, ...result });
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  router.post('/banking/statements/import', requireAuth, requirePermission('create', 'banking'), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await service.importBankStatementCSV(req.businessId!, req.userId!, req.body || {});
      return res.status(201).json({ success: true, ...result });
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  router.get('/banking/reconciliation/:bankAccountId', requireAuth, requirePermission('view', 'banking'), async (req: AuthenticatedRequest, res) => {
    try {
      const ws = await service.getReconciliationWorkspace(req.businessId!, req.params.bankAccountId);
      return res.status(200).json(ws);
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  router.post('/banking/reconciliation/lines/:lineId/match', requireAuth, requirePermission('edit', 'banking'), async (req: AuthenticatedRequest, res) => {
    try {
      const line = await service.matchStatementLine(req.businessId!, req.userId!, req.params.lineId, req.body || {});
      return res.status(200).json({ success: true, line });
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  router.post('/banking/reconciliation/complete', requireAuth, requirePermission('edit', 'banking'), async (req: AuthenticatedRequest, res) => {
    try {
      const reconciliation = await service.completeReconciliation(req.businessId!, req.userId!, req.body || {});
      return res.status(201).json({ success: true, reconciliation });
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  // =========================================================================
  // 3. ADVANCED ACCOUNTING: MANUAL JOURNALS & FINANCIAL PERIODS
  // =========================================================================
  router.get('/accounting/accounts', requireAuth, requirePermission('view', 'accounting'), async (req: AuthenticatedRequest, res) => {
    try {
      const accounts = await service.listAccounts(req.businessId!);
      return res.status(200).json({ accounts });
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  router.get('/accounting/journals', requireAuth, requirePermission('view', 'accounting'), async (req: AuthenticatedRequest, res) => {
    try {
      const journals = await service.listJournalEntries(req.businessId!);
      return res.status(200).json({ journals });
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  router.post('/accounting/journals', requireAuth, requirePermission('create', 'accounting'), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await service.createManualJournal(
        req.businessId!,
        req.userId!,
        getIdempotencyKey(req),
        req.body || {}
      );
      return res.status(result.replayed ? 200 : 201).json({ success: true, ...result });
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  router.put('/accounting/journals/:journalId', requireAuth, requirePermission('edit', 'accounting'), async (req: AuthenticatedRequest, res) => {
    try {
      const journal = await service.updateDraftJournal(req.businessId!, req.userId!, req.params.journalId, req.body || {});
      return res.status(200).json({ success: true, journal });
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  router.post('/accounting/journals/:journalId/post', requireAuth, requirePermission('edit', 'accounting'), async (req: AuthenticatedRequest, res) => {
    try {
      const journal = await service.postDraftJournal(req.businessId!, req.userId!, req.params.journalId);
      return res.status(200).json({ success: true, journal });
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  router.post('/accounting/journals/:journalId/reverse', requireAuth, requirePermission('edit', 'accounting'), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await service.reverseJournal(
        req.businessId!,
        req.userId!,
        req.params.journalId,
        req.body?.reason || 'Manual reversal'
      );
      return res.status(200).json({ success: true, ...result });
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  router.get('/accounting/periods', requireAuth, requirePermission('view', 'accounting'), async (req: AuthenticatedRequest, res) => {
    try {
      const periods = await service.listFinancialPeriods(req.businessId!);
      return res.status(200).json({ periods });
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  router.post('/accounting/periods/:periodId/lock', requireAuth, requirePermission('edit', 'accounting'), async (req: AuthenticatedRequest, res) => {
    try {
      const period = await service.lockOrUnlockPeriod(
        req.businessId!,
        req.userId!,
        req.businessRole || '',
        req.params.periodId,
        'lock',
        req.body?.reason
      );
      return res.status(200).json({ success: true, period });
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  router.post('/accounting/periods/:periodId/unlock', requireAuth, requirePermission('edit', 'accounting'), async (req: AuthenticatedRequest, res) => {
    try {
      const period = await service.lockOrUnlockPeriod(
        req.businessId!,
        req.userId!,
        req.businessRole || '',
        req.params.periodId,
        'unlock',
        req.body?.reason
      );
      return res.status(200).json({ success: true, period });
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  // =========================================================================
  // 4. COMPLETE 10-CATEGORY FINANCIAL REPORTS & .XLSX / .CSV EXPORTS
  // =========================================================================
  router.get('/reports/:category', requireAuth, requirePermission('view', 'reports'), async (req: AuthenticatedRequest, res) => {
    try {
      const category = req.params.category as ReportCategory;
      const filters = {
        dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
        dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
        preset: typeof req.query.preset === 'string' ? req.query.preset : undefined,
        accountId: typeof req.query.accountId === 'string' ? req.query.accountId : undefined,
        partyId: typeof req.query.partyId === 'string' ? req.query.partyId : undefined,
        branchId: typeof req.query.branchId === 'string' ? req.query.branchId : undefined,
        groupBy: (req.query.groupBy === 'branch' ? 'branch' : 'root_customer') as 'root_customer' | 'branch',
        registerType: (req.query.registerType as any) || 'sales',
      };
      const report = await service.generateReport(req.businessId!, category, filters);
      return res.status(200).json(report);
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  router.post('/reports/:category/export', requireAuth, requirePermission('export', 'reports'), async (req: AuthenticatedRequest, res) => {
    try {
      const category = req.params.category as ReportCategory;
      const format = req.body?.format === 'xlsx' ? 'xlsx' : 'csv';
      const exported = await service.exportReportFile(req.businessId!, category, req.body?.filters, format);
      return res.status(200).json(exported);
    } catch (err) {
      return handleParityError(res, err);
    }
  });

  return router;
}
