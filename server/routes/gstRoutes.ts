import { Router, Response } from 'express';
import {
  AuthenticatedRequest,
  MembershipResolver,
  TokenVerifier,
  createAuthMiddleware,
  requirePermission,
} from '../auth/authMiddleware';
import { hasPermission } from '../../src/services/auth/rbacService';
import type { ActionPermission, ResourceScope } from '../../src/types/workspace';
import {
  GstComplianceError,
  GstComplianceService,
  GstComplianceStore,
} from '../services/gstComplianceService';
import { HsnRepository } from '../hsn/hsnRepository';
import { MobileSyncStore } from '../services/mobileSyncService';

function handleGstError(res: Response, err: any) {
  if (err instanceof GstComplianceError) {
    return res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
      details: err.details,
    });
  }
  return res.status(500).json({
    error: err?.message || 'GST operation failed.',
    code: 'GST_OPERATION_ERROR',
  });
}

function requireAnyPermission(checks: Array<[ActionPermission, ResourceScope]>) {
  return (req: AuthenticatedRequest, res: Response, next: () => void) => {
    const ok = checks.some(([action, resource]) => hasPermission(req.businessRole, action, resource));
    if (!ok) {
      return res.status(403).json({
        error: `Unauthorized: Role '${req.businessRole}' lacks permission for this GST action.`,
        code: 'PERMISSION_DENIED',
      });
    }
    return next();
  };
}

export function createGstRouter(options?: {
  tokenVerifier?: TokenVerifier;
  membershipResolver?: MembershipResolver;
  gstStore?: GstComplianceStore;
  syncStore?: MobileSyncStore;
  hsnRepo?: HsnRepository;
  gstService?: GstComplianceService;
}) {
  const router = Router();
  const requireAuth = createAuthMiddleware(options?.tokenVerifier, options?.membershipResolver);
  const service =
    options?.gstService ||
    new GstComplianceService(options?.gstStore, options?.syncStore, options?.hsnRepo);

  // ---- Master & Validation (No Gov APIs) ----
  router.get('/master/states', requireAuth, (_req, res) => {
    return res.status(200).json({ states: service.getMasterStates() });
  });

  router.get('/master/supply-categories', requireAuth, (_req, res) => {
    return res.status(200).json({ categories: service.getSupplyCategories() });
  });

  router.get('/master/rates', requireAuth, requirePermission('view', 'reports'), async (req: AuthenticatedRequest, res) => {
    try {
      const includeInactive = req.query.includeInactive === 'true';
      const asOfDate = typeof req.query.asOfDate === 'string' ? req.query.asOfDate : undefined;
      const codeType = req.query.codeType === 'HSN' || req.query.codeType === 'SAC' ? req.query.codeType : undefined;
      const rates = await service.listRates(req.businessId!, { includeInactive, asOfDate, codeType });
      return res.status(200).json({ rates });
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  router.post('/master/rates', requireAuth, requirePermission('edit', 'accounting'), async (req: AuthenticatedRequest, res) => {
    try {
      const rate = await service.saveRate(req.businessId!, req.body || {}, req.userId!);
      return res.status(201).json({ rate });
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  router.patch('/master/rates/:id/deactivate', requireAuth, requirePermission('edit', 'accounting'), async (req: AuthenticatedRequest, res) => {
    try {
      const rate = await service.deactivateRate(req.businessId!, req.params.id, req.userId!);
      return res.status(200).json({ rate });
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  router.get('/master/rates/history', requireAuth, requirePermission('view', 'reports'), async (req: AuthenticatedRequest, res) => {
    try {
      const rateMasterId = typeof req.query.rateMasterId === 'string' ? req.query.rateMasterId : undefined;
      const history = await service.listRateHistory(req.businessId!, rateMasterId);
      return res.status(200).json({ history });
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  router.post('/calculate', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const calculation = service.calculateAuthoritativePreview(req.body || {});
      return res.status(200).json({ success: true, calculation });
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  router.post('/validate-gstin', requireAuth, (req: AuthenticatedRequest, res) => {
    const { gstin, strictChecksum } = req.body || {};
    const result = service.validateGstin(String(gstin || ''), Boolean(strictChecksum));
    return res.status(200).json(result);
  });

  router.get('/master/hsn-sac/stats', requireAuth, requirePermission('view', 'reports'), async (_req, res) => {
    try {
      const stats = await service.getHsnSacStats();
      return res.status(200).json({ stats });
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  router.post('/master/hsn-sac/import', requireAuth, requirePermission('manage_settings', 'settings'), async (_req, res) => {
    try {
      const report = await service.runHsnSacImport(false);
      return res.status(200).json({ report });
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  // ---- Dashboard ----
  router.get('/dashboard', requireAuth, requirePermission('view', 'reports'), async (req: AuthenticatedRequest, res) => {
    try {
      const dashboard = await service.getGstDashboard(req.businessId!, {
        period: req.query.period as string | undefined,
        dateFrom: req.query.dateFrom as string | undefined,
        dateTo: req.query.dateTo as string | undefined,
        registrationGstin: req.query.registrationGstin as string | undefined,
      });
      return res.status(200).json(dashboard);
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  // ---- Multi-GSTIN Business Registrations ----
  router.get('/registrations', requireAuth, requirePermission('view', 'reports'), async (req: AuthenticatedRequest, res) => {
    try {
      const registrations = await service.listRegistrations(req.businessId!);
      return res.status(200).json({ registrations });
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  router.post(
    '/registrations',
    requireAuth,
    requireAnyPermission([['manage_settings', 'settings'], ['edit', 'accounting']]),
    async (req: AuthenticatedRequest, res) => {
      try {
        const registration = await service.saveRegistration(req.businessId!, req.body || {}, req.userId!);
        return res.status(201).json({ registration });
      } catch (err) {
        return handleGstError(res, err);
      }
    }
  );

  router.delete(
    '/registrations/:id',
    requireAuth,
    requireAnyPermission([['manage_settings', 'settings'], ['edit', 'accounting']]),
    async (req: AuthenticatedRequest, res) => {
      try {
        const result = await service.deleteRegistration(req.businessId!, req.params.id, req.userId!);
        return res.status(200).json(result);
      } catch (err) {
        return handleGstError(res, err);
      }
    }
  );

  // ---- LUTs ----
  router.get('/luts', requireAuth, requirePermission('view', 'reports'), async (req: AuthenticatedRequest, res) => {
    try {
      const luts = await service.listLuts(req.businessId!);
      return res.status(200).json({ luts });
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  router.post('/luts', requireAuth, requirePermission('edit', 'accounting'), async (req: AuthenticatedRequest, res) => {
    try {
      const lut = await service.saveLut(req.businessId!, req.body || {}, req.userId!);
      return res.status(201).json({ lut });
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  router.delete('/luts/:id', requireAuth, requirePermission('edit', 'accounting'), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await service.deleteLut(req.businessId!, req.params.id, req.userId!);
      return res.status(200).json(result);
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  // ---- Challans ----
  router.get('/challans', requireAuth, requirePermission('view', 'reports'), async (req: AuthenticatedRequest, res) => {
    try {
      const challans = await service.listChallans(req.businessId!);
      return res.status(200).json({ challans });
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  router.post('/challans', requireAuth, requirePermission('edit', 'accounting'), async (req: AuthenticatedRequest, res) => {
    try {
      const challan = await service.saveChallan(req.businessId!, req.body || {}, req.userId!);
      return res.status(201).json({ challan });
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  router.delete('/challans/:id', requireAuth, requirePermission('edit', 'accounting'), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await service.deleteChallan(req.businessId!, req.params.id, req.userId!);
      return res.status(200).json(result);
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  // ---- GST Registers ----
  router.get('/registers', requireAuth, requirePermission('view', 'reports'), async (req: AuthenticatedRequest, res) => {
    try {
      const registerType = String(req.query.type || 'sales') as any;
      const result = await service.getGstRegisters(req.businessId!, registerType, {
        dateFrom: req.query.dateFrom as string | undefined,
        dateTo: req.query.dateTo as string | undefined,
        partyId: req.query.partyId as string | undefined,
        registrationGstin: req.query.registrationGstin as string | undefined,
      });
      return res.status(200).json(result);
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  router.get('/registers/export', requireAuth, requirePermission('export', 'reports'), async (req: AuthenticatedRequest, res) => {
    try {
      const registerType = String(req.query.type || 'sales') as any;
      const format = String(req.query.format || 'csv').toLowerCase() as 'json' | 'xlsx' | 'csv' | 'pdf';
      if (!['json', 'xlsx', 'csv', 'pdf'].includes(format)) {
        return res.status(400).json({ error: 'Invalid export format.', code: 'INVALID_FORMAT' });
      }
      const artifact = await service.exportGstRegister(
        req.businessId!,
        registerType,
        format,
        {
          dateFrom: req.query.dateFrom as string | undefined,
          dateTo: req.query.dateTo as string | undefined,
          partyId: req.query.partyId as string | undefined,
          registrationGstin: req.query.registrationGstin as string | undefined,
        },
        req.userId!
      );
      res.setHeader('Content-Type', artifact.mimeType);
      res.setHeader('Content-Disposition', `attachment; filename="${artifact.fileName}"`);
      return res.status(200).send(artifact.content);
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  // ---- Returns Preparation & Export ----
  router.get('/returns/preview/:type', requireAuth, requirePermission('view', 'reports'), async (req: AuthenticatedRequest, res) => {
    try {
      const returnType = String(req.params.type || '').toUpperCase() as any;
      if (!['GSTR1', 'GSTR3B', 'GSTR4', 'GSTR9', 'GSTR9C'].includes(returnType)) {
        return res.status(400).json({ error: 'Invalid return type.', code: 'INVALID_RETURN_TYPE' });
      }
      const data = await service.previewReturn(req.businessId!, returnType, {
        period: req.query.period as string | undefined,
        dateFrom: req.query.dateFrom as string | undefined,
        dateTo: req.query.dateTo as string | undefined,
        financialYear: req.query.financialYear as string | undefined,
        registrationGstin: req.query.registrationGstin as string | undefined,
      });
      return res.status(200).json({ returnType, preparationOnly: true, data });
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  router.get('/returns/drafts', requireAuth, requirePermission('view', 'reports'), async (req: AuthenticatedRequest, res) => {
    try {
      const drafts = await service.listReturnPeriods(req.businessId!);
      return res.status(200).json({ drafts });
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  router.post('/returns/drafts', requireAuth, requirePermission('edit', 'accounting'), async (req: AuthenticatedRequest, res) => {
    try {
      const draft = await service.saveReturnDraft(req.businessId!, req.body || {}, req.userId!);
      return res.status(201).json({ draft });
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  router.post('/returns/drafts/:id/status', requireAuth, requirePermission('edit', 'accounting'), async (req: AuthenticatedRequest, res) => {
    try {
      const draft = await service.transitionReturnStatus(req.businessId!, req.params.id, req.body?.status, req.userId!);
      return res.status(200).json({ draft });
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  router.get('/returns/export/:type', requireAuth, requirePermission('export', 'reports'), async (req: AuthenticatedRequest, res) => {
    try {
      const returnType = String(req.params.type || '').toUpperCase() as any;
      const format = String(req.query.format || 'json').toLowerCase() as 'json' | 'xlsx' | 'csv' | 'pdf';
      if (!['GSTR1', 'GSTR3B', 'GSTR4', 'GSTR9', 'GSTR9C'].includes(returnType)) {
        return res.status(400).json({ error: 'Invalid return type.', code: 'INVALID_RETURN_TYPE' });
      }
      if (!['json', 'xlsx', 'csv', 'pdf'].includes(format)) {
        return res.status(400).json({ error: 'Invalid export format.', code: 'INVALID_FORMAT' });
      }
      const artifact = await service.exportReturnArtifact(
        req.businessId!,
        returnType,
        format,
        {
          period: req.query.period as string | undefined,
          dateFrom: req.query.dateFrom as string | undefined,
          dateTo: req.query.dateTo as string | undefined,
          financialYear: req.query.financialYear as string | undefined,
          registrationGstin: req.query.registrationGstin as string | undefined,
        },
        req.userId!
      );
      res.setHeader('Content-Type', artifact.mimeType);
      res.setHeader('Content-Disposition', `attachment; filename="${artifact.fileName}"`);
      return res.status(200).send(artifact.content);
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  // ---- GSTR-2B Import & Reconciliation ----
  router.post(
    '/gstr2b/import',
    requireAuth,
    requireAnyPermission([['edit', 'accounting'], ['edit', 'purchases']]),
    async (req: AuthenticatedRequest, res) => {
      try {
        const result = await service.importGstr2b(req.businessId!, req.body || {}, req.userId!);
        return res.status(200).json(result);
      } catch (err) {
        return handleGstError(res, err);
      }
    }
  );

  router.get('/gstr2b/batches', requireAuth, requirePermission('view', 'reports'), async (req: AuthenticatedRequest, res) => {
    try {
      const batches = await service.listGstr2bBatches(req.businessId!);
      return res.status(200).json({ batches });
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  router.get('/gstr2b/batches/:id', requireAuth, requirePermission('view', 'reports'), async (req: AuthenticatedRequest, res) => {
    try {
      const batch = await service.getGstr2bBatch(req.businessId!, req.params.id);
      return res.status(200).json({ batch });
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  router.get('/gstr2b/batches/:id/export', requireAuth, requirePermission('export', 'reports'), async (req: AuthenticatedRequest, res) => {
    try {
      const format = String(req.query.format || 'xlsx').toLowerCase() as 'json' | 'xlsx' | 'csv' | 'pdf';
      if (!['json', 'xlsx', 'csv', 'pdf'].includes(format)) {
        return res.status(400).json({ error: 'Invalid export format.', code: 'INVALID_FORMAT' });
      }
      const artifact = await service.exportGstr2bBatch(req.businessId!, req.params.id, format, req.userId!);
      res.setHeader('Content-Type', artifact.mimeType);
      res.setHeader('Content-Disposition', `attachment; filename="${artifact.fileName}"`);
      return res.status(200).send(artifact.content);
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  router.patch('/gstr2b/matches/:matchId', requireAuth, requirePermission('edit', 'accounting'), async (req: AuthenticatedRequest, res) => {
    try {
      const match = await service.resolveGstr2bMatch(req.businessId!, req.params.matchId, req.body || {}, req.userId!);
      return res.status(200).json({ match });
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  // ---- Offline E-Way Bill Preparation (No NIC API) ----
  router.get('/eway-bills', requireAuth, requirePermission('view', 'reports'), async (req: AuthenticatedRequest, res) => {
    try {
      const ewayBills = await service.listEwayBills(req.businessId!);
      return res.status(200).json({ ewayBills });
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  router.post(
    '/eway-bills',
    requireAuth,
    requireAnyPermission([['edit', 'accounting'], ['edit', 'sales'], ['edit', 'purchases']]),
    async (req: AuthenticatedRequest, res) => {
      try {
        const ewayBill = await service.saveEwayBillPrep(req.businessId!, req.body || {}, req.userId!);
        return res.status(201).json({ ewayBill });
      } catch (err) {
        return handleGstError(res, err);
      }
    }
  );

  router.delete(
    '/eway-bills/:id',
    requireAuth,
    requireAnyPermission([['edit', 'accounting'], ['edit', 'sales'], ['edit', 'purchases']]),
    async (req: AuthenticatedRequest, res) => {
      try {
        const result = await service.deleteEwayBill(req.businessId!, req.params.id, req.userId!);
        return res.status(200).json(result);
      } catch (err) {
        return handleGstError(res, err);
      }
    }
  );

  router.get('/eway-bills/:id/export', requireAuth, requirePermission('export', 'reports'), async (req: AuthenticatedRequest, res) => {
    try {
      const format = String(req.query.format || 'json').toLowerCase() === 'pdf' ? 'pdf' : 'json';
      const artifact = await service.exportEwayBillJson(req.businessId!, req.params.id, format, req.userId!);
      res.setHeader('Content-Type', artifact.mimeType);
      res.setHeader('Content-Disposition', `attachment; filename="${artifact.fileName}"`);
      return res.status(200).send(artifact.content);
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  // ---- Document Archive ----
  router.get('/documents', requireAuth, requirePermission('view', 'reports'), async (req: AuthenticatedRequest, res) => {
    try {
      const documents = await service.listDocumentFiles(req.businessId!);
      return res.status(200).json({ documents });
    } catch (err) {
      return handleGstError(res, err);
    }
  });

  return router;
}
