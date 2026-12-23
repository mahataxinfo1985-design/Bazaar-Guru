import { BusinessBackupV3, RestorePreviewResult, RestoreExecutionResult } from '../../types/sync';

export type BackupFormat = 'invbak' | 'json' | 'csv' | 'vyb';

export type UnifiedRestoreMode = 'empty_business' | 'safe_merge' | 'new_business' | 'validate_only';

export interface UnifiedRestorePreview extends RestorePreviewResult {
  format: BackupFormat;
  schemaVersionLabel: string;
  requiresPassphrase?: boolean;
  isLegacyPlainJson?: boolean;
  compatibilityNotice?: string;
  unmappedTables?: Array<{ table: string; rowCount: number; reason: string }>;
  unmappedFields?: Array<{ sourceTable: string; fields: string[]; reason: string }>;
  skippedRecords?: Array<{ collection: string; recordId: string; reason: string }>;
  attachmentsReport?: {
    declaredCount: number;
    metadataPreservedCount: number;
    missingBinariesCount: number;
    note: string;
  };
  hsnAudit?: {
    totalChecked: number;
    validActiveCount: number;
    historicalUnverifiedCount: number;
    inactiveOrMismatchCount: number;
    missingOrInvalidCount: number;
    flaggedEntries: Array<{
      sourceTable: string;
      sourceRecordId: string;
      itemName: string;
      hsnCode: string;
      status: string;
      note: string;
    }>;
  };
  conflicts?: {
    duplicateInvoiceNumbers: string[];
    duplicatePartyIds: string[];
    duplicateItemIds: string[];
    totalConflicts: number;
  };
  idMappingsCount?: number;
  parsedBackup?: BusinessBackupV3;
  serverEncryptedContentBase64?: string;
  serverContentBase64?: string;
  serverFileName?: string;
}

export interface UnifiedRestoreReport extends RestoreExecutionResult {
  format: BackupFormat;
  restoredBusinessId?: string;
  countsByModule: Record<string, number>;
  skippedDuplicates: number;
  skippedRecords?: Array<{ collection: string; recordId: string; reason: string }>;
  idMappingsCount: number;
  hsnAuditSummary?: UnifiedRestorePreview['hsnAudit'];
  unmappedTablesCount: number;
  unmappedTables?: Array<{ table: string; rowCount: number; reason: string }>;
  attachmentsReport?: UnifiedRestorePreview['attachmentsReport'];
  cloudSynced: boolean;
}
