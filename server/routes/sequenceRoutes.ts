import { Router, Response } from 'express';
import {
  AuthenticatedRequest,
  MembershipResolver,
  TokenVerifier,
  createAuthMiddleware,
  requirePermission,
} from '../auth/authMiddleware';
import {
  ConcurrencyError,
  ConcurrencyService,
  ConcurrencyStore,
  DocSequenceCode,
  computeIndianFY,
} from '../services/concurrencyService';
import { hasPermission } from '../../src/services/auth/rbacService';

const VALID_DOC_CODES = new Set<DocSequenceCode>([
  'INV',
  'QUO',
  'SO',
  'DC',
  'PO',
  'GRN',
  'PB',
  'CN',
  'DN',
  'REC',
  'PAY',
  'EXP',
  'JRN',
]);

function resourceForDocType(docType: DocSequenceCode): 'sales' | 'purchases' | 'banking' | 'expenses' | 'accounting' {
  if (docType === 'PB' || docType === 'PO' || docType === 'GRN' || docType === 'DN') return 'purchases';
  if (docType === 'REC' || docType === 'PAY') return 'banking';
  if (docType === 'EXP') return 'expenses';
  if (docType === 'JRN') return 'accounting';
  return 'sales';
}

function handleSeqError(res: Response, err: any) {
  if (err instanceof ConcurrencyError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  return res.status(500).json({ error: err?.message || 'Sequence allocation failed.', code: 'SEQUENCE_ERROR' });
}

export function createSequenceRouter(options?: {
  tokenVerifier?: TokenVerifier;
  membershipResolver?: MembershipResolver;
  concurrencyStore?: ConcurrencyStore;
}) {
  const router = Router();
  const requireAuth = createAuthMiddleware(options?.tokenVerifier, options?.membershipResolver);
  const service = new ConcurrencyService(options?.concurrencyStore);

  router.get('/', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const sequences = await service.listSequences(req.businessId!);
      return res.status(200).json({ sequences });
    } catch (err) {
      return handleSeqError(res, err);
    }
  });

  router.post('/next', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const rawType = String(req.body?.docType || '').trim().toUpperCase() as DocSequenceCode;
      if (!VALID_DOC_CODES.has(rawType)) {
        return res.status(400).json({ error: 'Invalid document type code.', code: 'INVALID_DOC_TYPE' });
      }

      const requiredResource = resourceForDocType(rawType);
      if (!hasPermission(req.businessRole, 'create', requiredResource)) {
        return res.status(403).json({
          error: `Role '${req.businessRole}' lacks permission to allocate '${rawType}' numbers.`,
          code: 'PERMISSION_DENIED',
        });
      }

      const dateStr = typeof req.body?.date === 'string' ? req.body.date : undefined;
      const allocated = await service.allocateNextNumber(req.businessId!, rawType, dateStr);
      return res.status(201).json(allocated);
    } catch (err) {
      return handleSeqError(res, err);
    }
  });

  router.put(
    '/:docType',
    requireAuth,
    requirePermission('manage_settings', 'settings'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const docType = String(req.params.docType || '').trim().toUpperCase() as DocSequenceCode;
        if (!VALID_DOC_CODES.has(docType)) {
          return res.status(400).json({ error: 'Invalid document type code.', code: 'INVALID_DOC_TYPE' });
        }
        const financialYear = String(req.body?.financialYear || computeIndianFY());
        const rule = await service.updateSequenceRule(req.businessId!, docType, financialYear, {
          prefix: typeof req.body?.prefix === 'string' ? req.body.prefix.trim() : undefined,
          suffix: typeof req.body?.suffix === 'string' ? req.body.suffix.trim() : undefined,
          separator: typeof req.body?.separator === 'string' ? req.body.separator : undefined,
          padding: req.body?.padding !== undefined ? Number(req.body.padding) : undefined,
          currentNumber: req.body?.currentNumber !== undefined ? Number(req.body.currentNumber) : undefined,
        });
        return res.status(200).json({ rule });
      } catch (err) {
        return handleSeqError(res, err);
      }
    }
  );

  return router;
}
