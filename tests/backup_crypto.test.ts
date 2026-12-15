import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import {
  BackupDamagedError,
  BackupDecryptError,
  BackupNewerVersionError,
  computeSha256Hex,
  decryptInvBakAuto,
  encryptInvBak,
  formatSha256Sidecar,
  generateRandomKeyfileBytes,
  tryParseLegacyPlainJsonBackup,
  verifySha256Sidecar,
} from '../packages/backup-crypto/index';

function sampleBackup(extra?: any) {
  return {
    metadata: {
      version: '3.0',
      generator: 'BazaarGuru_Backup_Engine',
      businessId: 'biz_1',
      businessName: 'Test Biz',
      gstin: '27AAACR1234F1Z5',
      exportedAt: '2026-12-15T18:00:00.000Z',
      schemaVersion: 5,
      environment: 'production',
      checksum: 'abc123',
      counts: { parties: 1, items: 0, invoices: 0 },
    },
    data: {
      parties: [{ id: 'p1', name: 'Customer One', type: 'customer' }],
      items: [],
      invoices: [],
      ...extra,
    },
  };
}

test('Milestone A: Encrypt & decrypt round trip with passphrase only + progress callback + sidecar SHA-256', async () => {
  const payload = sampleBackup();
  const progresses: number[] = [];

  const { encryptedBytes, sha256Hex } = await encryptInvBak(payload, 'correct-horse-99', {
    onProgress: (p) => progresses.push(p),
  });

  // Headerless layout: salt(16) + iv(12) + tag(16) + ciphertext(>0)
  assert.ok(encryptedBytes.length > 44);
  assert.ok(progresses.length >= 2 && progresses[progresses.length - 1] === 1);

  // Random salt & IV produce distinct header prefixes per export
  const second = await encryptInvBak(payload, 'correct-horse-99');
  assert.notEqual(
    Buffer.from(encryptedBytes.subarray(0, 28)).toString('hex'),
    Buffer.from(second.encryptedBytes.subarray(0, 28)).toString('hex')
  );

  // Sidecar SHA-256 verification
  const sidecar = formatSha256Sidecar(sha256Hex, 'Test_Backup_v3.invbak');
  assert.equal(verifySha256Sidecar(encryptedBytes, sidecar), sha256Hex);

  const decrypted = await decryptInvBakAuto(encryptedBytes, { passphrase: 'correct-horse-99' });
  assert.equal(decrypted.isLegacyPlainJson, false);
  assert.equal(decrypted.formatVersion, 1);
  assert.deepEqual(decrypted.payload, payload);
});

test('Milestone A: Keyfile round trip, wrong passphrase, wrong keyfile, and missing/extra keyfile', async () => {
  const payload = sampleBackup();
  // Arbitrary-size keyfile hashed with SHA-256 to 32 bytes
  const keyfileA = crypto.randomBytes(57);
  const keyfileB = crypto.randomBytes(32);

  const { encryptedBytes } = await encryptInvBak(payload, 'pass\u00E9-nfkc', {
    keyfileBytes: keyfileA,
  });

  // NFKC-equivalent passphrase + same keyfile succeeds
  const ok = await decryptInvBakAuto(encryptedBytes, {
    passphrase: 'passe\u0301-nfkc',
    keyfileBytes: keyfileA,
  });
  assert.deepEqual(ok.payload, payload);

  // Wrong passphrase
  await assert.rejects(
    () => decryptInvBakAuto(encryptedBytes, { passphrase: 'wrong-pass', keyfileBytes: keyfileA }),
    (err: any) =>
      err instanceof BackupDecryptError &&
      err.message === 'Could not decrypt. Wrong passphrase, wrong keyfile, or damaged file.'
  );

  // Wrong keyfile
  await assert.rejects(
    () => decryptInvBakAuto(encryptedBytes, { passphrase: 'pass\u00E9-nfkc', keyfileBytes: keyfileB }),
    (err: any) => err instanceof BackupDecryptError
  );

  // Missing keyfile when required
  await assert.rejects(
    () => decryptInvBakAuto(encryptedBytes, { passphrase: 'pass\u00E9-nfkc' }),
    (err: any) => err instanceof BackupDecryptError
  );

  // Generated 32-byte keyfile helper
  const genKey = generateRandomKeyfileBytes();
  assert.equal(genKey.length, 32);
});

test('Milestone A: Flipped byte, truncated file, and damaged sidecar detection', async () => {
  const { encryptedBytes, sha256Hex } = await encryptInvBak(sampleBackup(), 'strong-pass-1');

  const tamperedForSidecar = new Uint8Array(encryptedBytes);
  tamperedForSidecar[10] ^= 0xff;
  const sidecar = formatSha256Sidecar(sha256Hex, 'test.invbak');
  assert.throws(
    () => verifySha256Sidecar(tamperedForSidecar, sidecar),
    (err: any) => err instanceof BackupDamagedError && err.message === 'File is damaged or incomplete'
  );

  for (const pos of [5, 20, 35, encryptedBytes.length - 1]) {
    const mutated = new Uint8Array(encryptedBytes);
    mutated[pos] ^= 0x01;
    await assert.rejects(
      () => decryptInvBakAuto(mutated, { passphrase: 'strong-pass-1' }),
      (err: any) => err instanceof BackupDecryptError
    );
  }

  for (const sliceEnd of [10, 44, encryptedBytes.length - 3]) {
    const truncated = encryptedBytes.subarray(0, sliceEnd);
    await assert.rejects(
      () => decryptInvBakAuto(truncated, { passphrase: 'strong-pass-1' }),
      (err: any) => err instanceof BackupDecryptError
    );
  }
});

test('Milestone A: Legacy plain-JSON auto-detect + leading "{" binary decrypt fallback', async () => {
  const plainObj = sampleBackup();
  const plainBytes = new TextEncoder().encode(JSON.stringify(plainObj, null, 2));

  const res = await decryptInvBakAuto(plainBytes);
  assert.equal(res.isLegacyPlainJson, true);
  assert.deepEqual(res.payload, plainObj);

  // Salt byte 0 = 0x7b ('{'): JSON.parse fails and decryption succeeds
  const { encryptedBytes } = await encryptInvBak(plainObj, 'brace-test-pass', {
    getRandomBytes: (len) => {
      const b = crypto.randomBytes(len);
      if (len === 16) b[0] = 0x7b;
      return new Uint8Array(b);
    },
  });
  assert.equal(tryParseLegacyPlainJsonBackup(encryptedBytes), null);
  const decrypted = await decryptInvBakAuto(encryptedBytes, { passphrase: 'brace-test-pass' });
  assert.equal(decrypted.isLegacyPlainJson, false);
  assert.deepEqual(decrypted.payload, plainObj);
});

test('Milestone A: Unknown newer format version rejected clearly', async () => {
  const { encryptedBytes } = await encryptInvBak(sampleBackup(), 'future-pass', {
    __testFormatVersionOverride: 9,
  });

  await assert.rejects(
    () => decryptInvBakAuto(encryptedBytes, { passphrase: 'future-pass' }),
    (err: any) =>
      err instanceof BackupNewerVersionError && err.message === 'Backup is from a newer app version'
  );
});

test('Milestone A: Empty backup and large (~50 MB plaintext) payload round trip', async () => {
  const emptyDec = await decryptInvBakAuto(
    (await encryptInvBak({}, 'empty-pass')).encryptedBytes,
    { passphrase: 'empty-pass' }
  );
  assert.deepEqual(emptyDec.payload, {});

  const chunk = 'BAZAAR_GURU_50MB_LEDGER_ROW_'.repeat(38);
  const bigRows = Array.from({ length: 50_000 }, (_, i) => `${i}:${chunk}`);
  const largePayload = sampleBackup({ largeAuditNotes: bigRows });
  const approxJsonBytes = Buffer.byteLength(JSON.stringify(largePayload), 'utf8');
  assert.ok(approxJsonBytes >= 50 * 1024 * 1024, `Expected >=50MiB JSON, got ${approxJsonBytes}`);

  const encLarge = await encryptInvBak(largePayload, 'large-50mb-pass');
  const decLarge = await decryptInvBakAuto(encLarge.encryptedBytes, { passphrase: 'large-50mb-pass' });
  assert.equal(decLarge.payload.data.largeAuditNotes.length, 50_000);
});

test('Milestone A: Cross-runtime byte-identical interoperability (Shared @noble <-> Node crypto/zlib <-> WebCrypto subtle)', async () => {
  const payload = sampleBackup();
  const passphrase = 'cross-platform-secret';
  const keyfile = Buffer.from('my-cross-env-keyfile-material');

  // 1. Encrypt via shared module (@noble)
  const { encryptedBytes, sha256Hex } = await encryptInvBak(payload, passphrase, { keyfileBytes: keyfile });
  assert.equal(sha256Hex, crypto.createHash('sha256').update(encryptedBytes).digest('hex'));

  const salt = encryptedBytes.subarray(0, 16);
  const iv = encryptedBytes.subarray(16, 28);
  const tag = encryptedBytes.subarray(28, 44);
  const ciphertext = encryptedBytes.subarray(44);

  // 2. Decrypt via Node native node:crypto + zlib
  const ikm = Buffer.concat([
    Buffer.from(passphrase.normalize('NFKC'), 'utf8'),
    Buffer.from([0x00]),
    crypto.createHash('sha256').update(keyfile).digest(),
  ]);
  const nodeKey = crypto.scryptSync(ikm, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const decipher = crypto.createDecipheriv('aes-256-gcm', nodeKey, iv);
  decipher.setAuthTag(tag);
  const nodePlainGz = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  const nodeEnv = JSON.parse(zlib.gunzipSync(nodePlainGz).toString('utf8'));
  assert.equal(nodeEnv.app, 'BG');
  assert.equal(nodeEnv.v, 1);
  assert.deepEqual(nodeEnv.data, payload);

  // 3. Decrypt via Web Crypto API (crypto.subtle AES-GCM) using ciphertext || tag
  const subtleKey = await globalThis.crypto.subtle.importKey('raw', nodeKey, 'AES-GCM', false, ['decrypt']);
  const sealed = new Uint8Array(ciphertext.length + tag.length);
  sealed.set(ciphertext, 0);
  sealed.set(tag, ciphertext.length);
  const webDecBuf = await globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv }, subtleKey, sealed);
  const webEnv = JSON.parse(zlib.gunzipSync(new Uint8Array(webDecBuf)).toString('utf8'));
  assert.deepEqual(webEnv.data, payload);

  // 4. Reverse direction: Node encrypts -> shared module decrypts cleanly
  const nodeSalt = crypto.randomBytes(16);
  const nodeIv = crypto.randomBytes(12);
  const nodeEncKey = crypto.scryptSync(ikm, nodeSalt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const gzBytes = zlib.gzipSync(Buffer.from(JSON.stringify({ app: 'BG', v: 1, data: payload }), 'utf8'));
  const cipher = crypto.createCipheriv('aes-256-gcm', nodeEncKey, nodeIv);
  const nodeCt = Buffer.concat([cipher.update(gzBytes), cipher.final()]);
  const nodeTag = cipher.getAuthTag();
  const nodeWire = Buffer.concat([nodeSalt, nodeIv, nodeTag, nodeCt]);

  const sharedDec = await decryptInvBakAuto(new Uint8Array(nodeWire), {
    passphrase,
    keyfileBytes: new Uint8Array(keyfile),
  });
  assert.equal(sharedDec.isLegacyPlainJson, false);
  assert.deepEqual(sharedDec.payload, payload);
  computeSha256Hex(new Uint8Array(nodeWire));
});
