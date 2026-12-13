import { HsnRepository, getHsnRepository } from '../../hsn/hsnRepository';
import { openVybReadOnly, VybSecurityError } from '../vybArchiveParser';
import { VybImportResult, VybInspectionResult } from '../vybTypes';
import { VyaparV111Adapter } from './vyaparV111Adapter';

export interface VybSchemaAdapter {
  readonly version: number;
  readonly name: string;
  canHandle(db: any, userVersion: number): boolean;
  importDatabase(
    db: any,
    inspection: VybInspectionResult,
    hsnRepo: HsnRepository,
    targetBusinessId: string
  ): VybImportResult;
}

const ADAPTERS: VybSchemaAdapter[] = [
  new VyaparV111Adapter(),
];

export function resolveAdapterForDatabase(db: any, userVersion: number): VybSchemaAdapter | null {
  for (const adapter of ADAPTERS) {
    if (adapter.canHandle(db, userVersion)) {
      return adapter;
    }
  }
  return null;
}

export async function inspectVybArchive(archiveBuffer: Buffer | Uint8Array): Promise<VybInspectionResult> {
  return openVybReadOnly(archiveBuffer, async (db, inspection) => {
    const adapter = resolveAdapterForDatabase(db, inspection.sqliteMeta.userVersion);
    if (!adapter) {
      return {
        ...inspection,
        supportedSchemaVersion: false,
        warnings: [
          ...inspection.warnings,
          `Schema version ${inspection.sqliteMeta.userVersion} is unsupported or lacks required Vyapar core tables.`,
        ],
      };
    }

    // Read only safe aggregate summary without writing anything
    const firmRow = db.prepare('SELECT firm_name, firm_gstin_number, firm_state FROM kb_firms LIMIT 1').get() as any;
    const countOf = (tbl: string) => inspection.tables.find(t => t.name === tbl)?.rowCount ?? 0;

    return {
      ...inspection,
      supportedSchemaVersion: true,
      businessSummary: {
        firmName: String(firmRow?.firm_name || 'Unknown Firm'),
        gstin: String(firmRow?.firm_gstin_number || 'UNREGISTERED'),
        state: String(firmRow?.firm_state || ''),
        recordCounts: {
          parties: countOf('kb_names'),
          items: countOf('kb_items'),
          transactions: countOf('kb_transactions'),
          lineItems: countOf('kb_lineitems'),
          taxCodes: countOf('kb_tax_code'),
          paymentTypes: countOf('kb_paymentTypes'),
          journalEntries: countOf('journal_entry'),
        },
      },
    };
  });
}

export async function parseAndImportVybArchive(
  archiveBuffer: Buffer | Uint8Array,
  targetBusinessId: string,
  hsnRepo?: HsnRepository
): Promise<VybImportResult> {
  const repo = hsnRepo || getHsnRepository();
  return openVybReadOnly(archiveBuffer, async (db, inspection) => {
    const adapter = resolveAdapterForDatabase(db, inspection.sqliteMeta.userVersion);
    if (!adapter) {
      throw new VybSecurityError(
        'UNSUPPORTED_VYB_SCHEMA_VERSION',
        `Backup SQLite schema version ${inspection.sqliteMeta.userVersion} is not supported by any registered Vyapar import adapter.`,
        400
      );
    }
    return adapter.importDatabase(db, inspection, repo, targetBusinessId);
  });
}
