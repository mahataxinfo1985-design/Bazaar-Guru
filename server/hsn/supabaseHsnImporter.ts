import fs from 'fs';
import path from 'path';
import { getSupabaseAdmin } from '../lib/supabaseAdmin';
import {
  parseHsnSacWorkbook,
  ParsedHsnSacWorkbook,
  SheetQualityWarning,
  EXPECTED_HSN_COUNT,
  EXPECTED_SAC_COUNT,
  EXPECTED_TOTAL_COUNT,
} from './hsnSacWorkbookParser';

export interface SupabaseImportSummary {
  success: boolean;
  alreadyImported: boolean;
  sourceFilename: string;
  datasetVersion: string;
  fileChecksum: string;
  parsedCounts: { hsn: number; sac: number; total: number };
  expectedCounts: { hsn: number; sac: number; total: number };
  verifiedDbCounts?: { hsn: number | null; sac: number | null; total: number | null };
  duplicatesDetected: number;
  rejectedCount: number;
  warningsCount: number;
  warnings: SheetQualityWarning[];
  errors: string[];
  migrationRequired?: boolean;
  message: string;
}

export function resolveDefaultWorkbookPath(): string | null {
  const candidates = [
    process.env.HSN_SAC_XLSX_PATH || '',
    path.resolve(process.cwd(), 'server', 'data', 'HSN_SAC.xlsx'),
    path.resolve(process.cwd(), 'HSN_SAC.xlsx'),
    typeof __dirname !== 'undefined' ? path.resolve(__dirname, '../server/data/HSN_SAC.xlsx') : '',
    typeof __dirname !== 'undefined' ? path.resolve(__dirname, '../data/HSN_SAC.xlsx') : '',
    typeof __dirname !== 'undefined' ? path.resolve(__dirname, 'data/HSN_SAC.xlsx') : '',
  ].filter(Boolean);

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/**
 * Controlled, idempotent importer that persists parsed HSN_MSTR & SAC_MSTR rows into
 * Supabase PostgreSQL (`public.hsn_master`, `public.sac_master`, `public.hsn_sac_import_batches`)
 * and verifies actual database row counts after import.
 */
export async function importWorkbookToSupabase(
  workbookInput: string | Buffer,
  options?: {
    sourceFilename?: string;
    datasetVersion?: string;
    force?: boolean;
  }
): Promise<SupabaseImportSummary> {
  const parsed: ParsedHsnSacWorkbook = parseHsnSacWorkbook(workbookInput, {
    sourceFilename: options?.sourceFilename,
    datasetVersion: options?.datasetVersion,
  });

  const admin = getSupabaseAdmin();

  // Verify schema availability in Supabase before attempting batch upsert (use GET limit 1 so PostgREST error body populates)
  const schemaCheck = await admin.from('hsn_master').select('id').limit(1);
  const sacCheck = await admin.from('sac_master').select('id').limit(1);
  const missingTable =
    schemaCheck.error?.code === 'PGRST205' ||
    schemaCheck.error?.message?.includes('schema cache') ||
    sacCheck.error?.code === 'PGRST205' ||
    sacCheck.error?.message?.includes('schema cache');
  if (missingTable) {
    return {
      success: false,
      alreadyImported: false,
      sourceFilename: parsed.sourceFilename,
      datasetVersion: parsed.datasetVersion,
      fileChecksum: parsed.fileChecksum,
      parsedCounts: {
        hsn: parsed.hsnRecords.length,
        sac: parsed.sacRecords.length,
        total: parsed.totalAccepted,
      },
      expectedCounts: {
        hsn: EXPECTED_HSN_COUNT,
        sac: EXPECTED_SAC_COUNT,
        total: EXPECTED_TOTAL_COUNT,
      },
      duplicatesDetected: parsed.hsnStats.duplicateRows + parsed.sacStats.duplicateRows,
      rejectedCount: parsed.hsnStats.rejectedRows + parsed.sacStats.rejectedRows,
      warningsCount: parsed.warnings.length,
      warnings: parsed.warnings,
      errors: parsed.errors,
      migrationRequired: true,
      message:
        'Supabase tables public.hsn_master / public.sac_master / public.hsn_sac_import_batches have not been created yet. Apply supabase/migrations/20261214_hsn_sac_master_tables.sql first.',
    };
  }

  // Idempotency check: prevent duplicate import batches for the exact same file checksum
  if (!options?.force) {
    const existingBatch = await admin
      .from('hsn_sac_import_batches')
      .select('source_sheet, accepted_rows')
      .eq('file_checksum', parsed.fileChecksum);

    if (!existingBatch.error && existingBatch.data && existingBatch.data.length >= 2) {
      const [hsnCountRes, sacCountRes] = await Promise.all([
        admin.from('hsn_master').select('id', { count: 'exact', head: true }),
        admin.from('sac_master').select('id', { count: 'exact', head: true }),
      ]);
      const dbHsn = hsnCountRes.count ?? null;
      const dbSac = sacCountRes.count ?? null;
      if ((dbHsn ?? 0) >= parsed.hsnRecords.length && (dbSac ?? 0) >= parsed.sacRecords.length) {
        return {
          success: true,
          alreadyImported: true,
          sourceFilename: parsed.sourceFilename,
          datasetVersion: parsed.datasetVersion,
          fileChecksum: parsed.fileChecksum,
          parsedCounts: {
            hsn: parsed.hsnRecords.length,
            sac: parsed.sacRecords.length,
            total: parsed.totalAccepted,
          },
          expectedCounts: {
            hsn: EXPECTED_HSN_COUNT,
            sac: EXPECTED_SAC_COUNT,
            total: EXPECTED_TOTAL_COUNT,
          },
          verifiedDbCounts: {
            hsn: dbHsn,
            sac: dbSac,
            total: dbHsn !== null && dbSac !== null ? dbHsn + dbSac : null,
          },
          duplicatesDetected: parsed.hsnStats.duplicateRows + parsed.sacStats.duplicateRows,
          rejectedCount: parsed.hsnStats.rejectedRows + parsed.sacStats.rejectedRows,
          warningsCount: parsed.warnings.length,
          warnings: parsed.warnings,
          errors: parsed.errors,
          message: 'Workbook checksum already imported into Supabase; skipped duplicate import.',
        };
      }
    }
  }

  const now = new Date().toISOString();
  const BATCH_SIZE = 1000;

  for (let i = 0; i < parsed.hsnRecords.length; i += BATCH_SIZE) {
    const chunk = parsed.hsnRecords.slice(i, i + BATCH_SIZE).map((r) => ({
      hsn_code: r.hsnCode,
      description: r.description,
      code_length: r.codeLength,
      source_sheet: r.sourceSheet,
      source_version: r.sourceVersion,
      is_active: r.isActive,
      updated_at: now,
    }));
    const { error } = await admin.from('hsn_master').upsert(chunk, { onConflict: 'hsn_code' });
    if (error) {
      throw new Error(`Failed upserting hsn_master batch at offset ${i}: ${error.message}`);
    }
  }

  for (let i = 0; i < parsed.sacRecords.length; i += BATCH_SIZE) {
    const chunk = parsed.sacRecords.slice(i, i + BATCH_SIZE).map((r) => ({
      sac_code: r.sacCode,
      description: r.description,
      code_length: r.codeLength,
      source_sheet: r.sourceSheet,
      source_version: r.sourceVersion,
      is_active: r.isActive,
      updated_at: now,
    }));
    const { error } = await admin.from('sac_master').upsert(chunk, { onConflict: 'sac_code' });
    if (error) {
      throw new Error(`Failed upserting sac_master batch at offset ${i}: ${error.message}`);
    }
  }

  const hsnWarnings = parsed.warnings.filter((w) => w.sheet === 'HSN_MSTR');
  const sacWarnings = parsed.warnings.filter((w) => w.sheet === 'SAC_MSTR');

  await admin.from('hsn_sac_import_batches').upsert(
    [
      {
        source_filename: parsed.sourceFilename,
        source_sheet: 'HSN_MSTR',
        import_timestamp: now,
        dataset_version: parsed.datasetVersion,
        file_checksum: parsed.fileChecksum,
        total_rows: parsed.hsnStats.totalRows,
        accepted_rows: parsed.hsnStats.acceptedRows,
        rejected_rows: parsed.hsnStats.rejectedRows,
        duplicate_rows: parsed.hsnStats.duplicateRows,
        warning_rows: parsed.hsnStats.warningRows,
        warnings: hsnWarnings.slice(0, 200),
        status: 'completed',
      },
      {
        source_filename: parsed.sourceFilename,
        source_sheet: 'SAC_MSTR',
        import_timestamp: now,
        dataset_version: parsed.datasetVersion,
        file_checksum: parsed.fileChecksum,
        total_rows: parsed.sacStats.totalRows,
        accepted_rows: parsed.sacStats.acceptedRows,
        rejected_rows: parsed.sacStats.rejectedRows,
        duplicate_rows: parsed.sacStats.duplicateRows,
        warning_rows: parsed.sacStats.warningRows,
        warnings: sacWarnings.slice(0, 200),
        status: 'completed',
      },
    ],
    { onConflict: 'file_checksum,source_sheet' }
  );

  const [finalHsn, finalSac] = await Promise.all([
    admin.from('hsn_master').select('id', { count: 'exact', head: true }),
    admin.from('sac_master').select('id', { count: 'exact', head: true }),
  ]);

  const dbHsn = finalHsn.count ?? null;
  const dbSac = finalSac.count ?? null;

  return {
    success: true,
    alreadyImported: false,
    sourceFilename: parsed.sourceFilename,
    datasetVersion: parsed.datasetVersion,
    fileChecksum: parsed.fileChecksum,
    parsedCounts: {
      hsn: parsed.hsnRecords.length,
      sac: parsed.sacRecords.length,
      total: parsed.totalAccepted,
    },
    expectedCounts: {
      hsn: EXPECTED_HSN_COUNT,
      sac: EXPECTED_SAC_COUNT,
      total: EXPECTED_TOTAL_COUNT,
    },
    verifiedDbCounts: {
      hsn: dbHsn,
      sac: dbSac,
      total: dbHsn !== null && dbSac !== null ? dbHsn + dbSac : null,
    },
    duplicatesDetected: parsed.hsnStats.duplicateRows + parsed.sacStats.duplicateRows,
    rejectedCount: parsed.hsnStats.rejectedRows + parsed.sacStats.rejectedRows,
    warningsCount: parsed.warnings.length,
    warnings: parsed.warnings,
    errors: parsed.errors,
    message: `Imported ${parsed.hsnRecords.length} HSN rows and ${parsed.sacRecords.length} SAC rows into Supabase.`,
  };
}
