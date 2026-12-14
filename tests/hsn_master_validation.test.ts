import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { HsnRepository } from '../server/hsn/hsnRepository';
import { loadHsnDatasetIntoRepository } from '../server/hsn/hsnDatasetLoader';
import { createApp } from '../server';

async function apiCall(server: http.Server, method: string, urlPath: string, body?: any, headers: Record<string, string> = {}) {
  const addr = server.address() as any;
  const res = await fetch(`http://127.0.0.1:${addr.port}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  return { status: res.status, json };
}

describe('Phase 7: Backend Authoritative HSN Master & Validation Enforcement Suite', () => {
  let tmpDir: string;
  let repo: HsnRepository;
  let server: http.Server;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-hsn-tests-'));
    repo = new HsnRepository(path.join(tmpDir, 'hsn_test.db'));

    // Insert controlled inactive & date-bounded test entries into isolated test DB
    repo.upsertBatch([
      {
        code: '999988',
        codeType: 'SAC',
        chapter: '99',
        heading: '9999',
        subheading: '999988',
        tariffItem: null,
        description: 'Deprecated Test Service Code',
        parentCode: '99',
        effectiveFrom: '2017-07-01',
        effectiveTo: '2024-03-31',
        isActive: false,
        source: 'TEST_FIXTURE',
        datasetVersion: 'TEST-1.0',
      },
      {
        code: '40169990',
        codeType: 'HSN',
        chapter: '40',
        heading: '4016',
        subheading: '401699',
        tariffItem: '40169990',
        description: 'Other articles of vulcanised rubber (time-bounded test)',
        parentCode: '401699',
        effectiveFrom: '2020-01-01',
        effectiveTo: '2025-12-31',
        isActive: true,
        source: 'TEST_FIXTURE',
        datasetVersion: 'TEST-1.0',
      },
    ]);

    const app = createApp({
      hsnRepo: repo,
      tokenVerifier: async (token) => (token === 'valid_jwt' ? { id: 'user_1', email: 'owner@test.in' } : null),
      membershipResolver: async (userId, requestedBizId) => {
        if (userId === 'user_1' && (!requestedBizId || requestedBizId === 'biz_1')) {
          return { found: true, businessId: 'biz_1', role: 'owner', isActive: true };
        }
        return { found: false, reason: 'NOT_FOUND' };
      },
    });

    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
  });

  after(() => {
    server.close();
    repo.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('1. Validates authentic HSN & SAC codes and returns official hierarchy', async () => {
    const res = await apiCall(server, 'GET', '/api/hsn/validate/40169320');
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.json.valid, true);
    assert.strictEqual(res.json.code, '40169320');
    assert.strictEqual(res.json.chapter, '40');
    assert.strictEqual(res.json.heading, '4016');
    assert.strictEqual(res.json.subheading, '401693');
    assert.ok(res.json.description.toLowerCase().includes('rubber'));

    const sacRes = await apiCall(server, 'GET', '/api/sac/validate/998313');
    assert.strictEqual(sacRes.status, 200);
    assert.strictEqual(sacRes.json.valid, true);
    assert.strictEqual(sacRes.json.codeType, 'SAC');

    const crossRes = await apiCall(server, 'GET', '/api/hsn/validate/998313');
    assert.strictEqual(crossRes.status, 400);
    assert.strictEqual(crossRes.json.valid, false);
    assert.strictEqual(crossRes.json.errorCode, 'CLASSIFICATION_MISMATCH');
  });

  it('2. Rejects numerically well-formed fake HSN codes absent from master DB', async () => {
    const fake1 = await apiCall(server, 'GET', '/api/hsn/validate/12345678');
    assert.strictEqual(fake1.status, 404);
    assert.strictEqual(fake1.json.valid, false);
    assert.strictEqual(fake1.json.errorCode, 'NOT_FOUND');

    const badCode = await apiCall(server, 'GET', '/api/hsn/validate/00');
    assert.strictEqual(badCode.status, 404);
    const badFmt = await apiCall(server, 'GET', '/api/hsn/validate/123');
    assert.strictEqual(badFmt.status, 400);
    assert.strictEqual(badFmt.json.errorCode, 'INVALID_FORMAT');
  });

  it('3. Rejects inactive codes and effective-date mismatches', async () => {
    const inactive = await apiCall(server, 'GET', '/api/sac/validate/999988');
    assert.strictEqual(inactive.status, 404);
    assert.strictEqual(inactive.json.errorCode, 'INACTIVE_CODE');

    const expired = await apiCall(server, 'GET', '/api/hsn/validate/40169990?date=2026-06-01');
    assert.strictEqual(expired.status, 404);
    assert.strictEqual(expired.json.errorCode, 'EFFECTIVE_DATE_MISMATCH');

    const validInRange = await apiCall(server, 'GET', '/api/hsn/validate/40169990?date=2023-06-01');
    assert.strictEqual(validInRange.status, 200);
    assert.strictEqual(validInRange.json.valid, true);
  });

  it('4. Searches by code, description, chapter, and heading', async () => {
    const byDesc = await apiCall(server, 'GET', '/api/hsn/search?q=rubber');
    assert.strictEqual(byDesc.status, 200);
    assert.ok(byDesc.json.results.some((r: any) => r.code === '4016'));

    const byChapter = await apiCall(server, 'GET', '/api/hsn/search?chapter=99&type=SAC');
    assert.strictEqual(byChapter.status, 200);
    assert.ok(byChapter.json.results.length >= 5);
    assert.ok(byChapter.json.results.every((r: any) => r.chapter === '99'));

    const byHeading = await apiCall(server, 'GET', '/api/hsn/search?heading=8471');
    assert.strictEqual(byHeading.status, 200);
    assert.ok(byHeading.json.results.some((r: any) => r.code === '8471'));
  });

  it('5. Blocks direct API bypass attempts on Products, Invoices, Purchases & Bulk CSV Imports', async () => {
    // Unauthenticated blocked
    const noAuth = await apiCall(server, 'POST', '/api/products', { name: 'Test', hsnCode: '4016' });
    assert.strictEqual(noAuth.status, 401);

    // Invalid HSN blocked on Product Create
    const badProd = await apiCall(
      server,
      'POST',
      '/api/products',
      { name: 'Fake Code Widget', hsnCode: '987654', unitPrice: 100 },
      { Authorization: 'Bearer valid_jwt' }
    );
    assert.strictEqual(badProd.status, 400);
    assert.strictEqual(badProd.json.code, 'INVALID_HSN_CODE');

    // Invalid HSN blocked on Product Edit
    const badEdit = await apiCall(
      server,
      'PUT',
      '/api/products/prod_1',
      { name: 'Edited Widget', hsnCode: '7777', unitPrice: 100 },
      { Authorization: 'Bearer valid_jwt' }
    );
    assert.strictEqual(badEdit.status, 400);
    assert.strictEqual(badEdit.json.code, 'INVALID_HSN_CODE');

    // Valid HSN succeeds on Product Create
    const okProd = await apiCall(
      server,
      'POST',
      '/api/products',
      { name: 'Vulcanised Gasket', hsnCode: '4016', unitPrice: 250 },
      { Authorization: 'Bearer valid_jwt' }
    );
    assert.strictEqual(okProd.status, 201);
    assert.strictEqual(okProd.json.success, true);

    // Invalid HSN blocked on Sales Invoice
    const badInv = await apiCall(
      server,
      'POST',
      '/api/invoices',
      {
        partyId: 'p1',
        date: '2026-05-01',
        items: [{ name: 'Bad Item', hsnCode: '000000', qty: 1, unitPrice: 100, gstRate: 18 }],
      },
      { Authorization: 'Bearer valid_jwt' }
    );
    assert.strictEqual(badInv.status, 400);
    assert.strictEqual(badInv.json.code, 'INVALID_HSN_CODE');

    // Invalid HSN blocked on Purchase Bill
    const badPur = await apiCall(
      server,
      'POST',
      '/api/purchases',
      {
        partyId: 's1',
        date: '2026-05-01',
        items: [{ name: 'Bad Purchase', hsnCode: '111111', qty: 2, unitPrice: 50, gstRate: 5 }],
      },
      { Authorization: 'Bearer valid_jwt' }
    );
    assert.strictEqual(badPur.status, 400);

    // Bulk CSV import rejects invalid HSN row while importing valid row
    const csv = [
      'SKU,Name,UOM,HSN_Code,GST_Rate,Selling_Price,Purchase_Price',
      'SKU-VALID-1,Laptop Pro,PCS,8471,18,55000,45000',
      'SKU-BAD-2,Mystery Gadget,PCS,99999999,18,1200,800',
    ].join('\n');
    const bulkRes = await apiCall(
      server,
      'POST',
      '/api/products/bulk-import',
      { csvContent: csv },
      { Authorization: 'Bearer valid_jwt' }
    );
    assert.strictEqual(bulkRes.status, 200);
    assert.strictEqual(bulkRes.json.importedCount, 1);
    assert.strictEqual(bulkRes.json.importedItems[0].sku, 'SKU-VALID-1');
    assert.ok(bulkRes.json.errors.some((e: any) => e.sku === 'SKU-BAD-2'));
  });

  it('6. Loads additional CBIC CSV dataset via loader and reports accurate stats', () => {
    const csv = 'code,description\n40169100,"Floor coverings and mats of vulcanised rubber"';
    const loadRes = loadHsnDatasetIntoRepository(repo, csv, 'csv', {
      datasetVersion: 'CBIC-EXT-2026',
      source: 'CBIC Supplement',
    });
    assert.strictEqual(loadRes.insertedOrUpdated, 1);
    const check = repo.validateCode('40169100');
    assert.strictEqual(check.valid, true);
    assert.strictEqual(repo.getStats().fullTariffLoaded, true); // Full HSN_SAC.xlsx loaded (22,616+ entries)
  });
});
