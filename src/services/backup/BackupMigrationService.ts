import { BusinessBackupV3 } from '../../types/sync';

/**
 * Normalizes legacy v2.0 backups or external schema payloads into Bazaar-Guru Backup v3.0.
 */
export class BackupMigrationService {
  public upgradeIfNeeded(rawPayload: any): BusinessBackupV3 {
    if (rawPayload?.metadata?.version === '3.0' && rawPayload?.data) {
      return rawPayload as BusinessBackupV3;
    }

    if (rawPayload?.version === '2.0') {
      return {
        metadata: {
          version: '3.0',
          generator: 'BazaarGuru_Backup_Engine',
          businessId: 'primary_business',
          businessName: rawPayload.business?.name || 'Migrated Business',
          gstin: rawPayload.business?.gstin || 'UNREGISTERED',
          exportedAt: rawPayload.timestamp || new Date().toISOString(),
          schemaVersion: 5,
          environment: 'production',
          checksum: rawPayload.checksum || 'migrated_v2',
          counts: {
            parties: rawPayload.parties?.length || 0,
            items: rawPayload.items?.length || 0,
            warehouses: 1,
            invoices: rawPayload.invoices?.length || 0,
            expenses: rawPayload.expenses?.length || 0,
            accounts: rawPayload.accounts?.length || 0,
            journalEntries: rawPayload.journalEntries?.length || 0,
            paymentVouchers: rawPayload.paymentVouchers?.length || 0,
            bankAccounts: 0,
            fundTransfers: 0,
            chequeRecords: 0,
            stockMovements: 0,
            stockTransfers: 0,
            stockAdjustments: 0,
            batches: 0,
          },
        },
        data: {
          profile: rawPayload.business || {},
          parties: rawPayload.parties || [],
          items: rawPayload.items || [],
          warehouses: [],
          invoices: rawPayload.invoices || [],
          expenses: rawPayload.expenses || [],
          accounts: rawPayload.accounts || [],
          journalEntries: rawPayload.journalEntries || [],
          paymentVouchers: rawPayload.paymentVouchers || [],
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
          stockAdjustments: [],
        },
      };
    }

    throw new Error('Unrecognized backup schema structure.');
  }
}
