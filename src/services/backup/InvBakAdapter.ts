import {
  collectCompleteBusinessData,
  exportBusinessBackup,
  previewBackup,
  validateBackupFile,
} from '../storage/backupRestore';
import { calculateSha256 } from '../sync/cryptoUtils';
import { BusinessBackupV3 } from '../../types/sync';
import { UnifiedRestorePreview } from './BackupTypes';

export class InvBakAdapter {
  public readonly format = 'invbak' as const;

  public async exportBackup(businessNameCustom?: string): Promise<{
    content: string;
    filename: string;
    checksum: string;
  }> {
    const jsonStr = await exportBusinessBackup(businessNameCustom);
    const parsed = JSON.parse(jsonStr) as BusinessBackupV3;
    const safeName = (parsed.metadata.businessName || 'BazaarGuru_Business').replace(/[^a-zA-Z0-9_-]/g, '_');
    const dateStr = new Date().toISOString().split('T')[0];
    return {
      content: jsonStr,
      filename: `${safeName}_Backup_v3_${dateStr}.invbak`,
      checksum: parsed.metadata.checksum,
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
