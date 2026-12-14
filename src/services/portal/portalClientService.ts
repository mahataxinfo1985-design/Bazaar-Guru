import { supabase } from '../../lib/supabase';
import { getCachedBusinessId } from '../../lib/db';
import {
  ALLOWED_CLIENT_DOCUMENT_MIMES,
  ClientBusinessAccess,
  ClientDocumentRecord,
  ClientPortalRole,
  CommentVisibility,
  DocumentRequestRecord,
  MAX_CLIENT_DOCUMENT_BYTES,
  PortalCommentRecord,
  PortalEntityType,
  PortalNotificationRecord,
  PortalTaskRecord,
  PortalTaskStatus,
  StaffClientAssignment,
} from '../../types/portal';

async function getAuthHeaders(businessIdOverride?: string): Promise<Record<string, string>> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) {
    throw new Error('Authentication session is missing or expired.');
  }
  const bizId = businessIdOverride || getCachedBusinessId(session.user?.id);
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${session.access_token}`,
    ...(bizId ? { 'x-business-id': bizId } : {}),
  };
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json?.error || `Request failed with HTTP ${res.status}`);
  }
  return json as T;
}

export async function readFileAsValidatedBase64(file: File): Promise<string> {
  if (!ALLOWED_CLIENT_DOCUMENT_MIMES.includes(file.type)) {
    throw new Error(`Unsupported file type '${file.type || 'unknown'}'. Allowed: PDF, PNG, JPEG, CSV, XLSX, DOCX, TXT.`);
  }
  if (file.size <= 0 || file.size > MAX_CLIENT_DOCUMENT_BYTES) {
    throw new Error('File must be non-empty and under 25 MB.');
  }
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

// ============================================================================
// Staff-Side Collaboration API (`/api/staff/clients/*`)
// ============================================================================

export async function fetchStaffCollaborationOverview(): Promise<{
  clientAccess: ClientBusinessAccess[];
  staffAssignments: StaffClientAssignment[];
  requests: DocumentRequestRecord[];
  documents: ClientDocumentRecord[];
  tasks: PortalTaskRecord[];
  comments: PortalCommentRecord[];
}> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/staff/clients/overview', { headers });
  return parseJsonOrThrow(res);
}

export async function grantClientPortalAccess(payload: {
  userId?: string;
  clientEmail: string;
  clientName: string;
  accessRole: ClientPortalRole;
  partyId?: string | null;
}): Promise<ClientBusinessAccess> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/staff/clients/access', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{ access: ClientBusinessAccess }>(res);
  return data.access;
}

export async function revokeClientPortalAccess(accessId: string): Promise<ClientBusinessAccess> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/staff/clients/access/${encodeURIComponent(accessId)}`, {
    method: 'DELETE',
    headers,
  });
  const data = await parseJsonOrThrow<{ access: ClientBusinessAccess }>(res);
  return data.access;
}

export async function assignStaffToClient(payload: {
  userId: string;
  staffEmail?: string;
  staffName?: string;
  assignmentRole: 'lead_ca' | 'reviewer' | 'preparer';
}): Promise<StaffClientAssignment> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/staff/clients/assignments', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{ assignment: StaffClientAssignment }>(res);
  return data.assignment;
}

export async function createStaffDocumentRequest(payload: {
  title: string;
  description?: string;
  category?: string;
  periodLabel?: string;
  dueDate?: string | null;
}): Promise<DocumentRequestRecord> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/staff/clients/requests', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{ request: DocumentRequestRecord }>(res);
  return data.request;
}

export async function reviewDocumentRequest(
  requestId: string,
  payload: { status: 'under_review' | 'approved' | 'rejected'; reviewNotes?: string }
): Promise<DocumentRequestRecord> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/staff/clients/requests/${encodeURIComponent(requestId)}/review`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{ request: DocumentRequestRecord }>(res);
  return data.request;
}

export async function getStaffDocumentSignedUrl(docId: string): Promise<string> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/staff/clients/documents/${encodeURIComponent(docId)}/signed-url`, {
    headers,
  });
  const data = await parseJsonOrThrow<{ signedUrl: string }>(res);
  return data.signedUrl;
}

export async function createPortalTask(payload: {
  title: string;
  description?: string;
  dueDate?: string | null;
  isInternalOnly?: boolean;
}): Promise<PortalTaskRecord> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/staff/clients/tasks', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{ task: PortalTaskRecord }>(res);
  return data.task;
}

export async function updatePortalTaskStatus(
  taskId: string,
  status: PortalTaskStatus
): Promise<PortalTaskRecord> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/staff/clients/tasks/${encodeURIComponent(taskId)}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ status }),
  });
  const data = await parseJsonOrThrow<{ task: PortalTaskRecord }>(res);
  return data.task;
}

export async function addStaffPortalComment(payload: {
  entityType: PortalEntityType;
  entityId: string;
  visibility: CommentVisibility;
  body: string;
}): Promise<PortalCommentRecord> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/staff/clients/comments', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{ comment: PortalCommentRecord }>(res);
  return data.comment;
}

// ============================================================================
// External Client Portal API (`/api/portal/*`)
// ============================================================================

export async function listClientPortalBusinesses(): Promise<ClientBusinessAccess[]> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/portal/businesses', { headers });
  const data = await parseJsonOrThrow<{ businesses: ClientBusinessAccess[] }>(res);
  return data.businesses || [];
}

export async function fetchClientPortalWorkspace(businessId: string): Promise<{
  access: ClientBusinessAccess;
  businessName: string;
  requests: DocumentRequestRecord[];
  documents: ClientDocumentRecord[];
  tasks: PortalTaskRecord[];
  comments: PortalCommentRecord[];
  notifications: PortalNotificationRecord[];
}> {
  const headers = await getAuthHeaders(businessId);
  const res = await fetch(`/api/portal/${encodeURIComponent(businessId)}/workspace`, { headers });
  return parseJsonOrThrow(res);
}

export async function uploadClientPortalDocument(
  businessId: string,
  payload: {
    requestId?: string | null;
    file: File;
  }
): Promise<ClientDocumentRecord> {
  const contentBase64 = await readFileAsValidatedBase64(payload.file);
  const headers = await getAuthHeaders(businessId);
  const res = await fetch(`/api/portal/${encodeURIComponent(businessId)}/documents`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      requestId: payload.requestId || null,
      fileName: payload.file.name,
      mimeType: payload.file.type,
      contentBase64,
    }),
  });
  const data = await parseJsonOrThrow<{ document: ClientDocumentRecord }>(res);
  return data.document;
}

export async function getClientDocumentSignedUrl(
  businessId: string,
  docId: string
): Promise<string> {
  const headers = await getAuthHeaders(businessId);
  const res = await fetch(
    `/api/portal/${encodeURIComponent(businessId)}/documents/${encodeURIComponent(docId)}/signed-url`,
    { headers }
  );
  const data = await parseJsonOrThrow<{ signedUrl: string }>(res);
  return data.signedUrl;
}

export async function addClientPortalComment(
  businessId: string,
  payload: {
    entityType: PortalEntityType;
    entityId: string;
    body: string;
  }
): Promise<PortalCommentRecord> {
  const headers = await getAuthHeaders(businessId);
  const res = await fetch(`/api/portal/${encodeURIComponent(businessId)}/comments`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{ comment: PortalCommentRecord }>(res);
  return data.comment;
}

export async function markClientNotificationRead(
  businessId: string,
  notifId: string
): Promise<void> {
  const headers = await getAuthHeaders(businessId);
  const res = await fetch(
    `/api/portal/${encodeURIComponent(businessId)}/notifications/${encodeURIComponent(notifId)}/read`,
    { method: 'POST', headers }
  );
  await parseJsonOrThrow(res);
}
