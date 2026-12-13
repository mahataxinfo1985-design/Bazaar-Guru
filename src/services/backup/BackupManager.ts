import { InvBakAdapter } from './InvBakAdapter';
import { JsonBackupAdapter } from './JsonBackupAdapter';
import { VybImportAdapter } from './VybImportAdapter';
import { VybExportAdapter } from './VybExportAdapter';
import { BackupValidator } from './BackupValidator';
import { BackupRestorer } from './BackupRestorer';
import { BackupMigrationService } from './BackupMigrationService';
import {
  BackupFormat,
  UnifiedRestoreMode,
  UnifiedRestorePreview,
  UnifiedRestoreReport,
} from './BackupTypes';

export class BackupManager {
  public readonly invBak = new InvBakAdapter();
  public readonly jsonAdapter = new JsonBackupAdapter();
  public readonly vybImport = new VybImportAdapter();
  public readonly vybExport = new VybExportAdapter();
  public readonly validator = new BackupValidator();
  public readonly restorer = new BackupRestorer();
  public readonly migrationService = new BackupMigrationService();

  public async exportBackup(
    format: BackupFormat,
    businessName?: string
  ): Promise<{ filename: string; format: BackupFormat; checksum?: string; notice?: string }> {
    if (format === 'vyb') {
      const res = await this.vybExport.exportBackup(businessName);
      return {
        filename: res.filename,
        format: 'vyb',
        checksum: res.metadata?.checksumSha256,
        notice: res.metadata?.compatibilityNotice,
      };
    }

    if (format === 'json') {
      const res = await this.jsonAdapter.exportBackup(businessName);
      return {
        filename: res.filename,
        format: 'json',
        checksum: res.checksum,
      };
    }

    const res = await this.invBak.exportBackup(businessName);
    return {
      filename: res.filename,
      format: 'invbak',
      checksum: res.checksum,
    };
  }

  public async previewBackupFile(file: File): Promise<UnifiedRestorePreview> {
    const buffer = await file.arrayBuffer();
    const headerBytes = new Uint8Array(buffer.slice(0, 8));
    const detected = this.validator.detectFormat(file, headerBytes);

    let preview: UnifiedRestorePreview;
    if (detected === 'vyb') {
      preview = await this.vybImport.previewAndParse(buffer, file.name);
    } else {
      const text = new TextDecoder('utf-8').decode(buffer);
      preview =
        detected === 'invbak'
          ? await this.invBak.preview(text)
          : await this.jsonAdapter.preview(text);
    }

    if (preview.valid && preview.parsedBackup) {
      preview.conflicts = await this.validator.detectConflicts(preview.parsedBackup);
    }

    return preview;
  }

  public async restore(
    preview: UnifiedRestorePreview,
    mode: UnifiedRestoreMode
  ): Promise<UnifiedRestoreReport> {
    return this.restorer.executeRestore(preview, mode);
  }

  public async rollback(): Promise<boolean> {
    return this.restorer.rollbackFromLastSnapshot();
  }
}

export const backupManager = new BackupManager();
