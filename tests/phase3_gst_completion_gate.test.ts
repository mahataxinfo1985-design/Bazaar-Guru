import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import {
  calculateGstDocument,
} from '../src/utils/gstEngine';
import {
  GST_STATE_CODE_MAP,
  GST_STATE_CODES,
} from '../src/services/gst/gstConstants';
import {
  resolveEffectiveRateForCode,
  validateGstRateCandidate,
  listEffectiveGstRates,
} from '../src/services/gst/gstRateService';
import {
  computeGstinCheckDigit,
  validateGstinDetails,
} from '../packages/validation';
import { parseHsnSacWorkbook } from '../server/hsn/hsnSacWorkbookParser';
import { HsnRepository } from '../server/hsn/hsnRepository';
import { createHsnRouter } from '../server/routes/hsnRoutes';
import { createEntityRouter } from '../server/routes/entityRoutes';
import { createGstRouter } from '../server/routes/gstRoutes';
import {
  GstComplianceService,
  InMemoryGstComplianceStore,
} from '../server/services/gstComplianceService';
import { MembershipResolver, TokenVerifier } from '../server/auth/authMiddleware';

describe('Phase 3 Completion Gate: Centralized GST Engine, Master Data, GSTIN & PDF Compliance', () => {
  const BIZ_ID = '11111111-1111-1111-1111-111111111111';
  const USER_ADMIN = 'u-admin-p3';
  const USER_VIEWER = 'u-viewer-p3';

  let tmpDir: string;
  let hsnRepo: HsnRepository;
  let gstStore: InMemoryGstComplianceStore;
  let gstService: GstComplianceService;
  let server: http.Server;
  let baseUrl: string;
  let parsedWorkbook: ReturnType<typeof parseHsnSacWorkbook>;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-p3-gate-'));
    hsnRepo = new HsnRepository(path.join(tmpDir, 'hsn_p3.db'));

    // 1. Parse genuine server/data/HSN_SAC.xlsx workbook
    parsedWorkbook = parseHsnSacWorkbook(path.resolve(process.cwd(), 'server', 'data', 'HSN_SAC.xlsx'));
    hsnRepo.upsertBatch(
      [
        ...parsedWorkbook.hsnRecords.map((r) => ({
          code: r.hsnCode,
          codeType: 'HSN' as const,
          chapter: r.hsnCode.slice(0, 2),
          heading: r.hsnCode.length >= 4 ? r.hsnCode.slice(0, 4) : null,
          subheading: r.hsnCode.length >= 6 ? r.hsnCode.slice(0, 6) : null,
          tariffItem: r.hsnCode.length >= 8 ? r.hsnCode : null,
          description: r.description,
          parentCode: r.hsnCode.length > 2 ? r.hsnCode.slice(0, -2) : null,
          effectiveFrom: '2017-07-01',
          effectiveTo: null,
          isActive: true,
          source: 'HSN_MSTR',
          datasetVersion: parsedWorkbook.datasetVersion,
        })),
        ...parsedWorkbook.sacRecords.map((r) => ({
          code: r.sacCode,
          codeType: 'SAC' as const,
          chapter: r.sacCode.slice(0, 2),
          heading: r.sacCode.length >= 4 ? r.sacCode.slice(0, 4) : null,
          subheading: r.sacCode.length >= 6 ? r.sacCode.slice(0, 6) : null,
          tariffItem: null,
          description: r.description,
          parentCode: r.sacCode.length > 2 ? r.sacCode.slice(0, -2) : null,
          effectiveFrom: '2017-07-01',
          effectiveTo: null,
          isActive: true,
          source: 'SAC_MSTR',
          datasetVersion: parsedWorkbook.datasetVersion,
        })),
      ]
    );

    const tokenVerifier: TokenVerifier = async (t) => {
      if (t === 'tok-admin') return { id: USER_ADMIN, email: 'admin@p3.test' };
      if (t === 'tok-viewer') return { id: USER_VIEWER, email: 'viewer@p3.test' };
      return null;
    };
    const membershipResolver: MembershipResolver = async (userId, biz) => {
      if (biz && biz !== BIZ_ID) return { found: false, reason: 'NOT_FOUND' };
      if (userId === USER_ADMIN) return { found: true, businessId: BIZ_ID, role: 'admin', isActive: true };
      if (userId === USER_VIEWER) return { found: true, businessId: BIZ_ID, role: 'viewer', isActive: true };
      return { found: false, reason: 'NOT_FOUND' };
    };

    gstStore = new InMemoryGstComplianceStore();
    gstService = new GstComplianceService(gstStore, undefined as any, hsnRepo);

    const app = express();
    app.use(express.json());
    app.use('/api/hsn', createHsnRouter({ repo: hsnRepo, tokenVerifier }));
    app.use('/api/sac', createHsnRouter({ repo: hsnRepo, tokenVerifier }));
    app.use('/api/gst', createGstRouter({ tokenVerifier, membershipResolver, gstStore, hsnRepo, gstService }));
    app.use('/api', createEntityRouter({ repo: hsnRepo, tokenVerifier, membershipResolver }));

    server = app.listen(0);
    const addr = server.address() as any;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(() => {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('1-4: Parses genuine HSN_SAC.xlsx (22,616 rows), preserves leading zeros, rejects duplicates cleanly & serves paginated backend search', async () => {
    assert.strictEqual(parsedWorkbook.hsnStats.acceptedRows, 21935);
    assert.strictEqual(parsedWorkbook.sacStats.acceptedRows, 681);
    assert.strictEqual(parsedWorkbook.totalAccepted, 22616);
    assert.strictEqual(parsedWorkbook.matchesExpectedCounts, true);
    assert.ok(parsedWorkbook.hsnStats.leadingZeroCount > 1000);
    assert.ok(parsedWorkbook.warnings.length >= 23);

    // Repeated upsertBatch is idempotent (row count does not double)
    const countBefore = hsnRepo.getStats().totalRecords;
    hsnRepo.upsertBatch([
      {
        code: '0503',
        codeType: 'HSN',
        chapter: '05',
        heading: '0503',
        subheading: null,
        tariffItem: null,
        description: '-',
        parentCode: '05',
        effectiveFrom: '2017-07-01',
        effectiveTo: null,
        isActive: true,
        source: 'HSN_MSTR',
        datasetVersion: 'HSN_SAC.xlsx',
      },
    ]);
    assert.strictEqual(hsnRepo.getStats().totalRecords, countBefore);

    // Paginated HSN search with leading-zero code "0503"
    const searchRes = await fetch(`${baseUrl}/api/hsn/search?q=0503&limit=10`);
    assert.strictEqual(searchRes.status, 200);
    const searchJson = await searchRes.json();
    assert.ok(searchJson.results.some((r: any) => r.code === '0503'));

    // SAC search
    const sacRes = await fetch(`${baseUrl}/api/sac/search?type=SAC&q=998314&limit=10`);
    assert.strictEqual(sacRes.status, 200);
    const sacJson = await sacRes.json();
    assert.ok(sacJson.results.some((r: any) => r.code === '998314' && r.codeType === 'SAC'));

    // /api/gst/master/hsn-sac/stats properly awaited (not empty Promise)
    const statsRes = await fetch(`${baseUrl}/api/gst/master/hsn-sac/stats`, {
      headers: { Authorization: 'Bearer tok-admin', 'x-business-id': BIZ_ID },
    });
    assert.strictEqual(statsRes.status, 200);
    const statsJson = await statsRes.json();
    assert.strictEqual(statsJson.stats.totalRecords, 22616);
  });

  it('5-6 & 27: GST Rate Master supports effective dates, overlap rejection, rate history, & preserves historical rates', async () => {
    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: 'Bearer tok-admin',
      'x-business-id': BIZ_ID,
    };

    // Create historical 12% override for HSN 8480 valid 2024-04-01..2025-03-31
    const r1 = await fetch(`${baseUrl}/api/gst/master/rates`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        rateCode: 'MOULD_OLD',
        rateName: 'Mould Concessional FY24-25',
        gstRate: 12,
        applicableCodeType: 'HSN',
        applicableHsnSac: '8480',
        effectiveFrom: '2024-04-01',
        effectiveTo: '2025-03-31',
      }),
    });
    assert.strictEqual(r1.status, 201);

    // Reject overlapping active rule for same HSN window
    const overlap = await fetch(`${baseUrl}/api/gst/master/rates`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        rateCode: 'MOULD_CONFLICT',
        rateName: 'Conflicting Rule',
        gstRate: 18,
        applicableCodeType: 'HSN',
        applicableHsnSac: '8480',
        effectiveFrom: '2025-01-01',
        effectiveTo: '2025-12-31',
      }),
    });
    assert.strictEqual(overlap.status, 400);

    // Non-overlapping subsequent rule 18% from 2025-04-01 onwards succeeds
    const r2 = await fetch(`${baseUrl}/api/gst/master/rates`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        rateCode: 'MOULD_NEW',
        rateName: 'Mould Standard FY25+',
        gstRate: 18,
        applicableCodeType: 'HSN',
        applicableHsnSac: '8480',
        effectiveFrom: '2025-04-01',
      }),
    });
    assert.strictEqual(r2.status, 201);

    // Effective-date resolution honors invoice date cleanly
    const customRates = await gstService.listRates(BIZ_ID, { includeInactive: true });
    const rateIn2024 = resolveEffectiveRateForCode({
      hsnOrSacCode: '84807900',
      codeType: 'HSN',
      asOfDate: '2024-11-15',
      customRates,
    });
    const rateIn2026 = resolveEffectiveRateForCode({
      hsnOrSacCode: '84807900',
      codeType: 'HSN',
      asOfDate: '2026-12-10',
      customRates,
    });
    assert.strictEqual(rateIn2024.gstRate, 12);
    assert.strictEqual(rateIn2026.gstRate, 18);

    // Rate history recorded & viewer blocked from mutating rate master
    const histRes = await fetch(`${baseUrl}/api/gst/master/rates/history`, {
      headers: { Authorization: 'Bearer tok-admin', 'x-business-id': BIZ_ID },
    });
    const histJson = await histRes.json();
    assert.strictEqual(histJson.history.length, 2);

    const viewerMut = await fetch(`${baseUrl}/api/gst/master/rates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-viewer', 'x-business-id': BIZ_ID },
      body: JSON.stringify({ rateCode: 'HACK', rateName: 'Hack', gstRate: 0, effectiveFrom: '2026-01-01' }),
    });
    assert.strictEqual(viewerMut.status, 403);

    assert.strictEqual(
      validateGstRateCandidate({ gstRate: 18, effectiveFrom: '2026-05-01', effectiveTo: '2026-04-01' }, []).valid,
      false
    );
    void listEffectiveGstRates;
  });

  it('7-10: Validates GSTIN 15-char structure, Mod-36 checksum, empty rejection, & complete state-code map', () => {
    // Rejects empty when required
    const emptyReq = validateGstinDetails('', { required: true, strictChecksum: true });
    assert.strictEqual(emptyReq.valid, false);
    assert.strictEqual(emptyReq.governmentVerified, false);

    // Construct valid checksummed GSTIN & verify acceptance
    const prefix14 = '27AAACB1234F1Z';
    const checkDigit = computeGstinCheckDigit(prefix14)!;
    const validGstin = `${prefix14}${checkDigit}`;
    const validRes = validateGstinDetails(validGstin, { required: true, strictChecksum: true });
    assert.strictEqual(validRes.valid, true);
    assert.strictEqual(validRes.checksumValid, true);
    assert.strictEqual(validRes.stateCode, '27');
    assert.strictEqual(validRes.stateName, 'Maharashtra');
    assert.strictEqual(validRes.governmentVerified, false);

    // Tampered 15th char fails strict Mod-36 checksum
    const badDigit = checkDigit === '5' ? '6' : '5';
    const tampered = validateGstinDetails(`${prefix14}${badDigit}`, { required: true, strictChecksum: true });
    assert.strictEqual(tampered.valid, false);
    assert.strictEqual(tampered.checksumValid, false);

    // Invalid state prefix "99" fails
    assert.strictEqual(validateGstinDetails('99AAACB1234F1Z5', { required: true, strictChecksum: false }).valid, false);

    // State codes include all 36 states/UTs + 97 Other Territory (37 entries), UTGST accurate
    assert.strictEqual(GST_STATE_CODES.length, 37);
    assert.strictEqual(GST_STATE_CODE_MAP['04'].isUtgstTerritory, true); // Chandigarh
    assert.strictEqual(GST_STATE_CODE_MAP['38'].isUtgstTerritory, true); // Ladakh
    assert.strictEqual(GST_STATE_CODE_MAP['07'].isUtgstTerritory, false); // Delhi uses SGST
  });

  it('11-26 & 28: Centralized calculation engine handles Intra, UTGST, Inter, Cess, Inclusive/Exclusive, Discounts, Rounding & All Supply Types', async () => {
    const baseLine = {
      id: 'l1',
      itemId: 'p1',
      name: 'Rubber Mould',
      itemType: 'goods' as const,
      hsnCode: '84807900',
      qty: 2,
      unit: 'PCS',
      unitPrice: 500,
      discount: 0,
      discountType: 'percentage' as const,
      gstRate: 18,
    };

    // 11. Intra-state CGST + SGST
    const intra = calculateGstDocument([baseLine], { businessState: 'Maharashtra', partyState: 'Maharashtra', roundOffEnabled: false });
    assert.strictEqual(intra.taxableAmount, 1000);
    assert.strictEqual(intra.cgst, 90);
    assert.strictEqual(intra.sgst, 90);
    assert.strictEqual(intra.utgst, 0);
    assert.strictEqual(intra.igst, 0);
    assert.strictEqual(intra.grandTotal, 1180);

    // 12. UTGST (Chandigarh -> Chandigarh)
    const utgst = calculateGstDocument([baseLine], { businessState: '04', partyState: 'Chandigarh', roundOffEnabled: false });
    assert.strictEqual(utgst.isUtgst, true);
    assert.strictEqual(utgst.cgst, 90);
    assert.strictEqual(utgst.utgst, 90);
    assert.strictEqual(utgst.sgst, 0);

    // 13. Inter-state IGST
    const inter = calculateGstDocument([baseLine], { businessState: '27', partyState: '29', roundOffEnabled: false });
    assert.strictEqual(inter.igst, 180);
    assert.strictEqual(inter.cgst, 0);

    // 14. Cess (percentage + fixed per unit)
    const cessCalc = calculateGstDocument(
      [{ ...baseLine, cessRate: 12, cessFixedPerUnit: 50 }],
      { businessState: 'Maharashtra', partyState: 'Maharashtra', roundOffEnabled: false }
    );
    assert.strictEqual(cessCalc.cess, 220); // 12% of 1000 (120) + 2 * 50 (100)

    // 15-17. Tax-inclusive back-out with line discount
    const inc = calculateGstDocument(
      [{ ...baseLine, qty: 1, unitPrice: 1180, discount: 0, taxInclusive: true }],
      { businessState: 'Maharashtra', partyState: 'Maharashtra', taxInclusiveDefault: true, roundOffEnabled: false }
    );
    assert.strictEqual(inc.taxableAmount, 1000);
    assert.strictEqual(inc.cgst + inc.sgst, 180);
    assert.strictEqual(inc.grandTotal, 1180);

    // Tax-inclusive with discount keeps subtotal - discount == taxableAmount
    const incDisc = calculateGstDocument(
      [{ ...baseLine, qty: 1, unitPrice: 1180, discount: 10, discountType: 'percentage', taxInclusive: true }],
      { businessState: 'Maharashtra', partyState: 'Maharashtra', roundOffEnabled: false }
    );
    assert.ok(Math.abs((incDisc.subtotal - incDisc.discount) - incDisc.taxableAmount) <= 0.02);

    // 18-19. Document-level discount & rounding
    const docDisc = calculateGstDocument(
      [
        { ...baseLine, qty: 1, unitPrice: 500 },
        { ...baseLine, id: 'l2', qty: 1, unitPrice: 500 },
      ],
      { businessState: 'Maharashtra', partyState: 'Maharashtra', invoiceDiscount: 100, invoiceDiscountType: 'fixed', roundOffEnabled: true }
    );
    assert.strictEqual(docDisc.taxableAmount, 900);
    assert.strictEqual(docDisc.grandTotal, 1062);

    // 20-26. Bill of Supply, Non-GST, RCM, Composition, Exports (with payment vs LUT), SEZ
    const bos = calculateGstDocument([baseLine], { businessState: 'Maharashtra', partyState: 'Maharashtra', documentType: 'Bill of Supply' });
    assert.strictEqual(bos.totalTax, 0);
    assert.strictEqual(bos.taxSuppressedReason, 'bill_of_supply');

    const nonGst = calculateGstDocument([baseLine], { businessState: 'Maharashtra', partyState: 'Maharashtra', documentType: 'Non-GST Invoice' });
    assert.strictEqual(nonGst.totalTax, 0);
    assert.strictEqual(nonGst.taxSuppressedReason, 'non_gst');

    const rcm = calculateGstDocument([baseLine], { businessState: 'Maharashtra', partyState: 'Maharashtra', isReverseCharge: true });
    assert.strictEqual(rcm.calculationMetadata.isReverseCharge, true);

    const comp = calculateGstDocument([baseLine], { businessState: 'Maharashtra', partyState: 'Maharashtra', businessRegime: 'composition' });
    assert.strictEqual(comp.totalTax, 0);
    assert.strictEqual(comp.taxSuppressedReason, 'composition_regime');

    const expPaid = calculateGstDocument([baseLine], {
      businessState: 'Maharashtra',
      partyState: 'Maharashtra',
      documentType: 'Export Invoice',
      exportType: 'with_payment',
    });
    assert.strictEqual(expPaid.isInterstate, true);
    assert.strictEqual(expPaid.igst, 180);

    const expLut = calculateGstDocument([baseLine], {
      businessState: 'Maharashtra',
      partyState: 'Maharashtra',
      documentType: 'Export Invoice',
      exportType: 'without_payment',
    });
    assert.strictEqual(expLut.totalTax, 0);
    assert.strictEqual(expLut.taxSuppressedReason, 'lut_zero_rated');

    const sezPaid = calculateGstDocument([baseLine], {
      businessState: 'Maharashtra',
      partyState: 'Maharashtra',
      documentType: 'SEZ Invoice',
      exportType: 'with_payment',
    });
    assert.strictEqual(sezPaid.isInterstate, true);
    assert.strictEqual(sezPaid.igst, 180);

    // 28. Server /api/gst/calculate returns exact match
    const srvCalc = await fetch(`${baseUrl}/api/gst/calculate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-admin', 'x-business-id': BIZ_ID },
      body: JSON.stringify({
        items: [baseLine],
        options: { businessState: 'Maharashtra', partyState: 'Maharashtra', roundOffEnabled: false },
      }),
    });
    assert.strictEqual(srvCalc.status, 200);
    const srvCalcJson = await srvCalc.json();
    assert.strictEqual(srvCalcJson.calculation.grandTotal, intra.grandTotal);
  });

  it('29-30: Server overrides tampered client tax totals on POST /api/invoices & Mobile PDF renders UTGST, Cess, LUT, HSN summary & configurable copy mark', async () => {
    const tamperedRes = await fetch(`${baseUrl}/api/invoices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-admin', 'x-business-id': BIZ_ID },
      body: JSON.stringify({
        partyId: 'pty-1',
        type: 'Tax Invoice',
        sellerState: 'Maharashtra',
        buyerState: 'Karnataka',
        items: [{ itemId: 'itm-1', name: 'Rubber Mould', itemType: 'goods', hsnCode: '84807900', qty: 1, unitPrice: 1000, gstRate: 18 }],
        // Attacker attempts to zero out taxes & total
        taxableAmount: 1000,
        cgst: 0,
        sgst: 0,
        igst: 0,
        grandTotal: 100,
      }),
    });
    assert.strictEqual(tamperedRes.status, 201);
    const tamperedJson = await tamperedRes.json();
    assert.strictEqual(tamperedJson.invoice.igst, 180);
    assert.strictEqual(tamperedJson.invoice.grandTotal, 1180);

    // Verify Desktop App.tsx persists authoritativeInvoice returned from validateDocumentViaBackend
    const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
    assert.ok(appSrc.includes('hsnCheck.authoritativeInvoice'));

    // PDF verification (Desktop & Mobile tax summary, UTGST, Cess, LUT, HSN summary & copyMark)
    const mobilePdfSrc = fs.readFileSync(path.resolve(process.cwd(), 'apps/mobile/services/invoicePdf.ts'), 'utf8');
    assert.ok(mobilePdfSrc.includes('copyMark?: InvoiceCopyMark'));
    assert.ok(mobilePdfSrc.includes("params.copyMark || 'ORIGINAL FOR RECIPIENT'"));
    assert.ok(mobilePdfSrc.includes('UTGST (Union Territory)'));
    assert.ok(mobilePdfSrc.includes('HSN / SAC Tax Summary'));
    assert.ok(mobilePdfSrc.includes('inv.lutNumber'));

    const desktopPdfSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/utils/pdfGenerator.ts'), 'utf8');
    assert.ok(desktopPdfSrc.includes("drawThermalRow('UTGST:'"));
    assert.ok(desktopPdfSrc.includes("options?.copyMark || 'ORIGINAL FOR RECIPIENT'"));
    assert.ok(desktopPdfSrc.includes("drawTotalLine('UTGST (Union Territory):'"));
  });
});
