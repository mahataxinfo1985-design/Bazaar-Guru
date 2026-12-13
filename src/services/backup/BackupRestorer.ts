import { getIDB } from '../storage/idb';
import { createPreRestoreSnapshot, applyParsedBackupToIDB } from '../storage/backupRestore';
import { pushLocalDataToCloud } from '../storage/cloudMigrator';
import { supabase } from '../../lib/supabase';
import { UnifiedRestoreMode, UnifiedRestorePreview, UnifiedRestoreReport } from './BackupTypes';

const ROLLBACK_STORAGE_KEY = 'bazaar_guru_pre_restore_rollback_v1';

export class BackupRestorer {
  /**
   * Executes restoration with safety snapshot, fast batched IDB & cloud persistence,
   * duplicate/conflict prevention, and rollback-on-failure.
   */
  public async executeRestore(
    preview: UnifiedRestorePreview,
    mode: UnifiedRestoreMode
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

    let snapshotId: string | undefined;
    try {
      snapshotId = await createPreRestoreSnapshot();
      const db = await getIDB();
      const snapshotData = {
        profile: await db.get('profile', 'primary_profile'),
        parties: await db.getAll('parties'),
        items: await db.getAll('items'),
        invoices: await db.getAll('invoices'),
        expenses: await db.getAll('expenses'),
        journalEntries: await db.getAll('journal_entries'),
        paymentVouchers: await db.getAll('payment_vouchers'),
        bankAccounts: await db.getAll('bank_accounts'),
      };
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem(ROLLBACK_STORAGE_KEY, JSON.stringify({ snapshotId, snapshotData }));
      }
    } catch {
      // ignore if sessionStorage quota exceeded
    }

    const effectiveMode: 'empty_business' | 'safe_merge' =
      mode === 'new_business' ? 'empty_business' : mode;

    const payloadToRestore =
      mode === 'new_business'
        ? {
            ...preview.parsedBackup,
            metadata: {
              ...preview.parsedBackup.metadata,
              businessId: `biz_${Date.now()}`,
            },
          }
        : preview.parsedBackup;

    // 1. Push directly to Supabase cloud FIRST (when authenticated) using chunked batch upserts
    let cloudSynced = false;
    const { data: { session } } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
    if (session?.user) {
      const cloudRes = await pushLocalDataToCloud(payloadToRestore.data, effectiveMode);
      cloudSynced = cloudRes.success;
      if (!cloudRes.success) {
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
          message: `Cloud restore failed: ${cloudRes.errors[0] || cloudRes.message}`,
          errors: cloudRes.errors,
        };
      }
    }

    // 2. Persist into local IndexedDB workspace cache in parallel batches
    const result = await applyParsedBackupToIDB(payloadToRestore.data, effectiveMode, snapshotId);

    if (!result.success) {
      await this.rollbackFromLastSnapshot().catch(() => {});
      return {
        ...result,
        format: preview.format,
        countsByModule: {},
        skippedDuplicates: 0,
        idMappingsCount: preview.idMappingsCount || 0,
        hsnAuditSummary: preview.hsnAudit,
        unmappedTablesCount: preview.unmappedTables?.length || 0,
        cloudSynced: false,
      };
    }

    // Clear stale dismissed notifications / old settings when replacing workspace cleanly
    if (effectiveMode === 'empty_business' && typeof localStorage !== 'undefined') {
      localStorage.removeItem('bazaar_guru_dismissed_notifications_v1');
      localStorage.removeItem('bazaar_guru_complete_settings_v1');
      const db = await getIDB().catch(() => null);
      if (db) await db.clear('notifications').catch(() => {});
    }

    const totalIncoming = Object.values(preview.summary?.details || {}).reduce(
      (sum, v) => sum + (Number(v) || 0),
      0
    );

    return {
      ...result,
      format: preview.format,
      snapshotBackupId: snapshotId,
      countsByModule: preview.summary?.details || {},
      skippedDuplicates:
        effectiveMode === 'safe_merge' ? Math.max(0, totalIncoming - result.recordsRestored) : 0,
      idMappingsCount: preview.idMappingsCount || 0,
      hsnAuditSummary: preview.hsnAudit,
      unmappedTablesCount: preview.unmappedTables?.length || 0,
      cloudSynced,
    };
  }

  public async rollbackFromLastSnapshot(): Promise<boolean> {
    if (typeof sessionStorage === 'undefined') return false;
    const raw = sessionStorage.getItem(ROLLBACK_STORAGE_KEY);
    if (!raw) return false;
    const { snapshotData } = JSON.parse(raw);
    const db = await getIDB();

    const pairs: Array<[string, any[]]> = [
      ['parties', snapshotData.parties || []],
      ['items', snapshotData.items || []],
      ['invoices', snapshotData.invoices || []],
      ['expenses', snapshotData.expenses || []],
      ['journal_entries', snapshotData.journalEntries || []],
      ['payment_vouchers', snapshotData.paymentVouchers || []],
      ['bank_accounts', snapshotData.bankAccounts || []],
    ];

    if (snapshotData.profile) {
      await db.put('profile', { ...snapshotData.profile, id: 'primary_profile' });
    }
    for (const [store, list] of pairs) {
      const tx = db.transaction(store as any, 'readwrite');
      await tx.store.clear();
      for (const item of list) {
        await tx.store.put(item);
      }
      await tx.done;
    }
    sessionStorage.removeItem(ROLLBACK_STORAGE_KEY);
    return true;
  }
}
