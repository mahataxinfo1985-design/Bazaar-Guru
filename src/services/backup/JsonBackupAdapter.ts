import { InvBakAdapter } from './InvBakAdapter';
import { UnifiedRestorePreview } from './BackupTypes';

export class JsonBackupAdapter {
  public readonly format = 'json' as const;
  private invBak = new InvBakAdapter();

  public async exportBackup(businessNameCustom?: string): Promise<{
    content: string;
    filename: string;
    checksum: string;
  }> {
    const payload = await this.invBak.buildPayload(businessNameCustom);
    const jsonStr = JSON.stringify(payload, null, 2);
    const safeName = (payload.metadata.businessName || 'BazaarGuru_Business').replace(/[^a-zA-Z0-9_-]/g, '_');
    const dateStr = new Date().toISOString().split('T')[0];
    const filename = `${safeName}_Backup_${dateStr}.json`;

    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      const blob = new Blob([jsonStr], { type: 'application/json' });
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
      content: jsonStr,
      filename,
      checksum: payload.metadata.checksum,
    };
  }

  public async preview(jsonString: string): Promise<UnifiedRestorePreview> {
    const base = await this.invBak.preview(jsonString);
    return {
      ...base,
      format: 'json',
    };
  }
}
