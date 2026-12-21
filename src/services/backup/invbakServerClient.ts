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

export async function previewServerInvBak(
  fileBytes: Uint8Array,
  fileName: string
): Promise<UnifiedRestorePreview> {
  const headers = await getAuthHeaders();
  const contentBase64 = bytesToBase64(fileBytes);
  const res = await fetch('/api/backup/full/preview', {
    method: 'POST',
    headers,
    body: JSON.stringify({ format: 'invbak', contentBase64 }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json?.error || `Unable to inspect encrypted .invbak backup (HTTP ${res.status}).`);
  }

  const counts = json.incomingCounts || json.metadata?.counts || {};
  const totalRecords = Object.values(counts).reduce<number>((s, n) => s + Number(n || 0), 0);

  return {
    valid: Boolean(json.valid),
    format: 'invbak',
    schemaVersionLabel: `Encrypted .invbak v${json.formatVersion || 2}${json.keyId ? ` (Key ${json.keyId})` : ''}`,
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
    conflicts: {
      duplicateInvoiceNumbers: [],
      duplicatePartyIds: [],
      duplicateItemIds: [],
      totalConflicts: Number(json.totalConflicts || 0),
    },
    serverEncryptedContentBase64: contentBase64,
    serverFileName: fileName,
  };
}

export async function executeServerInvBakRestore(
  preview: UnifiedRestorePreview,
  mode: UnifiedRestoreMode
): Promise<UnifiedRestoreReport> {
  if (!preview.serverEncryptedContentBase64) {
    throw new Error('Missing server-verified .invbak payload.');
  }
  if (mode === 'validate_only') {
    return {
      success: true,
      mode: 'validate_only',
      format: 'invbak',
      restoredAt: new Date().toISOString(),
      recordsRestored: 0,
      countsByModule: preview.summary?.details || {},
      skippedDuplicates: 0,
      idMappingsCount: 0,
      unmappedTablesCount: 0,
      cloudSynced: true,
      message: 'Validation passed. Encrypted .invbak v2 archive is verified.',
    };
  }

  const serverMode =
    mode === 'safe_merge'
      ? 'skip_duplicates'
      : mode === 'empty_business' || mode === 'new_business'
      ? 'replace_all'
      : 'skip_duplicates';

  const headers = await getAuthHeaders();
  const res = await fetch('/api/backup/full/restore', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      format: 'invbak',
      contentBase64: preview.serverEncryptedContentBase64,
      mode: serverMode,
      confirmed: true,
      fileName: preview.serverFileName,
    }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json?.error || `Encrypted .invbak restore failed (HTTP ${res.status}).`);
  }

  const applied = (json.appliedCounts || {}) as Record<string, number>;
  const skipped = (json.skippedCounts || {}) as Record<string, number>;
  const recordsRestored = Object.values(applied).reduce((s, n) => s + Number(n || 0), 0);
  const skippedDuplicates = Object.values(skipped).reduce((s, n) => s + Number(n || 0), 0);

  return {
    success: Boolean(json.success),
    mode: mode === 'new_business' ? 'empty_business' : mode,
    format: 'invbak',
    restoredAt: new Date().toISOString(),
    recordsRestored,
    countsByModule: applied,
    skippedDuplicates,
    idMappingsCount: 0,
    unmappedTablesCount: 0,
    cloudSynced: true,
    message: `Encrypted .invbak restored cleanly (${recordsRestored} records). Pre-restore snapshot: ${json.preRestoreSnapshotId}`,
  };
}
