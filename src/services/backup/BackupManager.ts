import { InvBakAdapter } from './InvBakAdapter';
import { JsonBackupAdapter } from './JsonBackupAdapter';
import { VybImportAdapter } from './VybImportAdapter';
import { BackupValidator } from './BackupValidator';
import { BackupRestorer } from './BackupRestorer';
import { BackupMigrationService } from './BackupMigrationService';
import { parseCsvToBackupData, serializeBackupToCsv } from './csvBackupCodec';
import { isInvBakV2Bytes, verifySha256Sidecar } from '../../../packages/backup-crypto/index';
import {
  bytesToBase64,
  executeServerBackupRestore,
  previewServerInvBak,
} from './invbakServerClient';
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
  public readonly validator = new BackupValidator();
  public readonly restorer = new BackupRestorer();
  public readonly migrationService = new BackupMigrationService();

  public async exportBackup(
    format: 'invbak' | 'json' | 'csv',
    businessName?: string,
    options?: {
      passphrase?: string;
      keyfileBytes?: Uint8Array | null;
      onProgress?: (progress: number) => void;
      forceLegacyPlain?: boolean;
    }
  ): Promise<{
    filename: string;
    sidecarFilename?: string;
    format: 'invbak' | 'json' | 'csv';
    encrypted?: boolean;
    checksum?: string;
    notice?: string;
  }> {
    if (format === 'json') {
      const res = await this.jsonAdapter.exportBackup(businessName);
      return {
        filename: res.filename,
        format: 'json',
        checksum: res.checksum,
      };
    }

    if (format === 'csv') {
      const payload = await this.invBak.buildPayload(businessName);
      const csvStr = serializeBackupToCsv(payload.data);
      const safeName = (payload.metadata.businessName || 'BazaarGuru_Business').replace(/[^a-zA-Z0-9_-]/g, '_');
      const dateStr = new Date().toISOString().split('T')[0];
      const filename = `${safeName}_Backup_${dateStr}.csv`;
      if (typeof window !== 'undefined' && typeof document !== 'undefined') {
        const blob = new Blob([csvStr], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.setAttribute('href', url);
        link.setAttribute('download', filename);
        link.style.visibility = 'hidden';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
      }
      return {
        filename,
        format: 'csv',
        checksum: payload.metadata.checksum,
      };
    }

    const res = await this.invBak.exportBackup(businessName, options);
    return {
      filename: res.filename,
      sidecarFilename: res.sidecarFilename,
      format: 'invbak',
      encrypted: res.encrypted,
      checksum: res.checksum,
    };
  }

  public async previewBackupFile(
    file: File,
    options?: {
      sidecarFile?: File | null;
      sidecarText?: string;
      passphrase?: string;
      keyfileBytes?: Uint8Array | null;
      onProgress?: (progress: number) => void;
    }
  ): Promise<UnifiedRestorePreview> {
    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const headerBytes = bytes.subarray(0, 8);
    const detected = this.validator.detectFormat(file, headerBytes);

    let preview: UnifiedRestorePreview;
    if (detected === 'invbak') {
      // Phase 6: v2 server-wrapped encrypted .invbak needs ONLY the single file (no passphrase, keyfile, or sidecar)
      if (isInvBakV2Bytes(bytes)) {
        return previewServerInvBak(bytes, file.name);
      }

      const sidecarText =
        options?.sidecarText ?? (options?.sidecarFile ? await options.sidecarFile.text() : undefined);
      if (sidecarText) {
        // Check sidecar SHA-256 BEFORE prompting for legacy passphrase
        verifySha256Sidecar(bytes, sidecarText);
      }

      if (this.invBak.needsDecryptionPrompt(bytes) && !options?.passphrase) {
        return {
          valid: false,
          requiresPassphrase: true,
          format: 'invbak',
          schemaVersionLabel: 'Encrypted .invbak Backup',
          checksumMatch: false,
          schemaCompatible: false,
          metadata: {
            version: '3.0',
            generator: 'BazaarGuru_Backup_Engine',
            businessId: '',
            businessName: file.name,
            gstin: '',
            exportedAt: '',
            schemaVersion: 5,
            environment: 'production',
            checksum: '',
            counts: {} as any,
          },
          summary: {
            businessName: file.name,
            gstin: '',
            exportDate: '',
            totalRecords: 0,
            details: {},
          },
          warnings: [],
          validationErrors: [],
        };
      }

      preview = await this.invBak.previewBytes(bytes, {
        sidecarText,
        passphrase: options?.passphrase,
        keyfileBytes: options?.keyfileBytes,
        onProgress: options?.onProgress,
      });
    } else if (detected === 'vyb') {
      preview = await this.vybImport.previewAndParse(buffer, file.name);
      preview.serverContentBase64 = bytesToBase64(bytes);
      preview.serverFileName = file.name;
    } else if (detected === 'csv') {
      const text = new TextDecoder('utf-8').decode(buffer);
      const parsedData = parseCsvToBackupData(text);
      if (!parsedData) {
        preview = {
          valid: false,
          format: 'csv',
          schemaVersionLabel: 'CSV Backup (Invalid)',
          checksumMatch: false,
          schemaCompatible: false,
          metadata: {
            version: '3.0',
            generator: 'BazaarGuru_Backup_Engine' as const,
            businessId: '',
            businessName: 'Invalid CSV',
            gstin: '',
            exportedAt: new Date().toISOString(),
            schemaVersion: 5,
            environment: 'production',
            checksum: '',
            counts: {} as any,
          },
          summary: {
            businessName: 'Invalid CSV',
            gstin: '',
            exportDate: new Date().toISOString(),
            totalRecords: 0,
            details: {},
          },
          warnings: [],
          validationErrors: ['Unable to recognize Bazaar-Guru CSV backup columns or rows.'],
        };
      } else {
        const countsMap: Record<string, number> = {
          parties: parsedData.parties?.length || 0,
          items: parsedData.items?.length || 0,
          warehouses: parsedData.warehouses?.length || 0,
          invoices: parsedData.invoices?.length || 0,
          expenses: parsedData.expenses?.length || 0,
          accounts: parsedData.accounts?.length || 0,
          journalEntries: parsedData.journalEntries?.length || 0,
          paymentVouchers: parsedData.paymentVouchers?.length || 0,
          stockMovements: parsedData.stockMovements?.length || 0,
          inventoryLayers: parsedData.inventoryLayers?.length || 0,
          productBatches: parsedData.productBatches?.length || 0,
          stockTransfers: parsedData.stockTransfers?.length || 0,
          stockAdjustments: parsedData.stockAdjustments?.length || 0,
          accountingPeriods: parsedData.accountingPeriods?.length || 0,
          bankAccounts: parsedData.bankAccounts?.length || 0,
          cashAccounts: parsedData.cashAccounts?.length || 0,
          fundTransfers: parsedData.fundTransfers?.length || 0,
          chequeRecords: parsedData.chequeRecords?.length || 0,
        };
        const totalRecords = Object.values(countsMap).reduce((s, n) => s + n, 0);
        const syntheticPayload = {
          metadata: {
            version: '3.0' as const,
            generator: 'BazaarGuru_Backup_Engine' as const,
            businessId: '',
            businessName: parsedData.profile?.name || 'CSV Imported Business',
            gstin: parsedData.profile?.gstin || '',
            exportedAt: new Date().toISOString(),
            schemaVersion: 5,
            environment: 'production',
            checksum: '',
            counts: countsMap,
          },
          data: parsedData,
        };
        preview = {
          valid: true,
          format: 'csv',
          schemaVersionLabel: 'Bazaar-Guru CSV Backup',
          checksumMatch: true,
          schemaCompatible: true,
          metadata: syntheticPayload.metadata as any,
          summary: {
            businessName: syntheticPayload.metadata.businessName,
            gstin: syntheticPayload.metadata.gstin,
            exportDate: syntheticPayload.metadata.exportedAt,
            totalRecords,
            details: countsMap,
          },
          warnings: [],
          validationErrors: [],
          parsedBackup: syntheticPayload as any,
        };
      }
    } else {
      const text = new TextDecoder('utf-8').decode(buffer);
      preview = await this.jsonAdapter.preview(text);
    }

    if (preview.valid && preview.parsedBackup) {
      preview.conflicts = await this.validator.detectConflicts(preview.parsedBackup);
    }

    return preview;
  }

  public async restore(
    preview: UnifiedRestorePreview,
    mode: UnifiedRestoreMode,
    options?: { newBusinessName?: string; useServerForCloudNewBusiness?: boolean }
  ): Promise<UnifiedRestoreReport> {
    if (preview.serverEncryptedContentBase64) {
      return executeServerBackupRestore(preview, mode, options);
    }
    if (mode === 'new_business' && (preview.serverContentBase64 || preview.parsedBackup) && options?.useServerForCloudNewBusiness !== false) {
      try {
        return await executeServerBackupRestore(preview, mode, options);
      } catch {
        // Offline / unauthenticated local fallback proceeds through local atomic IDB + mapper
      }
    }
    return this.restorer.executeRestore(preview, mode, {
      newBusinessName: options?.newBusinessName,
    });
  }

  public async rollback(): Promise<boolean> {
    return this.restorer.rollbackFromLastSnapshot();
  }
}

export const backupManager = new BackupManager();
