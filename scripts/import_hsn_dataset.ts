/**
 * Controlled CLI script to parse HSN_SAC.xlsx and import both HSN_MSTR & SAC_MSTR
 * into Supabase PostgreSQL (`public.hsn_master`, `public.sac_master`, `public.hsn_sac_import_batches`).
 *
 * Usage:
 *   npx tsx scripts/import_hsn_dataset.ts
 *   npx tsx scripts/import_hsn_dataset.ts --file server/data/HSN_SAC.xlsx --version HSN_SAC-2026
 */
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { importWorkbookToSupabase, resolveDefaultWorkbookPath } from '../server/hsn/supabaseHsnImporter';

dotenv.config();

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

async function main() {
  const argPath = getArg('--file');
  const absPath = argPath ? path.resolve(process.cwd(), argPath) : resolveDefaultWorkbookPath();
  if (!absPath || !fs.existsSync(absPath)) {
    console.error('Workbook not found. Pass --file path/to/HSN_SAC.xlsx');
    process.exit(1);
  }

  const version = getArg('--version');
  const force = process.argv.includes('--force');

  const summary = await importWorkbookToSupabase(absPath, {
    sourceFilename: path.basename(absPath),
    datasetVersion: version,
    force,
  });

  console.log(JSON.stringify(summary, null, 2));
  if (!summary.success && summary.migrationRequired) {
    process.exit(2);
  }
}

main().catch((err) => {
  console.error('HSN/SAC import failed:', err);
  process.exit(1);
});
