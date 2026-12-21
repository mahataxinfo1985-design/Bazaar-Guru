import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import crypto from 'crypto';
import http from 'node:http';
import { createApp } from '../server';
import { MembershipResolver, TokenVerifier } from '../server/auth/authMiddleware';
import {
  InMemoryParityStore,
  ParityOperationsService,
} from '../server/services/parityOperationsService';
import {
  BackupRestoreServerService,
  InMemoryBackupAdapter,
} from '../server/services/backupRestoreServerService';
import { InMemoryBackupKeyProvider } from '../server/services/backupKeyProvider';
import {
  INVBAK_V2_MAGIC,
  encryptInvBak,
  generateRandomKeyfileBytes,
  decryptInvBakAuto,
  isInvBakV2Bytes,
} from '../packages/backup-crypto/index';
import { BusinessRole } from '../src/types/workspace';

async function apiCall(
  server: http.Server,
  method: string,
  urlPath: string,
  body?: any,
  headers: Record<string, string> = {}
): Promise<{ status: number; json: any }> {
  const addr = server.address() as any;
  const res = await fetch(`http://127.0.0.1:${addr.port}${urlPath}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

describe('Phase 6: Simple Single-File Encrypted .invbak (v2 Envelope + Key Rotation + Authz)', () => {
  const BIZ_A = 'biz_p6_a';
  const BIZ_B = 'biz_p6_b';
  const BIZ_OTHER = 'biz_p6_other';

  let server: http.Server;
  let parityStore: InMemoryParityStore;
  let backupAdapter: InMemoryBackupAdapter;
  let keyProvider: InMemoryBackupKeyProvider;

  before(async () => {
    parityStore = new InMemoryParityStore();
    backupAdapter = new InMemoryBackupAdapter(parityStore);
    keyProvider = new InMemoryBackupKeyProvider('kek_v1', crypto.randomBytes(32));

    parityStore.profiles.set(BIZ_A, {
      name: 'Alpha Secret Electronics',
      gstin: '27AABCA9999A1Z5',
      state: 'Maharashtra',
    });
    parityStore.parties.set(BIZ_A, [
      {
        id: 'p_secret_1',
        name: 'Top Secret VIP Buyer Pvt Ltd',
        phone: '9820099999',
        gstin: '27AAACV1234F1Z2',
        state: 'Maharashtra',
        billingAddress: 'Nariman Point Mumbai',
        outstandingBalance: 45000,
        type: 'customer',
      } as any,
    ]);
    await parityStore.upsertItem(BIZ_A, {
      id: 'i_secret_1',
      name: 'Confidential Hardware Unit',
      type: 'goods',
      hsnCode: '8471',
      unit: 'NOS',
      salePrice: 15000,
      purchasePrice: 10000,
      gstRate: 18,
      stock: 10,
      minStockAlert: 2,
    } as any);

    parityStore.profiles.set(BIZ_B, {
      name: 'Beta Target Corp',
      gstin: '29AABCB1111B1Z1',
      state: 'Karnataka',
    });

    parityStore.profiles.set(BIZ_OTHER, {
      name: 'Unrelated Tenant Corp',
      gstin: '07AABCU2222C1Z9',
      state: 'Delhi',
    });

    const tokenVerifier: TokenVerifier = async (token) => {
      if (token === 'owner-ab') return { id: 'usr_owner_ab', email: 'owner@ab.in' };
      if (token === 'viewer-a') return { id: 'usr_viewer_a', email: 'viewer@a.in' };
      if (token === 'sales-a') return { id: 'usr_sales_a', email: 'sales@a.in' };
      if (token === 'attacker-other') return { id: 'usr_attacker', email: 'attacker@other.in' };
      return null;
    };

    const membershipResolver: MembershipResolver = async (userId, bizId) => {
      if (userId === 'usr_owner_ab' && (bizId === BIZ_A || bizId === BIZ_B)) {
        return { found: true, businessId: bizId, role: 'owner' as BusinessRole, isActive: true };
      }
      if (userId === 'usr_viewer_a' && bizId === BIZ_A) {
        return { found: true, businessId: BIZ_A, role: 'viewer' as BusinessRole, isActive: true };
      }
      if (userId === 'usr_sales_a' && bizId === BIZ_A) {
        return { found: true, businessId: BIZ_A, role: 'sales_staff' as BusinessRole, isActive: true };
      }
      if (userId === 'usr_attacker' && bizId === BIZ_OTHER) {
        return { found: true, businessId: BIZ_OTHER, role: 'owner' as BusinessRole, isActive: true };
      }
      return { found: false, reason: 'NOT_FOUND' };
    };

    const parityService = new ParityOperationsService(parityStore);
    const backupService = new BackupRestoreServerService(
      backupAdapter,
      {} as any,
      keyProvider,
      membershipResolver
    );

    const app = createApp({
      hsnRepo: {} as any,
      tokenVerifier,
      membershipResolver,
      parityStore,
      parityService,
      backupAdapter,
      backupService,
      backupKeyProvider: keyProvider,
    });
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
  });

  after(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('Exports ONE unreadable binary .invbak file (AES-256-GCM + fresh random DEK per export) with zero passphrase/keyfile', async () => {
    const authOwnerA = { Authorization: 'Bearer owner-ab', 'x-business-id': BIZ_A };
    const exp1 = await apiCall(server, 'POST', '/api/backup/full/export', { format: 'invbak' }, authOwnerA);
    assert.strictEqual(exp1.status, 200);
    assert.strictEqual(exp1.json.encrypted, true);
    assert.strictEqual(exp1.json.formatVersion, 2);
    assert.strictEqual(exp1.json.keyId, 'kek_v1');
    assert.ok(String(exp1.json.filename).endsWith('.invbak'));

    const bytes1 = Buffer.from(exp1.json.contentBase64, 'base64');
    assert.strictEqual(isInvBakV2Bytes(bytes1), true);
    assert.deepStrictEqual(Array.from(bytes1.subarray(0, 5)), Array.from(INVBAK_V2_MAGIC));

    // Must be completely unreadable in a text editor (zero plaintext business/party/item strings)
    const rawAscii = bytes1.toString('utf8');
    assert.strictEqual(rawAscii.includes('Top Secret VIP Buyer Pvt Ltd'), false);
    assert.strictEqual(rawAscii.includes('Confidential Hardware Unit'), false);
    assert.strictEqual(rawAscii.includes('27AAACV1234F1Z2'), false);
    assert.strictEqual(rawAscii.includes('Alpha Secret Electronics'), false);

    // Random DEK per export -> second export yields completely different bytes
    const exp2 = await apiCall(server, 'POST', '/api/backup/full/export', { format: 'invbak' }, authOwnerA);
    assert.strictEqual(exp2.status, 200);
    assert.notStrictEqual(exp1.json.contentBase64, exp2.json.contentBase64);

    // Audit history never stores key bytes or plaintext financial payloads
    const historyRes = await apiCall(server, 'GET', '/api/backup/history', undefined, authOwnerA);
    assert.strictEqual(historyRes.status, 200);
    const historyJson = JSON.stringify(historyRes.json);
    assert.strictEqual(historyJson.includes('Top Secret VIP Buyer Pvt Ltd'), false);
    assert.strictEqual(historyJson.includes('wrappedDekCipherB64'), false);
  });

  it('Enforces restore permission RBAC, detects ciphertext/AAD tampering, and blocks unauthorized cross-business decryption', async () => {
    const authOwnerA = { Authorization: 'Bearer owner-ab', 'x-business-id': BIZ_A };
    const exp = await apiCall(server, 'POST', '/api/backup/full/export', { format: 'invbak' }, authOwnerA);
    const b64 = exp.json.contentBase64 as string;

    // 1. Viewer and Sales Staff CANNOT preview or restore .invbak
    const viewerPrev = await apiCall(
      server,
      'POST',
      '/api/backup/full/preview',
      { format: 'invbak', contentBase64: b64 },
      { Authorization: 'Bearer viewer-a', 'x-business-id': BIZ_A }
    );
    assert.strictEqual(viewerPrev.status, 403);

    const salesRestore = await apiCall(
      server,
      'POST',
      '/api/backup/full/restore',
      { format: 'invbak', contentBase64: b64, mode: 'skip_duplicates', confirmed: true },
      { Authorization: 'Bearer sales-a', 'x-business-id': BIZ_A }
    );
    assert.strictEqual(salesRestore.status, 403);

    // 2. Owner of unrelated Business BIZ_OTHER cannot upload BIZ_A's .invbak into their workspace to decrypt it
    const attackerPrev = await apiCall(
      server,
      'POST',
      '/api/backup/full/preview',
      { format: 'invbak', contentBase64: b64 },
      { Authorization: 'Bearer attacker-other', 'x-business-id': BIZ_OTHER }
    );
    assert.strictEqual(attackerPrev.status, 403);
    assert.strictEqual(attackerPrev.json.code, 'CROSS_BUSINESS_BACKUP_FORBIDDEN');

    // 3. Ciphertext bit-flip fails GCM auth
    const buf = Buffer.from(b64, 'base64');
    buf[buf.length - 5] ^= 0xff;
    const tamperedPrev = await apiCall(
      server,
      'POST',
      '/api/backup/full/preview',
      { format: 'invbak', contentBase64: buf.toString('base64') },
      authOwnerA
    );
    assert.strictEqual(tamperedPrev.status, 422);

    // 4. Header metadata tampering (without valid GCM AAD match) also fails
    const originalBuf = Buffer.from(b64, 'base64');
    const hdrLen = originalBuf.readUInt32BE(7);
    const hdrObj = JSON.parse(originalBuf.subarray(11, 11 + hdrLen).toString('utf8'));
    hdrObj.exportedAt = '2099-01-01T00:00:00.000Z';
    const newHdrBuf = Buffer.from(JSON.stringify(hdrObj), 'utf8');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(newHdrBuf.length, 0);
    const forgedBuf = Buffer.concat([
      originalBuf.subarray(0, 7),
      lenBuf,
      newHdrBuf,
      originalBuf.subarray(11 + hdrLen),
    ]);
    const forgedPrev = await apiCall(
      server,
      'POST',
      '/api/backup/full/preview',
      { format: 'invbak', contentBase64: forgedBuf.toString('base64') },
      authOwnerA
    );
    assert.strictEqual(forgedPrev.status, 422);
  });

  it('Supports master key rotation, authorized cross-business migration, and single-file confirm restore', async () => {
    const authOwnerA = { Authorization: 'Bearer owner-ab', 'x-business-id': BIZ_A };
    const authOwnerB = { Authorization: 'Bearer owner-ab', 'x-business-id': BIZ_B };

    // Export under kek_v1
    const expV1 = await apiCall(server, 'POST', '/api/backup/full/export', { format: 'invbak' }, authOwnerA);
    assert.strictEqual(expV1.json.keyId, 'kek_v1');

    // Rotate active master key to kek_v2 (retaining kek_v1)
    keyProvider.rotateKey('kek_v2', crypto.randomBytes(32));
    const statusRes = await apiCall(server, 'GET', '/api/backup/invbak/status', undefined, authOwnerA);
    assert.strictEqual(statusRes.status, 200);
    assert.strictEqual(statusRes.json.currentKeyId, 'kek_v2');
    assert.strictEqual(statusRes.json.keyCount, 2);

    // New export uses kek_v2
    const expV2 = await apiCall(server, 'POST', '/api/backup/full/export', { format: 'invbak' }, authOwnerA);
    assert.strictEqual(expV2.json.keyId, 'kek_v2');

    // Authorized owner-ab CAN preview & restore old kek_v1 backup from BIZ_A into BIZ_B with warning banner
    const prevCross = await apiCall(
      server,
      'POST',
      '/api/backup/full/preview',
      { format: 'invbak', contentBase64: expV1.json.contentBase64 },
      authOwnerB
    );
    assert.strictEqual(prevCross.status, 200);
    assert.strictEqual(prevCross.json.valid, true);
    assert.strictEqual(prevCross.json.crossBusiness, true);
    assert.strictEqual(prevCross.json.incomingCounts.parties, 1);

    // Restore into BIZ_B requires confirmation flag
    const missingConfirm = await apiCall(
      server,
      'POST',
      '/api/backup/full/restore',
      { format: 'invbak', contentBase64: expV1.json.contentBase64, mode: 'skip_duplicates', confirmed: false },
      authOwnerB
    );
    assert.strictEqual(missingConfirm.status, 400);

    const execRestore = await apiCall(
      server,
      'POST',
      '/api/backup/full/restore',
      {
        format: 'invbak',
        contentBase64: expV1.json.contentBase64,
        mode: 'skip_duplicates',
        confirmed: true,
        fileName: expV1.json.filename,
      },
      authOwnerB
    );
    assert.strictEqual(execRestore.status, 200);
    assert.strictEqual(execRestore.json.success, true);
    assert.strictEqual(execRestore.json.keyId, 'kek_v1');

    const bizBParties = await parityStore.listParties(BIZ_B);
    assert.strictEqual(bizBParties.length, 1);
    assert.strictEqual(bizBParties[0].name, 'Top Secret VIP Buyer Pvt Ltd');
  });

  it('Preserves legacy v1 passphrase + keyfile .invbak compatibility alongside v2 fail-closed check', async () => {
    // 1. Legacy v1 archive created with passphrase + keyfile opens via decryptInvBakAuto
    const keyfile = generateRandomKeyfileBytes();
    const legacyPayload = {
      metadata: {
        version: '3.0',
        generator: 'BazaarGuru_Backup_Engine',
        businessId: BIZ_A,
        businessName: 'Legacy Business',
        gstin: 'UNREGISTERED',
        exportedAt: '2026-01-01T00:00:00.000Z',
        schemaVersion: 5,
        environment: 'production',
        checksum: '',
        counts: {},
      },
      data: { parties: [{ id: 'legacy_p1', name: 'Legacy Customer' }], items: [], invoices: [] },
    };
    const { encryptedBytes } = await encryptInvBak(legacyPayload, 'LegacyStrongPass#1', {
      keyfileBytes: keyfile,
    });
    assert.strictEqual(isInvBakV2Bytes(encryptedBytes), false);
    const dec = await decryptInvBakAuto(encryptedBytes, {
      passphrase: 'LegacyStrongPass#1',
      keyfileBytes: keyfile,
    });
    assert.strictEqual(dec.isLegacyPlainJson, false);
    assert.strictEqual(dec.payload.data.parties[0].id, 'legacy_p1');

    // 2. Unconfigured server keyring fails closed cleanly with 503 BACKUP_MASTER_KEY_UNCONFIGURED
    const origKeys = process.env.BACKUP_MASTER_KEYS;
    const origSingle = process.env.BACKUP_MASTER_KEY;
    delete process.env.BACKUP_MASTER_KEYS;
    delete process.env.BACKUP_MASTER_KEY;
    try {
      const noKeyApp = createApp({
        hsnRepo: {} as any,
        tokenVerifier: async () => ({ id: 'u1', email: 'u1@test.in' }),
        membershipResolver: async () => ({
          found: true,
          businessId: BIZ_A,
          role: 'owner' as BusinessRole,
          isActive: true,
        }),
        backupAdapter,
      });
      const srv = await new Promise<http.Server>((resolve) => {
        const s = noKeyApp.listen(0, '127.0.0.1', () => resolve(s));
      });
      try {
        const res = await apiCall(
          srv,
          'POST',
          '/api/backup/full/export',
          { format: 'invbak' },
          { Authorization: 'Bearer ok', 'x-business-id': BIZ_A }
        );
        assert.strictEqual(res.status, 503);
        assert.strictEqual(res.json.code, 'BACKUP_MASTER_KEY_UNCONFIGURED');
      } finally {
        srv.closeAllConnections?.();
        await new Promise<void>((resolve) => srv.close(() => resolve()));
      }
    } finally {
      if (origKeys !== undefined) process.env.BACKUP_MASTER_KEYS = origKeys;
      if (origSingle !== undefined) process.env.BACKUP_MASTER_KEY = origSingle;
    }
  });
});
