import { describe, it } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { exportBusinessDataToVyb } from '../server/vyb/vybExporter';
import { BackupValidator } from '../src/services/backup/BackupValidator';
import { BackupMigrationService } from '../src/services/backup/BackupMigrationService';
import { InvBakAdapter } from '../src/services/backup/InvBakAdapter';
import { JsonBackupAdapter } from '../src/services/backup/JsonBackupAdapter';
import { BackupManager } from '../src/services/backup/BackupManager';
import { clearMemoryStores, idbGetAll, idbPut } from '../src/services/storage/idb';
import { calculateSha256 } from '../src/services/sync/cryptoUtils';
import { BackupDamagedError, BackupDecryptError } from '../packages/backup-crypto/index';

describe('Phase 7: Unified Multi-Format Backup Manager Regression Suite', () => {
  it('1. Detects .invbak first (even on PK magic bytes), .json, .csv and ZIP magic bytes for .vyb accurately', () => {
    const validator = new BackupValidator();
    assert.strictEqual(validator.detectFormat({ name: 'test.invbak' }), 'invbak');
    assert.strictEqual(validator.detectFormat({ name: 'test.json' }), 'json');
    assert.strictEqual(validator.detectFormat({ name: 'test.csv' }), 'csv');
    assert.strictEqual(validator.detectFormat({ name: 'test.vyb' }), 'vyb');
    // Encrypted .invbak whose first 2 random salt bytes equal 0x50 0x4B must STILL route to 'invbak'
    assert.strictEqual(
      validator.detectFormat({ name: 'encrypted.invbak' }, new Uint8Array([0x50, 0x4b, 0x03, 0x04])),
      'invbak'
    );
    // Non-.invbak ZIP magic bytes still route to .vyb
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

  it('4. Supplied or generated .vyb file fixture is non-empty valid ZIP container', async () => {
    const vybPath =
      process.env.VYB_FIXTURE_PATH ||
      'C:/Users/Ashutosh Mishra/.gemini/antigravity/brain/5b0e9614-40bd-4e3e-8fcc-5ef1561a1464/.user_uploaded/media_1797165221514_221801ad.vyb';
    let hdr: Buffer;
    if (fs.existsSync(vybPath)) {
      const stat = fs.statSync(vybPath);
      assert.ok(stat.size > 100_000);
      const fd = fs.openSync(vybPath, 'r');
      hdr = Buffer.alloc(4);
      fs.readSync(fd, hdr, 0, 4, 0);
      fs.closeSync(fd);
    } else {
      const exported = await exportBusinessDataToVyb(
        {
          profile: {
            id: 'biz_1',
            name: 'Synthetic VYB Test Biz',
            gstin: '27AAACT1234F1Z5',
            address: 'Mumbai',
            state: 'Maharashtra',
            phone: '9999999999',
            email: 'test@example.com',
            bankName: '',
            bankAccount: '',
            bankIFSC: '',
            bankBranch: '',
          } as any,
          parties: [],
          items: [],
          invoices: [],
          expenses: [],
          paymentVouchers: [],
          journalEntries: [],
          bankAccounts: [],
          cashAccounts: [],
        } as any,
        { businessName: 'SyntheticVyb' }
      );
      assert.ok(exported.buffer.length > 1024);
      hdr = exported.buffer.subarray(0, 4);
    }
    assert.strictEqual(hdr[0], 0x50);
    assert.strictEqual(hdr[1], 0x4b);
  });

  it('5. Encrypts .invbak + .sha256 by default, supports keyfile & legacy plain-JSON import, and verifies atomic single-tx rollback', async () => {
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
    await idbPut('warehouses', { id: 'wh_1', name: 'Main Godown', code: 'MAIN', address: 'Vasai', isDefault: true, isActive: true } as any);
    await idbPut('accounts', { id: 'acc_1', code: '1010', name: 'Cash In Hand', type: 'asset', subtype: 'cash', openingBalance: 1000, currentBalance: 1000, isSystem: true, isActive: true } as any);
    await idbPut('product_batches', { id: 'bat_1', productId: 'it_1', batchNumber: 'B-001', expiryDate: '2028-01-01', quantityReceived: 10, remainingQuantity: 10, unitCost: 80, isActive: true } as any);

    const mgr = new BackupManager();
    const keyfileBytes = new Uint8Array([9, 8, 7, 6, 5, 4, 3, 2, 1]);
    const encInvbak = await mgr.invBak.exportBackup('Test Rubber Enterprise', {
      passphrase: 'web-backup-passphrase',
      keyfileBytes,
    });
    assert.ok(encInvbak.filename.endsWith('.invbak'));
    assert.strictEqual(encInvbak.encrypted, true);
    assert.ok(encInvbak.sidecarFilename?.endsWith('.invbak.sha256'));
    assert.ok(encInvbak.content instanceof Uint8Array);

    // Also export legacy plain JSON via flag/override -> .json and legacy .invbak remain restorable
    const legacyInv = await mgr.invBak.exportBackup('Test Rubber Enterprise', { forceLegacyPlain: true });
    const jsonbak = await mgr.jsonAdapter.exportBackup('Test Rubber Enterprise');
    assert.ok(jsonbak.filename.endsWith('.json'));
    assert.strictEqual(legacyInv.checksum, jsonbak.checksum);

    // Sidecar damage detected BEFORE asking for passphrase
    const damagedBytes = new Uint8Array(encInvbak.content as Uint8Array);
    damagedBytes[2] ^= 0xff;
    await assert.rejects(
      () => mgr.invBak.previewBytes(damagedBytes, { sidecarText: encInvbak.sidecarContent }),
      (err: any) => err instanceof BackupDamagedError && err.message === 'File is damaged or incomplete'
    );

    // Wrong passphrase rejected
    await assert.rejects(
      () => mgr.invBak.previewBytes(encInvbak.content as Uint8Array, {
        sidecarText: encInvbak.sidecarContent,
        passphrase: 'wrong-password',
        keyfileBytes,
      }),
      (err: any) => err instanceof BackupDecryptError
    );

    // Valid decrypt & preview
    const preview = await mgr.invBak.previewBytes(encInvbak.content as Uint8Array, {
      sidecarText: encInvbak.sidecarContent,
      passphrase: 'web-backup-passphrase',
      keyfileBytes,
    });
    assert.strictEqual(preview.valid, true);
    assert.strictEqual(preview.checksumMatch, true);
    assert.strictEqual(preview.summary.businessName, 'Test Rubber Enterprise');

    // Legacy plain .invbak import still works regardless of encryption default flag
    const legacyPreview = await mgr.invBak.previewBytes(
      new TextEncoder().encode(legacyInv.content as string)
    );
    assert.strictEqual(legacyPreview.valid, true);
    assert.strictEqual(legacyPreview.isLegacyPlainJson, true);

    // Atomic Failure-Injection Test 1: Pre-restore snapshot failure MUST abort without changing existing stores
    const abortedSnap = await mgr.restorer.executeRestore(preview, 'empty_business', {
      __injectSnapshotFailure: true,
    });
    assert.strictEqual(abortedSnap.success, false);
    assert.ok(abortedSnap.message.includes('aborted'));
    assert.strictEqual((await idbGetAll('parties')).length, 1);

    // Atomic Failure-Injection Test 2: Simulate failure mid-restore at 'invoices' store -> existing stores stay untouched!
    await idbPut('parties', { id: 'p_pre_existing', name: 'Pre-Existing Before Failed Restore', phone: '9000000000', billingAddress: 'Pune', state: 'Maharashtra', outstandingBalance: 750, type: 'customer' });
    const midFail = await mgr.restorer.executeRestore(preview, 'empty_business', {
      __injectIdbFailureAtStore: 'invoices',
    });
    assert.strictEqual(midFail.success, false);
    const partiesAfterMidFail = await idbGetAll('parties');
    assert.ok(partiesAfterMidFail.some((p: any) => p.id === 'p_pre_existing'), 'Failed mid-restore must roll back pre-existing data cleanly');
    assert.strictEqual((await idbGetAll('warehouses')).length, 1);
    assert.strictEqual((await idbGetAll('accounts')).length, 1);
    assert.strictEqual((await idbGetAll('product_batches')).length, 1);

    // Clean full wipe + encrypted restore restores all records including warehouses, accounts, batches
    clearMemoryStores();
    const report = await mgr.restore(preview, 'empty_business');
    assert.strictEqual(report.success, true);
    assert.ok(report.recordsRestored >= 6);
    assert.strictEqual((await idbGetAll('parties'))[0].name, 'Customer One');
    assert.strictEqual((await idbGetAll('items'))[0].hsnCode, '4016');
    assert.strictEqual((await idbGetAll('warehouses')).length, 1);
    assert.strictEqual((await idbGetAll('accounts')).length, 1);
    assert.strictEqual((await idbGetAll('product_batches')).length, 1);
  });
});
