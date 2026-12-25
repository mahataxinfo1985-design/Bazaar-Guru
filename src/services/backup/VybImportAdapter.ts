import { supabase } from '../../lib/supabase';
import { getCachedBusinessId } from '../../lib/db';
import { UnifiedRestorePreview } from './BackupTypes';

async function getAuthHeaders(): Promise<Record<string, string>> {
  const { data: { session } } = await supabase.auth.getSession();
  const headers: Record<string, string> = {};
  if (session?.access_token) {
    headers['Authorization'] = `Bearer ${session.access_token}`;
    const bizId = getCachedBusinessId(session.user?.id);
    if (bizId) {
      headers['x-business-id'] = bizId;
    }
  }
  return headers;
}

export class VybImportAdapter {
  public readonly format = 'vyb' as const;

  public async previewAndParse(fileBuffer: ArrayBuffer, filename?: string): Promise<UnifiedRestorePreview> {
    const headers = await getAuthHeaders();
    const res = await fetch('/api/backup/vyb/import', {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/octet-stream',
        'X-File-Name': filename || 'backup.vyb',
      },
      body: fileBuffer,
    });

    const json = await res.json();
    if (!res.ok || !json.success) {
      return {
        format: 'vyb',
        schemaVersionLabel: `Unsupported / Invalid (${json.code || 'ERROR'})`,
        valid: false,
        checksumMatch: false,
        schemaCompatible: false,
        metadata: {} as any,
        validationErrors: [json.error || 'Failed to parse .vyb backup archive.'],
        warnings: [],
        summary: {
          businessName: 'Unknown',
          gstin: 'Unknown',
          exportDate: 'Unknown',
          totalRecords: 0,
          details: {},
        },
      };
    }

    const payload = json.backupPayload;
    const counts = payload?.metadata?.counts || {};
    const totalRecords: number = Object.values(counts).reduce<number>(
      (a, b) => a + (Number(b) || 0),
      0
    );

    return {
      format: 'vyb',
      schemaVersionLabel: `Vyapar SQLite v${json.sourceSchemaVersion} (${json.adapterName})`,
      compatibilityNotice: `Read-only SQLite integrity_check: ${json.inspection?.sqliteMeta?.integrityCheck || 'ok'}`,
      valid: true,
      checksumMatch: true,
      schemaCompatible: Boolean(json.inspection?.supportedSchemaVersion),
      metadata: payload.metadata,
      validationErrors: json.errors || [],
      warnings: json.warnings || [],
      summary: {
        businessName: payload.metadata.businessName,
        gstin: payload.metadata.gstin,
        exportDate: payload.metadata.exportedAt,
        totalRecords,
        details: counts,
      },
      unmappedTables: json.unmappedTables || [],
      unmappedFields: json.unmappedFields || [],
      skippedRecords: (json.skippedRecords || []).map((s: any) => ({
        collection: String(s.table || s.collection || 'unknown'),
        recordId: String(s.sourceId || s.recordId || ''),
        reason: String(s.reason || ''),
      })),
      hsnAudit: json.hsnAudit,
      idMappingsCount: (json.idMappings || []).length,
      parsedBackup: payload,
    };
  }
}
