import * as XLSX from 'xlsx';
import { Expense, Invoice, Party } from '../../types';
import { round2 } from '../../utils/decimal';

export interface ParsedGstr2bLine {
  lineNumber: number;
  supplierGstin: string;
  supplierName?: string;
  docType: 'INV' | 'CR' | 'DR';
  invoiceNumber: string;
  invoiceDate: string;
  placeOfSupply?: string;
  reverseCharge: boolean;
  itcAvailableFlag: 'Y' | 'N';
  taxableValue: number;
  igst: number;
  cgst: number;
  sgst: number;
  cess: number;
  totalTax: number;
  isDuplicateInFile?: boolean;
  raw?: Record<string, unknown>;
}

export type Gstr2bMatchStatus =
  | 'matched'
  | 'partially_matched'
  | 'mismatched'
  | 'missing_in_books'
  | 'missing_in_2b'
  | 'duplicate';

export interface Gstr2bReconciliationMatch {
  id: string;
  status: Gstr2bMatchStatus;
  line2b?: ParsedGstr2bLine;
  bookDocId?: string;
  bookDocType?: 'purchase' | 'expense';
  bookDocNumber?: string;
  bookDocDate?: string;
  bookSupplierGstin?: string;
  bookTaxableValue: number;
  bookIgst: number;
  bookCgst: number;
  bookSgst: number;
  bookCess: number;
  bookTotalTax: number;
  taxableDifference: number;
  taxDifference: number;
  reasons: string[];
}

export interface Gstr2bReconciliationResult {
  preparationOnly?: true;
  autoGrantedItc?: false;
  editsSupplierInvoices?: false;
  total2bLines: number;
  totalBookDocs: number;
  summary: {
    matched: number;
    partiallyMatched: number;
    mismatched: number;
    missingInBooks: number;
    missingIn2b: number;
    duplicate: number;
    total2bEligibleItc: number;
    totalBooksItc: number;
    varianceAmount: number;
  };
  matches: Gstr2bReconciliationMatch[];
  warnings: string[];
}

function normalizeDocNo(val?: string | null): string {
  return String(val || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function normalizeDateStr(val?: unknown): string {
  if (!val) return '';
  const str = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
  const ddmmyyyy = str.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
  if (ddmmyyyy) return `${ddmmyyyy[3]}-${ddmmyyyy[2]}-${ddmmyyyy[1]}`;
  return str.slice(0, 10);
}

/**
 * Parses GSTR-2B file content from JSON (portal schema OR flat array), CSV, or XLSX buffer.
 */
export function parseGstr2bUpload(params: {
  fileName: string;
  buffer?: Buffer | Uint8Array;
  textContent?: string;
}): { lines: ParsedGstr2bLine[]; warnings: string[]; errors: string[] } {
  const lower = String(params.fileName || '').toLowerCase();
  const warnings: string[] = [];
  const errors: string[] = [];
  const lines: ParsedGstr2bLine[] = [];

  if (lower.endsWith('.json')) {
    const rawText = params.textContent ?? Buffer.from(params.buffer || []).toString('utf8');
    let parsed: any;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return { lines: [], warnings, errors: ['Uploaded GSTR-2B JSON file is malformed or unreadable.'] };
    }

    const sumItemField = (arr: any[] | undefined, keys: string[]): number => {
      if (!Array.isArray(arr)) return 0;
      return arr.reduce((s, row) => {
        const src = row?.itm_det || row || {};
        for (const k of keys) {
          if (src[k] !== undefined && src[k] !== null) return s + Number(src[k] || 0);
        }
        return s;
      }, 0);
    };

    // 1) Official GSTN Portal JSON format: { data: { docdata: { b2b: [...], cdnr: [...] } } }
    const docdata = parsed?.data?.docdata || parsed?.docdata;
    let idx = 1;
    if (docdata && (Array.isArray(docdata.b2b) || Array.isArray(docdata.cdnr))) {
      for (const sup of docdata.b2b || []) {
        const supGstin = String(sup.ctin || sup.gstin || '').trim().toUpperCase();
        const supName = sup.trdnm || sup.supplierName || '';
        for (const inv of sup.inv || []) {
          const lineArr = Array.isArray(inv.items) ? inv.items : Array.isArray(inv.itms) ? inv.itms : undefined;
          const taxable = round2(inv.txval ?? sumItemField(lineArr, ['txval', 'taxableValue']));
          const igst = round2(inv.igst ?? sumItemField(lineArr, ['igst', 'iamt']));
          const cgst = round2(inv.cgst ?? sumItemField(lineArr, ['cgst', 'camt']));
          const sgst = round2(inv.sgst ?? sumItemField(lineArr, ['sgst', 'samt']));
          const cess = round2(inv.cess ?? sumItemField(lineArr, ['cess', 'csamt']));
          lines.push({
            lineNumber: idx++,
            supplierGstin: supGstin,
            supplierName: supName,
            docType: 'INV',
            invoiceNumber: String(inv.inum || '').trim(),
            invoiceDate: normalizeDateStr(inv.dt),
            placeOfSupply: inv.pos ? String(inv.pos) : undefined,
            reverseCharge: String(inv.rev || 'N').toUpperCase() === 'Y',
            itcAvailableFlag: String(inv.itcavl || 'Y').toUpperCase() === 'N' ? 'N' : 'Y',
            taxableValue: taxable,
            igst,
            cgst,
            sgst,
            cess,
            totalTax: round2(igst + cgst + sgst + cess),
            raw: inv,
          });
        }
      }
      for (const sup of docdata.cdnr || []) {
        const supGstin = String(sup.ctin || sup.gstin || '').trim().toUpperCase();
        const supName = sup.trdnm || sup.supplierName || '';
        for (const nt of sup.nt || []) {
          const lineArr = Array.isArray(nt.items) ? nt.items : Array.isArray(nt.itms) ? nt.itms : undefined;
          const taxable = round2(nt.txval ?? sumItemField(lineArr, ['txval', 'taxableValue']));
          const igst = round2(nt.igst ?? sumItemField(lineArr, ['igst', 'iamt']));
          const cgst = round2(nt.cgst ?? sumItemField(lineArr, ['cgst', 'camt']));
          const sgst = round2(nt.sgst ?? sumItemField(lineArr, ['sgst', 'samt']));
          const cess = round2(nt.cess ?? sumItemField(lineArr, ['cess', 'csamt']));
          const rawTyp = String(nt.typ || nt.ntyp || 'CR').trim().toUpperCase();
          const docType: 'CR' | 'DR' = rawTyp.startsWith('D') ? 'DR' : 'CR';
          lines.push({
            lineNumber: idx++,
            supplierGstin: supGstin,
            supplierName: supName,
            docType,
            invoiceNumber: String(nt.ntnum || nt.nt_num || nt.inum || '').trim(),
            invoiceDate: normalizeDateStr(nt.dt || nt.nt_dt),
            placeOfSupply: nt.pos ? String(nt.pos) : undefined,
            reverseCharge: String(nt.rev || 'N').toUpperCase() === 'Y',
            itcAvailableFlag: String(nt.itcavl || 'Y').toUpperCase() === 'N' ? 'N' : 'Y',
            taxableValue: taxable,
            igst,
            cgst,
            sgst,
            cess,
            totalTax: round2(igst + cgst + sgst + cess),
            raw: nt,
          });
        }
      }
    } else {
      const flat = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.lines) ? parsed.lines : null;
      if (!flat) {
        return {
          lines: [],
          warnings,
          errors: ['Unsupported JSON structure for GSTR-2B import. Upload GSTN portal JSON or structured line array.'],
        };
      }
      for (const row of flat) {
        const mapped = mapFlat2bRow(row, idx++);
        if (mapped) lines.push(mapped);
      }
    }
  } else if (lower.endsWith('.xlsx') || lower.endsWith('.xls') || lower.endsWith('.csv')) {
    const wb = params.buffer
      ? XLSX.read(params.buffer, { type: 'buffer' })
      : XLSX.read(params.textContent || '', { type: 'string' });
    if (wb.SheetNames.length === 0) {
      return { lines: [], warnings, errors: ['Uploaded spreadsheet contains no sheets.'] };
    }
    const candidateSheets = wb.SheetNames.filter((name) => {
      const lc = name.trim().toLowerCase();
      if (wb.SheetNames.length === 1) return true;
      return (
        lc === 'b2b' ||
        lc === 'b2ba' ||
        lc === 'cdnr' ||
        lc === 'cdnra' ||
        lc.includes('invoice') ||
        lc.includes('2b') ||
        lc.includes('data')
      );
    });
    const sheetsToRead = candidateSheets.length > 0 ? candidateSheets : [wb.SheetNames[0]];
    let lineSeq = 1;
    for (const sName of sheetsToRead) {
      const sheet = wb.Sheets[sName];
      const matrix = XLSX.utils.sheet_to_json<any[]>(sheet, { header: 1, defval: '' });
      let headerRowIdx = 0;
      for (let r = 0; r < Math.min(matrix.length, 15); r++) {
        const cells = (matrix[r] || []).map((c) => String(c || '').trim().toLowerCase());
        if (
          cells.some((c) => c.includes('gstin') || c === 'ctin' || c === 'suppliergstin') &&
          cells.some((c) => c.includes('invoice') || c.includes('note') || c === 'inum')
        ) {
          headerRowIdx = r;
          break;
        }
      }
      const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
        range: headerRowIdx,
        defval: '',
      });
      const defaultType = sName.toLowerCase().includes('cdn') ? 'CR' : 'INV';
      for (const row of rows) {
        const mapped = mapFlat2bRow(row, lineSeq++, defaultType);
        if (mapped) lines.push(mapped);
      }
    }
    if (lines.length === 0) {
      warnings.push('No invoice rows found in the uploaded GSTR-2B sheets.');
    }
  } else {
    return {
      lines: [],
      warnings,
      errors: [`Unsupported GSTR-2B file format '${params.fileName}'. Upload .json, .xlsx, or .csv.`],
    };
  }

  // Detect duplicate rows within the uploaded file
  const seenKeys = new Set<string>();
  for (const line of lines) {
    const key = `${line.supplierGstin}__${normalizeDocNo(line.invoiceNumber)}__${line.docType}`;
    if (seenKeys.has(key)) {
      line.isDuplicateInFile = true;
      warnings.push(`Duplicate entry in GSTR-2B file: ${line.supplierGstin} / ${line.invoiceNumber}`);
    } else {
      seenKeys.add(key);
    }
  }

  return { lines, warnings, errors };
}

function pickField(row: Record<string, unknown>, candidates: string[]): unknown {
  const entries = Object.entries(row);
  for (const cand of candidates) {
    const lc = cand.toLowerCase();
    for (const [k, v] of entries) {
      if (k.trim().toLowerCase() === lc) return v;
    }
  }
  return undefined;
}

function mapFlat2bRow(
  row: Record<string, unknown>,
  lineNumber: number,
  fallbackDocType: 'INV' | 'CR' | 'DR' = 'INV'
): ParsedGstr2bLine | null {
  const supGstin = String(
    pickField(row, ['supplierGstin', 'supplier_gstin', 'GSTIN of supplier', 'GSTIN', 'ctin']) || ''
  )
    .trim()
    .toUpperCase();
  const invNo = String(
    pickField(row, ['invoiceNumber', 'invoice_number', 'Invoice number', 'inum', 'Note number']) || ''
  ).trim();
  if (!supGstin && !invNo) return null;

  const rawDocType = String(pickField(row, ['docType', 'Note type', 'typ']) || '').trim().toUpperCase();
  const docType: 'INV' | 'CR' | 'DR' = rawDocType.startsWith('D')
    ? 'DR'
    : rawDocType.startsWith('C')
      ? 'CR'
      : fallbackDocType;

  const taxableValue = round2(
    Number(pickField(row, ['taxableValue', 'taxable_value', 'Taxable Value (₹)', 'Taxable Value', 'txval']) || 0)
  );
  const igst = round2(Number(pickField(row, ['igst', 'Integrated Tax(₹)', 'Integrated Tax', 'IGST']) || 0));
  const cgst = round2(Number(pickField(row, ['cgst', 'Central Tax(₹)', 'Central Tax', 'CGST']) || 0));
  const sgst = round2(Number(pickField(row, ['sgst', 'State/UT Tax(₹)', 'State/UT Tax', 'SGST', 'utgst']) || 0));
  const cess = round2(Number(pickField(row, ['cess', 'Cess(₹)', 'Cess']) || 0));

  return {
    lineNumber,
    supplierGstin: supGstin,
    supplierName: String(pickField(row, ['supplierName', 'supplier_name', 'Trade/Legal name', 'trdnm']) || '').trim(),
    docType,
    invoiceNumber: invNo,
    invoiceDate: normalizeDateStr(pickField(row, ['invoiceDate', 'invoice_date', 'Invoice Date', 'dt'])),
    placeOfSupply: String(pickField(row, ['placeOfSupply', 'Place of supply', 'pos']) || '').trim() || undefined,
    reverseCharge: String(pickField(row, ['reverseCharge', 'Supply Attract Reverse Charge', 'rev']) || 'N').toUpperCase().startsWith('Y'),
    itcAvailableFlag: String(pickField(row, ['itcAvailable', 'ITC Availability', 'itcavl']) || 'Y').toUpperCase().startsWith('N') ? 'N' : 'Y',
    taxableValue,
    igst,
    cgst,
    sgst,
    cess,
    totalTax: round2(igst + cgst + sgst + cess),
    raw: row,
  };
}

interface NormalizedBookPurchase {
  docId: string;
  docType: 'purchase' | 'expense';
  docNumber: string;
  docDate: string;
  supplierGstin: string;
  taxableValue: number;
  igst: number;
  cgst: number;
  sgst: number;
  cess: number;
  totalTax: number;
  matched?: boolean;
}

/**
 * Reconciles parsed GSTR-2B lines against Books Purchase Bills and Expenses.
 * Never alters book records silently; outputs auditable match classifications.
 */
export function reconcileGstr2bAgainstBooks(params: {
  lines2b: ParsedGstr2bLine[];
  invoices: Invoice[];
  expenses: Expense[];
  parties: Party[];
  toleranceRupees?: number;
}): Gstr2bReconciliationResult {
  const tolerance = params.toleranceRupees ?? 1;
  const partyById = new Map((params.parties || []).map((p) => [p.id, p]));
  const warnings: string[] = [];

  const bookDocs: NormalizedBookPurchase[] = [];
  for (const inv of params.invoices || []) {
    if (inv.deleted || inv.status === 'Draft' || inv.status === 'Cancelled') continue;
    const invTypeStr = inv.type as string;
    if (invTypeStr !== 'Purchase' && invTypeStr !== 'Purchase Invoice' && invTypeStr !== 'Debit Note' && invTypeStr !== 'Purchase Credit Note' && invTypeStr !== 'Purchase Return') continue;
    const party = partyById.get(inv.partyId);
    const supGstin = String(inv.buyerSnapshot?.gstin || party?.gstin || '').trim().toUpperCase();
    const sgstPlusUt = round2(Number(inv.sgst || 0) + Number(inv.utgst || 0));
    const totalTax = round2(Number(inv.igst || 0) + Number(inv.cgst || 0) + sgstPlusUt + Number(inv.cess || 0));
    bookDocs.push({
      docId: inv.id,
      docType: 'purchase',
      docNumber: inv.referenceNumber || inv.invoiceNumber,
      docDate: inv.date,
      supplierGstin: supGstin,
      taxableValue: round2(inv.taxableAmount || 0),
      igst: round2(inv.igst || 0),
      cgst: round2(inv.cgst || 0),
      sgst: sgstPlusUt,
      cess: round2(inv.cess || 0),
      totalTax,
    });
  }

  for (const exp of params.expenses || []) {
    if (!exp.vendorGstin && Number(exp.gstAmount || 0) <= 0) continue;
    const sgstPlusUt = round2(Number(exp.sgst || 0) + Number(exp.utgst || 0));
    const totalTax = round2(
      Number(exp.igst || 0) + Number(exp.cgst || 0) + sgstPlusUt + Number(exp.cess || 0) || Number(exp.gstAmount || 0)
    );
    bookDocs.push({
      docId: exp.id,
      docType: 'expense',
      docNumber: exp.description || `EXP-${exp.id.slice(0, 6)}`,
      docDate: exp.date,
      supplierGstin: String(exp.vendorGstin || '').trim().toUpperCase(),
      taxableValue: round2(exp.taxableAmount || exp.amount - totalTax),
      igst: round2(exp.igst || 0),
      cgst: round2(exp.cgst || 0),
      sgst: sgstPlusUt,
      cess: round2(exp.cess || 0),
      totalTax,
    });
  }

  const matches: Gstr2bReconciliationMatch[] = [];

  for (let i = 0; i < params.lines2b.length; i++) {
    const line = params.lines2b[i];
    if (line.isDuplicateInFile) {
      matches.push({
        id: `m_dup_${i + 1}`,
        status: 'duplicate',
        line2b: line,
        bookTaxableValue: 0,
        bookIgst: 0,
        bookCgst: 0,
        bookSgst: 0,
        bookCess: 0,
        bookTotalTax: 0,
        taxableDifference: line.taxableValue,
        taxDifference: line.totalTax,
        reasons: ['Duplicate supplier + document number within uploaded GSTR-2B file.'],
      });
      continue;
    }

    const normLineNo = normalizeDocNo(line.invoiceNumber);
    // Match candidate: same supplier GSTIN & normalized doc number
    let candidate = bookDocs.find(
      (b) => !b.matched && b.supplierGstin === line.supplierGstin && normalizeDocNo(b.docNumber) === normLineNo
    );
    // Secondary candidate: same supplier GSTIN & close tax+date (in case supplier invoice ref differs slightly)
    let matchedByNumberOnly = false;
    if (!candidate && line.supplierGstin) {
      candidate = bookDocs.find(
        (b) =>
          !b.matched &&
          b.supplierGstin === line.supplierGstin &&
          Math.abs(b.totalTax - line.totalTax) <= tolerance &&
          b.docDate === line.invoiceDate
      );
      if (candidate) matchedByNumberOnly = true;
    }

    if (!candidate) {
      matches.push({
        id: `m_2b_only_${i + 1}`,
        status: 'missing_in_books',
        line2b: line,
        bookTaxableValue: 0,
        bookIgst: 0,
        bookCgst: 0,
        bookSgst: 0,
        bookCess: 0,
        bookTotalTax: 0,
        taxableDifference: round2(-line.taxableValue),
        taxDifference: round2(-line.totalTax),
        reasons: ['Present in GSTR-2B but not found in Bazaar-Guru Purchase Bills or GST Expenses.'],
      });
      continue;
    }

    candidate.matched = true;
    const taxableDiff = round2(candidate.taxableValue - line.taxableValue);
    const taxDiff = round2(candidate.totalTax - line.totalTax);
    const reasons: string[] = [];
    if (matchedByNumberOnly) reasons.push(`Invoice number differs ('${candidate.docNumber}' vs '${line.invoiceNumber}').`);
    if (candidate.docDate !== line.invoiceDate && line.invoiceDate) {
      reasons.push(`Date differs (Books: ${candidate.docDate}, 2B: ${line.invoiceDate}).`);
    }
    if (Math.abs(taxableDiff) > tolerance) {
      reasons.push(`Taxable value differs by ₹${Math.abs(taxableDiff).toFixed(2)}.`);
    }
    if (Math.abs(taxDiff) > tolerance) {
      reasons.push(`Tax amount differs by ₹${Math.abs(taxDiff).toFixed(2)}.`);
    }
    if (line.itcAvailableFlag === 'N') {
      reasons.push('Marked ITC Ineligible (N) in GSTR-2B.');
    }

    let status: Gstr2bMatchStatus = 'matched';
    if (Math.abs(taxableDiff) > tolerance || Math.abs(taxDiff) > tolerance || line.itcAvailableFlag === 'N') {
      status = Math.abs(taxDiff) <= Math.max(tolerance * 5, 10) && reasons.length === 1 ? 'partially_matched' : 'mismatched';
    } else if (reasons.length > 0) {
      status = 'partially_matched';
    }

    matches.push({
      id: `m_${i + 1}_${candidate.docId}`,
      status,
      line2b: line,
      bookDocId: candidate.docId,
      bookDocType: candidate.docType,
      bookDocNumber: candidate.docNumber,
      bookDocDate: candidate.docDate,
      bookSupplierGstin: candidate.supplierGstin,
      bookTaxableValue: candidate.taxableValue,
      bookIgst: candidate.igst,
      bookCgst: candidate.cgst,
      bookSgst: candidate.sgst,
      bookCess: candidate.cess,
      bookTotalTax: candidate.totalTax,
      taxableDifference: taxableDiff,
      taxDifference: taxDiff,
      reasons,
    });
  }

  // Unmatched Book documents that had supplier GSTIN
  let bIdx = 1;
  for (const b of bookDocs) {
    if (b.matched) continue;
    matches.push({
      id: `m_book_only_${bIdx++}_${b.docId}`,
      status: 'missing_in_2b',
      bookDocId: b.docId,
      bookDocType: b.docType,
      bookDocNumber: b.docNumber,
      bookDocDate: b.docDate,
      bookSupplierGstin: b.supplierGstin,
      bookTaxableValue: b.taxableValue,
      bookIgst: b.igst,
      bookCgst: b.cgst,
      bookSgst: b.sgst,
      bookCess: b.cess,
      bookTotalTax: b.totalTax,
      taxableDifference: b.taxableValue,
      taxDifference: b.totalTax,
      reasons: b.supplierGstin
        ? ['Recorded in Books with Supplier GSTIN, not found in uploaded GSTR-2B.']
        : ['Recorded in Books without Supplier GSTIN; excluded from supplier-wise GSTR-2B credit.'],
    });
  }

  const total2bEligibleItc = round2(
    params.lines2b
      .filter((l) => !l.isDuplicateInFile && l.itcAvailableFlag === 'Y')
      .reduce((s, l) => s + l.totalTax, 0)
  );
  const totalBooksItc = round2(bookDocs.reduce((s, b) => s + b.totalTax, 0));

  return {
    preparationOnly: true,
    autoGrantedItc: false,
    editsSupplierInvoices: false,
    total2bLines: params.lines2b.length,
    totalBookDocs: bookDocs.length,
    summary: {
      matched: matches.filter((m) => m.status === 'matched').length,
      partiallyMatched: matches.filter((m) => m.status === 'partially_matched').length,
      mismatched: matches.filter((m) => m.status === 'mismatched').length,
      missingInBooks: matches.filter((m) => m.status === 'missing_in_books').length,
      missingIn2b: matches.filter((m) => m.status === 'missing_in_2b').length,
      duplicate: matches.filter((m) => m.status === 'duplicate').length,
      total2bEligibleItc,
      totalBooksItc,
      varianceAmount: round2(totalBooksItc - total2bEligibleItc),
    },
    matches,
    warnings,
  };
}

export function buildGstr2bReconExportRows(matches: any[]): Array<Record<string, any>> {
  return (matches || []).map((m: any) => ({
    MatchId: m.id,
    Status: m.status,
    ItcDecision: m.itcClaimDecision || m.itc_decision || 'review_required',
    SupplierGSTIN: m.line2b?.supplierGstin || m.bookSupplierGstin || '',
    Gstr2bDocNo: m.line2b?.invoiceNumber || '',
    Gstr2bDate: m.line2b?.invoiceDate || '',
    Gstr2bTaxable: m.line2b?.taxableValue ?? 0,
    Gstr2bTotalTax: m.line2b?.totalTax ?? 0,
    BooksDocNo: m.bookDocNumber || '',
    BooksDate: m.bookDocDate || '',
    BooksTaxable: m.bookTaxableValue ?? 0,
    BooksTotalTax: m.bookTotalTax ?? 0,
    TaxableVariance: m.taxableDifference ?? 0,
    TaxVariance: m.taxDifference ?? 0,
    Notes: m.decisionNotes || (m.reasons || []).join('; '),
  }));
}

export function buildGstr2bReconWorkbookBuffer(params: {
  fileName: string;
  period: string;
  summary: Record<string, any>;
  matches: any[];
}): Buffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([{ File: params.fileName, Period: params.period, ...params.summary }]),
    'Summary'
  );
  const rows = buildGstr2bReconExportRows(params.matches);
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(rows.length > 0 ? rows : [{ Status: 'No lines matched' }]),
    'Reconciliation_Lines'
  );
  const out = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  return Buffer.isBuffer(out) ? out : Buffer.from(out);
}
