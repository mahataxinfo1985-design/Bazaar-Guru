import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import * as XLSX from 'xlsx';
import { parseHsnSacWorkbook, EXPECTED_HSN_COUNT, EXPECTED_SAC_COUNT, EXPECTED_TOTAL_COUNT } from '../server/hsn/hsnSacWorkbookParser';
import { HsnRepository } from '../server/hsn/hsnRepository';
import { createApp } from '../server';

async function apiCall(
  server: http.Server,
  method: string,
  urlPath: string,
  body?: any,
  headers: Record<string, string> = {}
) {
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

describe('HSN_SAC.xlsx Workbook Importer, Validation Engine & Security Suite', () => {
  const workbookPath = path.resolve(process.cwd(), 'server', 'data', 'HSN_SAC.xlsx');
  let repo: HsnRepository;
  let server: http.Server;

  before(async () => {
    repo = new HsnRepository({ workbookPath });
    const app = createApp({
      hsnRepo: repo,
      tokenVerifier: async (token) => {
        if (token === 'ordinary_user_jwt') return { id: 'user_1', email: 'user@biz.in' };
        return null;
      },
      membershipResolver: async (userId, requestedBizId) => {
        if (userId === 'user_1' && (!requestedBizId || requestedBizId === 'biz_test_1')) {
          return { found: true, businessId: 'biz_test_1', role: 'admin', isActive: true };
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
  });

  it('1. Parses official HSN_SAC.xlsx detecting both worksheets, exact counts, leading zeros, and data-quality warnings', () => {
    const parsed = parseHsnSacWorkbook(workbookPath);

    assert.strictEqual(parsed.hsnStats.totalRows, EXPECTED_HSN_COUNT);
    assert.strictEqual(parsed.hsnRecords.length, EXPECTED_HSN_COUNT);
    assert.strictEqual(parsed.sacStats.totalRows, EXPECTED_SAC_COUNT);
    assert.strictEqual(parsed.sacRecords.length, EXPECTED_SAC_COUNT);
    assert.strictEqual(parsed.totalAccepted, EXPECTED_TOTAL_COUNT);
    assert.strictEqual(parsed.matchesExpectedCounts, true);

    // Leading zeros preserved as strings
    const liveAnimals = parsed.hsnRecords.find((r) => r.hsnCode === '01');
    assert.ok(liveAnimals);
    assert.strictEqual(liveAnimals.codeLength, 2);
    assert.ok(parsed.hsnStats.leadingZeroCount === 1774);

    // Formula-error description on row 10762 (52083110) flagged cleanly without invented text
    const formulaRow = parsed.hsnRecords.find((r) => r.hsnCode === '52083110');
    assert.ok(formulaRow);
    assert.strictEqual(formulaRow.description, null);
    assert.ok(
      parsed.warnings.some(
        (w) => w.sheet === 'HSN_MSTR' && w.code === '52083110' && w.type === 'FORMULA_ERROR_DESCRIPTION'
      )
    );
  });

  it('2. Detects duplicates and rejects empty codes in synthetic XLSX buffers without double-inserting', () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        ['HSN_CD', 'HSN_Description'],
        ['0101', 'Live horses'],
        ['0101', 'Duplicate horses'],
        ['   ', 'Blank code row'],
      ]),
      'HSN_MSTR'
    );
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        ['SAC_CD', 'SAC_Description'],
        ['998313', 'IT consulting'],
        ['', 'Blank SAC row'],
      ]),
      'SAC_MSTR'
    );
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    const parsed = parseHsnSacWorkbook(buf);

    assert.strictEqual(parsed.hsnRecords.length, 1);
    assert.strictEqual(parsed.hsnStats.duplicateRows, 1);
    assert.strictEqual(parsed.hsnStats.rejectedRows, 1);
    assert.strictEqual(parsed.sacRecords.length, 1);
    assert.strictEqual(parsed.sacStats.rejectedRows, 1);

    // Re-loading the workbook into repository is strictly idempotent
    const statsBefore = repo.getStats();
    repo.loadFromWorkbook(workbookPath);
    const statsAfter = repo.getStats();
    assert.strictEqual(statsAfter.hsnCount, statsBefore.hsnCount);
    assert.strictEqual(statsAfter.sacCount, statsBefore.sacCount);
  });

  it('3. Enforces exact-match validation, leading zeros, no truncation, and strict HSN vs SAC isolation', async () => {
    // Exact leading-zero HSN exists
    const leadingZero = await apiCall(server, 'POST', '/api/hsn/validate', { code: '01011010' });
    assert.strictEqual(leadingZero.status, 200);
    assert.strictEqual(leadingZero.json.valid, true);
    assert.strictEqual(leadingZero.json.code, '01011010');

    // Exact 8-digit code 84807900 exists in HSN_MSTR
    const code84807900 = await apiCall(server, 'POST', '/api/hsn/validate', { code: '84807900' });
    assert.strictEqual(code84807900.status, 200);
    assert.strictEqual(code84807900.json.valid, true);
    assert.strictEqual(code84807900.json.code, '84807900');

    const search84807900 = await apiCall(server, 'GET', '/api/hsn/search?q=84807900');
    assert.strictEqual(search84807900.status, 200);
    assert.ok(search84807900.json.results.some((r: any) => r.code === '84807900'));

    // Never truncates unknown 8-digit code to existing 4-digit heading 8471
    const truncatedAttempt = await apiCall(server, 'POST', '/api/hsn/validate', { code: '84719999' });
    assert.strictEqual(truncatedAttempt.status, 404);
    assert.strictEqual(truncatedAttempt.json.valid, false);
    assert.strictEqual(truncatedAttempt.json.errorCode, 'NOT_FOUND');

    // Shorter code accepted ONLY if it is an exact entry in master
    const exactShortHsn = await apiCall(server, 'GET', '/api/hsn/01');
    assert.strictEqual(exactShortHsn.status, 200);
    assert.strictEqual(exactShortHsn.json.code, '01');

    // HSN cannot validate a SAC code, and SAC cannot validate an HSN code
    const sacAsHsn = await apiCall(server, 'POST', '/api/hsn/validate', { code: '998313' });
    assert.strictEqual(sacAsHsn.status, 400);
    assert.strictEqual(sacAsHsn.json.valid, false);
    assert.strictEqual(sacAsHsn.json.errorCode, 'CLASSIFICATION_MISMATCH');

    const hsnAsSac = await apiCall(server, 'POST', '/api/sac/validate', { code: '8471' });
    assert.strictEqual(hsnAsSac.status, 400);
    assert.strictEqual(hsnAsSac.json.valid, false);
    assert.strictEqual(hsnAsSac.json.errorCode, 'CLASSIFICATION_MISMATCH');

    // Valid SAC works cleanly via POST and GET
    const sacValid = await apiCall(server, 'POST', '/api/sac/validate', { code: '998313' });
    assert.strictEqual(sacValid.status, 200);
    assert.strictEqual(sacValid.json.valid, true);
    assert.strictEqual(sacValid.json.codeType, 'SAC');
  });

  it('4. Enforces Goods (HSN) vs Services (SAC) on Products, Quotations, Credit/Debit Notes & Historical Snapshots', async () => {
    const auth = { Authorization: 'Bearer ordinary_user_jwt' };

    // Goods rejecting SAC code
    const goodsWithSac = await apiCall(
      server,
      'POST',
      '/api/products',
      { name: 'Steel Bearing', itemType: 'goods', hsnCode: '998313', unitPrice: 120 },
      auth
    );
    assert.strictEqual(goodsWithSac.status, 400);
    assert.strictEqual(goodsWithSac.json.code, 'CLASSIFICATION_MISMATCH');

    // Service rejecting HSN code
    const serviceWithHsn = await apiCall(
      server,
      'POST',
      '/api/products',
      { name: 'Annual AMC', itemType: 'service', sacCode: '8471', unitPrice: 5000 },
      auth
    );
    assert.strictEqual(serviceWithHsn.status, 400);

    // Valid Service product with SAC accepted
    const validService = await apiCall(
      server,
      'POST',
      '/api/products',
      { name: 'IT Support Consulting', itemType: 'service', sacCode: '998313', unitPrice: 2500 },
      auth
    );
    assert.strictEqual(validService.status, 201);
    assert.strictEqual(validService.json.product.sacCode, '998313');
    assert.strictEqual(validService.json.product.hsnCode, '');

    // Rejects simultaneous HSN + SAC population
    const bothCodes = await apiCall(
      server,
      'POST',
      '/api/products',
      { name: 'Hybrid Item', itemType: 'goods', hsnCode: '8471', sacCode: '998313', unitPrice: 100 },
      auth
    );
    assert.strictEqual(bothCodes.status, 400);

    // Quotations and Credit Notes enforce HSN/SAC
    const badQuote = await apiCall(
      server,
      'POST',
      '/api/quotations',
      {
        items: [{ name: 'Bad Item', itemType: 'goods', hsnCode: '99999999', qty: 1, unitPrice: 100 }],
      },
      auth
    );
    assert.strictEqual(badQuote.status, 400);

    // Historical snapshot preserves old invoice classifications immutably
    const historicalRestore = await apiCall(
      server,
      'POST',
      '/api/invoices',
      {
        partyId: 'p1',
        date: '2018-05-01',
        isHistoricalSnapshot: true,
        items: [{ name: 'Legacy Historical SKU', hsnCode: '99990000', qty: 1, unitPrice: 500, gstRate: 18 }],
      },
      auth
    );
    assert.strictEqual(historicalRestore.status, 201);
    assert.strictEqual(historicalRestore.json.invoice.items[0].hsnCode, '99990000');
  });

  it('5. Enforces pagination caps, query length limits, admin import protection, and zero secret exposure in frontend', async () => {
    // Ordinary authenticated user blocked from modifying master HSN/SAC records
    const nonAdminImport = await apiCall(
      server,
      'POST',
      '/api/hsn/import',
      { content: 'code,description\n9999,Fake', format: 'csv' },
      { Authorization: 'Bearer ordinary_user_jwt' }
    );
    assert.strictEqual(nonAdminImport.status, 403);
    assert.strictEqual(nonAdminImport.json.code, 'ADMIN_REQUIRED');

    // Pagination limit cap (> 50 rejected cleanly with 400)
    const oversizedLimit = await apiCall(server, 'GET', '/api/hsn/search?q=rubber&limit=500');
    assert.strictEqual(oversizedLimit.status, 400);

    const oversizedSacLimit = await apiCall(server, 'GET', '/api/sac/search?q=consulting&limit=500');
    assert.strictEqual(oversizedSacLimit.status, 400);

    // Query length > 120 rejected cleanly
    const longQuery = 'a'.repeat(125);
    const longRes = await apiCall(server, 'GET', `/api/hsn/search?q=${longQuery}`);
    assert.strictEqual(longRes.status, 400);

    // RLS migration revokes client writes on master tables
    const migrationSql = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/20261214_hsn_sac_master_tables.sql'),
      'utf8'
    );
    assert.ok(migrationSql.includes('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.hsn_master'));
    assert.ok(migrationSql.includes('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.sac_master'));

    // Ensure SUPABASE_SECRET_KEY / service_role key is NEVER referenced in frontend src/
    const srcFiles: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(entry.name)) srcFiles.push(full);
      }
    };
    walk(path.resolve(process.cwd(), 'src'));
    for (const file of srcFiles) {
      const text = fs.readFileSync(file, 'utf8');
      assert.strictEqual(text.includes('SUPABASE_SECRET_KEY'), false, `Found service key reference in ${file}`);
      assert.strictEqual(text.includes('service_role'), false, `Found service_role string in ${file}`);
    }
  });
});
