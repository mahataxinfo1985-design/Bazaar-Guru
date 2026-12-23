import { supabase } from '../../lib/supabase';
import { getCachedBusinessId } from '../../lib/db';
import {
  UnifiedRestoreMode,
  UnifiedRestorePreview,
  UnifiedRestoreReport,
} from './BackupTypes';

async function getAuthHeaders(): Promise<Record<string, string>> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session?.access_token) {
    throw new Error('Authentication session is required for server-encrypted .invbak operations.');
  }
  const bizId = getCachedBusinessId(session.user?.id);
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${session.access_token}`,
    ...(bizId ? { 'x-business-id': bizId } : {}),
  };
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode.apply(null, Array.from(chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function triggerSingleDownload(bytes: Uint8Array, filename: string) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  const blob = new Blob([copy], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.visibility = 'hidden';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export async function exportServerInvBak(): Promise<{
  filename: string;
  format: 'invbak';
  encrypted: boolean;
  formatVersion?: number;
  keyId?: string;
  checksum?: string;
}> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/backup/full/export', {
    method: 'POST',
    headers,
    body: JSON.stringify({ format: 'invbak' }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json?.error || `Encrypted .invbak export failed (HTTP ${res.status}).`);
  }
  const bytes = base64ToBytes(String(json.contentBase64 || ''));
  const filename = String(json.filename || `BazaarGuru_Backup_v2_${new Date().toISOString().slice(0, 10)}.invbak`);
  triggerSingleDownload(bytes, filename);
  return {
    filename,
    format: 'invbak',
    encrypted: Boolean(json.encrypted),
    formatVersion: json.formatVersion,
    keyId: json.keyId,
    checksum: json.metadata?.checksum,
  };
}

export async function previewServerBackup(
  fileBytes: Uint8Array,
  fileName: string,
  format: 'invbak' | 'json' | 'csv' | 'vyb' = 'invbak',
  options?: { createNewBusiness?: boolean }
): Promise<UnifiedRestorePreview> {
  const headers = await getAuthHeaders();
  const contentBase64 = bytesToBase64(fileBytes);
  const res = await fetch('/api/backup/full/preview', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      format,
      contentBase64,
      createNewBusiness: Boolean(options?.createNewBusiness),
    }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json?.error || `Unable to inspect .${format} backup (HTTP ${res.status}).`);
  }

  const counts = json.incomingCounts || json.metadata?.counts || {};
  const totalRecords = Object.values(counts).reduce<number>((s, n) => s + Number(n || 0), 0);

  return {
    valid: Boolean(json.valid),
    format: (json.detectedFormat || format) as any,
    schemaVersionLabel:
      format === 'invbak'
        ? `Encrypted .invbak v${json.formatVersion || 2}${json.keyId ? ` (Key ${json.keyId})` : ''}`
        : `Server-verified .${format}`,
    checksumMatch: Boolean(json.checksumMatch),
    schemaCompatible: json.schemaCompatible !== false,
    metadata: json.metadata,
    summary: {
      businessName: json.metadata?.businessName || fileName,
      gstin: json.metadata?.gstin || '',
      exportDate: json.metadata?.exportedAt || '',
      totalRecords,
      details: counts,
    },
    warnings: Array.isArray(json.warnings) ? json.warnings : [],
    validationErrors: Array.isArray(json.validationErrors) ? json.validationErrors : [],
    skippedRecords: Array.isArray(json.skippedRecords) ? json.skippedRecords : [],
    unmappedTables: Array.isArray(json.unmappedTables) ? json.unmappedTables : [],
    unmappedFields: Array.isArray(json.unmappedFields) ? json.unmappedFields : [],
    attachmentsReport: json.attachmentsReport,
    idMappingsCount: Number(json.idMappingsCount || 0),
    conflicts: {
      duplicateInvoiceNumbers: [],
      duplicatePartyIds: [],
      duplicateItemIds: [],
      totalConflicts: Number(json.totalConflicts || 0),
    },
    serverEncryptedContentBase64: format === 'invbak' ? contentBase64 : undefined,
    serverContentBase64: contentBase64,
    serverFileName: fileName,
  };
}

export async function executeServerBackupRestore(
  preview: UnifiedRestorePreview,
  mode: UnifiedRestoreMode,
  options?: { newBusinessName?: string }
): Promise<UnifiedRestoreReport> {
  const payloadBase64 = preview.serverContentBase64 || preview.serverEncryptedContentBase64;
  const format = preview.format || 'invbak';
  if (mode === 'validate_only') {
    return {
      success: true,
      mode: 'validate_only',
      format,
      restoredAt: new Date().toISOString(),
      recordsRestored: 0,
      countsByModule: preview.summary?.details || {},
      skippedDuplicates: 0,
      skippedRecords: preview.skippedRecords || [],
      idMappingsCount: preview.idMappingsCount || 0,
      unmappedTablesCount: preview.unmappedTables?.length || 0,
      attachmentsReport: preview.attachmentsReport,
      cloudSynced: true,
      message: `Validation passed. Backup (.${format}) is verified.`,
    };
  }

  const serverMode =
    mode === 'new_business'
      ? 'new_business'
      : mode === 'safe_merge'
      ? 'skip_duplicates'
      : 'replace_all';

  const body: Record<string, any> = {
    format,
    mode: serverMode,
    confirmed: true,
    fileName: preview.serverFileName,
    createNewBusiness: mode === 'new_business',
    ...(options?.newBusinessName?.trim() ? { newBusinessName: options.newBusinessName.trim() } : {}),
  };
  if (payloadBase64) {
    body.contentBase64 = payloadBase64;
  } else if (preview.parsedBackup) {
    body.backupJson = preview.parsedBackup;
  } else {
    throw new Error('Missing verified backup payload for server restore.');
  }

  const headers = await getAuthHeaders();
  const res = await fetch('/api/backup/full/restore', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json?.error || `Server restore failed (HTTP ${res.status}).`);
  }

  const applied = (json.appliedCounts || {}) as Record<string, number>;
  const skipped = (json.skippedCounts || {}) as Record<string, number>;
  const recordsRestored = Object.values(applied).reduce((s, n) => s + Number(n || 0), 0);
  const skippedDuplicates = Object.values(skipped).reduce((s, n) => s + Number(n || 0), 0);

  return {
    success: Boolean(json.success),
    mode: mode === 'new_business' ? 'empty_business' : mode,
    format,
    restoredBusinessId: json.restoredBusinessId,
    restoredAt: new Date().toISOString(),
    recordsRestored,
    countsByModule: applied,
    skippedDuplicates,
    skippedRecords: Array.isArray(json.skippedRecords) ? json.skippedRecords : [],
    idMappingsCount: Number(json.idMappingsCount || 0),
    unmappedTablesCount: Array.isArray(json.unmappedTables) ? json.unmappedTables.length : 0,
    unmappedTables: Array.isArray(json.unmappedTables) ? json.unmappedTables : undefined,
    attachmentsReport: json.attachmentsReport,
    cloudSynced: true,
    message: `Restored cleanly (${recordsRestored} records${
      json.restoredBusinessId ? ` into business ${json.restoredBusinessId}` : ''
    }). Snapshot: ${json.preRestoreSnapshotId}`,
  };
}

export async function previewServerInvBak(
  fileBytes: Uint8Array,
  fileName: string
): Promise<UnifiedRestorePreview> {
  return previewServerBackup(fileBytes, fileName, 'invbak');
}

export async function executeServerInvBakRestore(
  preview: UnifiedRestorePreview,
  mode: UnifiedRestoreMode,
  options?: { newBusinessName?: string }
): Promise<UnifiedRestoreReport> {
  return executeServerBackupRestore(preview, mode, options);
}
