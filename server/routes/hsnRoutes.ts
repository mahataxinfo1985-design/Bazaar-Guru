import { Router } from 'express';
import { HsnRepository, getHsnRepository } from '../hsn/hsnRepository';
import { loadHsnDatasetIntoRepository } from '../hsn/hsnDatasetLoader';
import { createAuthMiddleware, TokenVerifier } from '../auth/authMiddleware';

export function createHsnRouter(options?: {
  repo?: HsnRepository;
  tokenVerifier?: TokenVerifier;
}) {
  const router = Router();
  const repo = options?.repo || getHsnRepository();
  const requireAuth = createAuthMiddleware(options?.tokenVerifier);

  // Dataset coverage & metadata statistics
  router.get('/stats', (_req, res) => {
    try {
      return res.status(200).json(repo.getStats());
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to read HSN stats' });
    }
  });

  // Search HSN/SAC by code, description, chapter, or heading
  router.get('/search', (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : undefined;
      const chapter = typeof req.query.chapter === 'string' ? req.query.chapter : undefined;
      const heading = typeof req.query.heading === 'string' ? req.query.heading : undefined;
      const codeType =
        req.query.type === 'HSN' || req.query.type === 'SAC' ? req.query.type : undefined;
      const limit = req.query.limit ? Number(req.query.limit) : 25;

      const results = repo.search({ q, chapter, heading, codeType, limit });
      const stats = repo.getStats();

      return res.status(200).json({
        results,
        count: results.length,
        datasetVersion: stats.datasetVersion,
        fullTariffLoaded: stats.fullTariffLoaded,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'HSN search failed' });
    }
  });

  // Authoritative HSN validation endpoint
  router.get('/validate/:code', (req, res) => {
    try {
      const asOfDate = typeof req.query.date === 'string' ? req.query.date : undefined;
      const result = repo.validateCode(req.params.code, asOfDate);
      if (!result.valid) {
        return res.status(result.errorCode === 'INVALID_FORMAT' ? 400 : 404).json(result);
      }
      return res.status(200).json(result);
    } catch (err: any) {
      return res.status(500).json({ valid: false, error: err?.message || 'HSN validation failed' });
    }
  });

  // Fetch single HSN record details
  router.get('/:code', (req, res) => {
    try {
      const record = repo.getByCode(req.params.code);
      if (!record) {
        return res.status(404).json({
          valid: false,
          code: req.params.code,
          error: 'This HSN code does not exist in the HSN master.',
        });
      }
      return res.status(200).json(record);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to fetch HSN record' });
    }
  });

  // Authenticated endpoint to import official CBIC CSV/JSON tariff dataset
  router.post('/import', requireAuth, (req, res) => {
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
