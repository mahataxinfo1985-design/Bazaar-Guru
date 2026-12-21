import crypto from 'crypto';
import { gzipSync, gunzipSync } from 'fflate';
import {
  BackupDamagedError,
  InvBakV2Header,
  buildInvBakV2Aad,
  packInvBakV2Container,
  unpackInvBakV2Container,
} from '../../packages/backup-crypto/index';

export class BackupCryptoConfigError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(message: string, code = 'BACKUP_MASTER_KEY_UNCONFIGURED', statusCode = 503) {
    super(message);
    this.name = 'BackupCryptoConfigError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface KmsWrapAdapter {
  providerName: string;
  getCurrentKeyId(): string;
  listKeyIds(): string[];
  wrap(keyId: string, plaintextDek: Buffer, aad: Buffer): Promise<Buffer>;
  unwrap(keyId: string, wrappedBlob: Buffer, aad: Buffer): Promise<Buffer>;
}

export interface WrappedDekEnvelope {
  keyId: string;
  iv: Buffer;
  tag: Buffer;
  ciphertext: Buffer;
}

export interface BackupMasterKeyProvider {
  getStatus(): {
    configured: boolean;
    provider: 'kms' | 'server_secret' | 'unconfigured';
    currentKeyId: string | null;
    availableKeyIds: string[];
    keyCount: number;
  };
  getCurrentKeyId(): string;
  listKeyIds(): string[];
  wrapDek(dek: Buffer, aad: Buffer): Promise<WrappedDekEnvelope>;
  unwrapDek(keyId: string, wrapped: { iv: Buffer; tag: Buffer; ciphertext: Buffer }, aad: Buffer): Promise<Buffer>;
}

function parseMasterKeyMaterial(raw: string, keyId: string): Buffer {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    throw new BackupCryptoConfigError(`Master key '${keyId}' is empty.`);
  }
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  const b64Buf = Buffer.from(trimmed, 'base64');
  if (b64Buf.length === 32 && b64Buf.toString('base64').replace(/=+$/, '') === trimmed.replace(/=+$/, '')) {
    return b64Buf;
  }
  const utf8 = Buffer.from(trimmed, 'utf8');
  if (utf8.length >= 32) {
    // Stretch high-entropy 32+ char passphrase secret cleanly using HKDF root separation
    const rootDerived = Buffer.from(
      crypto.hkdfSync('sha256', utf8, Buffer.from(`root:${keyId}`, 'utf8'), Buffer.from('bazaar-guru-kek-root', 'utf8'), 32)
    );
    utf8.fill(0);
    return rootDerived;
  }
  throw new BackupCryptoConfigError(
    `Master key '${keyId}' must be 32 bytes (64-char hex, base64 32B, or >=32 character secret).`,
    'BACKUP_MASTER_KEY_INVALID',
    503
  );
}

function deriveWrappingSubkey(masterKey: Buffer, keyId: string): Buffer {
  return Buffer.from(
    crypto.hkdfSync(
      'sha256',
      masterKey,
      Buffer.from(keyId, 'utf8'),
      Buffer.from('bazaar-guru-invbak-v2-wrap', 'utf8'),
      32
    )
  );
}

/**
 * Server-side keyring provider supporting:
 * 1. Managed KMS adapter when injected / configured
 * 2. Rotatable `BACKUP_MASTER_KEYS` JSON keyring + `BACKUP_MASTER_KEY_CURRENT_ID`
 * 3. Single `BACKUP_MASTER_KEY` + optional `BACKUP_MASTER_KEY_VERSION`
 * Fails closed when no server key exists; never logs keys or uses hardcoded fallback secrets.
 */
export class ServerEnvBackupKeyProvider implements BackupMasterKeyProvider {
  private readonly kmsAdapter?: KmsWrapAdapter;

  constructor(options?: { kmsAdapter?: KmsWrapAdapter }) {
    this.kmsAdapter = options?.kmsAdapter;
  }

  private loadKeyring(): { currentKeyId: string | null; keys: Map<string, Buffer> } {
    const keys = new Map<string, Buffer>();
    const rawJson = process.env.BACKUP_MASTER_KEYS;
    if (rawJson && rawJson.trim()) {
      let parsed: Record<string, string>;
      try {
        parsed = JSON.parse(rawJson);
      } catch {
        throw new BackupCryptoConfigError('BACKUP_MASTER_KEYS is not valid JSON.', 'BACKUP_MASTER_KEY_INVALID', 503);
      }
      for (const [id, secret] of Object.entries(parsed)) {
        if (!id || typeof secret !== 'string') continue;
        keys.set(id, parseMasterKeyMaterial(secret, id));
      }
    }

    const singleKey = process.env.BACKUP_MASTER_KEY;
    if (singleKey && singleKey.trim()) {
      const singleId = (process.env.BACKUP_MASTER_KEY_VERSION || process.env.BACKUP_MASTER_KEY_CURRENT_ID || 'kek_v1').trim();
      if (!keys.has(singleId)) {
        keys.set(singleId, parseMasterKeyMaterial(singleKey, singleId));
      }
    }

    const ids = Array.from(keys.keys());
    let currentKeyId: string | null = process.env.BACKUP_MASTER_KEY_CURRENT_ID?.trim() || null;
    if (currentKeyId && !keys.has(currentKeyId)) {
      throw new BackupCryptoConfigError(
        `Configured BACKUP_MASTER_KEY_CURRENT_ID '${currentKeyId}' is missing from keyring.`,
        'BACKUP_MASTER_KEY_MISSING',
        503
      );
    }
    if (!currentKeyId && ids.length > 0) {
      currentKeyId = ids[ids.length - 1];
    }

    return { currentKeyId, keys };
  }

  public getStatus() {
    if (this.kmsAdapter) {
      const ids = this.kmsAdapter.listKeyIds();
      return {
        configured: true,
        provider: 'kms' as const,
        currentKeyId: this.kmsAdapter.getCurrentKeyId(),
        availableKeyIds: ids,
        keyCount: ids.length,
      };
    }
    try {
      const { currentKeyId, keys } = this.loadKeyring();
      const ids = Array.from(keys.keys());
      for (const buf of keys.values()) buf.fill(0);
      if (!currentKeyId || ids.length === 0) {
        return {
          configured: false,
          provider: 'unconfigured' as const,
          currentKeyId: null,
          availableKeyIds: [],
          keyCount: 0,
        };
      }
      return {
        configured: true,
        provider: 'server_secret' as const,
        currentKeyId,
        availableKeyIds: ids,
        keyCount: ids.length,
      };
    } catch {
      return {
        configured: false,
        provider: 'unconfigured' as const,
        currentKeyId: null,
        availableKeyIds: [],
        keyCount: 0,
      };
    }
  }

  public getCurrentKeyId(): string {
    if (this.kmsAdapter) return this.kmsAdapter.getCurrentKeyId();
    const { currentKeyId, keys } = this.loadKeyring();
    for (const buf of keys.values()) buf.fill(0);
    if (!currentKeyId) {
      throw new BackupCryptoConfigError(
        'Server backup master key is not configured (set BACKUP_MASTER_KEYS or BACKUP_MASTER_KEY).'
      );
    }
    return currentKeyId;
  }

  public listKeyIds(): string[] {
    if (this.kmsAdapter) return this.kmsAdapter.listKeyIds();
    const { keys } = this.loadKeyring();
    const ids = Array.from(keys.keys());
    for (const buf of keys.values()) buf.fill(0);
    return ids;
  }

  public async wrapDek(dek: Buffer, aad: Buffer): Promise<WrappedDekEnvelope> {
    if (this.kmsAdapter) {
      const keyId = this.kmsAdapter.getCurrentKeyId();
      const iv = crypto.randomBytes(12);
      const blob = await this.kmsAdapter.wrap(keyId, dek, aad);
      return { keyId, iv, tag: Buffer.alloc(16), ciphertext: blob };
    }

    const { currentKeyId, keys } = this.loadKeyring();
    try {
      if (!currentKeyId || !keys.has(currentKeyId)) {
        throw new BackupCryptoConfigError(
          'Server backup master key is not configured (set BACKUP_MASTER_KEYS or BACKUP_MASTER_KEY).'
        );
      }
      const masterKey = keys.get(currentKeyId)!;
      const wrapKey = deriveWrappingSubkey(masterKey, currentKeyId);
      try {
        const iv = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', wrapKey, iv);
        cipher.setAAD(aad);
        const ciphertext = Buffer.concat([cipher.update(dek), cipher.final()]);
        const tag = cipher.getAuthTag();
        return { keyId: currentKeyId, iv, tag, ciphertext };
      } finally {
        wrapKey.fill(0);
      }
    } finally {
      for (const buf of keys.values()) buf.fill(0);
    }
  }

  public async unwrapDek(
    keyId: string,
    wrapped: { iv: Buffer; tag: Buffer; ciphertext: Buffer },
    aad: Buffer
  ): Promise<Buffer> {
    if (this.kmsAdapter) {
      return this.kmsAdapter.unwrap(keyId, wrapped.ciphertext, aad);
    }

    const { keys } = this.loadKeyring();
    try {
      const masterKey = keys.get(keyId);
      if (!masterKey) {
        throw new BackupCryptoConfigError(
          `Unknown or retired backup master key ID '${keyId}' is missing from server keyring.`,
          'BACKUP_KEY_ROTATED_UNAVAILABLE',
          422
        );
      }
      const wrapKey = deriveWrappingSubkey(masterKey, keyId);
      try {
        const decipher = crypto.createDecipheriv('aes-256-gcm', wrapKey, wrapped.iv);
        decipher.setAAD(aad);
        decipher.setAuthTag(wrapped.tag);
        return Buffer.concat([decipher.update(wrapped.ciphertext), decipher.final()]);
      } catch {
        throw new BackupDamagedError('Backup failed cryptographic key unwrap or metadata authentication check.');
      } finally {
        wrapKey.fill(0);
      }
    } finally {
      for (const buf of keys.values()) buf.fill(0);
    }
  }
}

/**
 * Deterministic rotatable in-memory keyring for automated tests (zero env mutation required).
 */
export class InMemoryBackupKeyProvider implements BackupMasterKeyProvider {
  private keys = new Map<string, Buffer>();
  private currentKeyId: string;

  constructor(initialKeyId = 'kek_v1', initialKeyBytes: Buffer = crypto.randomBytes(32)) {
    this.keys.set(initialKeyId, Buffer.from(initialKeyBytes));
    this.currentKeyId = initialKeyId;
  }

  public rotateKey(newKeyId: string, newKeyBytes: Buffer = crypto.randomBytes(32)) {
    this.keys.set(newKeyId, Buffer.from(newKeyBytes));
    this.currentKeyId = newKeyId;
  }

  public retireKey(keyId: string) {
    this.keys.delete(keyId);
  }

  public getStatus() {
    const ids = Array.from(this.keys.keys());
    return {
      configured: this.keys.has(this.currentKeyId),
      provider: 'server_secret' as const,
      currentKeyId: this.keys.has(this.currentKeyId) ? this.currentKeyId : null,
      availableKeyIds: ids,
      keyCount: ids.length,
    };
  }

  public getCurrentKeyId(): string {
    return this.currentKeyId;
  }

  public listKeyIds(): string[] {
    return Array.from(this.keys.keys());
  }

  public async wrapDek(dek: Buffer, aad: Buffer): Promise<WrappedDekEnvelope> {
    const masterKey = this.keys.get(this.currentKeyId);
    if (!masterKey) {
      throw new BackupCryptoConfigError('Active test master key missing.');
    }
    const wrapKey = deriveWrappingSubkey(masterKey, this.currentKeyId);
    try {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', wrapKey, iv);
      cipher.setAAD(aad);
      const ciphertext = Buffer.concat([cipher.update(dek), cipher.final()]);
      const tag = cipher.getAuthTag();
      return { keyId: this.currentKeyId, iv, tag, ciphertext };
    } finally {
      wrapKey.fill(0);
    }
  }

  public async unwrapDek(
    keyId: string,
    wrapped: { iv: Buffer; tag: Buffer; ciphertext: Buffer },
    aad: Buffer
  ): Promise<Buffer> {
    const masterKey = this.keys.get(keyId);
    if (!masterKey) {
      throw new BackupCryptoConfigError(
        `Backup key ID '${keyId}' is unavailable for decryption.`,
        'BACKUP_KEY_ROTATED_UNAVAILABLE',
        422
      );
    }
    const wrapKey = deriveWrappingSubkey(masterKey, keyId);
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', wrapKey, wrapped.iv);
      decipher.setAAD(aad);
      decipher.setAuthTag(wrapped.tag);
      return Buffer.concat([decipher.update(wrapped.ciphertext), decipher.final()]);
    } catch {
      throw new BackupDamagedError('Backup failed cryptographic key unwrap or metadata authentication check.');
    } finally {
      wrapKey.fill(0);
    }
  }
}

export async function sealInvBakV2(params: {
  payload: { metadata: any; data: any };
  sourceBusinessId: string;
  createdByUserId: string;
  schemaVersion: number;
  exportedAt: string;
  keyProvider: BackupMasterKeyProvider;
}): Promise<{ fileBytes: Buffer; keyId: string; payloadSha256: string }> {
  const { payload, sourceBusinessId, createdByUserId, schemaVersion, exportedAt, keyProvider } = params;
  const jsonBuf = Buffer.from(JSON.stringify(payload), 'utf8');
  const payloadSha256 = crypto.createHash('sha256').update(jsonBuf).digest('hex');
  const compressed = Buffer.from(gzipSync(new Uint8Array(jsonBuf)));

  const keyId = keyProvider.getCurrentKeyId();
  const aad = Buffer.from(
    buildInvBakV2Aad({
      keyId,
      sourceBusinessId,
      createdByUserId,
      schemaVersion,
      exportedAt,
      payloadSha256,
    })
  );

  const dek = crypto.randomBytes(32);
  const payloadIv = crypto.randomBytes(12);
  try {
    const cipher = crypto.createCipheriv('aes-256-gcm', dek, payloadIv);
    cipher.setAAD(aad);
    const payloadCipher = Buffer.concat([cipher.update(compressed), cipher.final()]);
    const payloadTag = cipher.getAuthTag();

    const wrapped = await keyProvider.wrapDek(dek, aad);

    const header: InvBakV2Header = {
      v: 2,
      alg: 'AES-256-GCM',
      keyId: wrapped.keyId,
      sourceBusinessId,
      createdByUserId,
      schemaVersion,
      exportedAt,
      payloadSha256,
      wrappedDekIvB64: wrapped.iv.toString('base64'),
      wrappedDekTagB64: wrapped.tag.toString('base64'),
      wrappedDekCipherB64: wrapped.ciphertext.toString('base64'),
      payloadIvB64: payloadIv.toString('base64'),
      payloadTagB64: payloadTag.toString('base64'),
    };

    const packed = Buffer.from(packInvBakV2Container(header, new Uint8Array(payloadCipher)));
    return { fileBytes: packed, keyId: wrapped.keyId, payloadSha256 };
  } finally {
    dek.fill(0);
    jsonBuf.fill(0);
    compressed.fill(0);
  }
}

export async function openInvBakV2(params: {
  fileBytes: Uint8Array;
  keyProvider: BackupMasterKeyProvider;
}): Promise<{
  formatVersion: number;
  header: InvBakV2Header;
  payload: { metadata: any; data: any };
}> {
  const { formatVersion, header, payloadCiphertext } = unpackInvBakV2Container(params.fileBytes);

  const aad = Buffer.from(
    buildInvBakV2Aad({
      keyId: header.keyId,
      sourceBusinessId: header.sourceBusinessId,
      createdByUserId: header.createdByUserId,
      schemaVersion: header.schemaVersion,
      exportedAt: header.exportedAt,
      payloadSha256: header.payloadSha256,
    })
  );

  const dek = await params.keyProvider.unwrapDek(
    header.keyId,
    {
      iv: Buffer.from(header.wrappedDekIvB64, 'base64'),
      tag: Buffer.from(header.wrappedDekTagB64, 'base64'),
      ciphertext: Buffer.from(header.wrappedDekCipherB64, 'base64'),
    },
    aad
  );

  try {
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      dek,
      Buffer.from(header.payloadIvB64, 'base64')
    );
    decipher.setAAD(aad);
    decipher.setAuthTag(Buffer.from(header.payloadTagB64, 'base64'));
    let compressed: Buffer;
    try {
      compressed = Buffer.concat([
        decipher.update(Buffer.from(payloadCiphertext)),
        decipher.final(),
      ]);
    } catch {
      throw new BackupDamagedError('Backup integrity verification failed: ciphertext or metadata was altered.');
    }

    const gunzipped = Buffer.from(gunzipSync(new Uint8Array(compressed)));
    compressed.fill(0);
    try {
      const actualSha = crypto.createHash('sha256').update(gunzipped).digest('hex');
      if (actualSha !== header.payloadSha256) {
        throw new BackupDamagedError('Backup payload SHA-256 verification failed.');
      }
      const payload = JSON.parse(gunzipped.toString('utf8'));
      return { formatVersion, header, payload };
    } finally {
      gunzipped.fill(0);
    }
  } finally {
    dek.fill(0);
  }
}
