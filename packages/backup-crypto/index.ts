import { gcm } from '@noble/ciphers/aes.js';
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { gzipSync, gunzipSync } from 'fflate';

export const BACKUP_APP_ID = 'BG' as const;
export const SALT_LEN = 16;
export const IV_LEN = 12;
export const TAG_LEN = 16;
export const KEYFILE_RAW_LEN = 32;

export interface BackupFormatSpec {
  readonly v: number;
  readonly N: number;
  readonly r: number;
  readonly p: number;
  readonly dkLen: number;
  readonly saltLen: number;
  readonly ivLen: number;
  readonly tagLen: number;
}

/**
 * Fixed ordered list of supported encrypted `.invbak` formats (newest first)
 * for trial decryption on headerless backups.
 */
export const KNOWN_ENCRYPTED_FORMATS: readonly BackupFormatSpec[] = [
  {
    v: 1,
    N: 32768, // 2^15
    r: 8,
    p: 1,
    dkLen: 32,
    saltLen: SALT_LEN,
    ivLen: IV_LEN,
    tagLen: TAG_LEN,
  },
];

export const HIGHEST_KNOWN_FORMAT_VERSION = KNOWN_ENCRYPTED_FORMATS[0].v;

export class BackupDecryptError extends Error {
  constructor(message = 'Could not decrypt. Wrong passphrase, wrong keyfile, or damaged file.') {
    super(message);
    this.name = 'BackupDecryptError';
  }
}

export class BackupNewerVersionError extends Error {
  constructor(message = 'Backup is from a newer app version') {
    super(message);
    this.name = 'BackupNewerVersionError';
  }
}

export class BackupDamagedError extends Error {
  constructor(message = 'File is damaged or incomplete') {
    super(message);
    this.name = 'BackupDamagedError';
  }
}

export type RandomBytesFn = (length: number) => Uint8Array;

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

export function defaultGetRandomBytes(length: number): Uint8Array {
  const c = (globalThis as any)?.crypto;
  if (!c || typeof c.getRandomValues !== 'function') {
    throw new Error('Secure CSPRNG (crypto.getRandomValues) is unavailable; pass getRandomBytes explicitly.');
  }
  const buf = new Uint8Array(length);
  c.getRandomValues(buf);
  return buf;
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function computeSha256Hex(bytes: Uint8Array): string {
  return bytesToHex(sha256(bytes));
}

export function formatSha256Sidecar(hexDigest: string, filename: string): string {
  return `${hexDigest.toLowerCase()}  ${filename}\n`;
}

export function parseSha256Sidecar(sidecarText: string): string | null {
  const firstLine = String(sidecarText || '').trim().split(/\r?\n/)[0]?.trim() || '';
  const match = /^([0-9a-fA-F]{64})(?:\s+.*)?$/.exec(firstLine);
  return match ? match[1].toLowerCase() : null;
}

/**
 * Verifies encrypted `.invbak` bytes against an optional `.sha256` sidecar BEFORE asking for passphrase.
 */
export function verifySha256Sidecar(fileBytes: Uint8Array, sidecarText: string): string {
  const expectedHex = parseSha256Sidecar(sidecarText);
  if (!expectedHex) {
    throw new BackupDamagedError('File is damaged or incomplete');
  }
  const actualHex = computeSha256Hex(fileBytes);
  if (actualHex !== expectedHex) {
    throw new BackupDamagedError('File is damaged or incomplete');
  }
  return actualHex;
}

export function generateRandomKeyfileBytes(getRandomBytes: RandomBytesFn = defaultGetRandomBytes): Uint8Array {
  return getRandomBytes(KEYFILE_RAW_LEN);
}

/**
 * Builds scrypt password material:
 * - With keyfile: utf8(NFKC(passphrase)) || 0x00 || sha256(keyfileBytes)
 * - Without keyfile: utf8(NFKC(passphrase))
 */
export function buildKeyMaterial(passphrase: string, keyfileBytes?: Uint8Array | null): Uint8Array {
  const normalizedPass = String(passphrase ?? '').normalize('NFKC');
  const passBytes = utf8Encoder.encode(normalizedPass);
  if (keyfileBytes && keyfileBytes.length > 0) {
    const keyHash = sha256(keyfileBytes);
    const sep = new Uint8Array([0x00]);
    const combined = concatBytes(passBytes, sep, keyHash);
    passBytes.fill(0);
    keyHash.fill(0);
    return combined;
  }
  return passBytes;
}

export async function deriveScryptKey(
  passphrase: string,
  salt: Uint8Array,
  spec: BackupFormatSpec = KNOWN_ENCRYPTED_FORMATS[0],
  keyfileBytes?: Uint8Array | null,
  onProgress?: (progress: number) => void
): Promise<Uint8Array> {
  const ikm = buildKeyMaterial(passphrase, keyfileBytes);
  try {
    return await scryptAsync(ikm, salt, {
      N: spec.N,
      r: spec.r,
      p: spec.p,
      dkLen: spec.dkLen,
      asyncTick: 10,
      onProgress,
    });
  } finally {
    ikm.fill(0);
  }
}

export interface EncryptInvBakOptions {
  keyfileBytes?: Uint8Array | null;
  onProgress?: (progress: number) => void;
  getRandomBytes?: RandomBytesFn;
  /** Internal test-only override to verify unknown future format rejection. */
  __testFormatVersionOverride?: number;
}

export interface EncryptInvBakResult {
  encryptedBytes: Uint8Array;
  sha256Hex: string;
}

/**
 * Encrypts a complete `{ metadata, data }` backup object into headerless binary `.invbak`:
 *   file = salt(16) | iv(12) | tag(16) | ciphertext
 *   plaintext = gzip(JSON.stringify({ app: "BG", v: 1, data: backupObject }))
 */
export async function encryptInvBak(
  backupObject: unknown,
  passphrase: string,
  options?: EncryptInvBakOptions
): Promise<EncryptInvBakResult> {
  if (!passphrase || passphrase.length < 1) {
    throw new Error('Passphrase is required to encrypt backup.');
  }
  const spec = KNOWN_ENCRYPTED_FORMATS[0];
  const rng = options?.getRandomBytes || defaultGetRandomBytes;
  const salt = rng(spec.saltLen);
  const iv = rng(spec.ivLen);

  const envelope = {
    app: BACKUP_APP_ID,
    v: options?.__testFormatVersionOverride ?? spec.v,
    data: backupObject,
  };
  const jsonBytes = utf8Encoder.encode(JSON.stringify(envelope));
  const compressed = gzipSync(jsonBytes);

  const key = await deriveScryptKey(passphrase, salt, spec, options?.keyfileBytes, options?.onProgress);
  try {
    // @noble/ciphers gcm().encrypt returns ciphertext || tag (last 16 bytes = GCM auth tag)
    const sealed = gcm(key, iv).encrypt(compressed);
    const cipherLen = sealed.length - spec.tagLen;
    const ciphertext = sealed.subarray(0, cipherLen);
    const tag = sealed.subarray(cipherLen);

    const encryptedBytes = concatBytes(salt, iv, tag, ciphertext);
    const sha256Hex = computeSha256Hex(encryptedBytes);
    return { encryptedBytes, sha256Hex };
  } finally {
    key.fill(0);
    compressed.fill(0);
  }
}

/**
 * Checks if bytes begin with `{` (after ASCII whitespace/BOM) and parse cleanly as JSON.
 */
export function tryParseLegacyPlainJsonBackup(fileBytes: Uint8Array): any | null {
  let i = 0;
  if (fileBytes.length >= 3 && fileBytes[0] === 0xef && fileBytes[1] === 0xbb && fileBytes[2] === 0xbf) {
    i = 3;
  }
  while (i < fileBytes.length && (fileBytes[i] === 0x20 || fileBytes[i] === 0x09 || fileBytes[i] === 0x0a || fileBytes[i] === 0x0d)) {
    i++;
  }
  if (i >= fileBytes.length || fileBytes[i] !== 0x7b /* '{' */) {
    return null;
  }
  try {
    const text = utf8Decoder.decode(fileBytes);
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export interface DecryptInvBakResult {
  isLegacyPlainJson: boolean;
  formatVersion: number;
  payload: any;
}

/**
 * Auto-detects plain legacy JSON vs encrypted `.invbak` (trying all known formats newest first).
 * If first non-whitespace byte is `{` and JSON.parse fails, still attempts decryption before failing.
 */
export async function decryptInvBakAuto(
  fileBytes: Uint8Array,
  options?: {
    passphrase?: string;
    keyfileBytes?: Uint8Array | null;
    onProgress?: (progress: number) => void;
  }
): Promise<DecryptInvBakResult> {
  // 1. Legacy plain-JSON fast path
  const legacyObj = tryParseLegacyPlainJsonBackup(fileBytes);
  if (legacyObj !== null) {
    return {
      isLegacyPlainJson: true,
      formatVersion: 0,
      payload: legacyObj,
    };
  }

  const passphrase = options?.passphrase ?? '';
  if (!passphrase) {
    throw new BackupDecryptError('Could not decrypt. Wrong passphrase, wrong keyfile, or damaged file.');
  }

  // 2. Trial decryption over fixed list of known encrypted formats (newest first)
  for (let idx = 0; idx < KNOWN_ENCRYPTED_FORMATS.length; idx++) {
    const spec = KNOWN_ENCRYPTED_FORMATS[idx];
    const headerLen = spec.saltLen + spec.ivLen + spec.tagLen;
    if (fileBytes.length <= headerLen) {
      continue;
    }

    const salt = fileBytes.subarray(0, spec.saltLen);
    const iv = fileBytes.subarray(spec.saltLen, spec.saltLen + spec.ivLen);
    const tag = fileBytes.subarray(spec.saltLen + spec.ivLen, headerLen);
    const ciphertext = fileBytes.subarray(headerLen);
    const sealed = concatBytes(ciphertext, tag);

    const key = await deriveScryptKey(passphrase, salt, spec, options?.keyfileBytes, options?.onProgress);
    let decryptedCompressed: Uint8Array;
    try {
      decryptedCompressed = gcm(key, iv).decrypt(sealed);
    } catch {
      continue;
    } finally {
      key.fill(0);
    }

    let envelope: any;
    try {
      const gunzipped = gunzipSync(decryptedCompressed);
      envelope = JSON.parse(utf8Decoder.decode(gunzipped));
    } catch {
      throw new BackupDecryptError('Could not decrypt. Wrong passphrase, wrong keyfile, or damaged file.');
    } finally {
      decryptedCompressed.fill(0);
    }

    if (!envelope || typeof envelope !== 'object' || envelope.app !== BACKUP_APP_ID || typeof envelope.v !== 'number') {
      throw new BackupDecryptError('Could not decrypt. Wrong passphrase, wrong keyfile, or damaged file.');
    }

    if (envelope.v > HIGHEST_KNOWN_FORMAT_VERSION) {
      throw new BackupNewerVersionError('Backup is from a newer app version');
    }

    return {
      isLegacyPlainJson: false,
      formatVersion: envelope.v,
      payload: envelope.data,
    };
  }

  throw new BackupDecryptError('Could not decrypt. Wrong passphrase, wrong keyfile, or damaged file.');
}
