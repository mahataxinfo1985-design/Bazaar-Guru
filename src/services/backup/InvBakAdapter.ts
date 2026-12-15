import {
  collectCompleteBusinessData,
  exportBusinessBackup,
  previewBackup,
  validateBackupFile,
} from '../storage/backupRestore';
import { calculateSha256 } from '../sync/cryptoUtils';
import { idbPut } from '../storage/idb';
import {
  decryptInvBakAuto,
  encryptInvBak,
  formatSha256Sidecar,
  tryParseLegacyPlainJsonBackup,
  verifySha256Sidecar,
} from '../../../packages/backup-crypto/index';
import { BusinessBackupV3 } from '../../types/sync';
import { UnifiedRestorePreview } from './BackupTypes';

export function isLegacyPlainInvBakExportEnabled(): boolean {
  const viteFlag = (import.meta as any)?.env?.VITE_LEGACY_PLAIN_INVBAK_EXPORT;
  const procFlag =
    typeof process !== 'undefined' ? process.env?.VITE_LEGACY_PLAIN_INVBAK_EXPORT : undefined;
  return String(viteFlag ?? procFlag ?? 'false').toLowerCase() === 'true';
}

function triggerBrowserDownload(data: BlobPart, filename: string, mimeType: string) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const blob = new Blob([data], { type: mimeType });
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

export class InvBakAdapter {
  public readonly format = 'invbak' as const;

  public async exportBackup(
    businessNameCustom?: string,
    options?: {
      passphrase?: string;
      keyfileBytes?: Uint8Array | null;
      onProgress?: (progress: number) => void;
      forceLegacyPlain?: boolean;
    }
  ): Promise<{
    content: string | Uint8Array;
    filename: string;
    sidecarFilename?: string;
    sidecarContent?: string;
    encrypted: boolean;
    checksum: string;
  }> {
    const useLegacyPlain = options?.forceLegacyPlain ?? isLegacyPlainInvBakExportEnabled();
    if (useLegacyPlain) {
      const jsonStr = await exportBusinessBackup(businessNameCustom);
      const parsed = JSON.parse(jsonStr) as BusinessBackupV3;
      const safeName = (parsed.metadata.businessName || 'BazaarGuru_Business').replace(/[^a-zA-Z0-9_-]/g, '_');
      const dateStr = new Date().toISOString().split('T')[0];
      return {
        content: jsonStr,
        filename: `${safeName}_Backup_v3_${dateStr}.invbak`,
        encrypted: false,
        checksum: parsed.metadata.checksum,
      };
    }

    const passphrase = options?.passphrase || '';
    if (!passphrase) {
      throw new Error('Passphrase is required to create an encrypted .invbak backup.');
    }

    const payload = await this.buildPayload(businessNameCustom);
    const safeName = (payload.metadata.businessName || 'BazaarGuru_Business').replace(/[^a-zA-Z0-9_-]/g, '_');
    const dateStr = new Date().toISOString().split('T')[0];
    const filename = `${safeName}_Backup_v3_${dateStr}.invbak`;
    const sidecarFilename = `${filename}.sha256`;

    const { encryptedBytes, sha256Hex } = await encryptInvBak(payload, passphrase, {
      keyfileBytes: options?.keyfileBytes,
      onProgress: options?.onProgress,
    });
    const sidecarContent = formatSha256Sidecar(sha256Hex, filename);

    // Download encrypted .invbak + sidecar .sha256 locally in browser
    const fileBuf = new Uint8Array(encryptedBytes.length);
    fileBuf.set(encryptedBytes);
    triggerBrowserDownload(fileBuf, filename, 'application/octet-stream');
    triggerBrowserDownload(sidecarContent, sidecarFilename, 'text/plain;charset=utf-8');

    try {
      await idbPut('backup_history', {
        id: `bak_${Date.now()}`,
        timestamp: new Date().toISOString(),
        filename,
        checksum: sha256Hex,
        recordCount: Object.values(payload.metadata.counts).reduce((a, b) => a + Number(b || 0), 0),
        snapshotType: 'manual',
      });
    } catch {
      // ignore history error
    }

    return {
      content: encryptedBytes,
      filename,
      sidecarFilename,
      sidecarContent,
      encrypted: true,
      checksum: sha256Hex,
    };
  }

  public needsDecryptionPrompt(fileBytes: Uint8Array): boolean {
    return tryParseLegacyPlainJsonBackup(fileBytes) === null;
  }

  public async previewBytes(
    fileBytes: Uint8Array,
    options?: {
      sidecarText?: string;
      passphrase?: string;
      keyfileBytes?: Uint8Array | null;
      onProgress?: (progress: number) => void;
    }
  ): Promise<UnifiedRestorePreview> {
    if (options?.sidecarText) {
      verifySha256Sidecar(fileBytes, options.sidecarText);
    }

    const decrypted = await decryptInvBakAuto(fileBytes, {
      passphrase: options?.passphrase,
      keyfileBytes: options?.keyfileBytes,
      onProgress: options?.onProgress,
    });

    const jsonString = JSON.stringify(decrypted.payload);
    const preview = await this.preview(jsonString);
    return {
      ...preview,
      isLegacyPlainJson: decrypted.isLegacyPlainJson,
      schemaVersionLabel: decrypted.isLegacyPlainJson
        ? `${preview.schemaVersionLabel} (Legacy Plain)`
        : `${preview.schemaVersionLabel} (Encrypted v${decrypted.formatVersion})`,
    };
  }

  public async preview(jsonString: string): Promise<UnifiedRestorePreview> {
    const base = await previewBackup(jsonString);
    const val = await validateBackupFile(jsonString);
    return {
      ...base,
      format: 'invbak',
      schemaVersionLabel: `Bazaar-Guru v${base.metadata?.version || '3.0'} (Schema ${base.metadata?.schemaVersion || 5})`,
      parsedBackup: val.parsedData,
    };
  }

  public async buildPayload(businessNameCustom?: string): Promise<BusinessBackupV3> {
    const data = await collectCompleteBusinessData();
    const checksum = await calculateSha256(JSON.stringify(data));
    const profile = data.profile;
    return {
      metadata: {
        version: '3.0',
        generator: 'BazaarGuru_Backup_Engine',
        businessId: (profile as any).businessId || profile.id || 'primary_business',
        businessName: businessNameCustom || profile.name || 'BazaarGuru_Business',
        gstin: profile.gstin || 'UNREGISTERED',
        exportedAt: new Date().toISOString(),
        schemaVersion: 5,
        environment: 'production',
        checksum,
        counts: {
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
          batches: data.productBatches.length,
        },
      },
      data,
    };
  }
}
