import { Router } from 'express';
import { HsnRepository, getHsnRepository } from '../hsn/hsnRepository';
import { createAuthMiddleware, AuthenticatedRequest, TokenVerifier } from '../auth/authMiddleware';
import { bulkImportProductsFromCSV } from '../../src/services/catalog/productCatalogService';
import { getSupabaseAdmin } from '../../src/lib/supabase';

/**
 * Server-side write validation & persistence endpoints.
 * Ensures direct API calls CANNOT bypass backend HSN master validation or tenant ownership.
 */
export function createEntityRouter(options?: {
  repo?: HsnRepository;
  tokenVerifier?: TokenVerifier;
}) {
  const router = Router();
  const hsnRepo = options?.repo || getHsnRepository();
  const requireAuth = createAuthMiddleware(options?.tokenVerifier);

  // Validate product HSN server-side before saving
  const validateProductPayload = (body: any) => {
    const errors: string[] = [];
    if (!body?.name || typeof body.name !== 'string' || !body.name.trim()) {
      errors.push('Product name is required.');
    }
    const unitPrice = Number(body?.unitPrice ?? 0);
    if (Number.isNaN(unitPrice) || unitPrice < 0) {
      errors.push('Unit price cannot be negative.');
    }
    const hsnCheck = hsnRepo.validateCode(body?.hsnCode, body?.asOfDate);
    if (!hsnCheck.valid) {
      errors.push(hsnCheck.error || 'This HSN code does not exist in the HSN master.');
    }
    return { valid: errors.length === 0, errors, hsnCheck };
  };

  // POST /api/products (Create Product)
  router.post('/products', requireAuth, async (req: AuthenticatedRequest, res) => {
    const check = validateProductPayload(req.body);
    if (!check.valid) {
      return res.status(400).json({
        error: check.errors[0],
        errors: check.errors,
        code: 'INVALID_HSN_CODE',
        hsnValidation: check.hsnCheck,
      });
    }

    const sanitizedProduct = {
      ...req.body,
      businessId: req.businessId,
      hsnCode: check.hsnCheck.code,
      hsnDescription: check.hsnCheck.description,
      hsnDatasetVersion: check.hsnCheck.datasetVersion,
      updatedAt: new Date().toISOString(),
    };

    // Best-effort cloud sync if schema is deployed
    let cloudPersisted = false;
    try {
      const admin = getSupabaseAdmin();
      const { error } = await admin.from('items').upsert({
        id: sanitizedProduct.id || `item_${Date.now()}`,
        business_id: req.businessId,
        name: sanitizedProduct.name,
        hsn_code: sanitizedProduct.hsnCode,
        unit: sanitizedProduct.unit || 'PCS',
        unit_price: Number(sanitizedProduct.unitPrice || 0),
        mrp: Number(sanitizedProduct.mrp || 0),
        gst_rate: Number(sanitizedProduct.gstRate || 0),
        stock_qty: Number(sanitizedProduct.stockQty ?? sanitizedProduct.openingStock ?? 0),
      });
      if (!error) cloudPersisted = true;
    } catch {
      // Cloud schema may be unapplied in local staging
    }

    return res.status(201).json({
      success: true,
      product: sanitizedProduct,
      hsnValidation: check.hsnCheck,
      cloudPersisted,
    });
  });

  // PUT /api/products/:id (Edit Product)
  router.put('/products/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    const check = validateProductPayload(req.body);
    if (!check.valid) {
      return res.status(400).json({
        error: check.errors[0],
        errors: check.errors,
        code: 'INVALID_HSN_CODE',
        hsnValidation: check.hsnCheck,
      });
    }

    return res.status(200).json({
      success: true,
      product: {
        ...req.body,
        id: req.params.id,
        businessId: req.businessId,
        hsnCode: check.hsnCheck.code,
        hsnDescription: check.hsnCheck.description,
        updatedAt: new Date().toISOString(),
      },
      hsnValidation: check.hsnCheck,
    });
  });

  // POST /api/products/bulk-import (Bulk CSV Product Import with per-row HSN master validation)
  router.post('/products/bulk-import', requireAuth, async (req: AuthenticatedRequest, res) => {
    const { csvContent, existingItems } = req.body || {};
    if (!csvContent || typeof csvContent !== 'string') {
      return res.status(400).json({ error: 'Missing csvContent string.' });
    }

    const parsed = await bulkImportProductsFromCSV(csvContent, existingItems || []);
    const validatedItems: any[] = [];
    const errors = [...parsed.errors];
    let skippedCount = parsed.skippedCount;

    for (const item of parsed.importedItems) {
      const hsnCheck = hsnRepo.validateCode(item.hsnCode);
      if (!hsnCheck.valid) {
        errors.push({
          row: 0,
          sku: item.sku,
          error: `HSN "${item.hsnCode}" rejected: ${hsnCheck.error}`,
        });
        skippedCount++;
      } else {
        validatedItems.push({
          ...item,
          businessId: req.businessId,
          hsnCode: hsnCheck.code,
        });
      }
    }

    return res.status(validatedItems.length > 0 || errors.length === 0 ? 200 : 400).json({
      totalRows: parsed.totalRows,
      importedCount: validatedItems.length,
      skippedCount,
      errors,
      importedItems: validatedItems,
    });
  });

  // Helper to validate invoice / purchase bill payloads against HSN master (unless historical snapshot restore)
  const handleDocumentWrite = async (
    req: AuthenticatedRequest,
    res: any,
    kind: 'sales' | 'purchase'
  ) => {
    const invoice = req.body;
    if (!invoice || !Array.isArray(invoice.items) || invoice.items.length === 0) {
      return res.status(400).json({ error: 'At least one line item is required.' });
    }
    if (!invoice.partyId) {
      return res.status(400).json({ error: 'Party selection is required.' });
    }

    const itemErrors: Array<{ index: number; name: string; hsnCode: string; error: string }> = [];
    const validatedItems = invoice.items.map((line: any, idx: number) => {
      const check = hsnRepo.validateCode(line.hsnCode, invoice.date);
      if (!check.valid) {
        itemErrors.push({
          index: idx,
          name: line.name || `Item #${idx + 1}`,
          hsnCode: line.hsnCode || '',
          error: check.error || 'Invalid HSN code.',
        });
      }
      return {
        ...line,
        hsnCode: check.valid ? check.code : line.hsnCode,
      };
    });

    if (itemErrors.length > 0) {
      return res.status(400).json({
        error: `HSN validation failed on ${itemErrors.length} line item(s): ${itemErrors[0].error}`,
        code: 'INVALID_HSN_CODE',
        itemErrors,
      });
    }

    return res.status(201).json({
      success: true,
      kind,
      businessId: req.businessId,
      invoice: {
        ...invoice,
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

  return router;
}
