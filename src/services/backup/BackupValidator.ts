import { idbGetAll } from '../storage/idb';
import { BusinessBackupV3 } from '../../types/sync';
import { BackupFormat, UnifiedRestorePreview } from './BackupTypes';

export class BackupValidator {
  public detectFormat(file: File | { name: string }, firstBytes?: Uint8Array): BackupFormat {
    const lower = (file.name || '').toLowerCase();
    // Route by .invbak extension first so encrypted bytes beginning with 0x50 0x4B are never mistaken for .vyb ZIP
    if (lower.endsWith('.invbak')) return 'invbak';
    // Magic byte detection for ZIP container (PK\x03\x04)
    if (firstBytes && firstBytes.length >= 2 && firstBytes[0] === 0x50 && firstBytes[1] === 0x4b) {
      return 'vyb';
    }
    if (lower.endsWith('.vyb') || lower.endsWith('.zip')) return 'vyb';
    if (lower.endsWith('.csv')) return 'csv';
    return 'json';
  }

  public async detectConflicts(payload?: BusinessBackupV3): Promise<UnifiedRestorePreview['conflicts']> {
    if (!payload?.data) {
      return {
        duplicateInvoiceNumbers: [],
        duplicatePartyIds: [],
        duplicateItemIds: [],
        totalConflicts: 0,
      };
    }

    const [existingInvoices, existingParties, existingItems] = await Promise.all([
      idbGetAll('invoices'),
      idbGetAll('parties'),
      idbGetAll('items'),
    ]);

    const existingInvNums = new Set(existingInvoices.map((i: any) => i.invoiceNumber));
    const existingPartyIds = new Set(existingParties.map((p: any) => p.id));
    const existingItemIds = new Set(existingItems.map((it: any) => it.id));

    const duplicateInvoiceNumbers = (payload.data.invoices || [])
      .map(i => i.invoiceNumber)
      .filter(n => n && existingInvNums.has(n));

    const duplicatePartyIds = (payload.data.parties || [])
      .map(p => p.id)
      .filter(id => existingPartyIds.has(id));

    const duplicateItemIds = (payload.data.items || [])
      .map(it => it.id)
      .filter(id => existingItemIds.has(id));

    return {
      duplicateInvoiceNumbers: Array.from(new Set(duplicateInvoiceNumbers)),
      duplicatePartyIds: Array.from(new Set(duplicatePartyIds)),
      duplicateItemIds: Array.from(new Set(duplicateItemIds)),
      totalConflicts:
        duplicateInvoiceNumbers.length + duplicatePartyIds.length + duplicateItemIds.length,
    };
  }
}
