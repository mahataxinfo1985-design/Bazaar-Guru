import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { buildCuratedHsnDataset, HsnMasterRecord, HSN_DATASET_VERSION, HSN_DATASET_SOURCE } from './hsnDataset';

export interface HsnValidationResult {
  valid: boolean;
  code: string;
  codeType?: 'HSN' | 'SAC';
  description?: string;
  chapter?: string;
  chapterDescription?: string;
  heading?: string | null;
  subheading?: string | null;
  tariffItem?: string | null;
  parentCode?: string | null;
  effectiveFrom?: string;
  effectiveTo?: string | null;
  isActive?: boolean;
  source?: string;
  datasetVersion?: string;
  errorCode?: 'EMPTY_CODE' | 'INVALID_FORMAT' | 'NOT_FOUND' | 'INACTIVE_CODE' | 'EFFECTIVE_DATE_MISMATCH';
  error?: string;
}

export interface HsnStatsResult {
  totalRecords: number;
  activeRecords: number;
  chaptersCount: number;
  headingsCount: number;
  subheadingsCount: number;
  tariffItemsCount: number;
  sacCount: number;
  datasetVersion: string;
  sources: string[];
  fullTariffLoaded: boolean;
  coverageNote: string;
  lastUpdated: string | null;
}

const HSN_FORMAT_REGEX = /^[0-9]{2,8}$/;
const VALID_HSN_LENGTHS = new Set([2, 4, 6, 8]);

export class HsnRepository {
  private db: DatabaseSync;
  public readonly dbPath: string;

  constructor(dbPath?: string) {
    this.dbPath = dbPath || path.join(process.cwd(), 'data', 'hsn_master.db');
    if (this.dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(this.dbPath);
    this.initSchema();
    this.seedIfEmpty();
  }

  private initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS hsn_master (
        code TEXT PRIMARY KEY,
        code_type TEXT NOT NULL CHECK (code_type IN ('HSN', 'SAC')),
        chapter TEXT NOT NULL,
        heading TEXT,
        subheading TEXT,
        tariff_item TEXT,
        description TEXT NOT NULL,
        parent_code TEXT,
        effective_from TEXT NOT NULL DEFAULT '2017-07-01',
        effective_to TEXT,
        is_active INTEGER NOT NULL DEFAULT 1,
        source TEXT NOT NULL,
        dataset_version TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_hsn_chapter ON hsn_master(chapter);
      CREATE INDEX IF NOT EXISTS idx_hsn_heading ON hsn_master(heading);
      CREATE INDEX IF NOT EXISTS idx_hsn_active ON hsn_master(is_active);
    `);
  }

  private seedIfEmpty() {
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM hsn_master').get() as { cnt: number };
    if (!row || row.cnt === 0) {
      const seed = buildCuratedHsnDataset();
      this.upsertBatch(seed);
    }
  }

  public upsertBatch(records: HsnMasterRecord[]): { insertedOrUpdated: number; errors: string[] } {
    const stmt = this.db.prepare(`
      INSERT INTO hsn_master (
        code, code_type, chapter, heading, subheading, tariff_item,
        description, parent_code, effective_from, effective_to, is_active,
        source, dataset_version, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(code) DO UPDATE SET
        code_type = excluded.code_type,
        chapter = excluded.chapter,
        heading = excluded.heading,
        subheading = excluded.subheading,
        tariff_item = excluded.tariff_item,
        description = excluded.description,
        parent_code = excluded.parent_code,
        effective_from = excluded.effective_from,
        effective_to = excluded.effective_to,
        is_active = excluded.is_active,
        source = excluded.source,
        dataset_version = excluded.dataset_version,
        updated_at = excluded.updated_at
    `);

    const now = new Date().toISOString();
    let count = 0;
    const errors: string[] = [];

    this.db.exec('BEGIN TRANSACTION');
    try {
      for (const rec of records) {
        const clean = normalizeHsnInput(rec.code);
        if (!HSN_FORMAT_REGEX.test(clean) || !VALID_HSN_LENGTHS.has(clean.length)) {
          errors.push(`Skipped malformed code "${rec.code}"`);
          continue;
        }
        const chapter = rec.chapter || clean.substring(0, 2);
        const heading = rec.heading ?? (clean.length >= 4 ? clean.substring(0, 4) : null);
        const subheading = rec.subheading ?? (clean.length >= 6 ? clean.substring(0, 6) : null);
        const tariffItem = rec.tariffItem ?? (clean.length === 8 ? clean : null);
        const codeType = rec.codeType || (chapter === '99' ? 'SAC' : 'HSN');

        stmt.run(
          clean,
          codeType,
          chapter,
          heading,
          subheading,
          tariffItem,
          rec.description.trim(),
          rec.parentCode || null,
          rec.effectiveFrom || '2017-07-01',
          rec.effectiveTo || null,
          rec.isActive ? 1 : 0,
          rec.source || HSN_DATASET_SOURCE,
          rec.datasetVersion || HSN_DATASET_VERSION,
          now
        );
        count++;
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return { insertedOrUpdated: count, errors };
  }

  public getByCode(rawCode: string): HsnMasterRecord | null {
    const clean = normalizeHsnInput(rawCode);
    if (!clean) return null;
    const row = this.db.prepare('SELECT * FROM hsn_master WHERE code = ?').get(clean) as any;
    return row ? mapRowToRecord(row) : null;
  }

  /**
   * Authoritative backend validation against database records.
   * Never validates based on numeric pattern alone.
   */
  public validateCode(rawCode: string, asOfDate?: string): HsnValidationResult {
    const clean = normalizeHsnInput(rawCode);
    if (!clean) {
      return {
        valid: false,
        code: '',
        errorCode: 'EMPTY_CODE',
        error: 'This HSN code does not exist in the HSN master. Please enter a valid HSN code.',
      };
    }

    if (!HSN_FORMAT_REGEX.test(clean) || !VALID_HSN_LENGTHS.has(clean.length)) {
      return {
        valid: false,
        code: clean,
        errorCode: 'INVALID_FORMAT',
        error: 'Invalid HSN/SAC format. Codes must be 2, 4, 6, or 8 numeric digits and exist in the HSN master.',
      };
    }

    const row = this.db.prepare('SELECT * FROM hsn_master WHERE code = ?').get(clean) as any;
    if (!row) {
      return {
        valid: false,
        code: clean,
        errorCode: 'NOT_FOUND',
        error: 'This HSN code does not exist in the HSN master. Please enter a valid HSN code.',
      };
    }

    const record = mapRowToRecord(row);
    if (!record.isActive) {
      return {
        valid: false,
        code: record.code,
        codeType: record.codeType,
        description: record.description,
        chapter: record.chapter,
        heading: record.heading,
        datasetVersion: record.datasetVersion,
        isActive: false,
        errorCode: 'INACTIVE_CODE',
        error: `HSN/SAC code ${record.code} is marked inactive in the HSN master.`,
      };
    }

    const checkDate = (asOfDate || new Date().toISOString().split('T')[0]).substring(0, 10);
    if (record.effectiveFrom && checkDate < record.effectiveFrom) {
      return {
        valid: false,
        code: record.code,
        codeType: record.codeType,
        description: record.description,
        chapter: record.chapter,
        heading: record.heading,
        effectiveFrom: record.effectiveFrom,
        effectiveTo: record.effectiveTo,
        datasetVersion: record.datasetVersion,
        errorCode: 'EFFECTIVE_DATE_MISMATCH',
        error: `HSN/SAC code ${record.code} is not effective on ${checkDate} (effective from ${record.effectiveFrom}).`,
      };
    }
    if (record.effectiveTo && checkDate > record.effectiveTo) {
      return {
        valid: false,
        code: record.code,
        codeType: record.codeType,
        description: record.description,
        chapter: record.chapter,
        heading: record.heading,
        effectiveFrom: record.effectiveFrom,
        effectiveTo: record.effectiveTo,
        datasetVersion: record.datasetVersion,
        errorCode: 'EFFECTIVE_DATE_MISMATCH',
        error: `HSN/SAC code ${record.code} expired on ${record.effectiveTo} and is invalid for ${checkDate}.`,
      };
    }

    const chapterRow = this.db
      .prepare('SELECT description FROM hsn_master WHERE code = ?')
      .get(record.chapter) as { description: string } | undefined;

    return {
      valid: true,
      code: record.code,
      codeType: record.codeType,
      description: record.description,
      chapter: record.chapter,
      chapterDescription: chapterRow?.description,
      heading: record.heading,
      subheading: record.subheading,
      tariffItem: record.tariffItem,
      parentCode: record.parentCode,
      effectiveFrom: record.effectiveFrom,
      effectiveTo: record.effectiveTo,
      isActive: record.isActive,
      source: record.source,
      datasetVersion: record.datasetVersion,
    };
  }

  public search(params: {
    q?: string;
    chapter?: string;
    heading?: string;
    codeType?: 'HSN' | 'SAC';
    includeInactive?: boolean;
    limit?: number;
  }): HsnMasterRecord[] {
    const clauses: string[] = [];
    const args: any[] = [];

    if (!params.includeInactive) {
      clauses.push('is_active = 1');
    }
    if (params.chapter) {
      clauses.push('chapter = ?');
      args.push(params.chapter.trim().padStart(2, '0'));
    }
    if (params.heading) {
      clauses.push('heading = ?');
      args.push(params.heading.trim());
    }
    if (params.codeType) {
      clauses.push('code_type = ?');
      args.push(params.codeType);
    }
    if (params.q && params.q.trim()) {
      const q = params.q.trim();
      clauses.push('(code LIKE ? OR LOWER(description) LIKE LOWER(?) OR chapter = ? OR heading = ?)');
      args.push(`${q}%`, `%${q}%`, q, q);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(Math.max(Number(params.limit) || 25, 1), 100);
    const rows = this.db
      .prepare(`SELECT * FROM hsn_master ${whereSql} ORDER BY length(code) ASC, code ASC LIMIT ?`)
      .all(...args, limit) as any[];

    return rows.map(mapRowToRecord);
  }

  public getStats(): HsnStatsResult {
    const totals = this.db
      .prepare(`
        SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) AS active_cnt,
          SUM(CASE WHEN length(code) = 2 THEN 1 ELSE 0 END) AS ch_cnt,
          SUM(CASE WHEN length(code) = 4 THEN 1 ELSE 0 END) AS hd_cnt,
          SUM(CASE WHEN length(code) = 6 THEN 1 ELSE 0 END) AS sh_cnt,
          SUM(CASE WHEN length(code) = 8 THEN 1 ELSE 0 END) AS ti_cnt,
          SUM(CASE WHEN code_type = 'SAC' THEN 1 ELSE 0 END) AS sac_cnt,
          MAX(updated_at) AS last_upd
        FROM hsn_master
      `)
      .get() as any;

    const versions = this.db
      .prepare('SELECT DISTINCT dataset_version, source FROM hsn_master')
      .all() as Array<{ dataset_version: string; source: string }>;

    const total = totals?.total || 0;
    const fullTariffLoaded = total >= 10000;

    return {
      totalRecords: total,
      activeRecords: totals?.active_cnt || 0,
      chaptersCount: totals?.ch_cnt || 0,
      headingsCount: totals?.hd_cnt || 0,
      subheadingsCount: totals?.sh_cnt || 0,
      tariffItemsCount: totals?.ti_cnt || 0,
      sacCount: totals?.sac_cnt || 0,
      datasetVersion: versions[0]?.dataset_version || HSN_DATASET_VERSION,
      sources: Array.from(new Set(versions.map(v => v.source))),
      fullTariffLoaded,
      coverageNote: fullTariffLoaded
        ? 'Comprehensive 8-digit tariff dataset loaded.'
        : 'Curated official WCO/CBIC Chapters (01-99) and core GST headings loaded. Import official CBIC 8-digit CSV via /api/hsn/import or scripts/import_hsn_dataset.ts for full 12,000+ tariff item coverage.',
      lastUpdated: totals?.last_upd || null,
    };
  }

  public close() {
    try {
      this.db.close();
    } catch {
      // ignore double-close
    }
  }
}

export function normalizeHsnInput(code: unknown): string {
  if (typeof code !== 'string' && typeof code !== 'number') return '';
  return String(code).replace(/[\s.-]+/g, '').trim();
}

function mapRowToRecord(row: any): HsnMasterRecord {
  return {
    code: row.code,
    codeType: row.code_type,
    chapter: row.chapter,
    heading: row.heading,
    subheading: row.subheading,
    tariffItem: row.tariff_item,
    description: row.description,
    parentCode: row.parent_code,
    effectiveFrom: row.effective_from,
    effectiveTo: row.effective_to,
    isActive: Boolean(row.is_active),
    source: row.source,
    datasetVersion: row.dataset_version,
  };
}

let singletonRepo: HsnRepository | null = null;
export function getHsnRepository(): HsnRepository {
  if (!singletonRepo) {
    singletonRepo = new HsnRepository(process.env.HSN_DB_PATH);
  }
  return singletonRepo;
}
