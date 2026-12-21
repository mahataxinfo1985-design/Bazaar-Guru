import crypto from 'crypto';
import path from 'path';
import { getSupabaseAdmin } from '../lib/supabaseAdmin';
import { EmailProvider, UnconfiguredEmailProvider } from './emailProvider';
import {
  ALLOWED_CLIENT_DOCUMENT_MIMES,
  ClientBusinessAccess,
  ClientDocumentRecord,
  ClientPortalRole,
  CommentVisibility,
  DocumentRequestRecord,
  DocumentRequestStatus,
  MAX_CLIENT_DOCUMENT_BYTES,
  PortalCommentRecord,
  PortalEntityType,
  PortalNotificationRecord,
  PortalTaskRecord,
  PortalTaskStatus,
  StaffClientAssignment,
} from '../../src/types/portal';

export class ClientPortalError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(message: string, code: string, statusCode = 400) {
    super(message);
    this.name = 'ClientPortalError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface PortalStorageAdapter {
  uploadObject(params: {
    bucketId: 'client-portal-documents';
    storagePath: string;
    contentType: string;
    data: Buffer;
  }): Promise<void>;
  createSignedUrl(params: {
    bucketId: 'client-portal-documents';
    storagePath: string;
    expiresInSeconds: number;
  }): Promise<string>;
}

export class SupabasePortalStorageAdapter implements PortalStorageAdapter {
  public async uploadObject(params: {
    bucketId: 'client-portal-documents';
    storagePath: string;
    contentType: string;
    data: Buffer;
  }): Promise<void> {
    const admin = getSupabaseAdmin();
    const { error } = await admin.storage
      .from(params.bucketId)
      .upload(params.storagePath, params.data, {
        contentType: params.contentType,
        upsert: false,
      });
    if (error) throw new Error(error.message);
  }

  public async createSignedUrl(params: {
    bucketId: 'client-portal-documents';
    storagePath: string;
    expiresInSeconds: number;
  }): Promise<string> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.storage
      .from(params.bucketId)
      .createSignedUrl(params.storagePath, params.expiresInSeconds);
    if (error || !data?.signedUrl) {
      throw new Error(error?.message || 'Unable to generate signed download URL.');
    }
    return data.signedUrl;
  }
}

export interface ClientPortalStore {
  getBusinessName(businessId: string): Promise<string>;
  resolveUserIdByEmail?(email: string): Promise<string | null>;
  listClientAccessForUser(userId: string): Promise<ClientBusinessAccess[]>;
  listClientAccessForBusiness(businessId: string): Promise<ClientBusinessAccess[]>;
  getActiveClientAccess(userId: string, businessId: string): Promise<ClientBusinessAccess | null>;
  upsertClientAccess(record: ClientBusinessAccess): Promise<ClientBusinessAccess>;
  revokeClientAccess(businessId: string, accessId: string, revokedBy: string): Promise<ClientBusinessAccess | null>;

  listStaffAssignments(businessId: string): Promise<StaffClientAssignment[]>;
  upsertStaffAssignment(record: StaffClientAssignment): Promise<StaffClientAssignment>;
  removeStaffAssignment(businessId: string, assignmentId: string): Promise<void>;

  listRequests(businessId: string): Promise<DocumentRequestRecord[]>;
  getRequest(businessId: string, requestId: string): Promise<DocumentRequestRecord | null>;
  createRequest(record: DocumentRequestRecord): Promise<DocumentRequestRecord>;
  updateRequest(
    businessId: string,
    requestId: string,
    patch: Partial<DocumentRequestRecord>
  ): Promise<DocumentRequestRecord>;

  listDocuments(businessId: string): Promise<ClientDocumentRecord[]>;
  getDocument(businessId: string, docId: string): Promise<ClientDocumentRecord | null>;
  createDocument(record: ClientDocumentRecord): Promise<ClientDocumentRecord>;
  updateDocument(
    businessId: string,
    docId: string,
    patch: Partial<ClientDocumentRecord>
  ): Promise<ClientDocumentRecord>;

  listTasks(businessId: string): Promise<PortalTaskRecord[]>;
  getTask(businessId: string, taskId: string): Promise<PortalTaskRecord | null>;
  createTask(record: PortalTaskRecord): Promise<PortalTaskRecord>;
  updateTask(businessId: string, taskId: string, patch: Partial<PortalTaskRecord>): Promise<PortalTaskRecord>;

  listComments(businessId: string): Promise<PortalCommentRecord[]>;
  createComment(record: PortalCommentRecord): Promise<PortalCommentRecord>;

  listNotifications(recipientUserId: string, businessId?: string): Promise<PortalNotificationRecord[]>;
  createNotificationIfNew(record: PortalNotificationRecord): Promise<{ created: boolean; notification: PortalNotificationRecord }>;
  markNotificationRead(recipientUserId: string, notificationId: string, businessId?: string): Promise<PortalNotificationRecord | null>;
}

export class SupabaseClientPortalStore implements ClientPortalStore {
  public async getBusinessName(businessId: string): Promise<string> {
    const admin = getSupabaseAdmin();
    const { data } = await admin.from('businesses').select('name').eq('id', businessId).maybeSingle();
    return data?.name ? String(data.name) : 'Business Workspace';
  }

  public async resolveUserIdByEmail(email: string): Promise<string | null> {
    const clean = String(email || '').trim().toLowerCase();
    if (!clean) return null;
    const admin = getSupabaseAdmin();
    const { data } = await admin
      .from('profiles')
      .select('id')
      .ilike('email', clean)
      .maybeSingle();
    return data?.id ? String(data.id) : null;
  }

  public async listClientAccessForUser(userId: string): Promise<ClientBusinessAccess[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('client_business_access')
      .select('*, businesses(name)')
      .eq('user_id', userId)
      .eq('access_status', 'active');
    if (error) throw new Error(error.message);
    return (data || []).map((r: any) => ({
      id: String(r.id),
      businessId: String(r.business_id),
      businessName: r.businesses?.name ? String(r.businesses.name) : undefined,
      partyId: r.party_id || null,
      userId: r.user_id ? String(r.user_id) : null,
      clientEmail: String(r.client_email),
      clientName: String(r.client_name),
      accessRole: r.access_role as ClientPortalRole,
      accessStatus: r.access_status,
      grantedBy: String(r.granted_by),
      revokedBy: r.revoked_by || null,
      revokedAt: r.revoked_at || null,
      createdAt: String(r.created_at),
      updatedAt: r.updated_at || undefined,
    }));
  }

  public async listClientAccessForBusiness(businessId: string): Promise<ClientBusinessAccess[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('client_business_access')
      .select('*')
      .eq('business_id', businessId)
      .order('created_at', { ascending: false });
    if (error) throw new Error(error.message);
    return (data || []).map((r: any) => ({
      id: String(r.id),
      businessId: String(r.business_id),
      partyId: r.party_id || null,
      userId: r.user_id ? String(r.user_id) : null,
      clientEmail: String(r.client_email),
      clientName: String(r.client_name),
      accessRole: r.access_role as ClientPortalRole,
      accessStatus: r.access_status,
      grantedBy: String(r.granted_by),
      revokedBy: r.revoked_by || null,
      revokedAt: r.revoked_at || null,
      createdAt: String(r.created_at),
    }));
  }

  public async getActiveClientAccess(userId: string, businessId: string): Promise<ClientBusinessAccess | null> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('client_business_access')
      .select('*')
      .eq('business_id', businessId)
      .eq('user_id', userId)
      .eq('access_status', 'active')
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return null;
    return {
      id: String(data.id),
      businessId: String(data.business_id),
      partyId: data.party_id || null,
      userId: String(data.user_id),
      clientEmail: String(data.client_email),
      clientName: String(data.client_name),
      accessRole: data.access_role as ClientPortalRole,
      accessStatus: data.access_status,
      grantedBy: String(data.granted_by),
      createdAt: String(data.created_at),
    };
  }

  public async upsertClientAccess(record: ClientBusinessAccess): Promise<ClientBusinessAccess> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('client_business_access')
      .upsert(
        {
          id: record.id,
          business_id: record.businessId,
          party_id: record.partyId || null,
          user_id: record.userId || null,
          client_email: record.clientEmail,
          client_name: record.clientName,
          access_role: record.accessRole,
          access_status: record.accessStatus,
          granted_by: record.grantedBy,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'business_id,client_email' }
      )
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return {
      ...record,
      id: String(data.id),
      userId: data.user_id ? String(data.user_id) : null,
    };
  }

  public async revokeClientAccess(
    businessId: string,
    accessId: string,
    revokedBy: string
  ): Promise<ClientBusinessAccess | null> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('client_business_access')
      .update({
        access_status: 'revoked',
        revoked_by: revokedBy,
        revoked_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('business_id', businessId)
      .eq('id', accessId)
      .select('*')
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return null;
    return {
      id: String(data.id),
      businessId: String(data.business_id),
      userId: data.user_id ? String(data.user_id) : null,
      clientEmail: String(data.client_email),
      clientName: String(data.client_name),
      accessRole: data.access_role,
      accessStatus: 'revoked',
      grantedBy: String(data.granted_by),
      revokedBy,
      revokedAt: String(data.revoked_at),
      createdAt: String(data.created_at),
    };
  }

  public async listStaffAssignments(businessId: string): Promise<StaffClientAssignment[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('staff_client_assignments')
      .select('*')
      .eq('business_id', businessId)
      .eq('is_active', true);
    if (error) throw new Error(error.message);
    const rows = data || [];
    const userIds = Array.from(new Set(rows.map((r: any) => String(r.user_id))));
    const profileMap = new Map<string, { name?: string; email?: string }>();
    if (userIds.length > 0) {
      const { data: profs } = await admin
        .from('profiles')
        .select('id, name, email')
        .in('id', userIds);
      for (const p of profs || []) {
        profileMap.set(String(p.id), { name: p.name || undefined, email: p.email || undefined });
      }
    }
    return rows.map((r: any) => {
      const prof = profileMap.get(String(r.user_id));
      return {
        id: String(r.id),
        businessId: String(r.business_id),
        userId: String(r.user_id),
        staffEmail: prof?.email,
        staffName: prof?.name,
        assignmentRole: r.assignment_role,
        isActive: Boolean(r.is_active),
        assignedBy: String(r.assigned_by),
        createdAt: String(r.created_at),
      };
    });
  }

  public async upsertStaffAssignment(record: StaffClientAssignment): Promise<StaffClientAssignment> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('staff_client_assignments')
      .upsert(
        {
          id: record.id,
          business_id: record.businessId,
          user_id: record.userId,
          assignment_role: record.assignmentRole,
          is_active: true,
          assigned_by: record.assignedBy,
        },
        { onConflict: 'business_id,user_id' }
      )
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return { ...record, id: String(data.id) };
  }

  public async removeStaffAssignment(businessId: string, assignmentId: string): Promise<void> {
    const admin = getSupabaseAdmin();
    const { error } = await admin
      .from('staff_client_assignments')
      .update({ is_active: false })
      .eq('business_id', businessId)
      .eq('id', assignmentId);
    if (error) throw new Error(error.message);
  }

  public async listRequests(businessId: string): Promise<DocumentRequestRecord[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('document_requests')
      .select('*')
      .eq('business_id', businessId)
      .order('created_at', { ascending: false });
    if (error) throw new Error(error.message);
    return (data || []).map((r: any) => ({
      id: String(r.id),
      businessId: String(r.business_id),
      requestedBy: String(r.requested_by),
      title: String(r.title),
      description: r.description || undefined,
      category: String(r.category),
      periodLabel: r.period_label || undefined,
      dueDate: r.due_date || null,
      status: r.status as DocumentRequestStatus,
      reviewNotes: r.review_notes || null,
      reviewedBy: r.reviewed_by || null,
      reviewedAt: r.reviewed_at || null,
      createdAt: String(r.created_at),
      updatedAt: r.updated_at || undefined,
    }));
  }

  public async getRequest(businessId: string, requestId: string): Promise<DocumentRequestRecord | null> {
    const list = await this.listRequests(businessId);
    return list.find((r) => r.id === requestId) || null;
  }

  public async createRequest(record: DocumentRequestRecord): Promise<DocumentRequestRecord> {
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('document_requests').insert({
      id: record.id,
      business_id: record.businessId,
      requested_by: record.requestedBy,
      title: record.title,
      description: record.description || null,
      category: record.category,
      period_label: record.periodLabel || null,
      due_date: record.dueDate || null,
      status: record.status,
    });
    if (error) throw new Error(error.message);
    return record;
  }

  public async updateRequest(
    businessId: string,
    requestId: string,
    patch: Partial<DocumentRequestRecord>
  ): Promise<DocumentRequestRecord> {
    const admin = getSupabaseAdmin();
    const dbPatch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (patch.status !== undefined) dbPatch.status = patch.status;
    if (patch.reviewNotes !== undefined) dbPatch.review_notes = patch.reviewNotes;
    if (patch.reviewedBy !== undefined) dbPatch.reviewed_by = patch.reviewedBy;
    if (patch.reviewedAt !== undefined) dbPatch.reviewed_at = patch.reviewedAt;
    const { data, error } = await admin
      .from('document_requests')
      .update(dbPatch)
      .eq('business_id', businessId)
      .eq('id', requestId)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return {
      id: String(data.id),
      businessId: String(data.business_id),
      requestedBy: String(data.requested_by),
      title: String(data.title),
      description: data.description || undefined,
      category: String(data.category),
      periodLabel: data.period_label || undefined,
      dueDate: data.due_date || null,
      status: data.status,
      reviewNotes: data.review_notes || null,
      reviewedBy: data.reviewed_by || null,
      reviewedAt: data.reviewed_at || null,
      createdAt: String(data.created_at),
    };
  }

  public async listDocuments(businessId: string): Promise<ClientDocumentRecord[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('client_documents')
      .select('*')
      .eq('business_id', businessId)
      .order('created_at', { ascending: false });
    if (error) throw new Error(error.message);
    return (data || []).map((r: any) => ({
      id: String(r.id),
      businessId: String(r.business_id),
      requestId: r.request_id || null,
      uploadedBy: String(r.uploaded_by),
      uploaderRole: r.uploader_role,
      bucketId: 'client-portal-documents',
      storagePath: String(r.storage_path),
      fileName: String(r.file_name),
      mimeType: String(r.mime_type),
      fileSizeBytes: Number(r.file_size_bytes),
      sha256Checksum: String(r.sha256_checksum),
      versionNumber: Number(r.version_number || 1),
      parentDocumentId: r.parent_document_id || null,
      status: r.status,
      virusScanStatus: r.virus_scan_status || 'not_configured',
      createdAt: String(r.created_at),
    }));
  }

  public async getDocument(businessId: string, docId: string): Promise<ClientDocumentRecord | null> {
    const list = await this.listDocuments(businessId);
    return list.find((d) => d.id === docId) || null;
  }

  public async createDocument(record: ClientDocumentRecord): Promise<ClientDocumentRecord> {
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('client_documents').insert({
      id: record.id,
      business_id: record.businessId,
      request_id: record.requestId || null,
      uploaded_by: record.uploadedBy,
      uploader_role: record.uploaderRole,
      bucket_id: record.bucketId,
      storage_path: record.storagePath,
      file_name: record.fileName,
      mime_type: record.mimeType,
      file_size_bytes: record.fileSizeBytes,
      sha256_checksum: record.sha256Checksum,
      version_number: record.versionNumber,
      parent_document_id: record.parentDocumentId || null,
      status: record.status,
      virus_scan_status: record.virusScanStatus,
    });
    if (error) throw new Error(error.message);
    return record;
  }

  public async updateDocument(
    businessId: string,
    docId: string,
    patch: Partial<ClientDocumentRecord>
  ): Promise<ClientDocumentRecord> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('client_documents')
      .update({ status: patch.status })
      .eq('business_id', businessId)
      .eq('id', docId)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return (await this.getDocument(businessId, String(data.id)))!;
  }

  public async listTasks(businessId: string): Promise<PortalTaskRecord[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('portal_tasks')
      .select('*')
      .eq('business_id', businessId)
      .order('created_at', { ascending: false });
    if (error) throw new Error(error.message);
    return (data || []).map((r: any) => ({
      id: String(r.id),
      businessId: String(r.business_id),
      title: String(r.title),
      description: r.description || undefined,
      status: r.status as PortalTaskStatus,
      dueDate: r.due_date || null,
      assignedToUserId: r.assigned_to_user_id || null,
      createdBy: String(r.created_by),
      isInternalOnly: Boolean(r.is_internal_only),
      createdAt: String(r.created_at),
      updatedAt: r.updated_at || undefined,
    }));
  }

  public async getTask(businessId: string, taskId: string): Promise<PortalTaskRecord | null> {
    const list = await this.listTasks(businessId);
    return list.find((t) => t.id === taskId) || null;
  }

  public async createTask(record: PortalTaskRecord): Promise<PortalTaskRecord> {
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('portal_tasks').insert({
      id: record.id,
      business_id: record.businessId,
      title: record.title,
      description: record.description || null,
      status: record.status,
      due_date: record.dueDate || null,
      assigned_to_user_id: record.assignedToUserId || null,
      created_by: record.createdBy,
      is_internal_only: record.isInternalOnly,
    });
    if (error) throw new Error(error.message);
    return record;
  }

  public async updateTask(
    businessId: string,
    taskId: string,
    patch: Partial<PortalTaskRecord>
  ): Promise<PortalTaskRecord> {
    const admin = getSupabaseAdmin();
    const dbPatch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (patch.status !== undefined) dbPatch.status = patch.status;
    if (patch.title !== undefined) dbPatch.title = patch.title;
    const { error } = await admin
      .from('portal_tasks')
      .update(dbPatch)
      .eq('business_id', businessId)
      .eq('id', taskId);
    if (error) throw new Error(error.message);
    return (await this.getTask(businessId, taskId))!;
  }

  public async listComments(businessId: string): Promise<PortalCommentRecord[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('portal_comments')
      .select('*')
      .eq('business_id', businessId)
      .order('created_at', { ascending: true });
    if (error) throw new Error(error.message);
    return (data || []).map((r: any) => ({
      id: String(r.id),
      businessId: String(r.business_id),
      entityType: r.entity_type as PortalEntityType,
      entityId: String(r.entity_id),
      authorUserId: String(r.author_user_id),
      authorType: r.author_type,
      visibility: r.visibility as CommentVisibility,
      body: String(r.body),
      createdAt: String(r.created_at),
    }));
  }

  public async createComment(record: PortalCommentRecord): Promise<PortalCommentRecord> {
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('portal_comments').insert({
      id: record.id,
      business_id: record.businessId,
      entity_type: record.entityType,
      entity_id: record.entityId,
      author_user_id: record.authorUserId,
      author_type: record.authorType,
      visibility: record.visibility,
      body: record.body,
    });
    if (error) throw new Error(error.message);
    return record;
  }

  public async listNotifications(
    recipientUserId: string,
    businessId?: string
  ): Promise<PortalNotificationRecord[]> {
    const admin = getSupabaseAdmin();
    let q = admin
      .from('portal_notifications')
      .select('*')
      .eq('recipient_user_id', recipientUserId);
    if (businessId) q = q.eq('business_id', businessId);
    const { data, error } = await q.order('created_at', { ascending: false });
    if (error) throw new Error(error.message);
    return (data || []).map((r: any) => ({
      id: String(r.id),
      businessId: String(r.business_id),
      recipientUserId: String(r.recipient_user_id),
      eventType: String(r.event_type),
      dedupeKey: String(r.dedupe_key),
      title: String(r.title),
      message: String(r.message),
      isRead: Boolean(r.is_read),
      emailDeliveryStatus: r.email_delivery_status,
      createdAt: String(r.created_at),
    }));
  }

  public async createNotificationIfNew(
    record: PortalNotificationRecord
  ): Promise<{ created: boolean; notification: PortalNotificationRecord }> {
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('portal_notifications').insert({
      id: record.id,
      business_id: record.businessId,
      recipient_user_id: record.recipientUserId,
      event_type: record.eventType,
      dedupe_key: record.dedupeKey,
      title: record.title,
      message: record.message,
      is_read: record.isRead,
      email_delivery_status: record.emailDeliveryStatus,
    });
    if (error) {
      if (String(error.message).toLowerCase().includes('duplicate')) {
        return { created: false, notification: record };
      }
      throw new Error(error.message);
    }
    return { created: true, notification: record };
  }

  public async markNotificationRead(
    recipientUserId: string,
    notificationId: string,
    businessId?: string
  ): Promise<PortalNotificationRecord | null> {
    const admin = getSupabaseAdmin();
    let q = admin
      .from('portal_notifications')
      .update({ is_read: true })
      .eq('recipient_user_id', recipientUserId)
      .eq('id', notificationId);
    if (businessId) {
      q = q.eq('business_id', businessId);
    }
    const { data, error } = await q.select('*').maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return null;
    return {
      id: String(data.id),
      businessId: String(data.business_id),
      recipientUserId: String(data.recipient_user_id),
      eventType: String(data.event_type),
      dedupeKey: String(data.dedupe_key),
      title: String(data.title),
      message: String(data.message),
      isRead: true,
      emailDeliveryStatus: data.email_delivery_status,
      createdAt: String(data.created_at),
    };
  }
}

export function sanitizePortalFilename(rawName: string): string {
  const base = path.basename(String(rawName || '').replace(/\\/g, '/'));
  const clean = base.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '');
  return clean || `document_${Date.now()}.bin`;
}

export class ClientPortalService {
  constructor(
    private readonly store: ClientPortalStore = new SupabaseClientPortalStore(),
    private readonly storage: PortalStorageAdapter = new SupabasePortalStorageAdapter(),
    private readonly emailProvider: EmailProvider = new UnconfiguredEmailProvider()
  ) {}

  public async assertStaffAssignmentAllowed(
    businessId: string,
    staffUserId: string,
    staffRole: string
  ): Promise<void> {
    if (staffRole === 'owner' || staffRole === 'admin') return;
    const assignments = await this.store.listStaffAssignments(businessId);
    if (assignments.length === 0) return; // Unrestricted until firm enables explicit client assignments
    const isAssigned = assignments.some((a) => a.userId === staffUserId && a.isActive);
    if (!isAssigned) {
      throw new ClientPortalError(
        'Access denied: you are not assigned to collaborate on this client business.',
        'STAFF_NOT_ASSIGNED',
        403
      );
    }
  }

  public async assertActiveClient(
    userId: string,
    businessId: string,
    requiredRoles?: ClientPortalRole[]
  ): Promise<ClientBusinessAccess> {
    const access = await this.store.getActiveClientAccess(userId, businessId);
    if (!access || access.accessStatus !== 'active') {
      throw new ClientPortalError(
        'Client portal access has been revoked or does not exist for this business.',
        'CLIENT_ACCESS_DENIED',
        403
      );
    }
    if (requiredRoles && !requiredRoles.includes(access.accessRole)) {
      throw new ClientPortalError(
        `Client role '${access.accessRole}' is not authorized for this action.`,
        'CLIENT_ROLE_FORBIDDEN',
        403
      );
    }
    return access;
  }

  // ---- Staff Access & Assignment Controls ----

  public async grantClientAccess(params: {
    businessId: string;
    grantedBy: string;
    userId?: string | null;
    clientEmail: string;
    clientName: string;
    accessRole: ClientPortalRole;
    partyId?: string | null;
  }): Promise<ClientBusinessAccess> {
    const cleanEmail = String(params.clientEmail || '').trim().toLowerCase();
    const cleanName = String(params.clientName || '').trim();
    if (!cleanName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new ClientPortalError(
        'Valid client name and email address are required.',
        'INVALID_CLIENT_ACCESS',
        400
      );
    }
    const resolvedUserId =
      params.userId?.trim() ||
      (this.store.resolveUserIdByEmail ? await this.store.resolveUserIdByEmail(cleanEmail) : null);

    const rec: ClientBusinessAccess = {
      id: `cba_${crypto.randomUUID()}`,
      businessId: params.businessId,
      partyId: params.partyId || null,
      userId: resolvedUserId || null,
      clientEmail: cleanEmail,
      clientName: cleanName,
      accessRole: params.accessRole || 'client_uploader',
      accessStatus: resolvedUserId ? 'active' : 'pending',
      grantedBy: params.grantedBy,
      createdAt: new Date().toISOString(),
    };
    return this.store.upsertClientAccess(rec);
  }

  public async revokeClientAccess(
    businessId: string,
    accessId: string,
    revokedBy: string
  ): Promise<ClientBusinessAccess> {
    const revoked = await this.store.revokeClientAccess(businessId, accessId, revokedBy);
    if (!revoked) {
      throw new ClientPortalError('Client access grant not found.', 'ACCESS_NOT_FOUND', 404);
    }
    return revoked;
  }

  public async assignStaffToClientBusiness(params: {
    businessId: string;
    assignedBy: string;
    userId?: string;
    staffEmail?: string;
    staffName?: string;
    assignmentRole: 'lead_ca' | 'reviewer' | 'preparer';
  }): Promise<StaffClientAssignment> {
    let resolvedUserId = String(params.userId || '').trim();
    if (!resolvedUserId && params.staffEmail && this.store.resolveUserIdByEmail) {
      resolvedUserId = (await this.store.resolveUserIdByEmail(params.staffEmail)) || '';
    }
    if (!resolvedUserId) {
      throw new ClientPortalError('Please select a valid team member to assign.', 'VALIDATION_ERROR', 400);
    }
    return this.store.upsertStaffAssignment({
      id: `sca_${crypto.randomUUID()}`,
      businessId: params.businessId,
      userId: resolvedUserId,
      staffEmail: params.staffEmail,
      staffName: params.staffName,
      assignmentRole: params.assignmentRole || 'preparer',
      isActive: true,
      assignedBy: params.assignedBy,
      createdAt: new Date().toISOString(),
    });
  }

  public async unassignStaff(businessId: string, assignmentId: string): Promise<void> {
    await this.store.removeStaffAssignment(businessId, assignmentId);
  }

  // ---- Workspace Snapshot Queries ----

  public async getStaffCollaborationOverview(businessId: string, staffUserId: string, staffRole: string) {
    await this.assertStaffAssignmentAllowed(businessId, staffUserId, staffRole);
    const [clientAccess, staffAssignments, requests, documents, tasks, comments] = await Promise.all([
      this.store.listClientAccessForBusiness(businessId),
      this.store.listStaffAssignments(businessId),
      this.store.listRequests(businessId),
      this.store.listDocuments(businessId),
      this.store.listTasks(businessId),
      this.store.listComments(businessId),
    ]);
    return {
      clientAccess,
      staffAssignments,
      requests,
      documents,
      tasks,
      comments,
    };
  }

  public async listClientBusinesses(clientUserId: string): Promise<ClientBusinessAccess[]> {
    return this.store.listClientAccessForUser(clientUserId);
  }

  /**
   * External Client Workspace View:
   * STRICTLY excludes `isInternalOnly` tasks and `visibility === 'internal_only'` comments!
   */
  public async getClientPortalWorkspace(clientUserId: string, businessId: string) {
    const access = await this.assertActiveClient(clientUserId, businessId);
    const [businessName, requests, documents, allTasks, allComments, notifications] = await Promise.all([
      this.store.getBusinessName(businessId),
      this.store.listRequests(businessId),
      this.store.listDocuments(businessId),
      this.store.listTasks(businessId),
      this.store.listComments(businessId),
      this.store.listNotifications(clientUserId, businessId),
    ]);

    return {
      access,
      businessName,
      requests,
      documents,
      tasks: allTasks.filter((t) => !t.isInternalOnly),
      comments: allComments.filter((c) => c.visibility === 'client_visible'),
      notifications,
    };
  }

  // ---- Document Requests & Workflows ----

  public async createDocumentRequest(params: {
    businessId: string;
    requestedBy: string;
    title: string;
    description?: string;
    category?: string;
    periodLabel?: string;
    dueDate?: string | null;
  }): Promise<DocumentRequestRecord> {
    if (!params.title?.trim()) {
      throw new ClientPortalError('Document request title is required.', 'VALIDATION_ERROR', 400);
    }
    const reqRecord: DocumentRequestRecord = {
      id: `dreq_${crypto.randomUUID()}`,
      businessId: params.businessId,
      requestedBy: params.requestedBy,
      title: params.title.trim(),
      description: params.description?.trim() || undefined,
      category: params.category?.trim() || 'GST / Compliance',
      periodLabel: params.periodLabel?.trim() || undefined,
      dueDate: params.dueDate || null,
      status: 'requested',
      createdAt: new Date().toISOString(),
    };
    const created = await this.store.createRequest(reqRecord);

    // Notify active clients for this business (deduplicated)
    const activeClients = (await this.store.listClientAccessForBusiness(params.businessId)).filter(
      (c) => c.accessStatus === 'active'
    );
    for (const cli of activeClients) {
      await this.dispatchPortalNotification({
        businessId: params.businessId,
        recipientUserId: cli.userId,
        recipientEmail: cli.clientEmail,
        eventType: 'document_requested',
        dedupeKey: `req:${created.id}:created`,
        title: `New document requested: ${created.title}`,
        message: `Please upload ${created.title}${created.dueDate ? ` by ${created.dueDate}` : ''}.`,
      });
    }

    return created;
  }

  public async reviewDocumentRequest(params: {
    businessId: string;
    requestId: string;
    reviewerId: string;
    status: 'under_review' | 'approved' | 'rejected';
    reviewNotes?: string;
  }): Promise<DocumentRequestRecord> {
    const existing = await this.store.getRequest(params.businessId, params.requestId);
    if (!existing) {
      throw new ClientPortalError('Document request not found.', 'REQUEST_NOT_FOUND', 404);
    }
    if (params.status === 'rejected' && !params.reviewNotes?.trim()) {
      throw new ClientPortalError('Review notes explaining rejection are required.', 'REVIEW_NOTES_REQUIRED', 400);
    }

    const updated = await this.store.updateRequest(params.businessId, params.requestId, {
      status: params.status,
      reviewNotes: params.reviewNotes?.trim() || null,
      reviewedBy: params.reviewerId,
      reviewedAt: new Date().toISOString(),
    });

    const docs = (await this.store.listDocuments(params.businessId)).filter(
      (d) => d.requestId === params.requestId && d.status !== 'superseded'
    );
    if (params.status === 'approved' || params.status === 'rejected') {
      for (const doc of docs) {
        await this.store.updateDocument(params.businessId, doc.id, {
          status: params.status,
        });
      }
    }

    const activeClients = (await this.store.listClientAccessForBusiness(params.businessId)).filter(
      (c) => c.accessStatus === 'active'
    );
    for (const cli of activeClients) {
      await this.dispatchPortalNotification({
        businessId: params.businessId,
        recipientUserId: cli.userId,
        recipientEmail: cli.clientEmail,
        eventType: `document_${params.status}`,
        dedupeKey: `req:${updated.id}:status:${params.status}`,
        title: `Document request ${params.status}: ${updated.title}`,
        message: params.reviewNotes?.trim() || `Status updated to ${params.status}.`,
      });
    }

    return updated;
  }

  // ---- Document Upload & Signed URLs ----

  public async uploadPortalDocument(params: {
    businessId: string;
    uploadedBy: string;
    uploaderRole: 'staff' | 'client';
    requestId?: string | null;
    fileName: string;
    mimeType: string;
    contentBase64: string;
  }): Promise<ClientDocumentRecord> {
    if (params.uploaderRole === 'client') {
      await this.assertActiveClient(params.uploadedBy, params.businessId, [
        'client_uploader',
        'client_approver',
      ]);
    }

    if (!ALLOWED_CLIENT_DOCUMENT_MIMES.includes(params.mimeType)) {
      throw new ClientPortalError(
        `Unsupported MIME type '${params.mimeType}'. Allowed: PDF, PNG, JPEG, CSV, XLSX, DOCX, TXT.`,
        'INVALID_MIME_TYPE',
        400
      );
    }

    const buffer = Buffer.from(String(params.contentBase64 || ''), 'base64');
    if (buffer.length === 0) {
      throw new ClientPortalError('Uploaded file cannot be empty.', 'EMPTY_FILE', 400);
    }
    if (buffer.length > MAX_CLIENT_DOCUMENT_BYTES) {
      throw new ClientPortalError(
        `File exceeds maximum 25 MB upload limit.`,
        'FILE_TOO_LARGE',
        413
      );
    }

    let request: DocumentRequestRecord | null = null;
    if (params.requestId) {
      request = await this.store.getRequest(params.businessId, params.requestId);
      if (!request) {
        throw new ClientPortalError('Target document request not found.', 'REQUEST_NOT_FOUND', 404);
      }
    }

    const existingDocs = await this.store.listDocuments(params.businessId);
    const priorForReq = params.requestId
      ? existingDocs.filter((d) => d.requestId === params.requestId)
      : [];
    const latestPrior = priorForReq.sort((a, b) => b.versionNumber - a.versionNumber)[0];
    const nextVersion = latestPrior ? latestPrior.versionNumber + 1 : 1;

    const docId = `cdoc_${crypto.randomUUID()}`;
    const safeName = sanitizePortalFilename(params.fileName);
    const scopeFolder = params.requestId ? `requests/${params.requestId}` : 'general';
    const storagePath = `${params.businessId}/${scopeFolder}/${docId}_v${nextVersion}_${safeName}`;
    const sha256Checksum = crypto.createHash('sha256').update(buffer).digest('hex');

    await this.storage.uploadObject({
      bucketId: 'client-portal-documents',
      storagePath,
      contentType: params.mimeType,
      data: buffer,
    });

    if (latestPrior && latestPrior.status !== 'superseded') {
      await this.store.updateDocument(params.businessId, latestPrior.id, { status: 'superseded' });
    }

    const docRecord: ClientDocumentRecord = {
      id: docId,
      businessId: params.businessId,
      requestId: params.requestId || null,
      uploadedBy: params.uploadedBy,
      uploaderRole: params.uploaderRole,
      bucketId: 'client-portal-documents',
      storagePath,
      fileName: safeName,
      mimeType: params.mimeType,
      fileSizeBytes: buffer.length,
      sha256Checksum,
      versionNumber: nextVersion,
      parentDocumentId: latestPrior?.id || null,
      status: 'uploaded',
      virusScanStatus: 'not_configured',
      createdAt: new Date().toISOString(),
    };
    const saved = await this.store.createDocument(docRecord);

    if (request) {
      const nextStatus: DocumentRequestStatus =
        request.status === 'rejected' || priorForReq.length > 0 ? 'resubmitted' : 'uploaded';
      await this.store.updateRequest(params.businessId, request.id, { status: nextStatus });

      await this.dispatchPortalNotification({
        businessId: params.businessId,
        recipientUserId: request.requestedBy,
        eventType: nextStatus === 'resubmitted' ? 'document_resubmitted' : 'document_uploaded',
        dedupeKey: `doc:${saved.id}:uploaded`,
        title: `Document ${nextStatus}: ${request.title}`,
        message: `${safeName} (v${nextVersion}) uploaded by ${params.uploaderRole}.`,
      });
    }

    return saved;
  }

  public async getSignedDocumentDownloadUrl(params: {
    businessId: string;
    docId: string;
    actorUserId: string;
    actorType: 'staff' | 'client';
    staffRole?: string;
  }): Promise<{ signedUrl: string; document: ClientDocumentRecord }> {
    if (params.actorType === 'client') {
      await this.assertActiveClient(params.actorUserId, params.businessId);
    } else {
      await this.assertStaffAssignmentAllowed(
        params.businessId,
        params.actorUserId,
        params.staffRole || 'owner'
      );
    }

    const doc = await this.store.getDocument(params.businessId, params.docId);
    if (!doc || doc.businessId !== params.businessId) {
      throw new ClientPortalError('Document not found in this business.', 'DOCUMENT_NOT_FOUND', 404);
    }

    const signedUrl = await this.storage.createSignedUrl({
      bucketId: 'client-portal-documents',
      storagePath: doc.storagePath,
      expiresInSeconds: 120,
    });

    return { signedUrl, document: doc };
  }

  // ---- Portal Tasks & Comments (Visibility Isolated) ----

  public async createTask(params: {
    businessId: string;
    createdBy: string;
    title: string;
    description?: string;
    dueDate?: string | null;
    assignedToUserId?: string | null;
    isInternalOnly?: boolean;
  }): Promise<PortalTaskRecord> {
    if (!params.title?.trim()) {
      throw new ClientPortalError('Task title is required.', 'VALIDATION_ERROR', 400);
    }
    return this.store.createTask({
      id: `ptsk_${crypto.randomUUID()}`,
      businessId: params.businessId,
      title: params.title.trim(),
      description: params.description?.trim() || undefined,
      status: params.isInternalOnly ? 'open' : 'waiting_on_client',
      dueDate: params.dueDate || null,
      assignedToUserId: params.assignedToUserId || null,
      createdBy: params.createdBy,
      isInternalOnly: Boolean(params.isInternalOnly),
      createdAt: new Date().toISOString(),
    });
  }

  public async updateTaskStatus(params: {
    businessId: string;
    taskId: string;
    status: PortalTaskStatus;
  }): Promise<PortalTaskRecord> {
    const existing = await this.store.getTask(params.businessId, params.taskId);
    if (!existing) throw new ClientPortalError('Task not found.', 'TASK_NOT_FOUND', 404);
    return this.store.updateTask(params.businessId, params.taskId, { status: params.status });
  }

  public async addComment(params: {
    businessId: string;
    entityType: PortalEntityType;
    entityId: string;
    authorUserId: string;
    authorType: 'staff' | 'client';
    visibility?: CommentVisibility;
    body: string;
  }): Promise<PortalCommentRecord> {
    if (!params.body?.trim()) {
      throw new ClientPortalError('Comment body cannot be empty.', 'VALIDATION_ERROR', 400);
    }
    if (params.authorType === 'client') {
      await this.assertActiveClient(params.authorUserId, params.businessId);
      if (params.visibility === 'internal_only') {
        throw new ClientPortalError(
          'External clients cannot create internal-only staff notes.',
          'INTERNAL_VISIBILITY_FORBIDDEN',
          403
        );
      }
    }
    const visibility: CommentVisibility =
      params.authorType === 'client' ? 'client_visible' : params.visibility || 'client_visible';

    return this.store.createComment({
      id: `pcmt_${crypto.randomUUID()}`,
      businessId: params.businessId,
      entityType: params.entityType,
      entityId: params.entityId,
      authorUserId: params.authorUserId,
      authorType: params.authorType,
      visibility,
      body: params.body.trim(),
      createdAt: new Date().toISOString(),
    });
  }

  public async markNotificationRead(userId: string, notificationId: string, businessId?: string) {
    return this.store.markNotificationRead(userId, notificationId, businessId);
  }

  private async dispatchPortalNotification(params: {
    businessId: string;
    recipientUserId: string;
    recipientEmail?: string;
    eventType: string;
    dedupeKey: string;
    title: string;
    message: string;
  }) {
    let emailDeliveryStatus: PortalNotificationRecord['emailDeliveryStatus'] = 'not_requested';
    if (params.recipientEmail) {
      const outcome = await this.emailProvider
        .sendInvitationEmail({
          toEmail: params.recipientEmail,
          businessName: await this.store.getBusinessName(params.businessId),
          inviterIdentity: 'Bazaar-Guru Collaboration Desk',
          assignedRole: 'viewer',
          acceptUrl: '#',
          expiresAt: new Date(Date.now() + 86400000).toISOString(),
        })
        .catch(() => ({ ok: false, configured: true, provider: 'unknown' }));
      emailDeliveryStatus = !outcome.configured
        ? 'skipped_unconfigured'
        : outcome.ok
        ? 'sent'
        : 'failed';
    }

    await this.store.createNotificationIfNew({
      id: `pnot_${crypto.randomUUID()}`,
      businessId: params.businessId,
      recipientUserId: params.recipientUserId,
      eventType: params.eventType,
      dedupeKey: params.dedupeKey,
      title: params.title,
      message: params.message,
      isRead: false,
      emailDeliveryStatus,
      createdAt: new Date().toISOString(),
    });
  }
}
