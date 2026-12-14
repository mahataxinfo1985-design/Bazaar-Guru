import { supabase } from '../../lib/supabase';
import { getCachedBusinessId } from '../../lib/db';
import { collectCompleteBusinessData } from '../storage/backupRestore';
import { idbPut } from '../storage/idb';

export class VybExportAdapter {
  public readonly format = 'vyb' as const;

  public async exportBackup(businessNameCustom?: string): Promise<{
    filename: string;
    metadata: any;
  }> {
    const data = await collectCompleteBusinessData();
    const { data: { session } } = await supabase.auth.getSession();

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (session?.access_token) {
      headers['Authorization'] = `Bearer ${session.access_token}`;
      const bizId = getCachedBusinessId(session.user?.id);
      if (bizId) {
        headers['x-business-id'] = bizId;
      }
    }

    const res = await fetch('/api/backup/vyb/export', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        data,
        businessName: businessNameCustom || data.profile?.name,
        responseFormat: 'json',
      }),
    });

    const json = await res.json();
    if (!res.ok || !json.contentBase64) {
      throw new Error(json.error || 'Failed to generate .vyb backup archive.');
    }

    // Trigger client binary download cleanly
    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      const binaryStr = atob(json.contentBase64);
      const bytes = new Uint8Array(binaryStr.length);
      for (let i = 0; i < binaryStr.length; i++) {
        bytes[i] = binaryStr.charCodeAt(i);
      }
      const blob = new Blob([bytes], { type: 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', json.filename);
      link.style.visibility = 'hidden';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    }

    try {
      await idbPut('backup_history', {
        id: `bak_vyb_${Date.now()}`,
        timestamp: new Date().toISOString(),
        filename: json.filename,
        checksum: json.metadata?.checksumSha256 || '',
        recordCount: Object.values(json.metadata?.recordCounts || {}).reduce<number>(
          (a, b) => a + (Number(b) || 0),
          0
        ),
        snapshotType: 'manual',
      });
    } catch {
      // ignore local log error
    }

    return {
      filename: json.filename,
      metadata: json.metadata,
    };
  }
}
