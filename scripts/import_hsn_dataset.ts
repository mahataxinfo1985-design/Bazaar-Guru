/**
 * CLI script to import an official CBIC 8-digit HSN/SAC CSV or JSON file
 * into Bazaar-Guru's backend HSN master SQLite database (and optionally Supabase hsn_master).
 *
 * Usage:
 *   npx tsx scripts/import_hsn_dataset.ts --file path/to/cbic_hsn.csv --version CBIC-2026-Q4 --source "CBIC Notification"
 */
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { getHsnRepository } from '../server/hsn/hsnRepository';
import { loadHsnDatasetIntoRepository } from '../server/hsn/hsnDatasetLoader';

dotenv.config();

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

async function main() {
  const filePath = getArg('--file');
  if (!filePath) {
    console.error('Missing --file argument. Example: npx tsx scripts/import_hsn_dataset.ts --file hsn.csv');
    process.exit(1);
  }
  const absPath = path.resolve(process.cwd(), filePath);
  if (!fs.existsSync(absPath)) {
    console.error('File not found:', absPath);
    process.exit(1);
  }

  const ext = path.extname(absPath).toLowerCase() === '.json' ? 'json' : 'csv';
  const version = getArg('--version') || `CBIC-IMPORT-${new Date().toISOString().split('T')[0]}`;
  const source = getArg('--source') || 'Official CBIC HSN Tariff File';
  const raw = fs.readFileSync(absPath, 'utf-8');

  const repo = getHsnRepository();
  const result = loadHsnDatasetIntoRepository(repo, raw, ext, { datasetVersion: version, source });
  console.log('HSN Import Result:', JSON.stringify(result, null, 2));
  console.log('Updated Stats:', JSON.stringify(repo.getStats(), null, 2));
}

main().catch(err => {
  console.error('HSN import failed:', err);
  process.exit(1);
});
