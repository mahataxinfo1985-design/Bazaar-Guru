import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import * as XLSX from 'xlsx';

export interface ParsedHsnRecord {
  hsnCode: string;
  description: string | null;
  codeLength: number;
  sourceSheet: 'HSN_MSTR';
  sourceVersion: string;
  isActive: boolean;
  rowNumber: number;
}

export interface ParsedSacRecord {
  sacCode: string;
  description: string;
  codeLength: number;
  sourceSheet: 'SAC_MSTR';
  sourceVersion: string;
  isActive: boolean;
  rowNumber: number;
}

export interface SheetQualityWarning {
  sheet: 'HSN_MSTR' | 'SAC_MSTR';
  row: number;
  code: string;
  type:
    | 'EMPTY_CODE'
    | 'DUPLICATE_CODE'
    | 'MISSING_DESCRIPTION'
    | 'FORMULA_ERROR_DESCRIPTION'
    | 'PLACEHOLDER_DESCRIPTION'
    | 'INTERNAL_WHITESPACE';
  message: string;
  rawValue?: string;
}

export interface SheetImportStats {
  sheetName: 'HSN_MSTR' | 'SAC_MSTR';
  totalRows: number;
  expectedRows: number;
  acceptedRows: number;
  rejectedRows: number;
  duplicateRows: number;
  warningRows: number;
  codeLengths: Record<number, number>;
  leadingZeroCount: number;
}

export interface ParsedHsnSacWorkbook {
  sourceFilename: string;
  datasetVersion: string;
  fileChecksum: string;
  parsedAt: string;
  hsnRecords: ParsedHsnRecord[];
  sacRecords: ParsedSacRecord[];
  hsnStats: SheetImportStats;
  sacStats: SheetImportStats;
  totalAccepted: number;
  totalExpected: number;
  matchesExpectedCounts: boolean;
  warnings: SheetQualityWarning[];
  errors: string[];
}

export const EXPECTED_HSN_COUNT = 21935;
export const EXPECTED_SAC_COUNT = 681;
export const EXPECTED_TOTAL_COUNT = EXPECTED_HSN_COUNT + EXPECTED_SAC_COUNT;

function readCellText(cell: XLSX.CellObject | undefined): {
  text: string;
  isFormulaError: boolean;
  rawFormula?: string;
} {
  if (!cell) {
    return { text: '', isFormulaError: false };
  }
  if (cell.t === 'e') {
    return {
      text: '',
      isFormulaError: true,
      rawFormula: typeof cell.f === 'string' ? cell.f : String(cell.w ?? ''),
    };
  }
  // Always read formatted string (.w) first so numeric-looking codes keep leading zeros!
  const raw =
    typeof cell.w === 'string' && cell.w.length > 0
      ? cell.w
      : cell.v !== undefined && cell.v !== null
      ? String(cell.v)
      : '';
  return {
    text: raw,
    isFormulaError: false,
  };
}

function getColumnHeaderMap(ws: XLSX.WorkSheet, range: XLSX.Range): { codeCol: number; descCol: number } {
  let codeCol = 0;
  let descCol = 1;
  for (let c = range.s.c; c <= Math.min(range.e.c, 10); c++) {
    const hdr = readCellText(ws[XLSX.utils.encode_cell({ r: range.s.r, c })]).text.trim().toLowerCase();
    if (hdr === 'hsn_cd' || hdr === 'sac_cd' || hdr === 'code' || hdr === 'hsn_code' || hdr === 'sac_code') {
      codeCol = c;
    } else if (hdr === 'hsn_description' || hdr === 'sac_description' || hdr === 'description') {
      descCol = c;
    }
  }
  return { codeCol, descCol };
}

/**
 * Parses an authoritative HSN_SAC.xlsx file or buffer cleanly:
 * - Reads both HSN_MSTR and SAC_MSTR worksheets independently.
 * - Preserves codes strictly as strings with leading zeros intact.
 * - Trims only accidental surrounding whitespace without mutating code characters.
 * - Rejects empty codes, detects duplicate codes, and flags missing/formula-error/placeholder
 *   descriptions as data-quality warnings without fabricating descriptions.
 */
export function parseHsnSacWorkbook(
  input: string | Buffer,
  options?: {
    sourceFilename?: string;
    datasetVersion?: string;
  }
): ParsedHsnSacWorkbook {
  const buffer = typeof input === 'string' ? fs.readFileSync(input) : input;
  const sourceFilename =
    options?.sourceFilename ||
    (typeof input === 'string' ? path.basename(input) : 'HSN_SAC.xlsx');
  const fileChecksum = crypto.createHash('sha256').update(buffer).digest('hex');
  const datasetVersion =
    options?.datasetVersion || `HSN_SAC-${fileChecksum.slice(0, 12)}`;

  const wb = XLSX.read(buffer, {
    type: 'buffer',
    raw: false,
    cellText: true,
    cellFormula: true,
  });

  if (!wb.SheetNames.includes('HSN_MSTR')) {
    throw new Error('Required worksheet "HSN_MSTR" not found in workbook.');
  }
  if (!wb.SheetNames.includes('SAC_MSTR')) {
    throw new Error('Required worksheet "SAC_MSTR" not found in workbook.');
  }

  const warnings: SheetQualityWarning[] = [];
  const errors: string[] = [];

  // 1. Parse HSN_MSTR
  const hsnSheet = wb.Sheets['HSN_MSTR'];
  const hsnRange = XLSX.utils.decode_range(hsnSheet['!ref'] || 'A1:B1');
  const hsnCols = getColumnHeaderMap(hsnSheet, hsnRange);
  const seenHsn = new Map<string, number>();
  const hsnRecords: ParsedHsnRecord[] = [];
  const hsnLengths: Record<number, number> = {};
  let hsnRejected = 0;
  let hsnDuplicates = 0;
  let hsnWarnings = 0;
  let hsnLeadingZeros = 0;
  const hsnDataRows = Math.max(0, hsnRange.e.r - hsnRange.s.r);

  for (let r = hsnRange.s.r + 1; r <= hsnRange.e.r; r++) {
    const excelRow = r + 1;
    const codeCell = readCellText(hsnSheet[XLSX.utils.encode_cell({ r, c: hsnCols.codeCol })]);
    const descCell = readCellText(hsnSheet[XLSX.utils.encode_cell({ r, c: hsnCols.descCol })]);

    const code = codeCell.text.trim();
    if (!code) {
      hsnRejected++;
      warnings.push({
        sheet: 'HSN_MSTR',
        row: excelRow,
        code: '',
        type: 'EMPTY_CODE',
        message: `Row ${excelRow} in HSN_MSTR has an empty HSN_CD and was rejected.`,
      });
      errors.push(`HSN_MSTR row ${excelRow}: empty HSN_CD rejected.`);
      continue;
    }

    if (seenHsn.has(code)) {
      hsnDuplicates++;
      hsnWarnings++;
      const firstRow = seenHsn.get(code)!;
      warnings.push({
        sheet: 'HSN_MSTR',
        row: excelRow,
        code,
        type: 'DUPLICATE_CODE',
        message: `Row ${excelRow} in HSN_MSTR duplicates HSN_CD "${code}" (first seen at row ${firstRow}); skipped duplicate.`,
      });
      continue;
    }
    seenHsn.set(code, excelRow);

    if (/\s/.test(code)) {
      hsnWarnings++;
      warnings.push({
        sheet: 'HSN_MSTR',
        row: excelRow,
        code,
        type: 'INTERNAL_WHITESPACE',
        message: `HSN_CD "${code}" at row ${excelRow} contains internal whitespace; preserved verbatim.`,
      });
    }

    let description: string | null = descCell.text.trim();
    if (descCell.isFormulaError) {
      description = null;
      hsnWarnings++;
      warnings.push({
        sheet: 'HSN_MSTR',
        row: excelRow,
        code,
        type: 'FORMULA_ERROR_DESCRIPTION',
        message: `Row ${excelRow} (HSN_CD "${code}") has an Excel formula error instead of text description; stored with NULL description without inventing text.`,
        rawValue: descCell.rawFormula,
      });
    } else if (!description) {
      description = null;
      hsnWarnings++;
      warnings.push({
        sheet: 'HSN_MSTR',
        row: excelRow,
        code,
        type: 'MISSING_DESCRIPTION',
        message: `Row ${excelRow} (HSN_CD "${code}") has a blank description; stored with NULL description without inventing text.`,
      });
    } else if (/^[-_.]+$/.test(description) || description.toLowerCase() === 'null') {
      hsnWarnings++;
      warnings.push({
        sheet: 'HSN_MSTR',
        row: excelRow,
        code,
        type: 'PLACEHOLDER_DESCRIPTION',
        message: `Row ${excelRow} (HSN_CD "${code}") has placeholder description "${description}"; preserved verbatim.`,
        rawValue: description,
      });
    }

    if (code.startsWith('0')) hsnLeadingZeros++;
    hsnLengths[code.length] = (hsnLengths[code.length] || 0) + 1;

    hsnRecords.push({
      hsnCode: code,
      description,
      codeLength: code.length,
      sourceSheet: 'HSN_MSTR',
      sourceVersion: datasetVersion,
      isActive: true,
      rowNumber: excelRow,
    });
  }

  // 2. Parse SAC_MSTR
  const sacSheet = wb.Sheets['SAC_MSTR'];
  const sacRange = XLSX.utils.decode_range(sacSheet['!ref'] || 'A1:B1');
  const sacCols = getColumnHeaderMap(sacSheet, sacRange);
  const seenSac = new Map<string, number>();
  const sacRecords: ParsedSacRecord[] = [];
  const sacLengths: Record<number, number> = {};
  let sacRejected = 0;
  let sacDuplicates = 0;
  let sacWarnings = 0;
  let sacLeadingZeros = 0;
  const sacDataRows = Math.max(0, sacRange.e.r - sacRange.s.r);

  for (let r = sacRange.s.r + 1; r <= sacRange.e.r; r++) {
    const excelRow = r + 1;
    const codeCell = readCellText(sacSheet[XLSX.utils.encode_cell({ r, c: sacCols.codeCol })]);
    const descCell = readCellText(sacSheet[XLSX.utils.encode_cell({ r, c: sacCols.descCol })]);

    const code = codeCell.text.trim();
    if (!code) {
      sacRejected++;
      warnings.push({
        sheet: 'SAC_MSTR',
        row: excelRow,
        code: '',
        type: 'EMPTY_CODE',
        message: `Row ${excelRow} in SAC_MSTR has an empty SAC_CD and was rejected.`,
      });
      errors.push(`SAC_MSTR row ${excelRow}: empty SAC_CD rejected.`);
      continue;
    }

    if (seenSac.has(code)) {
      sacDuplicates++;
      sacWarnings++;
      const firstRow = seenSac.get(code)!;
      warnings.push({
        sheet: 'SAC_MSTR',
        row: excelRow,
        code,
        type: 'DUPLICATE_CODE',
        message: `Row ${excelRow} in SAC_MSTR duplicates SAC_CD "${code}" (first seen at row ${firstRow}); skipped duplicate.`,
      });
      continue;
    }
    seenSac.set(code, excelRow);

    const description = descCell.isFormulaError ? '' : descCell.text.trim();
    if (!description) {
      sacRejected++;
      sacWarnings++;
      warnings.push({
        sheet: 'SAC_MSTR',
        row: excelRow,
        code,
        type: descCell.isFormulaError ? 'FORMULA_ERROR_DESCRIPTION' : 'MISSING_DESCRIPTION',
        message: `Row ${excelRow} (SAC_CD "${code}") in SAC_MSTR is missing a required non-null description and was rejected.`,
      });
      errors.push(`SAC_MSTR row ${excelRow} (${code}): missing description rejected.`);
      continue;
    }

    if (code.startsWith('0')) sacLeadingZeros++;
    sacLengths[code.length] = (sacLengths[code.length] || 0) + 1;

    sacRecords.push({
      sacCode: code,
      description,
      codeLength: code.length,
      sourceSheet: 'SAC_MSTR',
      sourceVersion: datasetVersion,
      isActive: true,
      rowNumber: excelRow,
    });
  }

  const hsnStats: SheetImportStats = {
    sheetName: 'HSN_MSTR',
    totalRows: hsnDataRows,
    expectedRows: EXPECTED_HSN_COUNT,
    acceptedRows: hsnRecords.length,
    rejectedRows: hsnRejected,
    duplicateRows: hsnDuplicates,
    warningRows: hsnWarnings,
    codeLengths: hsnLengths,
    leadingZeroCount: hsnLeadingZeros,
  };

  const sacStats: SheetImportStats = {
    sheetName: 'SAC_MSTR',
    totalRows: sacDataRows,
    expectedRows: EXPECTED_SAC_COUNT,
    acceptedRows: sacRecords.length,
    rejectedRows: sacRejected,
    duplicateRows: sacDuplicates,
    warningRows: sacWarnings,
    codeLengths: sacLengths,
    leadingZeroCount: sacLeadingZeros,
  };

  const totalAccepted = hsnRecords.length + sacRecords.length;

  return {
    sourceFilename,
    datasetVersion,
    fileChecksum,
    parsedAt: new Date().toISOString(),
    hsnRecords,
    sacRecords,
    hsnStats,
    sacStats,
    totalAccepted,
    totalExpected: EXPECTED_TOTAL_COUNT,
    matchesExpectedCounts:
      hsnRecords.length === EXPECTED_HSN_COUNT &&
      sacRecords.length === EXPECTED_SAC_COUNT &&
      totalAccepted === EXPECTED_TOTAL_COUNT,
    warnings,
    errors,
  };
}
