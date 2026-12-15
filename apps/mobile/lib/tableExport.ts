import { writeExportFile, shareSavedFile } from './fileShare';

// Resolve SheetJS cleanly from workspace root dependencies
// eslint-disable-next-line @typescript-eslint/no-var-requires
const XLSX = require('xlsx');

export function rowsToCsvString(rows: Array<Record<string, unknown>>): string {
  if (!rows.length) return '\uFEFF';
  const headers = Array.from(
    rows.reduce((set, r) => {
      Object.keys(r || {}).forEach((k) => set.add(k));
      return set;
    }, new Set<string>())
  );
  const escapeCell = (val: unknown): string => {
    const s = val === null || val === undefined ? '' : String(val);
    if (/[",\r\n]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
  const headerLine = headers.map(escapeCell).join(',');
  const lines = rows.map((row) => headers.map((h) => escapeCell(row[h])).join(','));
  return `\uFEFF${[headerLine, ...lines].join('\r\n')}`;
}

export async function exportMobileTable(params: {
  filenameBase: string;
  sheetName: string;
  format: 'csv' | 'xlsx';
  rows: Array<Record<string, unknown>>;
}): Promise<{ uri: string; filename: string; shared: boolean }> {
  const safeBase = params.filenameBase.replace(/[^a-zA-Z0-9_-]+/g, '_');
  const dateSuffix = new Date().toISOString().slice(0, 10);

  if (params.format === 'csv') {
    const filename = `${safeBase}_${dateSuffix}.csv`;
    const csv = rowsToCsvString(params.rows);
    const uri = await writeExportFile({ filename, text: csv });
    const shared = await shareSavedFile(uri, {
      mimeType: 'text/csv',
      dialogTitle: `Share ${params.sheetName} (.csv)`,
    });
    return { uri, filename, shared };
  }

  const ws = XLSX.utils.json_to_sheet(params.rows.length ? params.rows : [{ Info: 'No records' }]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, params.sheetName.slice(0, 31) || 'Sheet1');
  const base64: string = XLSX.write(wb, { type: 'base64', bookType: 'xlsx' });
  const filename = `${safeBase}_${dateSuffix}.xlsx`;
  const uri = await writeExportFile({ filename, base64 });
  const shared = await shareSavedFile(uri, {
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    dialogTitle: `Share ${params.sheetName} (.xlsx)`,
  });
  return { uri, filename, shared };
}
