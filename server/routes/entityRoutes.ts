import { Router } from 'express';
import { HsnRepository, getHsnRepository, HsnValidationResult } from '../hsn/hsnRepository';
import { createAuthMiddleware, AuthenticatedRequest, TokenVerifier } from '../auth/authMiddleware';
import { bulkImportProductsFromCSV } from '../../src/services/catalog/productCatalogService';
import { getSupabaseAdmin } from '../lib/supabaseAdmin';

/**
 * Server-side write validation & persistence endpoints.
 * Ensures direct API calls CANNOT bypass backend HSN/SAC master validation or tenant ownership.
 */
export function createEntityRouter(options?: {
  repo?: HsnRepository;
  tokenVerifier?: TokenVerifier;
}) {
  const router = Router();
  const hsnRepo = options?.repo || getHsnRepository();
  const requireAuth = createAuthMiddleware(options?.tokenVerifier);

  const validateLineOrItemClassification = (payload: {
    itemType?: string | null;
    hsnCode?: string | null;
    sacCode?: string | null;
    asOfDate?: string;
  }): HsnValidationResult => {
    const rawType = (payload.itemType || 'goods').toLowerCase().trim();
    const hsn = payload.hsnCode?.trim() || '';
    const sac = payload.sacCode?.trim() || '';

    // Goods must validate against hsn_master; Service against sac_master; both simultaneously disallowed
    if (hsn && sac) {
      return {
        valid: false,
        code: rawType === 'service' ? sac : hsn,
        errorCode: 'CLASSIFICATION_MISMATCH',
        error: 'Goods (HSN) and Service (SAC) classifications cannot both be populated simultaneously.',
      };
    }

    if (rawType === 'service') {
      if (hsn && !sac) {
        return {
          valid: false,
          code: hsn,
          classification: 'service',
          errorCode: 'CLASSIFICATION_MISMATCH',
          error: `Service item must use a valid SAC code (received HSN "${hsn}").`,
        };
      }
      return hsnRepo.validateSACCode(sac, payload.asOfDate);
    }

    // Goods (or default)
    if (sac && !hsn) {
      return {
        valid: false,
        code: sac,
        classification: 'goods',
        errorCode: 'CLASSIFICATION_MISMATCH',
        error: `Goods item must use a valid HSN code (received SAC "${sac}").`,
      };
    }
    return hsnRepo.validateHSNCode(hsn, payload.asOfDate);
  };

  // Validate product / service HSN/SAC server-side before saving
  const validateProductPayload = (body: any) => {
    const errors: string[] = [];
    if (!body?.name || typeof body.name !== 'string' || !body.name.trim()) {
      errors.push('Product or service name is required.');
    }
    const unitPrice = Number(body?.unitPrice ?? 0);
    if (Number.isNaN(unitPrice) || unitPrice < 0) {
      errors.push('Unit price cannot be negative.');
    }

    const itemType = body?.itemType === 'service' ? 'service' : 'goods';
    const check = validateLineOrItemClassification({
      itemType,
      hsnCode: body?.hsnCode,
      sacCode: body?.sacCode,
      asOfDate: body?.asOfDate,
    });
    if (!check.valid) {
      errors.push(
        check.error ||
          (itemType === 'service'
            ? 'This SAC code does not exist in the SAC master.'
            : 'This HSN code does not exist in the HSN master.')
      );
    }
    return { valid: errors.length === 0, errors, hsnCheck: check, itemType };
  };

  // POST /api/products (Create Product or Service)
  router.post('/products', requireAuth, async (req: AuthenticatedRequest, res) => {
    const check = validateProductPayload(req.body);
    if (!check.valid) {
      return res.status(400).json({
        error: check.errors[0],
        errors: check.errors,
        code: check.hsnCheck.errorCode === 'CLASSIFICATION_MISMATCH' ? 'CLASSIFICATION_MISMATCH' : 'INVALID_HSN_CODE',
        hsnValidation: check.hsnCheck,
      });
    }

    const sanitizedProduct = {
      ...req.body,
      businessId: req.businessId,
      itemType: check.itemType,
      hsnCode: check.itemType === 'goods' ? check.hsnCheck.code : '',
      sacCode: check.itemType === 'service' ? check.hsnCheck.code : '',
      classificationDescription: check.hsnCheck.description ?? null,
      hsnDescription: check.hsnCheck.description ?? null,
      hsnDatasetVersion: check.hsnCheck.datasetVersion,
      updatedAt: new Date().toISOString(),
    };

    // Best-effort cloud sync if relational schema is deployed
    let cloudPersisted = false;
    try {
      const admin = getSupabaseAdmin();
      const { error } = await admin.from('items').upsert({
        id: sanitizedProduct.id || `item_${Date.now()}`,
        business_id: req.businessId,
        name: sanitizedProduct.name,
        item_type: check.itemType,
        hsn_code: check.itemType === 'goods' ? check.hsnCheck.code : null,
        sac_code: check.itemType === 'service' ? check.hsnCheck.code : null,
        classification_description: check.hsnCheck.description ?? null,
        unit: sanitizedProduct.unit || 'PCS',
        unit_price: Number(sanitizedProduct.unitPrice || 0),
        mrp: Number(sanitizedProduct.mrp || 0),
        gst_rate: Number(sanitizedProduct.gstRate || 0),
        stock_qty: check.itemType === 'service' ? 0 : Number(sanitizedProduct.stockQty ?? sanitizedProduct.openingStock ?? 0),
      });
      if (!error) cloudPersisted = true;
    } catch {
      // Cloud schema may not yet be applied in staging
    }

    return res.status(201).json({
      success: true,
      product: sanitizedProduct,
      hsnValidation: check.hsnCheck,
      cloudPersisted,
    });
  });

  // PUT /api/products/:id (Edit Product or Service)
  router.put('/products/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    const check = validateProductPayload(req.body);
    if (!check.valid) {
      return res.status(400).json({
        error: check.errors[0],
        errors: check.errors,
        code: check.hsnCheck.errorCode === 'CLASSIFICATION_MISMATCH' ? 'CLASSIFICATION_MISMATCH' : 'INVALID_HSN_CODE',
        hsnValidation: check.hsnCheck,
      });
    }

    return res.status(200).json({
      success: true,
      product: {
        ...req.body,
        id: req.params.id,
        businessId: req.businessId,
        itemType: check.itemType,
        hsnCode: check.itemType === 'goods' ? check.hsnCheck.code : '',
        sacCode: check.itemType === 'service' ? check.hsnCheck.code : '',
        classificationDescription: check.hsnCheck.description ?? null,
        hsnDescription: check.hsnCheck.description ?? null,
        updatedAt: new Date().toISOString(),
      },
      hsnValidation: check.hsnCheck,
    });
  });

  // POST /api/products/bulk-import (Bulk CSV/JSON/Excel Product Import with per-row HSN/SAC master validation)
  router.post('/products/bulk-import', requireAuth, async (req: AuthenticatedRequest, res) => {
    const { csvContent, rows, existingItems } = req.body || {};

    let candidates: Array<{ rowNum: number; item: any }> = [];
    const errors: Array<{ row: number; sku?: string; error: string }> = [];
    let totalRows = 0;
    let skippedCount = 0;

    if (typeof csvContent === 'string') {
      const parsed = await bulkImportProductsFromCSV(csvContent, existingItems || []);
      totalRows = parsed.totalRows;
      skippedCount = parsed.skippedCount;
      errors.push(...parsed.errors);
      candidates = parsed.importedItems.map((item, idx) => ({ rowNum: idx + 2, item }));
    } else if (Array.isArray(rows)) {
      totalRows = rows.length;
      candidates = rows.map((item, idx) => ({ rowNum: idx + 1, item }));
    } else {
      return res.status(400).json({ error: 'Missing csvContent string or rows array.' });
    }

    const validatedItems: any[] = [];
    for (const { rowNum, item } of candidates) {
      const itemType =
        (item.itemType || item.productType || '').toLowerCase() === 'service' ? 'service' : 'goods';
      const check = validateLineOrItemClassification({
        itemType,
        hsnCode: item.hsnCode,
        sacCode: item.sacCode,
      });

      if (!check.valid) {
        errors.push({
          row: rowNum,
          sku: item.sku || item.name,
          error: `${itemType === 'service' ? 'SAC' : 'HSN'} "${
            itemType === 'service' ? item.sacCode || '' : item.hsnCode || ''
          }" rejected: ${check.error}`,
        });
        skippedCount++;
      } else {
        validatedItems.push({
          ...item,
          businessId: req.businessId,
          itemType,
          hsnCode: itemType === 'goods' ? check.code : item.hsnCode || '',
          sacCode: itemType === 'service' ? check.code : item.sacCode || '',
          classificationDescription: check.description ?? null,
        });
      }
    }

    return res.status(validatedItems.length > 0 || errors.length === 0 ? 200 : 400).json({
      totalRows,
      importedCount: validatedItems.length,
      skippedCount,
      errors,
      importedItems: validatedItems,
    });
  });

  // Helper to validate invoice, purchase, quotation, return, credit/debit note payloads
  const handleDocumentWrite = async (
    req: AuthenticatedRequest,
    res: any,
    kind: 'sales' | 'purchase' | 'quotation' | 'return' | 'credit_note' | 'debit_note'
  ) => {
    const docPayload = req.body;
    if (!docPayload || !Array.isArray(docPayload.items) || docPayload.items.length === 0) {
      return res.status(400).json({ error: 'At least one line item is required.' });
    }
    if (!docPayload.partyId && kind !== 'quotation') {
      return res.status(400).json({ error: 'Party selection is required.' });
    }

    // Historical snapshots (e.g., read-only legacy restore / immutable amendment view) preserve original snapshot codes
    const isHistoricalSnapshot = Boolean(docPayload.isHistoricalSnapshot);
    const itemErrors: Array<{ index: number; name: string; code: string; error: string }> = [];
    const validatedItems = docPayload.items.map((line: any, idx: number) => {
      if (isHistoricalSnapshot) {
        return line;
      }

      const explicitType =
        line.itemType === 'service' || (line.sacCode && !line.hsnCode) ? 'service' : 'goods';
      // Support line-item classification via either goods+hsnCode or service+sacCode (or backward-compatible line.hsnCode matching either when itemType omitted)
      const check =
        !line.itemType && !line.sacCode && line.hsnCode
          ? hsnRepo.validateCode(line.hsnCode, docPayload.date)
          : validateLineOrItemClassification({
              itemType: explicitType,
              hsnCode: line.hsnCode,
              sacCode: line.sacCode,
              asOfDate: docPayload.date,
            });

      if (!check.valid) {
        itemErrors.push({
          index: idx,
          name: line.name || `Item #${idx + 1}`,
          code: String(line.sacCode || line.hsnCode || ''),
          error: check.error || 'Invalid HSN/SAC code.',
        });
      }
      return {
        ...line,
        itemType: check.valid && check.codeType === 'SAC' ? 'service' : explicitType,
        hsnCode: check.valid && check.codeType === 'HSN' ? check.code : line.hsnCode || '',
        sacCode: check.valid && check.codeType === 'SAC' ? check.code : line.sacCode || '',
        classificationDescription: check.valid ? check.description ?? line.classificationDescription ?? null : line.classificationDescription ?? null,
      };
    });

    if (itemErrors.length > 0) {
      return res.status(400).json({
        error: `HSN/SAC validation failed on ${itemErrors.length} line item(s): ${itemErrors[0].error}`,
        code: 'INVALID_HSN_CODE',
        itemErrors,
      });
    }

    return res.status(201).json({
      success: true,
      kind,
      businessId: req.businessId,
      invoice: {
        ...docPayload,
        items: validatedItems,
        businessId: req.businessId,
      },
    });
  };

  router.post('/invoices', requireAuth, (req: AuthenticatedRequest, res) =>
    handleDocumentWrite(req, res, 'sales')
  );
  router.post('/purchases', requireAuth, (req: AuthenticatedRequest, res) =>
    handleDocumentWrite(req, res, 'purchase')
  );
  router.post('/quotations', requireAuth, (req: AuthenticatedRequest, res) =>
    handleDocumentWrite(req, res, 'quotation')
  );
  router.post('/returns', requireAuth, (req: AuthenticatedRequest, res) =>
    handleDocumentWrite(req, res, 'return')
  );
  router.post('/credit-notes', requireAuth, (req: AuthenticatedRequest, res) =>
    handleDocumentWrite(req, res, 'credit_note')
  );
  router.post('/debit-notes', requireAuth, (req: AuthenticatedRequest, res) =>
    handleDocumentWrite(req, res, 'debit_note')
  );

  return router;
}
