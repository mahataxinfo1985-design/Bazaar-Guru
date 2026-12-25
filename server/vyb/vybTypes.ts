import { BusinessBackupV3 } from '../../src/types/sync';
import { CompleteBusinessSettings } from '../../src/types/settings';

export interface VybZipEntryInfo {
  name: string;
  compressedSize: number;
  uncompressedSize: number;
  compressionRatio: number;
  isDirectory: boolean;
}

export interface VybTableColumnSchema {
  cid: number;
  name: string;
  type: string;
  notnull: boolean;
  defaultValue: any;
  pk: boolean;
}

export interface VybForeignKeySchema {
  id: number;
  seq: number;
  table: string;
  from: string;
  to: string;
}

export interface VybTableInspection {
  name: string;
  rowCount: number;
  columns: VybTableColumnSchema[];
  foreignKeys: VybForeignKeySchema[];
  mappedTo?: string;
}

export interface VybInspectionResult {
  valid: boolean;
  fileSizeBytes: number;
  hasHtmlDirectory: boolean;
  vypFilename: string | null;
  zipEntries: VybZipEntryInfo[];
  sqliteMeta: {
    userVersion: number;
    schemaVersion: number;
    pageSize: number;
    encoding: string;
    integrityCheck: string;
    foreignKeyViolations: number;
    appVersion?: string | null;
    declaredDbVersion?: string | null;
  };
  objectCounts: {
    total: number;
    tables: number;
    views: number;
    indexes: number;
    triggers: number;
  };
  tables: VybTableInspection[];
  views: string[];
  supportedSchemaVersion: boolean;
  warnings: string[];
  errors: string[];
  businessSummary?: {
    firmName: string;
    gstin: string;
    state: string;
    recordCounts: Record<string, number>;
  };
}

export type VybHsnStatus =
  | 'valid_active'
  | 'historical_unverified'
  | 'inactive_code'
  | 'effective_date_mismatch'
  | 'invalid_format'
  | 'missing_code';

export interface VybHsnAuditEntry {
  sourceTable: 'kb_items' | 'kb_lineitems';
  sourceRecordId: string;
  itemName: string;
  hsnCode: string;
  status: VybHsnStatus;
  officialDescription?: string;
  note: string;
}

export interface VybIdMappingEntry {
  sourceSystem: string;
  sourceSchemaVersion: number;
  sourceTable: string;
  sourceRecordId: string;
  destinationTable: string;
  destinationRecordId: string;
}

export interface VybImportResult {
  success: boolean;
  sourceSchemaVersion: number;
  adapterName: string;
  inspection: VybInspectionResult;
  backupPayload: BusinessBackupV3;
  extractedSettings?: Partial<CompleteBusinessSettings>;
  idMappings: VybIdMappingEntry[];
  hsnAudit: {
    totalChecked: number;
    validActiveCount: number;
    historicalUnverifiedCount: number;
    inactiveOrMismatchCount: number;
    missingOrInvalidCount: number;
    flaggedEntries: VybHsnAuditEntry[];
  };
  unmappedTables: Array<{ table: string; rowCount: number; reason: string }>;
  unmappedFields: Array<{ sourceTable: string; fields: string[]; reason: string }>;
  skippedRecords?: Array<{ sourceTable: string; sourceRecordId: string; reason: string }>;
  warnings: string[];
  errors: string[];
}

export interface VybExportOptions {
  businessName?: string;
  format?: 'vyb';
}

export interface VybExportMetadata {
  format: 'vyb';
  compatibilityLevel: 'best_effort_v111_compatible';
  compatibilityNotice: string;
  sqliteUserVersion: number;
  integrityCheck: string;
  foreignKeyViolations: number;
  vypFilename: string;
  archiveEntries: string[];
  recordCounts: Record<string, number>;
  checksumSha256: string;
  exportedAt: string;
}
