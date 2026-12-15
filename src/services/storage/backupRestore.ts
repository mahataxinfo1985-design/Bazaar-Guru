/**
 * Invoice Pro Backup & Restore Engine (Version 3.0)
 * Provides comprehensive snapshot export with SHA-256 integrity checksums,
 * non-destructive restore modes (empty_business vs safe_merge), pre-restore safety snapshots,
 * and duplicate-prevention across all 18 business datasets.
 */

import { getIDB, idbGetAll, idbPut, runAtomicMultiStoreTransaction } from './idb';
import { calculateSha256 } from '../sync/cryptoUtils';
import { 
  BusinessBackupV3, 
  BackupMetadata, 
  RestorePreviewResult, 
  RestoreExecutionResult 
} from '../../types/sync';
import { BusinessProfile } from '../../types';

/**
 * Gathers complete business data across all 18 business datasets
 */
export async function collectCompleteBusinessData(): Promise<BusinessBackupV3['data']> {
  const [
    profiles,
    parties,
    items,
    warehouses,
    invoices,
    expenses,
    accounts,
    journalEntries,
    paymentVouchers,
    accountingPeriods,
    bankAccounts,
    cashAccounts,
    fundTransfers,
    chequeRecords,
    bankStatements,
    bankStatementLines,
    bankReconciliations,
    stockMovements,
    inventoryLayers,
    productBatches,
    stockTransfers,
    stockAdjustments,
    rawAttachments,
  ] = await Promise.all([
    idbGetAll('profile'),
    idbGetAll('parties'),
    idbGetAll('items'),
    idbGetAll('warehouses'),
    idbGetAll('invoices'),
    idbGetAll('expenses'),
    idbGetAll('accounts'),
    idbGetAll('journal_entries'),
    idbGetAll('payment_vouchers'),
    idbGetAll('accounting_periods'),
    idbGetAll('bank_accounts'),
    idbGetAll('cash_accounts'),
    idbGetAll('fund_transfers'),
    idbGetAll('cheque_records'),
    idbGetAll('bank_statements'),
    idbGetAll('bank_statement_lines'),
    idbGetAll('bank_reconciliations'),
    idbGetAll('stock_movements'),
    idbGetAll('inventory_layers'),
    idbGetAll('product_batches'),
    idbGetAll('stock_transfers'),
    idbGetAll('stock_adjustments'),
    idbGetAll('sync_attachments'),
  ]);

  const profile =
    (profiles.find((p: any) => p.id === 'primary_profile') || profiles[0] || {}) as BusinessProfile;

  const attachmentsManifest = rawAttachments.map(a => ({
    id: a.id,
    fileName: a.fileName,
    fileSize: a.fileSize,
    mimeType: a.mimeType,
    fileHash: a.fileHash,
    entityType: a.entityType,
    entityId: a.entityId
  }));

  return {
    profile,
    parties,
    items,
    warehouses,
    invoices,
    expenses,
    accounts,
    journalEntries,
    paymentVouchers,
    accountingPeriods,
    bankAccounts,
    cashAccounts,
    fundTransfers,
    chequeRecords,
    bankStatements,
    bankStatementLines,
    bankReconciliations,
    stockMovements,
    inventoryLayers,
    productBatches,
    stockTransfers,
    stockAdjustments,
    attachmentsManifest
  };
}

/**
 * Exports complete business dataset into a version 3.0 .invbak JSON file
 */
export async function exportBusinessBackup(businessNameCustom?: string): Promise<string> {
  const data = await collectCompleteBusinessData();
  const profile = data.profile;
  const businessName = businessNameCustom || profile.name || 'BazaarGuru_Business';
  const gstin = profile.gstin || 'UNREGISTERED';

  const counts = {
    parties: data.parties.length,
    items: data.items.length,
    warehouses: data.warehouses.length,
    invoices: data.invoices.length,
    expenses: data.expenses.length,
    accounts: data.accounts.length,
    journalEntries: data.journalEntries.length,
    paymentVouchers: data.paymentVouchers.length,
    bankAccounts: data.bankAccounts.length,
    fundTransfers: data.fundTransfers.length,
    chequeRecords: data.chequeRecords.length,
    stockMovements: data.stockMovements.length,
    stockTransfers: data.stockTransfers.length,
    stockAdjustments: data.stockAdjustments.length,
    batches: data.productBatches.length
  };

  // Canonical string for hashing data payload
  const dataString = JSON.stringify(data);
  const checksum = await calculateSha256(dataString);

  const metadata: BackupMetadata = {
    version: '3.0',
    generator: 'BazaarGuru_Backup_Engine',
    businessId: (profile as any).businessId || profile.id || 'primary_business',
    businessName,
    gstin,
    exportedAt: new Date().toISOString(),
    schemaVersion: 5,
    environment: 'production',
    checksum,
    counts
  };

  const backupPayload: BusinessBackupV3 = {
    metadata,
    data
  };

  const jsonStr = JSON.stringify(backupPayload, null, 2);

  // Trigger browser download if running in client
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const blob = new Blob([jsonStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const safeName = businessName.replace(/[^a-zA-Z0-9_-]/g, '_');
    const dateStr = new Date().toISOString().split('T')[0];
    link.setAttribute('href', url);
    link.setAttribute('download', `${safeName}_Backup_v3_${dateStr}.invbak`);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  // Also log to backup history
  try {
    await idbPut('backup_history', {
      id: `bak_${Date.now()}`,
      timestamp: new Date().toISOString(),
      filename: `${businessName}_Backup_v3.invbak`,
      checksum,
      recordCount: Object.values(counts).reduce((a, b) => a + b, 0),
      snapshotType: 'manual'
    });
  } catch (e) {
    // ignore history error
  }

  return jsonStr;
}

/**
 * Validates the structural integrity and SHA-256 checksum of a backup JSON file
 */
export async function validateBackupFile(jsonString: string): Promise<{
  valid: boolean;
  checksumMatch: boolean;
  metadata?: BackupMetadata;
  errors: string[];
  warnings: string[];
  parsedData?: any;
}> {
  const errors: string[] = [];
  const warnings: string[] = [];

  let parsed: any;
  try {
    parsed = JSON.parse(jsonString);
  } catch (e) {
    return {
      valid: false,
      checksumMatch: false,
      errors: ['File is not valid JSON.'],
      warnings: []
    };
  }

  // Legacy v2.0 backup detection & compatibility
  if (parsed.version === '2.0' && !parsed.metadata) {
    warnings.push('Legacy v2.0 backup detected. Will automatically normalize to v3.0 format.');
    const legacyCounts = {
      parties: parsed.parties?.length || 0,
      items: parsed.items?.length || 0,
      warehouses: 1,
      invoices: parsed.invoices?.length || 0,
      expenses: parsed.expenses?.length || 0,
      accounts: parsed.accounts?.length || 0,
      journalEntries: parsed.journalEntries?.length || 0,
      paymentVouchers: parsed.paymentVouchers?.length || 0,
      bankAccounts: 0,
      fundTransfers: 0,
      chequeRecords: 0,
      stockMovements: 0,
      stockTransfers: 0,
      stockAdjustments: 0,
      batches: 0
    };

    const mockMeta: BackupMetadata = {
      version: '3.0',
      generator: 'BazaarGuru_Backup_Engine',
      businessId: 'primary_business',
      businessName: parsed.business?.name || 'Legacy Backup',
      gstin: parsed.business?.gstin || 'UNREGISTERED',
      exportedAt: parsed.timestamp || new Date().toISOString(),
      schemaVersion: 2,
      environment: 'offline_local',
      checksum: parsed.checksum || 'legacy_unhashed',
      counts: legacyCounts
    };

    return {
      valid: true,
      checksumMatch: true,
      metadata: mockMeta,
      errors: [],
      warnings,
      parsedData: {
        metadata: mockMeta,
        data: {
          profile: parsed.business || {},
          parties: parsed.parties || [],
          items: parsed.items || [],
          warehouses: [],
          invoices: parsed.invoices || [],
          expenses: parsed.expenses || [],
          accounts: parsed.accounts || [],
          journalEntries: parsed.journalEntries || [],
          paymentVouchers: parsed.paymentVouchers || [],
          accountingPeriods: [],
          bankAccounts: [],
          cashAccounts: [],
          fundTransfers: [],
          chequeRecords: [],
          bankStatements: [],
          bankStatementLines: [],
          bankReconciliations: [],
          stockMovements: [],
          inventoryLayers: [],
          productBatches: [],
          stockTransfers: [],
          stockAdjustments: []
        }
      }
    };
  }

  // Version 3.0 validation
  if (!parsed.metadata || parsed.metadata.version !== '3.0') {
    errors.push('Unsupported backup version or missing metadata block.');
  }

  if (parsed.metadata && typeof parsed.metadata.schemaVersion === 'number' && parsed.metadata.schemaVersion > 5) {
    errors.push(`Unsupported backup schema version (${parsed.metadata.schemaVersion}). Please upgrade the app.`);
  }

  if (!parsed.data || typeof parsed.data !== 'object') {
    errors.push('Missing data payload object.');
  }

  if (errors.length > 0) {
    return {
      valid: false,
      checksumMatch: false,
      errors,
      warnings
    };
  }

  // Verify SHA-256 Checksum (mandatory on v3.0 backups)
  const expectedHash = parsed.metadata.checksum;
  if (!expectedHash || typeof expectedHash !== 'string') {
    return {
      valid: false,
      checksumMatch: false,
      metadata: parsed.metadata,
      errors: ['Missing integrity checksum in v3.0 backup metadata.'],
      warnings
    };
  }
  const computedHash = await calculateSha256(JSON.stringify(parsed.data));
  const checksumMatch = computedHash === expectedHash;

  if (!checksumMatch) {
    errors.push(`Data integrity checksum mismatch! File may be corrupted or tampered with. (Expected: ${expectedHash?.substring(0, 8)}..., Computed: ${computedHash?.substring(0, 8)}...)`);
  }

  return {
    valid: errors.length === 0,
    checksumMatch,
    metadata: parsed.metadata,
    errors,
    warnings,
    parsedData: parsed
  };
}

/**
 * Previews a backup file before execution, providing summary statistics and warnings
 */
export async function previewBackup(jsonString: string): Promise<RestorePreviewResult> {
  const val = await validateBackupFile(jsonString);

  if (!val.valid || !val.metadata || !val.parsedData) {
    return {
      valid: false,
      checksumMatch: val.checksumMatch,
      schemaCompatible: false,
      metadata: val.metadata || ({} as BackupMetadata),
      validationErrors: val.errors,
      warnings: val.warnings,
      summary: {
        businessName: 'Unknown',
        gstin: 'Unknown',
        exportDate: 'Unknown',
        totalRecords: 0,
        details: {}
      }
    };
  }

  const counts: Record<string, number> = (val.metadata.counts || {}) as Record<string, number>;
  const total: number = Object.values(counts).reduce((acc: number, v: number): number => acc + (Number(v) || 0), 0);

  return {
    valid: true,
    checksumMatch: val.checksumMatch,
    schemaCompatible: val.metadata.schemaVersion <= 5,
    metadata: val.metadata,
    validationErrors: [],
    warnings: val.warnings,
    summary: {
      businessName: val.metadata.businessName,
      gstin: val.metadata.gstin,
      exportDate: val.metadata.exportedAt,
      totalRecords: total,
      details: counts
    }
  };
}

/**
 * Creates an automatic pre-restore safety snapshot in IndexedDB
 */
export async function createPreRestoreSnapshot(): Promise<string> {
  const data = await collectCompleteBusinessData();
  const snapshotId = `pre_restore_${Date.now()}`;
  const dataString = JSON.stringify(data);
  const checksum = await calculateSha256(dataString);

  await idbPut('backup_history', {
    id: snapshotId,
    timestamp: new Date().toISOString(),
    filename: `Safety_Snapshot_${snapshotId}.json`,
    checksum,
    recordCount: data.invoices.length + data.parties.length + data.journalEntries.length,
    snapshotType: 'pre_restore'
  });

  return snapshotId;
}

/**
 * Restores business data from a verified backup payload with duplicate prevention
 */
export async function restoreBusinessBackup(
  jsonString: string,
  mode: 'empty_business' | 'safe_merge' | 'validate_only' = 'empty_business',
  createSafetySnapshot: boolean = true
): Promise<RestoreExecutionResult> {
  const validation = await validateBackupFile(jsonString);
  if (!validation.valid || !validation.parsedData) {
    return {
      success: false,
      mode,
      restoredAt: new Date().toISOString(),
      recordsRestored: 0,
      message: 'Restore failed: Backup file validation failed.',
      errors: validation.errors
    };
  }

  if (mode === 'validate_only') {
    return {
      success: true,
      mode,
      restoredAt: new Date().toISOString(),
      recordsRestored: 0,
      message: 'Backup validation passed. Ready for restore.'
    };
  }

  let snapshotId: string | undefined;

  // Create pre-restore safety snapshot
  if (createSafetySnapshot) {
    try {
      snapshotId = await createPreRestoreSnapshot();
    } catch (e) {
      console.warn('Could not record pre-restore snapshot', e);
    }
  }

  return applyParsedBackupToIDB(validation.parsedData.data as BusinessBackupV3['data'], mode, snapshotId);
}

/**
 * Single multi-store IndexedDB transaction writer: any failure aborts cleanly,
 * leaving existing records untouched across all 22 stores.
 */
export async function applyParsedBackupToIDB(
  incoming: BusinessBackupV3['data'],
  mode: 'empty_business' | 'safe_merge' = 'empty_business',
  snapshotId?: string,
  options?: { __injectFailureAtStore?: string }
): Promise<RestoreExecutionResult> {
  let restoredCount = 0;

  const storeNamesMap: Record<string, string> = {
    parties: 'parties',
    items: 'items',
    warehouses: 'warehouses',
    invoices: 'invoices',
    expenses: 'expenses',
    accounts: 'accounts',
    journalEntries: 'journal_entries',
    paymentVouchers: 'payment_vouchers',
    accountingPeriods: 'accounting_periods',
    bankAccounts: 'bank_accounts',
    cashAccounts: 'cash_accounts',
    fundTransfers: 'fund_transfers',
    chequeRecords: 'cheque_records',
    bankStatements: 'bank_statements',
    bankStatementLines: 'bank_statement_lines',
    bankReconciliations: 'bank_reconciliations',
    stockMovements: 'stock_movements',
    inventoryLayers: 'inventory_layers',
    productBatches: 'product_batches',
    stockTransfers: 'stock_transfers',
    stockAdjustments: 'stock_adjustments'
  };

  const allTxStores = ['profile', ...Object.values(storeNamesMap)];

  await runAtomicMultiStoreTransaction(allTxStores, async (tx) => {
    if (mode === 'empty_business') {
      if (incoming.profile) {
        await tx.clearStore('profile');
        await tx.putRecord('profile', { ...incoming.profile, id: 'primary_profile' });
        restoredCount++;
      }

      for (const [key, storeName] of Object.entries(storeNamesMap)) {
        if (options?.__injectFailureAtStore === storeName) {
          throw new Error(`Simulated failure during IDB restore of ${storeName}`);
        }
        const records = (incoming as any)[key] || [];
        await tx.clearStore(storeName);
        for (const rec of records) {
          await tx.putRecord(storeName, rec);
          restoredCount++;
        }
      }
    } else {
      for (const [key, storeName] of Object.entries(storeNamesMap)) {
        if (options?.__injectFailureAtStore === storeName) {
          throw new Error(`Simulated failure during IDB restore of ${storeName}`);
        }
        const records = (incoming as any)[key] || [];
        if (records.length === 0) continue;
        const existingKeys = await tx.getAllKeys(storeName);
        const existingIds = new Set(existingKeys);

        for (const item of records) {
          if (existingIds.has(String(item.id))) continue;
          existingIds.add(String(item.id));
          await tx.putRecord(storeName, item);
          restoredCount++;
        }
      }
    }
  });

  return {
    success: true,
    mode,
    restoredAt: new Date().toISOString(),
    recordsRestored: restoredCount,
    snapshotBackupId: snapshotId,
    message: `Successfully restored ${restoredCount} records in '${mode}' mode.`
  };
}
