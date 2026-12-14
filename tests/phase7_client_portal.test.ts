import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createApp } from '../server';
import { MembershipResolver, TokenVerifier } from '../server/auth/authMiddleware';
import {
  ClientPortalService,
  ClientPortalStore,
  PortalStorageAdapter,
  sanitizePortalFilename,
} from '../server/services/clientPortalService';
import { UnconfiguredEmailProvider } from '../server/services/emailProvider';
import {
  ClientBusinessAccess,
  ClientDocumentRecord,
  DocumentRequestRecord,
  MAX_CLIENT_DOCUMENT_BYTES,
  PortalCommentRecord,
  PortalNotificationRecord,
  PortalTaskRecord,
  StaffClientAssignment,
} from '../src/types/portal';
import { BusinessRole } from '../src/types/workspace';

class InMemoryPortalStorageAdapter implements PortalStorageAdapter {
  public objects = new Map<string, { contentType: string; data: Buffer }>();
  async uploadObject(params: {
    bucketId: 'client-portal-documents';
    storagePath: string;
    contentType: string;
    data: Buffer;
  }) {
    this.objects.set(`${params.bucketId}::${params.storagePath}`, {
      contentType: params.contentType,
      data: params.data,
    });
  }
  async createSignedUrl(params: {
    bucketId: 'client-portal-documents';
    storagePath: string;
    expiresInSeconds: number;
  }) {
    return `https://signed.local/${params.bucketId}/${encodeURIComponent(params.storagePath)}?exp=${params.expiresInSeconds}`;
  }
}

class InMemoryClientPortalStore implements ClientPortalStore {
  public businessNames = new Map<string, string>();
  public accesses: ClientBusinessAccess[] = [];
  public assignments: StaffClientAssignment[] = [];
  public requests: DocumentRequestRecord[] = [];
  public documents: ClientDocumentRecord[] = [];
  public tasks: PortalTaskRecord[] = [];
  public comments: PortalCommentRecord[] = [];
  public notifications: PortalNotificationRecord[] = [];

  async getBusinessName(businessId: string) {
    return this.businessNames.get(businessId) || 'Client Business';
  }
  async listClientAccessForUser(userId: string) {
    return this.accesses.filter((a) => a.userId === userId && a.accessStatus === 'active');
  }
  async listClientAccessForBusiness(businessId: string) {
    return this.accesses.filter((a) => a.businessId === businessId);
  }
  async getActiveClientAccess(userId: string, businessId: string) {
    return (
      this.accesses.find(
        (a) => a.userId === userId && a.businessId === businessId && a.accessStatus === 'active'
      ) || null
    );
  }
  async upsertClientAccess(record: ClientBusinessAccess) {
    this.accesses = this.accesses.filter(
      (a) => !(a.businessId === record.businessId && a.userId === record.userId)
    );
    this.accesses.push({ ...record });
    return record;
  }
  async revokeClientAccess(businessId: string, accessId: string, revokedBy: string) {
    const found = this.accesses.find((a) => a.businessId === businessId && a.id === accessId);
    if (!found) return null;
    found.accessStatus = 'revoked';
    found.revokedBy = revokedBy;
    found.revokedAt = new Date().toISOString();
    return { ...found };
  }

  async listStaffAssignments(businessId: string) {
    return this.assignments.filter((a) => a.businessId === businessId && a.isActive);
  }
  async upsertStaffAssignment(record: StaffClientAssignment) {
    this.assignments = this.assignments.filter(
      (a) => !(a.businessId === record.businessId && a.userId === record.userId)
    );
    this.assignments.push({ ...record });
    return record;
  }
  async removeStaffAssignment(businessId: string, assignmentId: string) {
    this.assignments = this.assignments.map((a) =>
      a.businessId === businessId && a.id === assignmentId ? { ...a, isActive: false } : a
    );
  }

  async listRequests(businessId: string) {
    return this.requests.filter((r) => r.businessId === businessId);
  }
  async getRequest(businessId: string, requestId: string) {
    return this.requests.find((r) => r.businessId === businessId && r.id === requestId) || null;
  }
  async createRequest(record: DocumentRequestRecord) {
    this.requests.push({ ...record });
    return record;
  }
  async updateRequest(businessId: string, requestId: string, patch: Partial<DocumentRequestRecord>) {
    const idx = this.requests.findIndex((r) => r.businessId === businessId && r.id === requestId);
    this.requests[idx] = { ...this.requests[idx], ...patch };
    return { ...this.requests[idx] };
  }

  async listDocuments(businessId: string) {
    return this.documents.filter((d) => d.businessId === businessId);
  }
  async getDocument(businessId: string, docId: string) {
    return this.documents.find((d) => d.businessId === businessId && d.id === docId) || null;
  }
  async createDocument(record: ClientDocumentRecord) {
    this.documents.push({ ...record });
    return record;
  }
  async updateDocument(businessId: string, docId: string, patch: Partial<ClientDocumentRecord>) {
    const idx = this.documents.findIndex((d) => d.businessId === businessId && d.id === docId);
    this.documents[idx] = { ...this.documents[idx], ...patch };
    return { ...this.documents[idx] };
  }

  async listTasks(businessId: string) {
    return this.tasks.filter((t) => t.businessId === businessId);
  }
  async getTask(businessId: string, taskId: string) {
    return this.tasks.find((t) => t.businessId === businessId && t.id === taskId) || null;
  }
  async createTask(record: PortalTaskRecord) {
    this.tasks.push({ ...record });
    return record;
  }
  async updateTask(businessId: string, taskId: string, patch: Partial<PortalTaskRecord>) {
    const idx = this.tasks.findIndex((t) => t.businessId === businessId && t.id === taskId);
    this.tasks[idx] = { ...this.tasks[idx], ...patch };
    return { ...this.tasks[idx] };
  }

  async listComments(businessId: string) {
    return this.comments.filter((c) => c.businessId === businessId);
  }
  async createComment(record: PortalCommentRecord) {
    this.comments.push({ ...record });
    return record;
  }

  async listNotifications(recipientUserId: string, businessId?: string) {
    return this.notifications.filter(
      (n) => n.recipientUserId === recipientUserId && (!businessId || n.businessId === businessId)
    );
  }
  async createNotificationIfNew(record: PortalNotificationRecord) {
    const existing = this.notifications.find(
      (n) => n.recipientUserId === record.recipientUserId && n.dedupeKey === record.dedupeKey
    );
    if (existing) return { created: false, notification: existing };
    this.notifications.push({ ...record });
    return { created: true, notification: record };
  }
  async markNotificationRead(recipientUserId: string, notificationId: string) {
    const n = this.notifications.find(
      (x) => x.recipientUserId === recipientUserId && x.id === notificationId
    );
    if (!n) return null;
    n.isRead = true;
    return { ...n };
  }
}

async function apiCall(
  server: http.Server,
  method: string,
  urlPath: string,
  body?: any,
  headers: Record<string, string> = {}
) {
  const addr = server.address() as any;
  const res = await fetch(`http://127.0.0.1:${addr.port}${urlPath}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

describe('Phase 7: Client Collaboration & Isolated External Client Portal', () => {
  const BIZ_A = '11111111-1111-4111-8111-111111111111';
  const BIZ_B = '22222222-2222-4222-8222-222222222222';

  it('Enforces private storage validation, path sanitization, SHA-256 checksums, versioning & request review lifecycle', async () => {
    const store = new InMemoryClientPortalStore();
    const storage = new InMemoryPortalStorageAdapter();
    store.businessNames.set(BIZ_A, 'DK India Rubber Works');
    const svc = new ClientPortalService(store, storage, new UnconfiguredEmailProvider());

    // Grant viewer + uploader access to separate external clients
    await svc.grantClientAccess({
      businessId: BIZ_A,
      grantedBy: 'owner-1',
      userId: 'cli-viewer',
      clientEmail: 'viewer@client.in',
      clientName: 'Client Viewer',
      accessRole: 'client_viewer',
    });
    await svc.grantClientAccess({
      businessId: BIZ_A,
      grantedBy: 'owner-1',
      userId: 'cli-uploader',
      clientEmail: 'uploader@client.in',
      clientName: 'Client Uploader',
      accessRole: 'client_uploader',
    });

    const req = await svc.createDocumentRequest({
      businessId: BIZ_A,
      requestedBy: 'owner-1',
      title: 'GSTR-2B Reconciliation Sheet',
      periodLabel: 'May 2026',
    });

    // Notification generated for both active clients with honest skipped_unconfigured email status
    const notifs = await store.listNotifications('cli-uploader', BIZ_A);
    assert.strictEqual(notifs.length, 1);
    assert.strictEqual(notifs[0].emailDeliveryStatus, 'skipped_unconfigured');

    // Viewer cannot upload document
    await assert.rejects(
      () =>
        svc.uploadPortalDocument({
          businessId: BIZ_A,
          uploadedBy: 'cli-viewer',
          uploaderRole: 'client',
          requestId: req.id,
          fileName: 'gstr2b.pdf',
          mimeType: 'application/pdf',
          contentBase64: Buffer.from('pdf-bytes').toString('base64'),
        }),
      (err: any) => err.code === 'CLIENT_ROLE_FORBIDDEN'
    );

    // Unsupported MIME rejected
    await assert.rejects(
      () =>
        svc.uploadPortalDocument({
          businessId: BIZ_A,
          uploadedBy: 'cli-uploader',
          uploaderRole: 'client',
          requestId: req.id,
          fileName: 'payload.exe',
          mimeType: 'application/x-msdownload',
          contentBase64: Buffer.from('MZ').toString('base64'),
        }),
      (err: any) => err.code === 'INVALID_MIME_TYPE'
    );

    // Traversal filename sanitized & path scoped strictly inside business folder
    assert.strictEqual(sanitizePortalFilename('../../etc/passwd'), 'passwd');

    const docV1 = await svc.uploadPortalDocument({
      businessId: BIZ_A,
      uploadedBy: 'cli-uploader',
      uploaderRole: 'client',
      requestId: req.id,
      fileName: '../May GSTR2B.pdf',
      mimeType: 'application/pdf',
      contentBase64: Buffer.from('%PDF-1.4 sample').toString('base64'),
    });
    assert.strictEqual(docV1.versionNumber, 1);
    assert.ok(docV1.storagePath.startsWith(`${BIZ_A}/requests/${req.id}/`));
    assert.ok(docV1.sha256Checksum.length === 64);
    assert.strictEqual(docV1.virusScanStatus, 'not_configured');
    assert.strictEqual((await store.getRequest(BIZ_A, req.id))?.status, 'uploaded');

    // Rejection requires notes
    await assert.rejects(
      () =>
        svc.reviewDocumentRequest({
          businessId: BIZ_A,
          requestId: req.id,
          reviewerId: 'owner-1',
          status: 'rejected',
          reviewNotes: '',
        }),
      (err: any) => err.code === 'REVIEW_NOTES_REQUIRED'
    );

    await svc.reviewDocumentRequest({
      businessId: BIZ_A,
      requestId: req.id,
      reviewerId: 'owner-1',
      status: 'rejected',
      reviewNotes: 'Missing March invoices on page 2.',
    });
    assert.strictEqual((await store.getRequest(BIZ_A, req.id))?.status, 'rejected');

    // Client resubmits v2 -> marks v1 superseded and request 'resubmitted'
    const docV2 = await svc.uploadPortalDocument({
      businessId: BIZ_A,
      uploadedBy: 'cli-uploader',
      uploaderRole: 'client',
      requestId: req.id,
      fileName: 'May GSTR2B v2.pdf',
      mimeType: 'application/pdf',
      contentBase64: Buffer.from('%PDF-1.4 fixed').toString('base64'),
    });
    assert.strictEqual(docV2.versionNumber, 2);
    assert.strictEqual(docV2.parentDocumentId, docV1.id);
    assert.strictEqual((await store.getDocument(BIZ_A, docV1.id))?.status, 'superseded');
    assert.strictEqual((await store.getRequest(BIZ_A, req.id))?.status, 'resubmitted');

    // Staff approves
    const approved = await svc.reviewDocumentRequest({
      businessId: BIZ_A,
      requestId: req.id,
      reviewerId: 'owner-1',
      status: 'approved',
      reviewNotes: 'Reconciled cleanly.',
    });
    assert.strictEqual(approved.status, 'approved');
    assert.strictEqual((await store.getDocument(BIZ_A, docV2.id))?.status, 'approved');
    assert.ok(MAX_CLIENT_DOCUMENT_BYTES === 25 * 1024 * 1024);
  });

  describe('HTTP Isolation: Client vs Staff Boundary, Internal-Only Filtering, Assignments & Revocation', () => {
    let server: http.Server;
    let store: InMemoryClientPortalStore;

    before(async () => {
      store = new InMemoryClientPortalStore();
      store.businessNames.set(BIZ_A, 'Alpha Manufacturing');
      store.businessNames.set(BIZ_B, 'Beta Textiles');

      const tokenVerifier: TokenVerifier = async (token) => {
        if (token === 'owner-a') return { id: 'u-owner-a', email: 'owner@a.in' };
        if (token === 'acct-assigned') return { id: 'u-acct-1', email: 'acct1@ca.in' };
        if (token === 'acct-unassigned') return { id: 'u-acct-2', email: 'acct2@ca.in' };
        if (token === 'client-a') return { id: 'u-client-a', email: 'client@alpha.in' };
        return null;
      };

      // Note: 'client-a' intentionally has NO internal business_members row!
      const membershipResolver: MembershipResolver = async (userId, bizId) => {
        if (bizId !== BIZ_A) return { found: false, reason: 'NOT_FOUND' };
        if (userId === 'u-owner-a') return { found: true, businessId: BIZ_A, role: 'owner' as BusinessRole, isActive: true };
        if (userId === 'u-acct-1') return { found: true, businessId: BIZ_A, role: 'accountant' as BusinessRole, isActive: true };
        if (userId === 'u-acct-2') return { found: true, businessId: BIZ_A, role: 'accountant' as BusinessRole, isActive: true };
        return { found: false, reason: 'NOT_FOUND' };
      };

      const app = createApp({
        hsnRepo: {} as any,
        tokenVerifier,
        membershipResolver,
        portalStore: store,
        portalStorage: new InMemoryPortalStorageAdapter(),
        emailProvider: new UnconfiguredEmailProvider(),
      });
      await new Promise<void>((resolve) => {
        server = app.listen(0, '127.0.0.1', () => resolve());
      });
    });

    after(async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it('Prevents internal note leaks, blocks client access to staff routes, enforces staff assignments, and revokes cleanly', async () => {
      // 1. Owner grants Client A portal access + assigns u-acct-1 explicitly
      const grantRes = await apiCall(
        server,
        'POST',
        '/api/staff/clients/access',
        {
          userId: 'u-client-a',
          clientEmail: 'client@alpha.in',
          clientName: 'Alpha Promoter',
          accessRole: 'client_uploader',
        },
        { Authorization: 'Bearer owner-a', 'x-business-id': BIZ_A }
      );
      assert.strictEqual(grantRes.status, 201);
      const accessId = grantRes.json.access.id;

      await apiCall(
        server,
        'POST',
        '/api/staff/clients/assignments',
        { userId: 'u-acct-1', assignmentRole: 'lead_ca' },
        { Authorization: 'Bearer owner-a', 'x-business-id': BIZ_A }
      );

      // Unassigned accountant CANNOT access Biz A collaboration overview (403)
      const unassignedRes = await apiCall(server, 'GET', '/api/staff/clients/overview', undefined, {
        Authorization: 'Bearer acct-unassigned',
        'x-business-id': BIZ_A,
      });
      assert.strictEqual(unassignedRes.status, 403);

      // Assigned accountant CAN access & create internal-only task + internal-only note + client-visible note
      const assignedReq = await apiCall(
        server,
        'POST',
        '/api/staff/clients/requests',
        { title: 'Signed Balance Sheet FY 25-26' },
        { Authorization: 'Bearer acct-assigned', 'x-business-id': BIZ_A }
      );
      assert.strictEqual(assignedReq.status, 201);
      const reqId = assignedReq.json.request.id;

      await apiCall(
        server,
        'POST',
        '/api/staff/clients/tasks',
        { title: 'CLIENT ACTION: Confirm opening debtors', isInternalOnly: false },
        { Authorization: 'Bearer acct-assigned', 'x-business-id': BIZ_A }
      );
      await apiCall(
        server,
        'POST',
        '/api/staff/clients/tasks',
        { title: 'INTERNAL AUDIT SECRET: Flagged mismatch', isInternalOnly: true },
        { Authorization: 'Bearer acct-assigned', 'x-business-id': BIZ_A }
      );
      await apiCall(
        server,
        'POST',
        '/api/staff/clients/comments',
        { entityType: 'request', entityId: reqId, visibility: 'client_visible', body: 'Please sign page 1.' },
        { Authorization: 'Bearer acct-assigned', 'x-business-id': BIZ_A }
      );
      await apiCall(
        server,
        'POST',
        '/api/staff/clients/comments',
        { entityType: 'request', entityId: reqId, visibility: 'internal_only', body: 'SECRET: Client slow to respond.' },
        { Authorization: 'Bearer acct-assigned', 'x-business-id': BIZ_A }
      );

      // 2. Client A is strictly BLOCKED from internal staff endpoints & accounting ledgers (403)
      const clientStaffProbe = await apiCall(server, 'GET', '/api/staff/clients/overview', undefined, {
        Authorization: 'Bearer client-a',
        'x-business-id': BIZ_A,
      });
      assert.strictEqual(clientStaffProbe.status, 403);

      const clientCustomerProbe = await apiCall(server, 'GET', '/api/customers', undefined, {
        Authorization: 'Bearer client-a',
        'x-business-id': BIZ_A,
      });
      assert.strictEqual(clientCustomerProbe.status, 403);

      // 3. Client A portal workspace returns ONLY client_visible tasks & comments (ZERO internal secrets!)
      const wsRes = await apiCall(server, 'GET', `/api/portal/${BIZ_A}/workspace`, undefined, {
        Authorization: 'Bearer client-a',
      });
      assert.strictEqual(wsRes.status, 200);
      assert.strictEqual(wsRes.json.tasks.length, 1);
      assert.strictEqual(wsRes.json.tasks[0].title, 'CLIENT ACTION: Confirm opening debtors');
      assert.strictEqual(wsRes.json.comments.length, 1);
      assert.strictEqual(wsRes.json.comments[0].body, 'Please sign page 1.');

      // 4. Client CANNOT access Business B portal (403)
      const crossBizRes = await apiCall(server, 'GET', `/api/portal/${BIZ_B}/workspace`, undefined, {
        Authorization: 'Bearer client-a',
      });
      assert.strictEqual(crossBizRes.status, 403);

      // 5. Client CANNOT post an internal_only comment (403)
      const forgedComment = await apiCall(
        server,
        'POST',
        `/api/portal/${BIZ_A}/comments`,
        { entityType: 'request', entityId: reqId, visibility: 'internal_only', body: 'Sneaky note' },
        { Authorization: 'Bearer client-a' }
      );
      assert.strictEqual(forgedComment.status, 403);

      // 6. Revoking client access immediately blocks subsequent portal access (403)
      const revokeRes = await apiCall(
        server,
        'DELETE',
        `/api/staff/clients/access/${accessId}`,
        undefined,
        { Authorization: 'Bearer owner-a', 'x-business-id': BIZ_A }
      );
      assert.strictEqual(revokeRes.status, 200);

      const afterRevokeWs = await apiCall(server, 'GET', `/api/portal/${BIZ_A}/workspace`, undefined, {
        Authorization: 'Bearer client-a',
      });
      assert.strictEqual(afterRevokeWs.status, 403);
    });
  });

  it('Phase 7 SQL migration creates private storage bucket & RLS isolation for internal comments and clients', () => {
    const sql = fs.readFileSync(
      path.resolve('supabase/migrations/2026121505_phase7_client_portal.sql'),
      'utf8'
    );
    assert.ok(sql.includes("'client-portal-documents'"));
    assert.ok(sql.includes('is_active_client_for_business'));
    assert.ok(sql.includes("visibility = 'client_visible'"));
    assert.ok(sql.includes('is_internal_only = FALSE'));
    assert.ok(sql.includes('chk_client_cannot_post_internal'));
  });
});
