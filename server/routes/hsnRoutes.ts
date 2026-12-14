import { Router } from 'express';
import { HsnRepository, getHsnRepository } from '../hsn/hsnRepository';
import { loadHsnDatasetIntoRepository } from '../hsn/hsnDatasetLoader';
import { requireAuthentication, AuthenticatedRequest, TokenVerifier } from '../auth/authMiddleware';

function parsePaginationParams(req: any): { q?: string; limit: number; offset: number; error?: string } {
  const rawQ = req.query.q;
  if (rawQ !== undefined && typeof rawQ !== 'string') {
    return { limit: 20, offset: 0, error: 'Query parameter "q" must be a string.' };
  }
  const q = typeof rawQ === 'string' ? rawQ : undefined;
  if (q && q.length > 120) {
    return { limit: 20, offset: 0, error: 'Search query exceeds maximum length of 120 characters.' };
  }

  const rawLimit = req.query.limit !== undefined ? Number(req.query.limit) : 20;
  const rawOffset = req.query.offset !== undefined ? Number(req.query.offset) : 0;
  if (!Number.isFinite(rawLimit) || rawLimit < 1 || rawLimit > 50) {
    return { limit: 20, offset: 0, error: 'Pagination "limit" must be between 1 and 50.' };
  }
  if (!Number.isFinite(rawOffset) || rawOffset < 0) {
    return { limit: 20, offset: 0, error: 'Pagination "offset" must be 0 or greater.' };
  }

  return { q, limit: Math.floor(rawLimit), offset: Math.floor(rawOffset) };
}

export function createHsnRouter(options?: {
  repo?: HsnRepository;
  tokenVerifier?: TokenVerifier;
  adminChecker?: (req: AuthenticatedRequest) => boolean;
}) {
  const router = Router();
  const repo = options?.repo || getHsnRepository();
  const requireAuth = requireAuthentication(options?.tokenVerifier);

  const isMasterAdmin = (req: AuthenticatedRequest): boolean => {
    if (options?.adminChecker) return options.adminChecker(req);
    const adminSecret = process.env.HSN_ADMIN_SECRET || process.env.SUPABASE_SECRET_KEY;
    const supplied = req.headers['x-admin-secret'];
    return Boolean(adminSecret && typeof supplied === 'string' && supplied === adminSecret);
  };

  // Dataset coverage & statistics
  router.get('/stats', (_req, res) => {
    try {
      return res.status(200).json(repo.getStats());
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to read HSN stats' });
    }
  });

  // Search HSN master (goods) with pagination & strict max limits
  router.get('/search', (req, res) => {
    try {
      const page = parsePaginationParams(req);
      if (page.error) {
        return res.status(400).json({ error: page.error, code: 'INVALID_QUERY' });
      }
      const chapter = typeof req.query.chapter === 'string' ? req.query.chapter : undefined;
      const heading = typeof req.query.heading === 'string' ? req.query.heading : undefined;

      // Preserve optional explicit ?type=SAC compatibility while defaulting to HSN master
      const result =
        req.query.type === 'SAC'
          ? repo.searchSACCodes(page.q, { limit: page.limit, offset: page.offset })
          : repo.searchHSNCodes(page.q, {
              chapter,
              heading,
              limit: page.limit,
              offset: page.offset,
            });
      const stats = repo.getStats();

      return res.status(200).json({
        results: result.results,
        count: result.results.length,
        total: result.total,
        limit: result.limit,
        offset: result.offset,
        datasetVersion: stats.datasetVersion,
        fullTariffLoaded: stats.fullTariffLoaded,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'HSN search failed' });
    }
  });

  // POST /api/hsn/validate — authoritative server-side HSN validation
  router.post('/validate', (req, res) => {
    try {
      const code = req.body?.code;
      const asOfDate = typeof req.body?.asOfDate === 'string' ? req.body.asOfDate : undefined;
      if (typeof code !== 'string' && typeof code !== 'number') {
        return res.status(400).json({
          valid: false,
          code: '',
          errorCode: 'EMPTY_CODE',
          error: 'HSN code must be provided as a string.',
        });
      }
      const result = repo.validateHSNCode(String(code), asOfDate);
      if (!result.valid) {
        const status =
          result.errorCode === 'INVALID_FORMAT' || result.errorCode === 'EMPTY_CODE' || result.errorCode === 'CLASSIFICATION_MISMATCH'
            ? 400
            : 404;
        return res.status(status).json(result);
      }
      return res.status(200).json(result);
    } catch (err: any) {
      return res.status(500).json({ valid: false, error: err?.message || 'HSN validation failed' });
    }
  });

  // GET /api/hsn/validate/:code — exact HSN validation endpoint
  router.get('/validate/:code', (req, res) => {
    try {
      const asOfDate = typeof req.query.date === 'string' ? req.query.date : undefined;
      const result = repo.validateHSNCode(req.params.code, asOfDate);
      if (!result.valid) {
        const status =
          result.errorCode === 'INVALID_FORMAT' || result.errorCode === 'EMPTY_CODE' || result.errorCode === 'CLASSIFICATION_MISMATCH'
            ? 400
            : 404;
        return res.status(status).json(result);
      }
      return res.status(200).json(result);
    } catch (err: any) {
      return res.status(500).json({ valid: false, error: err?.message || 'HSN validation failed' });
    }
  });

  // GET /api/hsn/:code — fetch exact single HSN record from hsn_master
  router.get('/:code', async (req, res) => {
    try {
      const record = await repo.getHSNDetailsAsync(req.params.code);
      if (!record) {
        return res.status(404).json({
          valid: false,
          code: req.params.code,
          errorCode: 'NOT_FOUND',
          error: 'This HSN code does not exist in the HSN master.',
        });
      }
      return res.status(200).json(record);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to fetch HSN record' });
    }
  });

  // POST /api/hsn/import — restricted strictly to privileged administrators (ordinary users get 403)
  router.post('/import', requireAuth, (req: AuthenticatedRequest, res) => {
    if (!isMasterAdmin(req)) {
      return res.status(403).json({
        error: 'Forbidden: Only authorized administrators can modify master HSN/SAC data.',
        code: 'ADMIN_REQUIRED',
      });
    }

    try {
      const { content, format, datasetVersion, source, effectiveFrom } = req.body || {};
      if (!content || typeof content !== 'string') {
        return res.status(400).json({ error: 'Missing dataset content string.' });
      }
      const fmt = format === 'json' ? 'json' : 'csv';
      const result = loadHsnDatasetIntoRepository(repo, content, fmt, {
        datasetVersion,
        source,
        effectiveFrom,
      });
      return res.status(200).json({
        success: true,
        ...result,
        stats: repo.getStats(),
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'HSN dataset import failed' });
    }
  });

  return router;
}
