import fs from 'fs';
import path from 'path';
import {
  parseHsnSacWorkbook,
  EXPECTED_HSN_COUNT,
  EXPECTED_SAC_COUNT,
  SheetQualityWarning,
} from './hsnSacWorkbookParser';
import { resolveDefaultWorkbookPath } from './supabaseHsnImporter';
import { getSupabaseAdmin } from '../lib/supabaseAdmin';

export interface HsnEntry {
  code: string;
  description: string | null;
  codeLength: number;
  sourceSheet: string;
  sourceVersion: string;
  isActive: boolean;
  effectiveFrom?: string;
  effectiveTo?: string | null;
}

export interface SacEntry {
  code: string;
  description: string;
  codeLength: number;
  sourceSheet: string;
  sourceVersion: string;
  isActive: boolean;
  effectiveFrom?: string;
  effectiveTo?: string | null;
}

export interface HsnMasterRecord {
  code: string;
  codeType: 'HSN' | 'SAC';
  chapter: string;
  heading: string | null;
  subheading: string | null;
  tariffItem: string | null;
  description: string | null;
  parentCode: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  isActive: boolean;
  source: string;
  datasetVersion: string;
}

export interface HsnValidationResult {
  valid: boolean;
  code: string;
  codeType?: 'HSN' | 'SAC';
  classification?: 'goods' | 'service';
  description?: string | null;
  chapter?: string;
  chapterDescription?: string | null;
  heading?: string | null;
  subheading?: string | null;
  tariffItem?: string | null;
  parentCode?: string | null;
  effectiveFrom?: string;
  effectiveTo?: string | null;
  isActive?: boolean;
  source?: string;
  datasetVersion?: string;
  errorCode?:
    | 'EMPTY_CODE'
    | 'INVALID_FORMAT'
    | 'NOT_FOUND'
    | 'INACTIVE_CODE'
    | 'EFFECTIVE_DATE_MISMATCH'
    | 'CLASSIFICATION_MISMATCH';
  error?: string;
}

export interface PaginatedSearchResult {
  results: HsnMasterRecord[];
  total: number;
  limit: number;
  offset: number;
}

export interface HsnStatsResult {
  totalRecords: number;
  hsnCount: number;
  sacCount: number;
  activeRecords: number;
  chaptersCount: number;
  headingsCount: number;
  subheadingsCount: number;
  tariffItemsCount: number;
  datasetVersion: string;
  fileChecksum?: string;
  sources: string[];
  fullTariffLoaded: boolean;
  expectedHsnCount: number;
  expectedSacCount: number;
  warningsCount: number;
  coverageNote: string;
  lastUpdated: string | null;
}

/**
 * Trims ONLY accidental surrounding whitespace while preserving leading zeros
 * and internal spaces (such as observed HSN codes "2307 00" and "2514 00").
 */
export function normalizeHsnInput(code: unknown): string {
  if (typeof code !== 'string' && typeof code !== 'number') return '';
  return String(code).trim();
}

function isSyntaxPlausibleForMaster(code: string): boolean {
  // Rejects empty, single-char, length-3 (not in HSN or SAC standard), or non-alphanumeric symbols
  if (!code || code.length < 2 || code.length > 10 || code.length === 3) return false;
  return /^[0-9][0-9 ]{1,9}$/.test(code);
}

function toLegacyMasterRecord(
  entry: HsnEntry | SacEntry,
  codeType: 'HSN' | 'SAC'
): HsnMasterRecord {
  const clean = entry.code;
  const chapter = clean.substring(0, 2);
  const heading = clean.length >= 4 ? clean.substring(0, 4) : null;
  const subheading = clean.length >= 6 ? clean.substring(0, 6) : null;
  const tariffItem = clean.length >= 8 ? clean : null;
  let parentCode: string | null = null;
  if (clean.length >= 8) parentCode = clean.substring(0, 6);
  else if (clean.length >= 6) parentCode = clean.substring(0, 4);
  else if (clean.length >= 4) parentCode = chapter;

  return {
    code: entry.code,
    codeType,
    chapter,
    heading,
    subheading,
    tariffItem,
    description: entry.description,
    parentCode,
    effectiveFrom: entry.effectiveFrom || '2017-07-01',
    effectiveTo: entry.effectiveTo ?? null,
    isActive: entry.isActive,
    source: entry.sourceSheet,
    datasetVersion: entry.sourceVersion,
  };
}

function isSupabaseConfigured(): boolean {
  return Boolean(
    (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL) &&
      (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY)
  );
}

export class HsnRepository {
  private hsnMap = new Map<string, HsnEntry>();
  private sacMap = new Map<string, SacEntry>();
  private datasetVersion = 'HSN_SAC.xlsx';
  private fileChecksum: string | undefined;
  private warnings: SheetQualityWarning[] = [];
  private lastUpdated: string | null = null;
  private supabaseAvailable: boolean | null = null;
  private supabaseHasRows: boolean | null = null;
  public readonly isolatedMode: boolean;

  constructor(optionsOrPath?: string | { workbookPath?: string | null; isolated?: boolean }) {
    const isStringArg = typeof optionsOrPath === 'string';
    this.isolatedMode =
      optionsOrPath === ':memory:' ||
      (typeof optionsOrPath === 'object' && optionsOrPath?.isolated === true) ||
      (isStringArg && path.basename(optionsOrPath).endsWith('.db'));

    const explicitWorkbookPath =
      typeof optionsOrPath === 'object' ? optionsOrPath?.workbookPath : undefined;

    if (explicitWorkbookPath && fs.existsSync(explicitWorkbookPath)) {
      this.loadFromWorkbook(explicitWorkbookPath);
    } else if (!this.isolatedMode || isStringArg) {
      // Load authoritative workbook in memory unless caller requested strict empty isolated store
      const defaultPath = resolveDefaultWorkbookPath();
      if (defaultPath && optionsOrPath !== ':memory:') {
        this.loadFromWorkbook(defaultPath);
      }
    }
  }

  public loadFromWorkbook(workbookInput: string | Buffer, sourceFilename?: string): void {
    const parsed = parseHsnSacWorkbook(workbookInput, { sourceFilename });
    this.hsnMap.clear();
    this.sacMap.clear();
    for (const r of parsed.hsnRecords) {
      this.hsnMap.set(r.hsnCode, {
        code: r.hsnCode,
        description: r.description,
        codeLength: r.codeLength,
        sourceSheet: r.sourceSheet,
        sourceVersion: r.sourceVersion,
        isActive: r.isActive,
      });
    }
    for (const r of parsed.sacRecords) {
      this.sacMap.set(r.sacCode, {
        code: r.sacCode,
        description: r.description,
        codeLength: r.codeLength,
        sourceSheet: r.sourceSheet,
        sourceVersion: r.sourceVersion,
        isActive: r.isActive,
      });
    }
    this.datasetVersion = parsed.datasetVersion;
    this.fileChecksum = parsed.fileChecksum;
    this.warnings = parsed.warnings;
    this.lastUpdated = parsed.parsedAt;
  }

  public upsertBatch(records: HsnMasterRecord[]): { insertedOrUpdated: number; errors: string[] } {
    const now = new Date().toISOString();
    let count = 0;
    const errors: string[] = [];

    for (const rec of records) {
      const clean = normalizeHsnInput(rec.code);
      if (!isSyntaxPlausibleForMaster(clean) && !this.hsnMap.has(clean) && !this.sacMap.has(clean)) {
        errors.push(`Skipped malformed code "${rec.code}"`);
        continue;
      }

      const codeType = rec.codeType || (clean.startsWith('99') ? 'SAC' : 'HSN');
      if (codeType === 'SAC') {
        if (!rec.description || !String(rec.description).trim()) {
          errors.push(`Skipped SAC "${clean}": missing description`);
          continue;
        }
        this.sacMap.set(clean, {
          code: clean,
          description: String(rec.description).trim(),
          codeLength: clean.length,
          sourceSheet: rec.source || 'SAC_MSTR',
          sourceVersion: rec.datasetVersion || this.datasetVersion,
          isActive: rec.isActive !== false,
          effectiveFrom: rec.effectiveFrom,
          effectiveTo: rec.effectiveTo,
        });
      } else {
        this.hsnMap.set(clean, {
          code: clean,
          description: rec.description !== null && rec.description !== undefined ? String(rec.description).trim() : null,
          codeLength: clean.length,
          sourceSheet: rec.source || 'HSN_MSTR',
          sourceVersion: rec.datasetVersion || this.datasetVersion,
          isActive: rec.isActive !== false,
          effectiveFrom: rec.effectiveFrom,
          effectiveTo: rec.effectiveTo,
        });
      }
      count++;
    }
    this.lastUpdated = now;
    return { insertedOrUpdated: count, errors };
  }

  // --------------------------------------------------------------------------
  // Exact-match Lookup & Validation (Strict HSN vs SAC separation)
  // --------------------------------------------------------------------------

  public getHSNDetails(code: string): HsnMasterRecord | null {
    const clean = normalizeHsnInput(code);
    if (!clean) return null;
    const entry = this.hsnMap.get(clean);
    return entry ? toLegacyMasterRecord(entry, 'HSN') : null;
  }

  public getSACDetails(code: string): HsnMasterRecord | null {
    const clean = normalizeHsnInput(code);
    if (!clean) return null;
    const entry = this.sacMap.get(clean);
    return entry ? toLegacyMasterRecord(entry, 'SAC') : null;
  }

  public getByCode(rawCode: string): HsnMasterRecord | null {
    return this.getHSNDetails(rawCode) || this.getSACDetails(rawCode);
  }

  public validateHSNCode(rawCode: string, asOfDate?: string): HsnValidationResult {
    const clean = normalizeHsnInput(rawCode);
    if (!clean) {
      return {
        valid: false,
        code: '',
        errorCode: 'EMPTY_CODE',
        error: 'This HSN code does not exist in the HSN master. Please enter a valid HSN code.',
      };
    }

    const entry = this.hsnMap.get(clean);
    if (!entry) {
      // Never accept SAC as HSN, and never fall back to shorter prefix codes
      if (this.sacMap.has(clean)) {
        return {
          valid: false,
          code: clean,
          classification: 'goods',
          errorCode: 'CLASSIFICATION_MISMATCH',
          error: `Code ${clean} is a SAC service code, not an HSN goods code. Select an HSN code for goods.`,
        };
      }
      if (!isSyntaxPlausibleForMaster(clean)) {
        return {
          valid: false,
          code: clean,
          errorCode: 'INVALID_FORMAT',
          error: 'Invalid HSN format. Enter an exact HSN code present in the HSN master.',
        };
      }
      return {
        valid: false,
        code: clean,
        errorCode: 'NOT_FOUND',
        error: `This HSN code ("${clean}") does not exist in the HSN master.`,
      };
    }

    return this.evaluateEntryLifecycle(entry, 'HSN', asOfDate);
  }

  public validateSACCode(rawCode: string, asOfDate?: string): HsnValidationResult {
    const clean = normalizeHsnInput(rawCode);
    if (!clean) {
      return {
        valid: false,
        code: '',
        errorCode: 'EMPTY_CODE',
        error: 'SAC code is required for service items.',
      };
    }

    const entry = this.sacMap.get(clean);
    if (!entry) {
      if (this.hsnMap.has(clean)) {
        return {
          valid: false,
          code: clean,
          classification: 'service',
          errorCode: 'CLASSIFICATION_MISMATCH',
          error: `Code ${clean} is an HSN goods code, not a SAC service code. Select a SAC code for services.`,
        };
      }
      if (!isSyntaxPlausibleForMaster(clean)) {
        return {
          valid: false,
          code: clean,
          errorCode: 'INVALID_FORMAT',
          error: 'Invalid SAC format. Enter an exact SAC code present in the SAC master.',
        };
      }
      return {
        valid: false,
        code: clean,
        errorCode: 'NOT_FOUND',
        error: `This SAC code ("${clean}") does not exist in the SAC master.`,
      };
    }

    return this.evaluateEntryLifecycle(entry, 'SAC', asOfDate);
  }

  /**
   * Validates goods vs services strictly:
   * - goods -> hsnCode valid in hsn_master, sacCode empty
   * - service -> sacCode valid in sac_master, hsnCode empty
   */
  public validateItemClassification(params: {
    itemType?: string | null;
    hsnCode?: string | null;
    sacCode?: string | null;
    asOfDate?: string;
  }): HsnValidationResult {
    const rawType = (params.itemType || 'goods').toLowerCase().trim();
    const isService = rawType === 'service';
    const hsn = normalizeHsnInput(params.hsnCode);
    const sac = normalizeHsnInput(params.sacCode);

    if (hsn && sac) {
      return {
        valid: false,
        code: isService ? sac : hsn,
        errorCode: 'CLASSIFICATION_MISMATCH',
        error: 'Goods (HSN) and Service (SAC) classifications cannot both be populated simultaneously.',
      };
    }

    if (isService) {
      if (hsn) {
        return {
          valid: false,
          code: hsn,
          classification: 'service',
          errorCode: 'CLASSIFICATION_MISMATCH',
          error: `Service items must use a SAC code, not HSN code "${hsn}".`,
        };
      }
      return this.validateSACCode(sac, params.asOfDate);
    }

    if (sac) {
      return {
        valid: false,
        code: sac,
        classification: 'goods',
        errorCode: 'CLASSIFICATION_MISMATCH',
        error: `Goods items must use an HSN code, not SAC code "${sac}".`,
      };
    }
    return this.validateHSNCode(hsn, params.asOfDate);
  }

  /**
   * General validation helper that checks exact membership across hsn_master or sac_master
   * when caller does not specify goods vs service. Still never truncates or swaps.
   */
  public validateCode(rawCode: string, asOfDate?: string): HsnValidationResult {
    const clean = normalizeHsnInput(rawCode);
    if (!clean) {
      return {
        valid: false,
        code: '',
        errorCode: 'EMPTY_CODE',
        error: 'This HSN/SAC code does not exist in the master dataset.',
      };
    }
    if (this.hsnMap.has(clean)) {
      return this.validateHSNCode(clean, asOfDate);
    }
    if (this.sacMap.has(clean)) {
      return this.validateSACCode(clean, asOfDate);
    }
    if (!isSyntaxPlausibleForMaster(clean)) {
      return {
        valid: false,
        code: clean,
        errorCode: 'INVALID_FORMAT',
        error: 'Invalid HSN/SAC format. Enter an exact code present in the HSN or SAC master.',
      };
    }
    return {
      valid: false,
      code: clean,
      errorCode: 'NOT_FOUND',
      error: 'This HSN/SAC code does not exist in the HSN or SAC master.',
    };
  }

  private evaluateEntryLifecycle(
    entry: HsnEntry | SacEntry,
    codeType: 'HSN' | 'SAC',
    asOfDate?: string
  ): HsnValidationResult {
    const record = toLegacyMasterRecord(entry, codeType);
    if (!record.isActive) {
      return {
        valid: false,
        code: record.code,
        codeType,
        classification: codeType === 'SAC' ? 'service' : 'goods',
        description: record.description,
        chapter: record.chapter,
        heading: record.heading,
        datasetVersion: record.datasetVersion,
        isActive: false,
        errorCode: 'INACTIVE_CODE',
        error: `${codeType} code ${record.code} is marked inactive in the master table.`,
      };
    }

    const checkDate = (asOfDate || new Date().toISOString().split('T')[0]).substring(0, 10);
    if (record.effectiveFrom && checkDate < record.effectiveFrom) {
      return {
        valid: false,
        code: record.code,
        codeType,
        description: record.description,
        chapter: record.chapter,
        heading: record.heading,
        effectiveFrom: record.effectiveFrom,
        effectiveTo: record.effectiveTo,
        datasetVersion: record.datasetVersion,
        errorCode: 'EFFECTIVE_DATE_MISMATCH',
        error: `${codeType} code ${record.code} is not effective on ${checkDate} (effective from ${record.effectiveFrom}).`,
      };
    }
    if (record.effectiveTo && checkDate > record.effectiveTo) {
      return {
        valid: false,
        code: record.code,
        codeType,
        description: record.description,
        chapter: record.chapter,
        heading: record.heading,
        effectiveFrom: record.effectiveFrom,
        effectiveTo: record.effectiveTo,
        datasetVersion: record.datasetVersion,
        errorCode: 'EFFECTIVE_DATE_MISMATCH',
        error: `${codeType} code ${record.code} expired on ${record.effectiveTo}.`,
      };
    }

    const chapterEntry = codeType === 'HSN' ? this.hsnMap.get(record.chapter) : this.sacMap.get(record.chapter);

    return {
      valid: true,
      code: record.code,
      codeType,
      classification: codeType === 'SAC' ? 'service' : 'goods',
      description: record.description,
      chapter: record.chapter,
      chapterDescription: chapterEntry?.description ?? null,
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

  // --------------------------------------------------------------------------
  // Paginated Search Helpers
  // --------------------------------------------------------------------------

  public searchHSNCodes(
    query?: string,
    options?: { chapter?: string; heading?: string; includeInactive?: boolean; limit?: number; offset?: number }
  ): PaginatedSearchResult {
    return this.searchInternal(this.hsnMap, 'HSN', { q: query, ...options });
  }

  public searchSACCodes(
    query?: string,
    options?: { includeInactive?: boolean; limit?: number; offset?: number }
  ): PaginatedSearchResult {
    return this.searchInternal(this.sacMap, 'SAC', { q: query, ...options });
  }

  public search(params: {
    q?: string;
    chapter?: string;
    heading?: string;
    codeType?: 'HSN' | 'SAC';
    includeInactive?: boolean;
    limit?: number;
    offset?: number;
  }): HsnMasterRecord[] {
    if (params.codeType === 'SAC') {
      return this.searchSACCodes(params.q, params).results;
    }
    if (params.codeType === 'HSN') {
      return this.searchHSNCodes(params.q, params).results;
    }
    const hsnRes = this.searchHSNCodes(params.q, params).results;
    const limit = Math.min(Math.max(Number(params.limit) || 25, 1), 50);
    if (hsnRes.length >= limit) return hsnRes.slice(0, limit);
    const sacRes = this.searchSACCodes(params.q, { ...params, limit: limit - hsnRes.length }).results;
    return [...hsnRes, ...sacRes];
  }

  private searchInternal(
    sourceMap: Map<string, HsnEntry | SacEntry>,
    codeType: 'HSN' | 'SAC',
    params: {
      q?: string;
      chapter?: string;
      heading?: string;
      includeInactive?: boolean;
      limit?: number;
      offset?: number;
    }
  ): PaginatedSearchResult {
    const q = (params.q || '').trim();
    const qLower = q.toLowerCase();
    const chapterFilter = params.chapter ? params.chapter.trim().padStart(2, '0') : undefined;
    const headingFilter = params.heading ? params.heading.trim() : undefined;
    const limit = Math.min(Math.max(Number(params.limit) || 20, 1), 50);
    const offset = Math.max(Number(params.offset) || 0, 0);

    const exact: HsnMasterRecord[] = [];
    const prefix: HsnMasterRecord[] = [];
    const descMatches: HsnMasterRecord[] = [];

    for (const entry of sourceMap.values()) {
      if (!params.includeInactive && !entry.isActive) continue;
      if (chapterFilter && !entry.code.startsWith(chapterFilter)) continue;
      if (headingFilter && !entry.code.startsWith(headingFilter)) continue;

      if (!q) {
        prefix.push(toLegacyMasterRecord(entry, codeType));
        continue;
      }

      if (entry.code === q) {
        exact.push(toLegacyMasterRecord(entry, codeType));
      } else if (entry.code.startsWith(q)) {
        prefix.push(toLegacyMasterRecord(entry, codeType));
      } else if (entry.description && entry.description.toLowerCase().includes(qLower)) {
        descMatches.push(toLegacyMasterRecord(entry, codeType));
      }
    }

    const sortByCode = (a: HsnMasterRecord, b: HsnMasterRecord) =>
      a.code.length - b.code.length || a.code.localeCompare(b.code);

    prefix.sort(sortByCode);
    descMatches.sort(sortByCode);

    const all = [...exact, ...prefix, ...descMatches];
    return {
      results: all.slice(offset, offset + limit),
      total: all.length,
      limit,
      offset,
    };
  }

  // --------------------------------------------------------------------------
  // Async Supabase-backed Query Layer (Authoritative PostgreSQL when deployed)
  // --------------------------------------------------------------------------

  private async tryQuerySupabase<T>(fn: () => Promise<T | null>): Promise<T | null> {
    if (this.isolatedMode || this.supabaseAvailable === false || !isSupabaseConfigured()) {
      return null;
    }
    try {
      const res = await fn();
      return res;
    } catch {
      return null;
    }
  }

  public async getHSNDetailsAsync(code: string): Promise<HsnMasterRecord | null> {
    const clean = normalizeHsnInput(code);
    if (!clean) return null;

    const dbRes = await this.tryQuerySupabase(async () => {
      const admin = getSupabaseAdmin();
      const { data, error } = await admin
        .from('hsn_master')
        .select('hsn_code, description, code_length, source_sheet, source_version, is_active')
        .eq('hsn_code', clean)
        .maybeSingle();
      if (error) {
        if (error.code === 'PGRST205' || error.code === '42501') this.supabaseAvailable = false;
        return null;
      }
      this.supabaseAvailable = true;
      if (!data) {
        if (this.supabaseHasRows === null) {
          const { data: anyRow } = await admin.from('hsn_master').select('hsn_code').limit(1);
          this.supabaseHasRows = Boolean(anyRow && anyRow.length > 0);
        }
        return null;
      }
      this.supabaseHasRows = true;
      return toLegacyMasterRecord(
        {
          code: data.hsn_code,
          description: data.description,
          codeLength: data.code_length,
          sourceSheet: data.source_sheet,
          sourceVersion: data.source_version,
          isActive: data.is_active,
        },
        'HSN'
      );
    });

    if (dbRes) return dbRes;
    if (this.supabaseAvailable === true && this.supabaseHasRows === true) return null;
    return this.getHSNDetails(clean);
  }

  public async getSACDetailsAsync(code: string): Promise<HsnMasterRecord | null> {
    const clean = normalizeHsnInput(code);
    if (!clean) return null;

    const dbRes = await this.tryQuerySupabase(async () => {
      const admin = getSupabaseAdmin();
      const { data, error } = await admin
        .from('sac_master')
        .select('sac_code, description, code_length, source_sheet, source_version, is_active')
        .eq('sac_code', clean)
        .maybeSingle();
      if (error) {
        if (error.code === 'PGRST205' || error.code === '42501') this.supabaseAvailable = false;
        return null;
      }
      this.supabaseAvailable = true;
      if (!data) {
        if (this.supabaseHasRows === null) {
          const { data: anyRow } = await admin.from('sac_master').select('sac_code').limit(1);
          this.supabaseHasRows = Boolean(anyRow && anyRow.length > 0);
        }
        return null;
      }
      this.supabaseHasRows = true;
      return toLegacyMasterRecord(
        {
          code: data.sac_code,
          description: data.description,
          codeLength: data.code_length,
          sourceSheet: data.source_sheet,
          sourceVersion: data.source_version,
          isActive: data.is_active,
        },
        'SAC'
      );
    });

    if (dbRes) return dbRes;
    if (this.supabaseAvailable === true && this.supabaseHasRows === true) return null;
    return this.getSACDetails(clean);
  }

  public getStats(): HsnStatsResult {
    let activeCount = 0;
    let chapters = 0;
    let headings = 0;
    let subheadings = 0;
    let tariffItems = 0;

    for (const e of this.hsnMap.values()) {
      if (e.isActive) activeCount++;
      if (e.codeLength === 2) chapters++;
      else if (e.codeLength === 4) headings++;
      else if (e.codeLength === 6) subheadings++;
      else if (e.codeLength >= 8) tariffItems++;
    }
    for (const e of this.sacMap.values()) {
      if (e.isActive) activeCount++;
    }

    const totalRecords = this.hsnMap.size + this.sacMap.size;
    const fullTariffLoaded = this.hsnMap.size >= EXPECTED_HSN_COUNT && this.sacMap.size >= EXPECTED_SAC_COUNT;

    return {
      totalRecords,
      hsnCount: this.hsnMap.size,
      sacCount: this.sacMap.size,
      activeRecords: activeCount,
      chaptersCount: chapters,
      headingsCount: headings,
      subheadingsCount: subheadings,
      tariffItemsCount: tariffItems,
      datasetVersion: this.datasetVersion,
      fileChecksum: this.fileChecksum,
      sources: ['HSN_MSTR', 'SAC_MSTR'],
      fullTariffLoaded,
      expectedHsnCount: EXPECTED_HSN_COUNT,
      expectedSacCount: EXPECTED_SAC_COUNT,
      warningsCount: this.warnings.length,
      coverageNote: fullTariffLoaded
        ? `Authoritative HSN_SAC.xlsx loaded (${this.hsnMap.size} HSN + ${this.sacMap.size} SAC).`
        : 'Partial or test HSN/SAC fixture loaded.',
      lastUpdated: this.lastUpdated,
    };
  }

  public close() {
    // No persistent local database handle to close
  }
}

let singletonRepo: HsnRepository | null = null;
export function getHsnRepository(): HsnRepository {
  if (!singletonRepo) {
    singletonRepo = new HsnRepository();
  }
  return singletonRepo;
}

// Standalone reusable validation & lookup service functions
export const validateHSNCode = (code: string, asOfDate?: string) =>
  getHsnRepository().validateHSNCode(code, asOfDate);

export const validateSACCode = (code: string, asOfDate?: string) =>
  getHsnRepository().validateSACCode(code, asOfDate);

export const getHSNDetails = (code: string) =>
  getHsnRepository().getHSNDetails(code);

export const getSACDetails = (code: string) =>
  getHsnRepository().getSACDetails(code);

export const searchHSNCodes = (
  query?: string,
  options?: { chapter?: string; heading?: string; includeInactive?: boolean; limit?: number; offset?: number }
) => getHsnRepository().searchHSNCodes(query, options);

export const searchSACCodes = (
  query?: string,
  options?: { includeInactive?: boolean; limit?: number; offset?: number }
) => getHsnRepository().searchSACCodes(query, options);
