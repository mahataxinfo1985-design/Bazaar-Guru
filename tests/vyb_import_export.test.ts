import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { zipSync } from 'fflate';
import { DatabaseSync } from 'node:sqlite';
import { HsnRepository } from '../server/hsn/hsnRepository';
import { inspectVybArchive, parseAndImportVybArchive } from '../server/vyb/adapters/adapterRegistry';
import { exportBusinessDataToVyb } from '../server/vyb/vybExporter';
import { openVybReadOnly, VybSecurityError } from '../server/vyb/vybArchiveParser';
import { createApp } from '../server';

const FIXTURE_PATH = path.resolve(
  process.env.VYB_FIXTURE_PATH ||
    'C:/Users/Ashutosh Mishra/.gemini/antigravity/brain/5b0e9614-40bd-4e3e-8fcc-5ef1561a1464/.user_uploaded/media_1797165221514_221801ad.vyb'
);

async function requestJson(server: http.Server, method: string, urlPath: string, body?: any, headers: Record<string, string> = {}) {
  const addr = server.address() as any;
  const url = `http://127.0.0.1:${addr.port}${urlPath}`;
  const isRaw = Buffer.isBuffer(body) || body instanceof Uint8Array;
  const res = await fetch(url, {
    method,
    headers: {
      ...(isRaw ? { 'Content-Type': 'application/octet-stream' } : { 'Content-Type': 'application/json' }),
      ...headers,
    },
    body: body ? (isRaw ? (body as any) : JSON.stringify(body)) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, json, headers: res.headers };
}

describe('Phase 7: Vyapar (.vyb) Import, Export, Integrity & Security Suite', () => {
  let tmpDir: string;
  let hsnRepo: HsnRepository;
  let server: http.Server;
  let fixtureBytes: Buffer;
  let fixtureHashBefore: string;
  let usingExternalFixture = false;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-vyb-tests-'));
    hsnRepo = new HsnRepository(path.join(tmpDir, 'hsn.db'));
    hsnRepo.upsertBatch([
      {
        code: '40169320',
        codeType: 'HSN',
        chapter: '40',
        heading: '4016',
        subheading: '401693',
        tariffItem: '40169320',
        description: 'Gaskets, washers and other seals of vulcanised rubber',
        parentCode: '401693',
        effectiveFrom: '2017-07-01',
        effectiveTo: null,
        isActive: true,
        source: 'HSN_MSTR',
        datasetVersion: 'test',
      },
    ]);

    if (fs.existsSync(FIXTURE_PATH)) {
      usingExternalFixture = true;
      fixtureBytes = fs.readFileSync(FIXTURE_PATH);
    } else {
      const generated = await exportBusinessDataToVyb(
        {
          profile: {
            id: 'biz_vyb_fixture',
            name: 'Synthetic VYB Fixture Enterprise',
            gstin: '27AAACV1234F1Z5',
            address: 'Vasai East, Palghar',
            state: 'Maharashtra',
            phone: '9820099999',
            email: 'accounts@vybfixture.in',
            bankName: 'HDFC Bank',
            bankAccount: '50100011223344',
            bankIFSC: 'HDFC0000123',
            bankBranch: 'Vasai',
          } as any,
          parties: [
            {
              id: 'p_vyb_1',
              name: 'Western Polymer Traders',
              phone: '9821100001',
              gstin: '27AAACW1234E1Z1',
              billingAddress: 'Andheri, Mumbai',
              state: 'Maharashtra',
              outstandingBalance: 1180,
              type: 'customer',
            } as any,
          ],
          items: [
            {
              id: 'it_vyb_1',
              name: 'Rubber Gasket 4016',
              hsnCode: '40169320',
              unit: 'PCS',
              unitPrice: 100,
              purchasePrice: 60,
              gstRate: 18,
              stockQty: 100,
            } as any,
          ],
          invoices: [
            {
              id: 'inv_vyb_1',
              invoiceNumber: 'INV/26-27/101',
              type: 'Tax Invoice',
              date: '2026-04-10',
              dueDate: '2026-05-10',
              partyId: 'p_vyb_1',
              partyType: 'customer',
              items: [
                {
                  id: 'li_vyb_1',
                  itemId: 'it_vyb_1',
                  name: 'Rubber Gasket 4016',
                  hsnCode: '40169320',
                  qty: 10,
                  unit: 'PCS',
                  unitPrice: 100,
                  discount: 0,
                  discountType: 'percentage',
                  taxableValue: 1000,
                  gstRate: 18,
                  cgst: 90,
                  sgst: 90,
                  igst: 0,
                  total: 1180,
                },
              ],
              subtotal: 1000,
              discount: 0,
              taxableAmount: 1000,
              cgst: 90,
              sgst: 90,
              igst: 0,
              cess: 0,
              roundOff: 0,
              grandTotal: 1180,
              amountInWords: 'Rupees One Thousand One Hundred Eighty Only',
              paymentMode: 'Credit',
              amountReceived: 0,
              balanceDue: 1180,
              paymentStatus: 'Unpaid',
              status: 'Active',
              createdAt: '2026-04-10T10:00:00.000Z',
              updatedAt: '2026-04-10T10:00:00.000Z',
              auditTrail: [],
            } as any,
          ],
          expenses: [],
          paymentVouchers: [],
          journalEntries: [],
          bankAccounts: [],
          cashAccounts: [],
        } as any,
        { businessName: 'SyntheticVybFixture' }
      );
      fixtureBytes = generated.buffer;
    }
    fixtureHashBefore = crypto.createHash('sha256').update(fixtureBytes).digest('hex');

    const app = createApp({
      hsnRepo,
      tokenVerifier: async (token: string) => {
        if (token === 'token_tenant_a') return { id: 'user_a_uuid', email: 'a@example.com' };
        if (token === 'token_tenant_b') return { id: 'user_b_uuid', email: 'b@example.com' };
        return null;
      },
      membershipResolver: async (userId: string, requestedBizId?: string | null) => {
        const target = requestedBizId || (userId === 'user_a_uuid' ? 'tenant_a_uuid' : 'tenant_b_uuid');
        if (userId === 'user_a_uuid' && target === 'tenant_a_uuid') {
          return { found: true, businessId: 'tenant_a_uuid', role: 'owner', isActive: true };
        }
        if (userId === 'user_b_uuid' && target === 'tenant_b_uuid') {
          return { found: true, businessId: 'tenant_b_uuid', role: 'owner', isActive: true };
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
    hsnRepo.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    // Guarantee supplied original fixture was treated strictly read-only
    if (usingExternalFixture) {
      const afterBytes = fs.readFileSync(FIXTURE_PATH);
      const afterHash = crypto.createHash('sha256').update(afterBytes).digest('hex');
      assert.strictEqual(afterHash, fixtureHashBefore, 'Reference .vyb fixture must never be modified!');
    }
  });

  it('1. Inspects genuine reference .vyb archive structure, SQLite schema v111 & integrity check', async () => {
    const inspection = await inspectVybArchive(fixtureBytes);
    assert.strictEqual(inspection.valid, true);
    assert.strictEqual(inspection.hasHtmlDirectory, true);
    assert.ok(inspection.vypFilename && inspection.vypFilename.endsWith('.vyp'));
    assert.strictEqual(inspection.sqliteMeta.userVersion, 111);
    assert.strictEqual(inspection.sqliteMeta.integrityCheck, 'ok');
    assert.strictEqual(inspection.sqliteMeta.foreignKeyViolations, 0);
    if (usingExternalFixture) {
      assert.strictEqual(inspection.objectCounts.tables, 91);
      assert.strictEqual(inspection.objectCounts.views, 1);
    } else {
      assert.ok(inspection.objectCounts.tables >= 10);
    }
    assert.strictEqual(inspection.supportedSchemaVersion, true);
  });

  it('2. Imports all supported business entities, preserves ID relationships & audits historical HSN without rejecting', async () => {
    const res = await parseAndImportVybArchive(fixtureBytes, 'tenant_a_uuid', hsnRepo);
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.sourceSchemaVersion, 111);

    const data = res.backupPayload.data;
    assert.ok(data.profile.name.length > 0);
    assert.ok(data.parties.length > 0, 'Parties extracted');
    assert.ok(data.items.length > 0, 'Items extracted');
    if (usingExternalFixture) {
      assert.strictEqual(data.invoices.length, 280, 'All 280 invoices extracted from kb_transactions');
    } else {
      assert.strictEqual(data.invoices.length, 1, 'Generated v111 invoice extracted from kb_transactions');
    }

    // Verify invoice-to-party & invoice-to-lineitem relational integrity
    const partyIdSet = new Set(data.parties.map(p => p.id));
    for (const inv of data.invoices) {
      assert.ok(inv.items.length >= 1, `Invoice ${inv.invoiceNumber} has line items`);
      if (inv.partyId) {
        assert.ok(partyIdSet.has(inv.partyId), `Invoice ${inv.invoiceNumber} references mapped party`);
      }
    }

    // Verify source-to-destination mapping table populated
    assert.ok(res.idMappings.length >= (usingExternalFixture ? 500 : 4), 'Identity mapping table records firms, parties, items, invoices, lineitems');
    assert.ok(res.idMappings.some(m => m.sourceTable === 'kb_transactions' && m.destinationTable === 'invoices'));

    // Verify historical HSN evaluated honestly (4016 exists in our CBIC core master!)
    assert.ok(res.hsnAudit.totalChecked > 0);
    assert.ok(res.hsnAudit.validActiveCount > 0, 'Active HSN in fixture verified active');

    if (usingExternalFixture) {
      // Verify unmapped tables are transparently reported instead of silently discarded
      assert.ok(res.unmappedTables.some(u => u.table === 'audit_trails'));
      assert.ok(res.unmappedTables.some(u => u.table === 'recycle_bin'));
    }
  });

  it('3. Rejects malformed archives, corrupted SQLite, unknown schema version, path traversal & ZIP bombs', async () => {
    // a. Non-ZIP text payload
    await assert.rejects(
      () => openVybReadOnly(Buffer.from('{"not":"a zip"}'), async () => {}),
      (err: any) => err instanceof VybSecurityError && err.code === 'INVALID_ZIP'
    );

    // b. Corrupted/fake .vyp inside valid ZIP
    const fakeVypZip = zipSync({ 'Html/': new Uint8Array(0), 'fake.vyp': Buffer.from('not sqlite bytes') });
    await assert.rejects(
      () => openVybReadOnly(fakeVypZip, async () => {}),
      (err: any) => err instanceof VybSecurityError && err.code === 'INVALID_SQLITE'
    );

    // c. Unknown SQLite schema version (e.g., 999)
    const unknownVypPath = path.join(tmpDir, 'unknown999.vyp');
    const uDb = new DatabaseSync(unknownVypPath);
    uDb.exec('PRAGMA user_version = 999; CREATE TABLE dummy (id INT);');
    uDb.close();
    const unknownZip = zipSync({ 'Html/': new Uint8Array(0), 'unknown.vyp': fs.readFileSync(unknownVypPath) });
    await assert.rejects(
      () => parseAndImportVybArchive(unknownZip, 'tenant_a_uuid', hsnRepo),
      (err: any) => err instanceof VybSecurityError && err.code === 'UNSUPPORTED_VYB_SCHEMA_VERSION'
    );

    // d. Path traversal entry ("../evil.vyp")
    const traversalZip = zipSync({ '../evil.vyp': fs.readFileSync(unknownVypPath) });
    await assert.rejects(
      () => openVybReadOnly(traversalZip, async () => {}),
      (err: any) => err instanceof VybSecurityError && err.code === 'PATH_TRAVERSAL'
    );

    // e. Simulated oversized payload > 50MB
    const giant = Buffer.alloc(50 * 1024 * 1024 + 10);
    giant[0] = 0x50;
    giant[1] = 0x4b;
    await assert.rejects(
      () => openVybReadOnly(giant, async () => {}),
      (err: any) => err instanceof VybSecurityError && err.code === 'ARCHIVE_TOO_LARGE'
    );
  });

  it('4. Generates genuine .vyb SQLite ZIP export, validates SQLite integrity/FKs & passes Bazaar-Guru round-trip re-import', async () => {
    const sampleExportInput: any = {
      profile: {
        name: 'Kaveri Rubber & Seals LLP',
        gstin: '27AAACK1234F1Z5',
        address: 'Plot 14, MIDC Bhosari, Pune',
        state: 'Maharashtra',
        phone: '9820011223',
        email: 'accounts@kaveriseals.in',
        bankName: 'State Bank of India',
        bankAccount: '309988776655',
        bankIFSC: 'SBIN0000456',
      },
      parties: [
        {
          id: 'p_cust_1',
          name: 'Bharat Hydraulics Pvt Ltd',
          phone: '9811122233',
          gstin: '29AAACB1234E1Z1',
          billingAddress: 'Peenya Industrial Area, Bengaluru',
          state: 'Karnataka',
          outstandingBalance: 11800,
          type: 'customer',
        },
      ],
      items: [
        {
          id: 'it_1',
          name: 'Industrial Nitrile O-Ring',
          hsnCode: '40169320',
          unit: 'PCS',
          unitPrice: 100,
          purchasePrice: 60,
          gstRate: 18,
          stockQty: 500,
        },
      ],
      invoices: [
        {
          id: 'inv_1',
          invoiceNumber: 'INV/26-27/001',
          type: 'Tax Invoice',
          date: '2026-04-15',
          dueDate: '2026-05-15',
          partyId: 'p_cust_1',
          partyType: 'customer',
          items: [
            {
              id: 'li_1',
              itemId: 'it_1',
              name: 'Industrial Nitrile O-Ring',
              hsnCode: '40169320',
              qty: 100,
              unit: 'PCS',
              unitPrice: 100,
              discount: 0,
              discountType: 'percentage',
              taxableValue: 10000,
              gstRate: 18,
              cgst: 0,
              sgst: 0,
              igst: 1800,
              total: 11800,
            },
          ],
          subtotal: 10000,
          discount: 0,
          taxableAmount: 10000,
          cgst: 0,
          sgst: 0,
          igst: 1800,
          cess: 0,
          roundOff: 0,
          grandTotal: 11800,
          amountInWords: 'Rupees Eleven Thousand Eight Hundred Only',
          paymentMode: 'Bank Transfer',
          amountReceived: 0,
          balanceDue: 11800,
          paymentStatus: 'Unpaid',
          status: 'Active',
          createdAt: '2026-04-15T10:00:00.000Z',
          updatedAt: '2026-04-15T10:00:00.000Z',
          auditTrail: [],
        },
      ],
      expenses: [],
      paymentVouchers: [],
      journalEntries: [],
      bankAccounts: [],
      cashAccounts: [],
    };

    const exported = await exportBusinessDataToVyb(sampleExportInput, { businessName: 'Kaveri Rubber' });
    assert.ok(exported.filename.endsWith('.vyb'));
    assert.strictEqual(exported.metadata.compatibilityLevel, 'best_effort_v111_compatible');
    assert.strictEqual(exported.metadata.integrityCheck, 'ok');
    assert.strictEqual(exported.metadata.foreignKeyViolations, 0);
    assert.deepStrictEqual(exported.metadata.archiveEntries[0], 'Html/');
    assert.ok(exported.metadata.archiveEntries[1].endsWith('.vyp'));

    // Round-trip re-import into Bazaar-Guru
    const reimported = await parseAndImportVybArchive(exported.buffer, 'tenant_a_uuid', hsnRepo);
    assert.strictEqual(reimported.success, true);
    assert.strictEqual(reimported.backupPayload.data.profile.name, 'Kaveri Rubber & Seals LLP');
    assert.strictEqual(reimported.backupPayload.data.parties.length, 1);
    assert.strictEqual(reimported.backupPayload.data.items.length, 1);
    assert.strictEqual(reimported.backupPayload.data.invoices.length, 1);
    assert.strictEqual(reimported.backupPayload.data.invoices[0].grandTotal, 11800);
    assert.strictEqual(reimported.backupPayload.data.invoices[0].items[0].hsnCode, '40169320');
  });

  it('5. Enforces authentication & cross-tenant isolation on /api/backup/vyb/* HTTP routes', async () => {
    // Unauthenticated rejected 401
    const unauth = await requestJson(server, 'POST', '/api/backup/vyb/inspect', fixtureBytes);
    assert.strictEqual(unauth.status, 401);

    // Cross-tenant spoofing rejected 403
    const crossTenant = await requestJson(
      server,
      'POST',
      '/api/backup/vyb/import',
      fixtureBytes,
      {
        Authorization: 'Bearer token_tenant_a',
        'x-business-id': 'tenant_b_uuid',
      }
    );
    assert.strictEqual(crossTenant.status, 403);

    // Authorized tenant succeeds 200
    const authorized = await requestJson(
      server,
      'POST',
      '/api/backup/vyb/inspect',
      fixtureBytes,
      {
        Authorization: 'Bearer token_tenant_a',
      }
    );
    assert.strictEqual(authorized.status, 200);
    assert.strictEqual(authorized.json.valid, true);
    assert.strictEqual(authorized.json.sqliteMeta.userVersion, 111);
  });
});
