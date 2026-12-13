import { Router } from 'express';
import { HsnRepository, getHsnRepository } from '../hsn/hsnRepository';

export function createSacRouter(options?: { repo?: HsnRepository }) {
  const router = Router();
  const repo = options?.repo || getHsnRepository();

  // Search SAC master (services only) with pagination and max result cap
  router.get('/search', (req, res) => {
    try {
      const rawQ = req.query.q;
      if (rawQ !== undefined && typeof rawQ !== 'string') {
        return res.status(400).json({ error: 'Query parameter "q" must be a string.', code: 'INVALID_QUERY' });
      }
      const q = typeof rawQ === 'string' ? rawQ : undefined;
      if (q && q.length > 120) {
        return res.status(400).json({ error: 'Search query exceeds maximum length of 120 characters.', code: 'INVALID_QUERY' });
      }

      const rawLimit = req.query.limit !== undefined ? Number(req.query.limit) : 20;
      const rawOffset = req.query.offset !== undefined ? Number(req.query.offset) : 0;
      if (!Number.isFinite(rawLimit) || rawLimit < 1 || rawLimit > 50) {
        return res.status(400).json({ error: 'Pagination "limit" must be between 1 and 50.', code: 'INVALID_QUERY' });
      }
      if (!Number.isFinite(rawOffset) || rawOffset < 0) {
        return res.status(400).json({ error: 'Pagination "offset" must be 0 or greater.', code: 'INVALID_QUERY' });
      }

      const result = repo.searchSACCodes(q, {
        limit: Math.floor(rawLimit),
        offset: Math.floor(rawOffset),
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
      return res.status(500).json({ error: err?.message || 'SAC search failed' });
    }
  });

  // POST /api/sac/validate — authoritative server-side SAC validation
  router.post('/validate', (req, res) => {
    try {
      const code = req.body?.code;
      const asOfDate = typeof req.body?.asOfDate === 'string' ? req.body.asOfDate : undefined;
      if (typeof code !== 'string' && typeof code !== 'number') {
        return res.status(400).json({
          valid: false,
          code: '',
          errorCode: 'EMPTY_CODE',
          error: 'SAC code must be provided as a string.',
        });
      }
      const result = repo.validateSACCode(String(code), asOfDate);
      if (!result.valid) {
        const status =
          result.errorCode === 'INVALID_FORMAT' || result.errorCode === 'EMPTY_CODE' || result.errorCode === 'CLASSIFICATION_MISMATCH'
            ? 400
            : 404;
        return res.status(status).json(result);
      }
      return res.status(200).json(result);
    } catch (err: any) {
      return res.status(500).json({ valid: false, error: err?.message || 'SAC validation failed' });
    }
  });

  // GET /api/sac/validate/:code
  router.get('/validate/:code', (req, res) => {
    try {
      const asOfDate = typeof req.query.date === 'string' ? req.query.date : undefined;
      const result = repo.validateSACCode(req.params.code, asOfDate);
      if (!result.valid) {
        const status =
          result.errorCode === 'INVALID_FORMAT' || result.errorCode === 'EMPTY_CODE' || result.errorCode === 'CLASSIFICATION_MISMATCH'
            ? 400
            : 404;
        return res.status(status).json(result);
      }
      return res.status(200).json(result);
    } catch (err: any) {
      return res.status(500).json({ valid: false, error: err?.message || 'SAC validation failed' });
    }
  });

  // GET /api/sac/:code — fetch exact single SAC record from sac_master
  router.get('/:code', async (req, res) => {
    try {
      const record = await repo.getSACDetailsAsync(req.params.code);
      if (!record) {
        return res.status(404).json({
          valid: false,
          code: req.params.code,
          errorCode: 'NOT_FOUND',
          error: 'This SAC code does not exist in the SAC master.',
        });
      }
      return res.status(200).json(record);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to fetch SAC record' });
    }
  });

  return router;
}
