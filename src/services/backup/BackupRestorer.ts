import { idbClear, idbGetAll, idbPut } from '../storage/idb';
import {
  applyParsedBackupToIDB,
  collectCompleteBusinessData,
} from '../storage/backupRestore';
import { calculateSha256 } from '../sync/cryptoUtils';
import { pushLocalDataToCloud } from '../storage/cloudMigrator';
import { supabase } from '../../lib/supabase';
import { prepareBackupForRestore } from './backupRestoreIdMapper';
import { UnifiedRestoreMode, UnifiedRestorePreview, UnifiedRestoreReport } from './BackupTypes';

const ROLLBACK_STORAGE_KEY = 'bazaar_guru_pre_restore_rollback_v1';

export class BackupRestorer {
  /**
   * Executes restoration with complete-store safety snapshot (IDB + sessionStorage fallback),
   * single multi-store IDB atomic transaction, duplicate/conflict prevention, and rollback-on-failure.
   */
  public async executeRestore(
    preview: UnifiedRestorePreview,
    mode: UnifiedRestoreMode,
    options?: {
      newBusinessName?: string;
      __injectSnapshotFailure?: boolean;
      __injectIdbFailureAtStore?: string;
    }
  ): Promise<UnifiedRestoreReport> {
    if (!preview.valid || !preview.parsedBackup) {
      return {
        success: false,
        mode: mode === 'new_business' ? 'empty_business' : mode,
        format: preview.format,
        restoredAt: new Date().toISOString(),
        recordsRestored: 0,
        countsByModule: {},
        skippedDuplicates: 0,
        idMappingsCount: preview.idMappingsCount || 0,
        unmappedTablesCount: preview.unmappedTables?.length || 0,
        cloudSynced: false,
        message: 'Restore aborted: Backup validation failed.',
        errors: preview.validationErrors,
      };
    }

    if (mode === 'validate_only') {
      return {
        success: true,
        mode: 'validate_only',
        format: preview.format,
        restoredAt: new Date().toISOString(),
        recordsRestored: 0,
        countsByModule: preview.summary?.details || {},
        skippedDuplicates: 0,
        idMappingsCount: preview.idMappingsCount || 0,
        hsnAuditSummary: preview.hsnAudit,
        unmappedTablesCount: preview.unmappedTables?.length || 0,
        cloudSynced: false,
        message: 'Validation passed. Historical backup is ready to restore.',
      };
    }

    // 1. Capture FULL-STORE pre-restore safety snapshot BEFORE any mutation; abort if snapshot fails!
    const snapshotId = `pre_restore_${Date.now()}`;
    let fullSnapshotData: Awaited<ReturnType<typeof collectCompleteBusinessData>>;
    let snapshotPersistedToIdb = false;
    let snapshotPersistedToSession = false;

    try {
      if (options?.__injectSnapshotFailure) {
        throw new Error('Simulated pre-restore snapshot storage failure');
      }
      fullSnapshotData = await collectCompleteBusinessData();
      const checksum = await calculateSha256(JSON.stringify(fullSnapshotData));
      const totalCount =
        (fullSnapshotData.parties?.length || 0) +
        (fullSnapshotData.items?.length || 0) +
        (fullSnapshotData.warehouses?.length || 0) +
        (fullSnapshotData.invoices?.length || 0) +
        (fullSnapshotData.expenses?.length || 0) +
        (fullSnapshotData.accounts?.length || 0) +
        (fullSnapshotData.journalEntries?.length || 0) +
        (fullSnapshotData.paymentVouchers?.length || 0) +
        (fullSnapshotData.productBatches?.length || 0) +
        (fullSnapshotData.bankAccounts?.length || 0);

      // Persist full snapshot in IndexedDB backup_history (handles large snapshots beyond 5MB sessionStorage cap)
      await idbPut('backup_history', {
        id: snapshotId,
        timestamp: new Date().toISOString(),
        filename: `Safety_Snapshot_${snapshotId}.json`,
        checksum,
        recordCount: totalCount,
        snapshotType: 'pre_restore',
        snapshotData: fullSnapshotData,
      });
      snapshotPersistedToIdb = true;

      if (typeof sessionStorage !== 'undefined') {
        try {
          sessionStorage.setItem(
            ROLLBACK_STORAGE_KEY,
            JSON.stringify({ snapshotId, snapshotData: fullSnapshotData })
          );
          snapshotPersistedToSession = true;
        } catch {
          // sessionStorage quota exceeded -> IDB snapshot remains authoritative
        }
      }
    } catch (snapErr: any) {
      return {
        success: false,
        mode: mode === 'new_business' ? 'empty_business' : mode,
        format: preview.format,
        restoredAt: new Date().toISOString(),
        recordsRestored: 0,
        countsByModule: preview.summary?.details || {},
        skippedDuplicates: 0,
        idMappingsCount: preview.idMappingsCount || 0,
        unmappedTablesCount: preview.unmappedTables?.length || 0,
        cloudSynced: false,
        message: `Restore aborted: Unable to create pre-restore safety snapshot (${snapErr?.message || 'storage failure'}).`,
        errors: [snapErr?.message || 'Pre-restore safety snapshot failed'],
      };
    }

    if (!snapshotPersistedToIdb && !snapshotPersistedToSession) {
      return {
        success: false,
        mode: mode === 'new_business' ? 'empty_business' : mode,
        format: preview.format,
        restoredAt: new Date().toISOString(),
        recordsRestored: 0,
        countsByModule: preview.summary?.details || {},
        skippedDuplicates: 0,
        idMappingsCount: preview.idMappingsCount || 0,
        unmappedTablesCount: preview.unmappedTables?.length || 0,
        cloudSynced: false,
        message: 'Restore aborted: No safety snapshot storage available.',
        errors: ['Pre-restore safety snapshot could not be saved.'],
      };
    }

    const effectiveMode: 'empty_business' | 'safe_merge' =
      mode === 'new_business' ? 'empty_business' : mode;

    const nextBizId =
      mode === 'new_business'
        ? `biz_${Date.now()}`
        : preview.parsedBackup.metadata?.businessId || 'primary_business';

    const prepared = prepareBackupForRestore({
      incoming: preview.parsedBackup.data,
      targetBusinessId: nextBizId,
      remapIds: mode === 'new_business' || preview.format === 'vyb',
    });

    const payloadToRestore = {
      ...preview.parsedBackup,
      metadata: {
        ...preview.parsedBackup.metadata,
        businessId: nextBizId,
        ...(mode === 'new_business' && options?.newBusinessName?.trim()
          ? { businessName: options.newBusinessName.trim() }
          : {}),
      },
      data: {
        ...prepared.data,
        ...(mode === 'new_business' && options?.newBusinessName?.trim()
          ? {
              profile: {
                ...(prepared.data.profile || ({} as any)),
                name: options.newBusinessName.trim(),
              },
            }
          : {}),
      },
    };

    // 2. Persist into local IndexedDB workspace in ONE atomic multi-store transaction FIRST
    let result: UnifiedRestoreReport | any;
    try {
      result = await applyParsedBackupToIDB(payloadToRestore.data, effectiveMode, snapshotId, {
        __injectFailureAtStore: options?.__injectIdbFailureAtStore,
      });
    } catch (idbErr: any) {
      await this.rollbackFromLastSnapshot().catch(() => {});
      return {
        success: false,
        mode: effectiveMode,
        format: preview.format,
        restoredAt: new Date().toISOString(),
        recordsRestored: 0,
        countsByModule: {},
        skippedDuplicates: 0,
        idMappingsCount: preview.idMappingsCount || 0,
        hsnAuditSummary: preview.hsnAudit,
        unmappedTablesCount: preview.unmappedTables?.length || 0,
        cloudSynced: false,
        message: `Atomic IDB restore rolled back cleanly: ${idbErr?.message || 'Transaction error'}`,
        errors: [idbErr?.message || 'IDB transaction aborted'],
      };
    }

    // 3. Push directly to Supabase cloud when authenticated; roll back IDB if cloud push fails!
    let cloudSynced = false;
    const { data: { session } } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
    if (session?.user) {
      const cloudRes = await pushLocalDataToCloud(payloadToRestore.data, effectiveMode);
      cloudSynced = cloudRes.success;
      if (!cloudRes.success) {
        await this.rollbackFromLastSnapshot().catch(() => {});
        return {
          success: false,
          mode: effectiveMode,
          format: preview.format,
          restoredAt: new Date().toISOString(),
          recordsRestored: 0,
          countsByModule: preview.summary?.details || {},
          skippedDuplicates: 0,
          idMappingsCount: preview.idMappingsCount || 0,
          hsnAuditSummary: preview.hsnAudit,
          unmappedTablesCount: preview.unmappedTables?.length || 0,
          cloudSynced: false,
          message: `Cloud restore failed (local state rolled back): ${cloudRes.errors[0] || cloudRes.message}`,
          errors: cloudRes.errors,
        };
      }
    }

    // Clear stale dismissed notifications / old settings when replacing workspace cleanly
    if (effectiveMode === 'empty_business' && typeof localStorage !== 'undefined') {
      localStorage.removeItem('bazaar_guru_dismissed_notifications_v1');
      localStorage.removeItem('bazaar_guru_complete_settings_v1');
      await idbClear('notifications').catch(() => {});
    }

    const totalIncoming = Object.values(preview.summary?.details || {}).reduce(
      (sum, v) => sum + (Number(v) || 0),
      0
    );

    return {
      ...result,
      format: preview.format,
      restoredBusinessId: nextBizId,
      snapshotBackupId: snapshotId,
      countsByModule: preview.summary?.details || {},
      skippedDuplicates:
        effectiveMode === 'safe_merge' ? Math.max(0, totalIncoming - result.recordsRestored) : 0,
      skippedRecords: [...(preview.skippedRecords || []), ...prepared.skippedRecords],
      idMappingsCount: prepared.idMappingsCount || preview.idMappingsCount || 0,
      hsnAuditSummary: preview.hsnAudit,
      unmappedTablesCount: preview.unmappedTables?.length || 0,
      attachmentsReport: prepared.attachmentsReport,
      cloudSynced,
    };
  }

  public async rollbackFromLastSnapshot(): Promise<boolean> {
    let snapshotData: any = null;

    if (typeof sessionStorage !== 'undefined') {
      try {
        const raw = sessionStorage.getItem(ROLLBACK_STORAGE_KEY);
        if (raw) {
          snapshotData = JSON.parse(raw).snapshotData;
          sessionStorage.removeItem(ROLLBACK_STORAGE_KEY);
        }
      } catch {
        // fall through to IDB backup_history
      }
    }

    if (!snapshotData) {
      const history = await idbGetAll('backup_history').catch(() => []);
      const latestPre = history
        .filter((h) => h.snapshotType === 'pre_restore' && h.snapshotData)
        .sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1))[0];
      if (latestPre?.snapshotData) {
        snapshotData = latestPre.snapshotData;
      }
    }

    if (!snapshotData) return false;

    await applyParsedBackupToIDB(snapshotData, 'empty_business');
    return true;
  }
}
