import { describe, it } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import { BackupValidator } from '../src/services/backup/BackupValidator';
import { BackupMigrationService } from '../src/services/backup/BackupMigrationService';
import { InvBakAdapter } from '../src/services/backup/InvBakAdapter';
import { JsonBackupAdapter } from '../src/services/backup/JsonBackupAdapter';
import { BackupManager } from '../src/services/backup/BackupManager';
import { clearMemoryStores, idbGetAll, idbPut } from '../src/services/storage/idb';
import { calculateSha256 } from '../src/services/sync/cryptoUtils';

describe('Phase 7: Unified Multi-Format Backup Manager Regression Suite', () => {
  it('1. Detects .invbak, .json, and ZIP magic bytes for .vyb accurately', () => {
    const validator = new BackupValidator();
    assert.strictEqual(validator.detectFormat({ name: 'test.invbak' }), 'invbak');
    assert.strictEqual(validator.detectFormat({ name: 'test.json' }), 'json');
    assert.strictEqual(validator.detectFormat({ name: 'test.vyb' }), 'vyb');
    // Magic byte PK\x03\x04 overrides misleading extension
    assert.strictEqual(
      validator.detectFormat({ name: 'misnamed.json' }, new Uint8Array([0x50, 0x4b, 0x03, 0x04])),
      'vyb'
    );
  });

  it('2. Upgrades legacy v2.0 JSON backups seamlessly to v3.0 schema', () => {
    const mig = new BackupMigrationService();
    const v2 = {
      version: '2.0',
      timestamp: '2026-01-01T00:00:00Z',
      business: { name: 'Legacy Biz', gstin: '27AAAAA0000A1Z5' },
      parties: [
        {
          id: 'p1',
          name: 'Buyer',
          phone: '9999999999',
          billingAddress: 'Pune',
          state: 'Maharashtra',
          outstandingBalance: 0,
          type: 'customer',
        },
      ],
      items: [],
      invoices: [],
    };
    const v3 = mig.upgradeIfNeeded(v2);
    assert.strictEqual(v3.metadata.version, '3.0');
    assert.strictEqual(v3.metadata.counts.parties, 1);
    assert.strictEqual(v3.data.profile.name, 'Legacy Biz');
  });

  it('3. Preserves .invbak & .json SHA-256 checksum preview & tampers detection', async () => {
    const dataPayload: any = {
      profile: { name: 'Regression Biz', gstin: '27AAACR1234F1Z5', state: 'Maharashtra' },
      parties: [],
      items: [],
      warehouses: [],
      invoices: [],
      expenses: [],
      accounts: [],
      journalEntries: [],
      paymentVouchers: [],
      accountingPeriods: [],
      bankAccounts: [],
      cashAccounts: [],
      fundTransfers: [],
      chequeRecords: [],
      bankStatements: [],
      bankStatementLines: [],
      bankReconciliations: [],
      stockMovements: [],
      inventoryLayers: [],
      productBatches: [],
      stockTransfers: [],
      stockAdjustments: [],
      attachmentsManifest: [],
    };
    const checksum = await calculateSha256(JSON.stringify(dataPayload));
    const jsonString = JSON.stringify({
      metadata: {
        version: '3.0',
        generator: 'BazaarGuru_Backup_Engine',
        businessId: 'biz_reg',
        businessName: 'Regression Biz',
        gstin: '27AAACR1234F1Z5',
        exportedAt: new Date().toISOString(),
        schemaVersion: 5,
        environment: 'production',
        checksum,
        counts: {
          parties: 0, items: 0, warehouses: 0, invoices: 0, expenses: 0,
          accounts: 0, journalEntries: 0, paymentVouchers: 0, bankAccounts: 0,
          fundTransfers: 0, chequeRecords: 0, stockMovements: 0, stockTransfers: 0,
          stockAdjustments: 0, batches: 0,
        },
      },
      data: dataPayload,
    });

    const invPreview = await new InvBakAdapter().preview(jsonString);
    assert.strictEqual(invPreview.valid, true);
    assert.strictEqual(invPreview.format, 'invbak');
    assert.strictEqual(invPreview.checksumMatch, true);

    const jsonPreview = await new JsonBackupAdapter().preview(jsonString);
    assert.strictEqual(jsonPreview.valid, true);
    assert.strictEqual(jsonPreview.format, 'json');

    // Tampered data payload rejected by SHA-256 verification
    const parsedForTamper = JSON.parse(jsonString);
    parsedForTamper.data.profile.name = 'Tampered Biz';
    const tampered = JSON.stringify(parsedForTamper);
    const tamperedPreview = await new InvBakAdapter().preview(tampered);
    assert.strictEqual(tamperedPreview.valid, false);
    assert.strictEqual(tamperedPreview.checksumMatch, false);
  });

  it('4. Supplied reference .vyb file fixture is non-empty valid ZIP container', () => {
    const vybPath =
      'C:/Users/Ashutosh Mishra/.gemini/antigravity/brain/5b0e9614-40bd-4e3e-8fcc-5ef1561a1464/.user_uploaded/media_1797165221514_221801ad.vyb';
    const stat = fs.statSync(vybPath);
    assert.ok(stat.size > 100_000);
    const fd = fs.openSync(vybPath, 'r');
    const hdr = Buffer.alloc(4);
    fs.readSync(fd, hdr, 0, 4, 0);
    fs.closeSync(fd);
    assert.strictEqual(hdr[0], 0x50);
    assert.strictEqual(hdr[1], 0x4b);
  });

  it('5. Exports and restores .invbak and .json archives end-to-end with duplicate prevention', async () => {
    clearMemoryStores();
    await idbPut('profile', {
      id: 'primary_profile',
      name: 'Test Rubber Enterprise',
      gstin: '27AAACT1234F1Z5',
      state: 'Maharashtra',
      address: 'Vasai',
      phone: '9999999999',
      email: 'test@example.com',
      bankName: '',
      bankAccount: '',
      bankIFSC: '',
      bankBranch: '',
    });
    await idbPut('parties', { id: 'p_1', name: 'Customer One', phone: '9888888888', billingAddress: 'Mumbai', state: 'Maharashtra', outstandingBalance: 500, type: 'customer' });
    await idbPut('items', { id: 'it_1', name: 'Rubber Sheet', hsnCode: '4016', unit: 'PCS', unitPrice: 100, gstRate: 18, stockQty: 25 });

    const mgr = new BackupManager();
    const invbak = await mgr.invBak.exportBackup('Test Rubber Enterprise');
    const jsonbak = await mgr.jsonAdapter.exportBackup('Test Rubber Enterprise');
    assert.ok(invbak.filename.endsWith('.invbak'));
    assert.ok(jsonbak.filename.endsWith('.json'));
    assert.strictEqual(invbak.checksum, jsonbak.checksum);

    const preview = await mgr.invBak.preview(invbak.content);
    assert.strictEqual(preview.valid, true);
    assert.strictEqual(preview.checksumMatch, true);
    assert.strictEqual(preview.summary.businessName, 'Test Rubber Enterprise');

    // Wipe stores & restore cleanly
    clearMemoryStores();
    const report = await mgr.restore(preview, 'empty_business');
    assert.strictEqual(report.success, true);
    assert.ok(report.recordsRestored >= 3);
    const restoredParties = await idbGetAll('parties');
    const restoredItems = await idbGetAll('items');
    assert.strictEqual(restoredParties.length, 1);
    assert.strictEqual(restoredParties[0].name, 'Customer One');
    assert.strictEqual(restoredItems.length, 1);
    assert.strictEqual(restoredItems[0].hsnCode, '4016');
  });
});
