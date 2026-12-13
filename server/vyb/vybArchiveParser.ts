import fs from 'fs';
import os from 'os';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { unzipSync } from 'fflate';
import {
  VybInspectionResult,
  VybTableInspection,
  VybZipEntryInfo,
} from './vybTypes';

export const VYB_LIMITS = {
  MAX_ARCHIVE_BYTES: 50 * 1024 * 1024, // 50 MB compressed upload cap
  MAX_DECOMPRESSED_BYTES: 200 * 1024 * 1024, // 200 MB uncompressed cap
  MAX_ZIP_ENTRIES: 100,
  MAX_COMPRESSION_RATIO: 50,
  PROCESSING_TIMEOUT_MS: 30_000,
};

const SQLITE_MAGIC = 'SQLite format 3\0';
const SUPPORTED_SCHEMA_VERSIONS = new Set([111]);

export class VybSecurityError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 400) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

/**
 * Inspects ZIP Central Directory headers BEFORE decompressing any payload bytes
 * to prevent ZIP bombs and reject path traversal / excessive entry counts safely.
 */
export function preflightInspectZipDirectory(buffer: Uint8Array): VybZipEntryInfo[] {
  if (buffer.byteLength > VYB_LIMITS.MAX_ARCHIVE_BYTES) {
    throw new VybSecurityError(
      'ARCHIVE_TOO_LARGE',
      `Archive size (${buffer.byteLength} bytes) exceeds maximum limit of ${VYB_LIMITS.MAX_ARCHIVE_BYTES} bytes.`,
      413
    );
  }

  // Must start with local file header PK\x03\x04 or empty EOCD PK\x05\x06
  if (
    buffer.byteLength < 22 ||
    buffer[0] !== 0x50 ||
    buffer[1] !== 0x4b
  ) {
    throw new VybSecurityError('INVALID_ZIP', 'Uploaded file is not a valid ZIP archive.');
  }

  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);

  // Locate End of Central Directory signature (0x06054b50) scanning backwards max 65KB comment window
  const searchStart = Math.max(0, buffer.byteLength - 65_557);
  let eocdOffset = -1;
  for (let i = buffer.byteLength - 22; i >= searchStart; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new VybSecurityError('CORRUPT_ZIP', 'ZIP End of Central Directory header not found.');
  }

  const entryCount = view.getUint16(eocdOffset + 10, true);
  if (entryCount > VYB_LIMITS.MAX_ZIP_ENTRIES) {
    throw new VybSecurityError(
      'TOO_MANY_ENTRIES',
      `Archive contains ${entryCount} entries, exceeding cap of ${VYB_LIMITS.MAX_ZIP_ENTRIES}.`
    );
  }

  const cdOffset = view.getUint32(eocdOffset + 16, true);
  let cursor = cdOffset;
  let totalUncompressed = 0;
  const entries: VybZipEntryInfo[] = [];

  for (let idx = 0; idx < entryCount; idx++) {
    if (cursor + 46 > buffer.byteLength || view.getUint32(cursor, true) !== 0x02014b50) {
      throw new VybSecurityError('CORRUPT_ZIP', 'Corrupted ZIP Central Directory record.');
    }

    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);

    const nameStart = cursor + 46;
    if (nameStart + nameLen > buffer.byteLength) {
      throw new VybSecurityError('CORRUPT_ZIP', 'Truncated ZIP entry filename.');
    }

    const name = Buffer.from(buffer.subarray(nameStart, nameStart + nameLen)).toString('utf8');
    validateSafeZipPath(name);

    totalUncompressed += uncompressedSize;
    if (totalUncompressed > VYB_LIMITS.MAX_DECOMPRESSED_BYTES) {
      throw new VybSecurityError(
        'ZIP_BOMB_DETECTED',
        `Decompressed size exceeds ${VYB_LIMITS.MAX_DECOMPRESSED_BYTES} byte limit.`,
        413
      );
    }

    const ratio = compressedSize > 0 ? uncompressedSize / compressedSize : uncompressedSize;
    if (uncompressedSize > 1024 * 1024 && ratio > VYB_LIMITS.MAX_COMPRESSION_RATIO) {
      throw new VybSecurityError(
        'ZIP_BOMB_RATIO',
        `Suspicious compression ratio (${ratio.toFixed(1)}:1) in "${name}".`,
        413
      );
    }

    entries.push({
      name,
      compressedSize,
      uncompressedSize,
      compressionRatio: Number(ratio.toFixed(2)),
      isDirectory: name.endsWith('/'),
    });

    cursor = nameStart + nameLen + extraLen + commentLen;
  }

  return entries;
}

export function validateSafeZipPath(entryName: string): void {
  if (!entryName || entryName.includes('\0')) {
    throw new VybSecurityError('PATH_TRAVERSAL', 'Invalid empty or null-byte entry path in ZIP.');
  }
  const normalized = entryName.replace(/\\/g, '/');
  if (
    normalized.startsWith('/') ||
    /^[A-Za-z]:/.test(normalized) ||
    normalized.split('/').some(seg => seg === '..')
  ) {
    throw new VybSecurityError(
      'PATH_TRAVERSAL',
      `Unsafe path traversal entry detected in archive: "${entryName}"`
    );
  }
}

/**
 * Validates SQLite 16-byte magic header before opening.
 */
export function verifySqliteMagic(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 100) return false;
  const header = Buffer.from(bytes.subarray(0, 16)).toString('ascii');
  return header === SQLITE_MAGIC;
}

/**
 * Safely extracts .vyp from .vyb ZIP bytes into an isolated temp directory,
 * opens SQLite in strictly read-only mode, runs integrity/schema/FK checks,
 * and invokes callback(db, inspection) while guaranteeing cleanup.
 */
export async function openVybReadOnly<T>(
  archiveBuffer: Buffer | Uint8Array,
  handler: (db: DatabaseSync, inspection: VybInspectionResult) => Promise<T> | T
): Promise<T> {
  const bytes = archiveBuffer instanceof Uint8Array ? archiveBuffer : new Uint8Array(archiveBuffer);
  const startMs = Date.now();
  const cdEntries = preflightInspectZipDirectory(bytes);

  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(bytes);
  } catch (err: any) {
    throw new VybSecurityError('CORRUPT_ZIP', `Failed to decompress ZIP archive: ${err?.message || 'Unknown error'}`);
  }

  const keys = Object.keys(unzipped);
  if (keys.length > VYB_LIMITS.MAX_ZIP_ENTRIES) {
    throw new VybSecurityError('TOO_MANY_ENTRIES', 'ZIP contains too many entries.');
  }

  let totalDecompressed = 0;
  for (const k of keys) {
    validateSafeZipPath(k);
    totalDecompressed += unzipped[k].byteLength;
    if (totalDecompressed > VYB_LIMITS.MAX_DECOMPRESSED_BYTES) {
      throw new VybSecurityError('ZIP_BOMB_DETECTED', 'Decompressed payload exceeds safety threshold.', 413);
    }
  }

  const hasHtmlDirectory = keys.some(k => k === 'Html/' || k.startsWith('Html/'));
  const vypCandidates = keys.filter(k => k.toLowerCase().endsWith('.vyp') && !k.endsWith('/'));
  if (vypCandidates.length === 0) {
    throw new VybSecurityError(
      'MISSING_VYP',
      'Archive does not contain an internal .vyp SQLite database file.'
    );
  }
  const vypEntryName = vypCandidates[0];
  const vypBytes = unzipped[vypEntryName];

  if (!verifySqliteMagic(vypBytes)) {
    throw new VybSecurityError(
      'INVALID_SQLITE',
      `Internal file "${vypEntryName}" is not a valid SQLite 3 database.`
    );
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bazaarguru-vyb-'));
  const safeBaseName = path.basename(vypEntryName).replace(/[^a-zA-Z0-9._-]/g, '_');
  const tmpVypPath = path.join(tmpDir, safeBaseName);

  let db: DatabaseSync | null = null;
  try {
    fs.writeFileSync(tmpVypPath, vypBytes);
    db = new DatabaseSync(tmpVypPath, { readOnly: true });
    db.exec('PRAGMA query_only = ON;');

    const userVersion = Number((db.prepare('PRAGMA user_version').get() as any)?.user_version ?? 0);
    const schemaVersion = Number((db.prepare('PRAGMA schema_version').get() as any)?.schema_version ?? 0);
    const pageSize = Number((db.prepare('PRAGMA page_size').get() as any)?.page_size ?? 4096);
    const encoding = String((db.prepare('PRAGMA encoding').get() as any)?.encoding ?? 'UTF-8');
    const integrityRow = db.prepare('PRAGMA integrity_check').get() as any;
    const integrityCheck = String(integrityRow?.integrity_check ?? 'unknown');

    if (integrityCheck.toLowerCase() !== 'ok') {
      throw new VybSecurityError('CORRUPT_SQLITE', `SQLite integrity check failed: ${integrityCheck}`);
    }

    const fkViolations = db.prepare('PRAGMA foreign_key_check').all().length;
    const masterObjects = db
      .prepare('SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name')
      .all() as Array<{ type: string; name: string; tbl_name: string; sql: string | null }>;

    const tableRows = masterObjects.filter(o => o.type === 'table');
    const views = masterObjects.filter(o => o.type === 'view').map(o => o.name);
    const indexCount = masterObjects.filter(o => o.type === 'index').length;
    const triggerCount = masterObjects.filter(o => o.type === 'trigger').length;

    const tables: VybTableInspection[] = [];
    for (const t of tableRows) {
      if (Date.now() - startMs > VYB_LIMITS.PROCESSING_TIMEOUT_MS) {
        throw new VybSecurityError('TIMEOUT', 'VYB inspection timed out.');
      }
      const escapedName = t.name.replace(/"/g, '""');
      const cols = db.prepare(`PRAGMA table_info("${escapedName}")`).all() as any[];
      const fks = db.prepare(`PRAGMA foreign_key_list("${escapedName}")`).all() as any[];

      let rowCount = 0;
      try {
        // Virtual tables like fts_segdir might be internal, skip errors gracefully
        const cntRow = db.prepare(`SELECT COUNT(*) AS cnt FROM "${escapedName}"`).get() as { cnt: number };
        rowCount = Number(cntRow?.cnt ?? 0);
      } catch {
        rowCount = 0;
      }

      tables.push({
        name: t.name,
        rowCount,
        columns: cols.map(c => ({
          cid: Number(c.cid),
          name: String(c.name),
          type: String(c.type || ''),
          notnull: Boolean(c.notnull),
          defaultValue: c.dflt_value,
          pk: Boolean(c.pk),
        })),
        foreignKeys: fks.map(f => ({
          id: Number(f.id),
          seq: Number(f.seq),
          table: String(f.table),
          from: String(f.from),
          to: String(f.to),
        })),
      });
    }

    let appVersion: string | null = null;
    let declaredDbVersion: string | null = null;
    if (tables.some(t => t.name === 'ops_logs')) {
      const ops = db.prepare('SELECT app_version, db_version FROM ops_logs ORDER BY id DESC LIMIT 1').get() as any;
      if (ops) {
        appVersion = ops.app_version ?? null;
        declaredDbVersion = ops.db_version ?? null;
      }
    }

    const warnings: string[] = [];
    if (!hasHtmlDirectory) {
      warnings.push('Archive omits optional "Html/" directory entry; continuing with internal SQLite database.');
    }
    if (fkViolations > 0) {
      warnings.push(`Source database contains ${fkViolations} foreign key constraint mismatch(es).`);
    }

    const inspection: VybInspectionResult = {
      valid: true,
      fileSizeBytes: bytes.byteLength,
      hasHtmlDirectory,
      vypFilename: vypEntryName,
      zipEntries: cdEntries,
      sqliteMeta: {
        userVersion,
        schemaVersion,
        pageSize,
        encoding,
        integrityCheck,
        foreignKeyViolations: fkViolations,
        appVersion,
        declaredDbVersion,
      },
      objectCounts: {
        total: masterObjects.length,
        tables: tableRows.length,
        views: views.length,
        indexes: indexCount,
        triggers: triggerCount,
      },
      tables,
      views,
      supportedSchemaVersion: SUPPORTED_SCHEMA_VERSIONS.has(userVersion),
      warnings,
      errors: [],
    };

    return await handler(db, inspection);
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore close error
      }
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
}
