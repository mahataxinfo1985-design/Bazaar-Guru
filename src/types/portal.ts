export type ClientPortalRole = 'client_viewer' | 'client_uploader' | 'client_approver';
export type ClientAccessStatus = 'active' | 'revoked' | 'pending';

export type DocumentRequestStatus =
  | 'requested'
  | 'uploaded'
  | 'under_review'
  | 'approved'
  | 'rejected'
  | 'resubmitted';

export type PortalTaskStatus =
  | 'open'
  | 'waiting_on_client'
  | 'in_review'
  | 'completed'
  | 'cancelled';

export type CommentVisibility = 'client_visible' | 'internal_only';
export type PortalEntityType = 'request' | 'document' | 'task';

export interface ClientBusinessAccess {
  id: string;
  businessId: string;
  businessName?: string;
  partyId?: string | null;
  userId: string | null;
  clientEmail: string;
  clientName: string;
  accessRole: ClientPortalRole;
  accessStatus: ClientAccessStatus;
  grantedBy: string;
  revokedBy?: string | null;
  revokedAt?: string | null;
  createdAt: string;
  updatedAt?: string;
}

export interface StaffClientAssignment {
  id: string;
  businessId: string;
  userId: string;
  staffEmail?: string;
  staffName?: string;
  assignmentRole: 'lead_ca' | 'reviewer' | 'preparer';
  isActive: boolean;
  assignedBy: string;
  createdAt: string;
}

export interface DocumentRequestRecord {
  id: string;
  businessId: string;
  requestedBy: string;
  title: string;
  description?: string;
  category: string;
  periodLabel?: string;
  dueDate?: string | null;
  status: DocumentRequestStatus;
  reviewNotes?: string | null;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
  createdAt: string;
  updatedAt?: string;
}

export interface ClientDocumentRecord {
  id: string;
  businessId: string;
  requestId?: string | null;
  uploadedBy: string;
  uploaderRole: 'staff' | 'client';
  bucketId: 'client-portal-documents';
  storagePath: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  sha256Checksum: string;
  versionNumber: number;
  parentDocumentId?: string | null;
  status: 'uploaded' | 'approved' | 'rejected' | 'superseded';
  virusScanStatus: 'not_configured' | 'clean' | 'quarantined';
  createdAt: string;
}

export interface PortalTaskRecord {
  id: string;
  businessId: string;
  title: string;
  description?: string;
  status: PortalTaskStatus;
  dueDate?: string | null;
  assignedToUserId?: string | null;
  createdBy: string;
  isInternalOnly: boolean;
  createdAt: string;
  updatedAt?: string;
}

export interface PortalCommentRecord {
  id: string;
  businessId: string;
  entityType: PortalEntityType;
  entityId: string;
  authorUserId: string;
  authorName?: string;
  authorType: 'staff' | 'client';
  visibility: CommentVisibility;
  body: string;
  createdAt: string;
}

export interface PortalNotificationRecord {
  id: string;
  businessId: string;
  recipientUserId: string;
  eventType: string;
  dedupeKey: string;
  title: string;
  message: string;
  isRead: boolean;
  emailDeliveryStatus: 'not_requested' | 'sent' | 'skipped_unconfigured' | 'failed';
  createdAt: string;
}

export const ALLOWED_CLIENT_DOCUMENT_MIMES: readonly string[] = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
];

export const MAX_CLIENT_DOCUMENT_BYTES = 25 * 1024 * 1024; // 25 MB strict limit
