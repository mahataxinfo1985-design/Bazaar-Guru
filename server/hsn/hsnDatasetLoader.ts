import { HsnMasterRecord } from './hsnRepository';
import { HsnRepository, normalizeHsnInput } from './hsnRepository';

export const HSN_DATASET_VERSION = 'HSN_SAC.xlsx';

export interface DatasetLoadResult {
  datasetVersion: string;
  source: string;
  parsedCount: number;
  insertedOrUpdated: number;
  skippedCount: number;
  errors: string[];
}

/**
 * Parses CSV lines (code, description, optional code_type, effective_from, effective_to, is_active)
 * or JSON array of objects into normalized HsnMasterRecord[].
 */
export function parseHsnDatasetPayload(
  rawContent: string,
  format: 'csv' | 'json',
  options?: { source?: string; datasetVersion?: string; effectiveFrom?: string }
): { records: HsnMasterRecord[]; errors: string[] } {
  const source = options?.source || 'CBIC_IMPORTED_DATASET';
  const datasetVersion = options?.datasetVersion || HSN_DATASET_VERSION;
  const defaultEffectiveFrom = options?.effectiveFrom || '2017-07-01';
  const records: HsnMasterRecord[] = [];
  const errors: string[] = [];

  if (format === 'json') {
    let parsed: any;
    try {
      parsed = JSON.parse(rawContent);
    } catch (e: any) {
      return { records: [], errors: [`Invalid JSON payload: ${e.message}`] };
    }
    const list = Array.isArray(parsed) ? parsed : parsed?.records || parsed?.data;
    if (!Array.isArray(list)) {
      return { records: [], errors: ['JSON dataset must be an array or object with "records" array.'] };
    }
    list.forEach((row: any, idx: number) => {
      const clean = normalizeHsnInput(row.code ?? row.hsn ?? row.hsnCode ?? row.sacCode);
      const desc = String(row.description ?? row.desc ?? '').trim();
      if (!clean) {
        errors.push(`Row ${idx + 1}: missing code.`);
        return;
      }
      records.push(
        buildHierarchyRecord(clean, desc, {
          codeType: row.codeType || row.code_type,
          effectiveFrom: row.effectiveFrom || row.effective_from || defaultEffectiveFrom,
          effectiveTo: row.effectiveTo || row.effective_to || null,
          isActive:
            row.isActive !== undefined
              ? Boolean(row.isActive)
              : row.is_active !== undefined
              ? Boolean(row.is_active)
              : true,
          source: row.source || source,
          datasetVersion: row.datasetVersion || row.dataset_version || datasetVersion,
        })
      );
    });
    return { records, errors };
  }

  const lines = rawContent.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) {
    return { records: [], errors: ['CSV dataset requires a header row and at least one data row.'] };
  }

  const headers = splitCsvLine(lines[0]).map((h) => h.toLowerCase().replace(/[\s_-]+/g, ''));
  const codeIdx = headers.findIndex((h) => h === 'code' || h === 'hsncode' || h === 'hsn' || h === 'sac' || h === 'hsncd' || h === 'saccd');
  const descIdx = headers.findIndex((h) => h === 'description' || h === 'desc' || h === 'hsndescription' || h === 'sacdescription');
  const typeIdx = headers.findIndex((h) => h === 'type' || h === 'codetype');
  const effFromIdx = headers.findIndex((h) => h === 'effectivefrom');
  const effToIdx = headers.findIndex((h) => h === 'effectiveto');
  const activeIdx = headers.findIndex((h) => h === 'isactive' || h === 'active' || h === 'status');

  if (codeIdx === -1 || descIdx === -1) {
    return { records: [], errors: ['CSV missing required columns: "code" (or "hsn") and "description".'] };
  }

  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i]);
    const clean = normalizeHsnInput(cols[codeIdx]);
    const desc = (cols[descIdx] || '').trim();
    if (!clean) {
      errors.push(`CSV line ${i + 1}: missing code.`);
      continue;
    }
    const rawActive = activeIdx >= 0 ? (cols[activeIdx] || '').trim().toLowerCase() : 'true';
    const isActive = rawActive !== 'false' && rawActive !== '0' && rawActive !== 'inactive';
    records.push(
      buildHierarchyRecord(clean, desc, {
        codeType: typeIdx >= 0 ? (cols[typeIdx]?.toUpperCase() === 'SAC' ? 'SAC' : 'HSN') : undefined,
        effectiveFrom: effFromIdx >= 0 && cols[effFromIdx] ? cols[effFromIdx].trim() : defaultEffectiveFrom,
        effectiveTo: effToIdx >= 0 && cols[effToIdx] ? cols[effToIdx].trim() : null,
        isActive,
        source,
        datasetVersion,
      })
    );
  }

  return { records, errors };
}

export function loadHsnDatasetIntoRepository(
  repo: HsnRepository,
  rawContent: string,
  format: 'csv' | 'json',
  options?: { source?: string; datasetVersion?: string; effectiveFrom?: string }
): DatasetLoadResult {
  const { records, errors: parseErrors } = parseHsnDatasetPayload(rawContent, format, options);
  const res = repo.upsertBatch(records);
  return {
    datasetVersion: options?.datasetVersion || HSN_DATASET_VERSION,
    source: options?.source || 'CBIC_IMPORTED_DATASET',
    parsedCount: records.length,
    insertedOrUpdated: res.insertedOrUpdated,
    skippedCount: parseErrors.length + res.errors.length,
    errors: [...parseErrors, ...res.errors].slice(0, 50),
  };
}

function buildHierarchyRecord(
  clean: string,
  description: string,
  opts: {
    codeType?: 'HSN' | 'SAC';
    effectiveFrom: string;
    effectiveTo: string | null;
    isActive: boolean;
    source: string;
    datasetVersion: string;
  }
): HsnMasterRecord {
  const chapter = clean.substring(0, 2);
  const heading = clean.length >= 4 ? clean.substring(0, 4) : null;
  const subheading = clean.length >= 6 ? clean.substring(0, 6) : null;
  const tariffItem = clean.length >= 8 ? clean : null;
  let parentCode: string | null = null;
  if (clean.length >= 8) parentCode = clean.substring(0, 6);
  else if (clean.length >= 6) parentCode = clean.substring(0, 4);
  else if (clean.length >= 4) parentCode = chapter;

  return {
    code: clean,
    codeType: opts.codeType || (chapter === '99' ? 'SAC' : 'HSN'),
    chapter,
    heading,
    subheading,
    tariffItem,
    description: description || null,
    parentCode,
    effectiveFrom: opts.effectiveFrom,
    effectiveTo: opts.effectiveTo,
    isActive: opts.isActive,
    source: opts.source,
    datasetVersion: opts.datasetVersion,
  };
}

function splitCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}
