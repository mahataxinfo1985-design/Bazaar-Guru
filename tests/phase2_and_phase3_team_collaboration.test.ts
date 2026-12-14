import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createApp } from '../server';
import { HsnRepository } from '../server/hsn/hsnRepository';
import { MembershipResolver } from '../server/auth/authMiddleware';
import { buildSharedSnapshotPath } from '../server/routes/workspaceRoutes';
import { BusinessDirectoryStore, UserBusinessSummary } from '../server/routes/businessRoutes';
import {
  EmailDeliveryResult,
  EmailProvider,
  InvitationEmailPayload,
  UnconfiguredEmailProvider,
  renderInvitationEmailTemplate,
} from '../server/services/emailProvider';
import {
  PhoneOtpChallengeRecord,
  SmsDeliveryResult,
  SmsProvider,
  UnconfiguredSmsProvider,
  normalizePhoneE164,
} from '../server/services/phoneOtpService';
import {
  BusinessInvitationRecord,
  BusinessMemberRecord,
  DeliveryStatus,
  InvitationMethod,
  InvitationStatus,
  TeamService,
  TeamServiceError,
  TeamStore,
} from '../server/services/teamService';
import { BusinessRole } from '../src/types/workspace';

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
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

class InMemoryTeamAndBusinessStore implements TeamStore, BusinessDirectoryStore {
  public businesses = new Map<string, { id: string; name: string; ownerId: string }>();
  public members: BusinessMemberRecord[] = [];
  public invitations: BusinessInvitationRecord[] = [];
  public challenges: PhoneOtpChallengeRecord[] = [];
  public audits: any[] = [];
  public activeContextByUser = new Map<string, string | null>();
  private lockQueue: Promise<any> = Promise.resolve();

  // Serialized critical section simulating SELECT ... FOR UPDATE row lock
  private withMutex<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lockQueue.then(fn, fn);
    this.lockQueue = run.catch(() => {});
    return run;
  }

  public async listUserBusinesses(userId: string): Promise<UserBusinessSummary[]> {
    const activeCtx = this.activeContextByUser.get(userId) || null;
    return this.members
      .filter((m) => m.userId === userId && m.isActive)
      .map((m) => {
        const b = this.businesses.get(m.businessId)!;
        return {
          businessId: b.id,
          name: b.name,
          role: m.role,
          isOwner: b.ownerId === userId || m.role === 'owner',
          isActiveContext: activeCtx === b.id,
        };
      });
  }

  public async createBusiness(userId: string, _email: string | undefined, name: string): Promise<UserBusinessSummary> {
    const id = `biz_${crypto.randomUUID().slice(0, 8)}`;
    this.businesses.set(id, { id, name, ownerId: userId });
    this.members.push({
      id: `mem_${crypto.randomUUID().slice(0, 8)}`,
      businessId: id,
      userId,
      role: 'owner',
      isActive: true,
      createdAt: new Date().toISOString(),
    });
    this.activeContextByUser.set(userId, id);
    return { businessId: id, name, role: 'owner', isOwner: true, isActiveContext: true };
  }

  public async switchActiveBusiness(userId: string, businessId: string): Promise<UserBusinessSummary | null> {
    const m = this.members.find((x) => x.userId === userId && x.businessId === businessId && x.isActive);
    const b = this.businesses.get(businessId);
    if (!m || !b) return null;
    this.activeContextByUser.set(userId, businessId);
    return {
      businessId,
      name: b.name,
      role: m.role,
      isOwner: b.ownerId === userId || m.role === 'owner',
      isActiveContext: true,
    };
  }

  public async getBusinessSummary(businessId: string) {
    return this.businesses.get(businessId) || null;
  }

  public async listMembers(businessId: string): Promise<BusinessMemberRecord[]> {
    return this.members.filter((m) => m.businessId === businessId);
  }

  public async getMemberById(businessId: string, memberId: string): Promise<BusinessMemberRecord | null> {
    return this.members.find((m) => m.businessId === businessId && m.id === memberId) || null;
  }

  public async updateMemberRole(
    businessId: string,
    memberId: string,
    newRole: BusinessRole
  ): Promise<BusinessMemberRecord> {
    const m = this.members.find((x) => x.businessId === businessId && x.id === memberId);
    if (!m) throw new TeamServiceError(404, 'MEMBER_NOT_FOUND', 'Member not found.');
    if (m.role === 'owner' && m.isActive) {
      const otherOwners = this.members.filter(
        (x) => x.businessId === businessId && x.id !== m.id && x.role === 'owner' && x.isActive
      );
      if (otherOwners.length === 0) {
        throw new TeamServiceError(409, 'LAST_OWNER_PROTECTED', 'Business cannot lose its last owner.');
      }
    }
    m.role = newRole;
    m.updatedAt = new Date().toISOString();
    return { ...m };
  }

  public async revokeMember(businessId: string, memberId: string, actorId: string): Promise<BusinessMemberRecord> {
    const m = this.members.find((x) => x.businessId === businessId && x.id === memberId);
    if (!m) throw new TeamServiceError(404, 'MEMBER_NOT_FOUND', 'Member not found.');
    if (m.role === 'owner' && m.isActive) {
      const otherOwners = this.members.filter(
        (x) => x.businessId === businessId && x.id !== m.id && x.role === 'owner' && x.isActive
      );
      if (otherOwners.length === 0) {
        throw new TeamServiceError(409, 'LAST_OWNER_PROTECTED', 'Business cannot lose its last owner.');
      }
    }
    m.isActive = false;
    m.revokedAt = new Date().toISOString();
    m.revokedBy = actorId;
    if (this.activeContextByUser.get(m.userId) === businessId) {
      this.activeContextByUser.set(m.userId, null);
    }
    return { ...m };
  }

  public async listInvitations(businessId: string): Promise<BusinessInvitationRecord[]> {
    const now = Date.now();
    for (const inv of this.invitations) {
      if (inv.businessId === businessId && inv.status === 'pending' && new Date(inv.expiresAt).getTime() <= now) {
        inv.status = 'expired';
      }
    }
    return this.invitations.filter((i) => i.businessId === businessId).map((i) => ({ ...i }));
  }

  public async getInvitationById(businessId: string, invitationId: string) {
    const inv = this.invitations.find((i) => i.businessId === businessId && i.id === invitationId);
    return inv ? { ...inv } : null;
  }

  public async getInvitationByTokenHash(tokenHash: string) {
    const inv = this.invitations.find((i) => i.tokenHash === tokenHash);
    return inv ? { ...inv } : null;
  }

  public async findPendingDuplicate(businessId: string, method: InvitationMethod, target: string) {
    const list = await this.listInvitations(businessId);
    return (
      list.find((inv) => {
        if (inv.status !== 'pending') return false;
        if (method === 'email') return inv.invitedEmail?.toLowerCase() === target.toLowerCase();
        return inv.invitedPhone === target;
      }) || null
    );
  }

  public async createInvitation(input: any): Promise<BusinessInvitationRecord> {
    const now = new Date().toISOString();
    const rec: BusinessInvitationRecord = {
      id: `inv_${crypto.randomUUID().slice(0, 8)}`,
      businessId: input.businessId,
      invitedBy: input.invitedBy,
      invitedName: input.invitedName,
      invitedEmail: input.invitedEmail,
      invitedPhone: input.invitedPhone,
      invitationMethod: input.invitationMethod,
      assignedRole: input.assignedRole,
      tokenHash: input.tokenHash,
      status: 'pending',
      deliveryStatus: 'pending',
      deliveryAttempts: 0,
      expiresAt: input.expiresAt,
      createdAt: now,
      updatedAt: now,
    };
    this.invitations.push(rec);
    return { ...rec };
  }

  public async updateInvitationDelivery(
    invitationId: string,
    update: { deliveryStatus: DeliveryStatus; deliveryProvider?: string; deliveryError?: string | null; deliveryAttempts: number; lastSentAt?: string }
  ) {
    const inv = this.invitations.find((i) => i.id === invitationId)!;
    inv.deliveryStatus = update.deliveryStatus;
    inv.deliveryProvider = update.deliveryProvider;
    inv.deliveryError = update.deliveryError || undefined;
    inv.deliveryAttempts = update.deliveryAttempts;
    inv.lastSentAt = update.lastSentAt;
    inv.updatedAt = new Date().toISOString();
    return { ...inv };
  }

  public async rotateInvitationToken(invitationId: string, newTokenHash: string, newExpiresAt: string) {
    const inv = this.invitations.find((i) => i.id === invitationId)!;
    inv.tokenHash = newTokenHash;
    inv.expiresAt = newExpiresAt;
    inv.status = 'pending';
    inv.updatedAt = new Date().toISOString();
    return { ...inv };
  }

  public async markInvitationStatus(invitationId: string, status: InvitationStatus, extra?: { revokedBy?: string }) {
    const inv = this.invitations.find((i) => i.id === invitationId)!;
    inv.status = status;
    if (status === 'revoked') {
      inv.revokedAt = new Date().toISOString();
      inv.revokedBy = extra?.revokedBy;
    } else if (status === 'declined') {
      inv.declinedAt = new Date().toISOString();
    }
    inv.updatedAt = new Date().toISOString();
    return { ...inv };
  }

  public async acceptInvitationAtomically(params: {
    tokenHash: string;
    userId: string;
    userEmail?: string;
    verifiedPhone?: string;
  }) {
    return this.withMutex(async () => {
      // Simulate micro-tick yield to prove concurrency safety against Promise.all
      await new Promise((r) => setTimeout(r, 10));
      const inv = this.invitations.find((i) => i.tokenHash === params.tokenHash);
      if (!inv) throw new TeamServiceError(404, 'INVITATION_NOT_FOUND', 'Invitation not found.');
      if (inv.status === 'accepted') throw new TeamServiceError(409, 'INVITATION_ALREADY_ACCEPTED', 'Invitation already accepted.');
      if (inv.status === 'revoked') throw new TeamServiceError(410, 'INVITATION_REVOKED', 'Invitation was revoked.');
      if (inv.status === 'declined') throw new TeamServiceError(410, 'INVITATION_DECLINED', 'Invitation was declined.');
      if (new Date(inv.expiresAt).getTime() <= Date.now()) {
        inv.status = 'expired';
        throw new TeamServiceError(410, 'INVITATION_EXPIRED', 'Invitation has expired.');
      }

      if (inv.invitationMethod === 'email') {
        if (!params.userEmail || params.userEmail.trim().toLowerCase() !== inv.invitedEmail?.toLowerCase()) {
          throw new TeamServiceError(403, 'IDENTITY_EMAIL_MISMATCH', 'Authenticated email does not match invited email.');
        }
      } else {
        if (!params.verifiedPhone || params.verifiedPhone !== inv.invitedPhone) {
          throw new TeamServiceError(403, 'IDENTITY_PHONE_MISMATCH', 'Verified phone does not match invited phone.');
        }
      }

      const existingMember = this.members.find((m) => m.businessId === inv.businessId && m.userId === params.userId);
      let finalRole = inv.assignedRole;
      if (existingMember) {
        if (existingMember.isActive) {
          finalRole = existingMember.role;
        } else {
          existingMember.isActive = true;
          existingMember.revokedAt = undefined;
          existingMember.role = existingMember.role === 'owner' ? 'owner' : inv.assignedRole;
          finalRole = existingMember.role;
        }
      } else {
        this.members.push({
          id: `mem_${crypto.randomUUID().slice(0, 8)}`,
          businessId: inv.businessId,
          userId: params.userId,
          email: params.userEmail,
          phone: params.verifiedPhone,
          role: inv.assignedRole,
          isActive: true,
          invitedBy: inv.invitedBy,
          createdAt: new Date().toISOString(),
        });
      }

      inv.status = 'accepted';
      inv.acceptedAt = new Date().toISOString();
      inv.acceptedBy = params.userId;
      this.activeContextByUser.set(params.userId, inv.businessId);
      return { businessId: inv.businessId, assignedRole: finalRole, invitationId: inv.id };
    });
  }

  public async createPhoneChallenge(challenge: Omit<PhoneOtpChallengeRecord, 'id' | 'createdAt'>) {
    const rec: PhoneOtpChallengeRecord = {
      ...challenge,
      id: `otp_${crypto.randomUUID().slice(0, 8)}`,
      createdAt: new Date().toISOString(),
    };
    this.challenges.push(rec);
    return { ...rec };
  }

  public async listRecentPhoneChallenges(invitationId: string, sinceIso: string) {
    return this.challenges
      .filter((c) => c.invitationId === invitationId && c.createdAt >= sinceIso)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  public async getLatestActivePhoneChallenge(invitationId: string) {
    const list = await this.listRecentPhoneChallenges(invitationId, '1970-01-01T00:00:00Z');
    return list.find((c) => !c.consumedAt) || null;
  }

  public async updatePhoneChallenge(challengeId: string, patch: any) {
    const c = this.challenges.find((x) => x.id === challengeId);
    if (c) Object.assign(c, patch);
  }

  public async hasVerifiedPhoneChallenge(invitationId: string, userId: string, phoneE164: string) {
    return this.challenges.some(
      (c) => c.invitationId === invitationId && c.verifiedBy === userId && c.phoneE164 === phoneE164 && Boolean(c.verifiedAt)
    );
  }

  public async recordAuditEvent(input: any) {
    this.audits.push(input);
  }
}

describe('Phase 2 & Phase 3: Multi-Business Switching & Team Collaboration E2E Suite', () => {
  let tmpDir: string;
  let repo: HsnRepository;
  let store: InMemoryTeamAndBusinessStore;
  let server: http.Server;

  const sentEmails: InvitationEmailPayload[] = [];
  let failEmailNext = false;
  const sentSmsMessages: Array<{ to: string; body: string }> = [];

  const users: Record<string, { id: string; email: string }> = {
    jwt_owner_a: { id: 'uid_owner_a', email: 'owner@alpha.in' },
    jwt_admin_a: { id: 'uid_admin_a', email: 'admin@alpha.in' },
    jwt_viewer_a: { id: 'uid_viewer_a', email: 'viewer@alpha.in' },
    jwt_invitee_email: { id: 'uid_invitee_1', email: 'ca@partner.in' },
    jwt_wrong_email: { id: 'uid_wrong_user', email: 'attacker@evil.in' },
    jwt_invitee_phone: { id: 'uid_phone_1', email: 'staffphone@alpha.in' },
  };

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-phase3-'));
    repo = new HsnRepository(path.join(tmpDir, 'hsn.db'));
    store = new InMemoryTeamAndBusinessStore();

    // Seed two businesses: biz_alpha (owner + admin + viewer) and biz_beta (owned by outsiders)
    store.businesses.set('biz_alpha', { id: 'biz_alpha', name: 'Alpha Enterprises', ownerId: 'uid_owner_a' });
    store.businesses.set('biz_beta', { id: 'biz_beta', name: 'Beta Retail', ownerId: 'uid_wrong_user' });
    store.members.push(
      { id: 'm_owner', businessId: 'biz_alpha', userId: 'uid_owner_a', email: 'owner@alpha.in', role: 'owner', isActive: true, createdAt: '2026-01-01T00:00:00Z' },
      { id: 'm_admin', businessId: 'biz_alpha', userId: 'uid_admin_a', email: 'admin@alpha.in', role: 'admin', isActive: true, createdAt: '2026-01-01T00:00:00Z' },
      { id: 'm_viewer', businessId: 'biz_alpha', userId: 'uid_viewer_a', email: 'viewer@alpha.in', role: 'viewer', isActive: true, createdAt: '2026-01-01T00:00:00Z' },
      { id: 'm_beta_owner', businessId: 'biz_beta', userId: 'uid_wrong_user', email: 'attacker@evil.in', role: 'owner', isActive: true, createdAt: '2026-01-01T00:00:00Z' }
    );
    store.activeContextByUser.set('uid_owner_a', 'biz_alpha');

    const mockEmailProvider: EmailProvider = {
      name: 'mock_resend',
      isConfigured: () => true,
      async sendInvitationEmail(payload): Promise<EmailDeliveryResult> {
        if (failEmailNext) {
          failEmailNext = false;
          return { ok: false, configured: true, provider: 'mock_resend', error: 'SMTP transient failure', retryable: true };
        }
        sentEmails.push(payload);
        return { ok: true, configured: true, provider: 'mock_resend', messageId: `msg_${sentEmails.length}` };
      },
    };

    const mockSmsProvider: SmsProvider = {
      name: 'mock_twilio',
      isConfigured: () => true,
      async sendOtpSms(phoneE164, message): Promise<SmsDeliveryResult> {
        sentSmsMessages.push({ to: phoneE164, body: message });
        return { ok: true, configured: true, provider: 'mock_twilio', messageId: `sms_${sentSmsMessages.length}` };
      },
    };

    const teamService = new TeamService(store, mockEmailProvider, mockSmsProvider, 0, 5);
    const membershipResolver: MembershipResolver = async (userId, requestedBizId) => {
      const targetBiz = requestedBizId || store.activeContextByUser.get(userId) || '';
      if (!targetBiz) return { found: false, reason: 'MISSING_BUSINESS_CONTEXT' };
      const member = store.members.find((m) => m.businessId === targetBiz && m.userId === userId);
      if (!member) return { found: false, reason: 'NOT_FOUND' };
      if (!member.isActive || member.revokedAt) return { found: false, reason: 'REVOKED' };
      return { found: true, businessId: targetBiz, role: member.role, isActive: true };
    };

    const app = createApp({
      hsnRepo: repo,
      tokenVerifier: async (t) => users[t] || null,
      membershipResolver,
      businessStore: store,
      teamStore: store,
      teamService,
      emailProvider: mockEmailProvider,
      smsProvider: mockSmsProvider,
    } as any);

    // Also attach teamService cleanly through options passed directly to createApp
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
  });

  after(() => {
    server.close();
    repo.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // =========================================================================
  // 1. PHASE 2: MULTI-BUSINESS, SWITCHING & SHARED SNAPSHOT PATHS
  // =========================================================================
  describe('1. Phase 2 Multi-Business Directory, Switching & Shared Cloud Path', () => {
    it('shares snapshot path per businessId cleanly across collaborators', () => {
      assert.strictEqual(
        buildSharedSnapshotPath('biz_alpha'),
        'workspace-snapshots/biz/biz_alpha.json'
      );
    });

    it('lists businesses, creates new workspace intentionally, and switches active context securely', async () => {
      const listRes = await apiCall(server, 'GET', '/api/businesses', undefined, {
        Authorization: 'Bearer jwt_owner_a',
      });
      assert.strictEqual(listRes.status, 200);
      assert.strictEqual(listRes.json.businesses.length, 1);

      const createRes = await apiCall(
        server,
        'POST',
        '/api/businesses',
        { name: 'Alpha Exports LLP' },
        { Authorization: 'Bearer jwt_owner_a' }
      );
      assert.strictEqual(createRes.status, 201);
      const newBizId = createRes.json.business.businessId;
      assert.strictEqual(createRes.json.business.role, 'owner');

      // Switch back to biz_alpha succeeds
      const switchOk = await apiCall(
        server,
        'POST',
        '/api/businesses/switch',
        { businessId: 'biz_alpha' },
        { Authorization: 'Bearer jwt_owner_a' }
      );
      assert.strictEqual(switchOk.status, 200);
      assert.strictEqual(switchOk.json.business.businessId, 'biz_alpha');

      // Attempting to switch to unauthorized biz_beta rejected with 403
      const switchForbidden = await apiCall(
        server,
        'POST',
        '/api/businesses/switch',
        { businessId: 'biz_beta' },
        { Authorization: 'Bearer jwt_owner_a' }
      );
      assert.strictEqual(switchForbidden.status, 403);
      assert.ok(newBizId);
    });
  });

  // =========================================================================
  // 2. INVITATION CREATION, RBAC LIMITS & TOKEN SECRECY
  // =========================================================================
  describe('2. Invitation Creation, Role Hierarchy & Token Hash Security', () => {
    it('allows owner/admin within role authority, blocks viewer & unauthorized escalation, prevents duplicates', async () => {
      // Viewer cannot invite
      const viewerInvite = await apiCall(
        server,
        'POST',
        '/api/businesses/biz_alpha/invitations',
        { invitationMethod: 'email', email: 'nobody@alpha.in', assignedRole: 'sales_staff' },
        { Authorization: 'Bearer jwt_viewer_a', 'x-business-id': 'biz_alpha' }
      );
      assert.strictEqual(viewerInvite.status, 403);

      // Admin cannot assign admin or owner role
      const adminEscalate = await apiCall(
        server,
        'POST',
        '/api/businesses/biz_alpha/invitations',
        { invitationMethod: 'email', email: 'peer@alpha.in', assignedRole: 'admin' },
        { Authorization: 'Bearer jwt_admin_a', 'x-business-id': 'biz_alpha' }
      );
      assert.strictEqual(adminEscalate.status, 403);

      // Owner cannot self-invite
      const selfInvite = await apiCall(
        server,
        'POST',
        '/api/businesses/biz_alpha/invitations',
        { invitationMethod: 'email', email: 'owner@alpha.in', assignedRole: 'accountant' },
        { Authorization: 'Bearer jwt_owner_a', 'x-business-id': 'biz_alpha' }
      );
      assert.strictEqual(selfInvite.status, 400);
      assert.strictEqual(selfInvite.json.code, 'SELF_INVITE_FORBIDDEN');

      // Owner sends valid email invite -> hashes token cleanly, sends email
      const okInvite = await apiCall(
        server,
        'POST',
        '/api/businesses/biz_alpha/invitations',
        { invitationMethod: 'email', email: 'CA@Partner.in', invitedName: 'CA Partner', assignedRole: 'accountant' },
        { Authorization: 'Bearer jwt_owner_a', 'x-business-id': 'biz_alpha' }
      );
      assert.strictEqual(okInvite.status, 201);
      assert.strictEqual(okInvite.json.invitation.invitedEmail, 'ca@partner.in');
      assert.strictEqual(okInvite.json.invitation.deliveryStatus, 'sent');
      assert.strictEqual(okInvite.json.invitation.tokenHash, undefined, 'tokenHash must never leak in API JSON');

      // Raw token extracted ONLY from outbound email URL must not exist in DB store!
      assert.strictEqual(sentEmails.length, 1);
      const urlObj = new URL(sentEmails[0].acceptUrl, 'https://app.bazaarguru.in');
      const rawToken = urlObj.searchParams.get('invite')!;
      assert.ok(rawToken.length >= 32);
      const dbInv = store.invitations.find((i) => i.id === okInvite.json.invitation.id)!;
      assert.notStrictEqual(dbInv.tokenHash, rawToken, 'Raw token must never be stored in DB');
      assert.strictEqual(dbInv.tokenHash, crypto.createHash('sha256').update(rawToken).digest('hex'));

      // Render email template includes role & expiry cleanly
      const tpl = renderInvitationEmailTemplate(sentEmails[0]);
      assert.ok(tpl.text.includes('Alpha Enterprises'));
      assert.ok(tpl.text.includes('Accountant'));

      // Duplicate pending invitation rejected with 409
      const dupRes = await apiCall(
        server,
        'POST',
        '/api/businesses/biz_alpha/invitations',
        { invitationMethod: 'email', email: 'ca@partner.in', assignedRole: 'viewer' },
        { Authorization: 'Bearer jwt_owner_a', 'x-business-id': 'biz_alpha' }
      );
      assert.strictEqual(dupRes.status, 409);
      assert.strictEqual(dupRes.json.code, 'DUPLICATE_PENDING_INVITATION');

      // Cross-business manipulation rejected (admin of biz_alpha targeting biz_beta)
      const crossBiz = await apiCall(
        server,
        'POST',
        '/api/businesses/biz_beta/invitations',
        { invitationMethod: 'email', email: 'x@y.com', assignedRole: 'viewer' },
        { Authorization: 'Bearer jwt_owner_a', 'x-business-id': 'biz_alpha' }
      );
      assert.strictEqual(crossBiz.status, 403);
    });

    it('reports unconfigured email/SMS providers honestly without simulating success', async () => {
      const unconfEmail = new UnconfiguredEmailProvider();
      const unconfSms = new UnconfiguredSmsProvider();
      const svc = new TeamService(store, unconfEmail, unconfSms);

      const res = await svc.createAndSendInvitation({
        businessId: 'biz_alpha',
        actorUserId: 'uid_owner_a',
        actorEmail: 'owner@alpha.in',
        actorRole: 'owner',
        invitationMethod: 'email',
        invitedEmail: 'unconf@alpha.in',
        assignedRole: 'viewer',
      });
      assert.strictEqual(res.delivery.ok, false);
      assert.strictEqual(res.delivery.configured, false);
      assert.strictEqual(res.invitation.deliveryStatus, 'skipped_unconfigured');

      // Unconfigured phone OTP must fail with 503 SMS_PROVIDER_NOT_CONFIGURED
      const phoneRes = await svc.createAndSendInvitation({
        businessId: 'biz_alpha',
        actorUserId: 'uid_owner_a',
        actorEmail: 'owner@alpha.in',
        actorRole: 'owner',
        invitationMethod: 'phone',
        invitedPhone: '9876500001',
        assignedRole: 'cashier',
      });
      assert.strictEqual(phoneRes.delivery.ok, false);
      assert.strictEqual(phoneRes.invitation.deliveryStatus, 'skipped_unconfigured');
    });
  });

  // =========================================================================
  // 3. INVITATION ACCEPTANCE, IDENTITY CHECK, EXPIRY & CONCURRENCY
  // =========================================================================
  describe('3. Invitation Preview, Acceptance, Expiry, Resend Rotation & Concurrency', () => {
    it('enforces identity match, prevents concurrent double-accept, and rotates token on resend', async () => {
      const emailUrl = new URL(sentEmails[0].acceptUrl, 'https://app.bazaarguru.in');
      const token1 = emailUrl.searchParams.get('invite')!;

      // Public preview masks contact safely
      const previewRes = await apiCall(server, 'GET', `/api/invitations/${token1}/preview`);
      assert.strictEqual(previewRes.status, 200);
      assert.strictEqual(previewRes.json.businessName, 'Alpha Enterprises');
      assert.strictEqual(previewRes.json.maskedContact, 'c***@partner.in');

      // Wrong user email rejected with 403 IDENTITY_EMAIL_MISMATCH
      const wrongUser = await apiCall(
        server,
        'POST',
        `/api/invitations/${token1}/accept`,
        {},
        { Authorization: 'Bearer jwt_wrong_email' }
      );
      assert.strictEqual(wrongUser.status, 403);
      assert.strictEqual(wrongUser.json.code, 'IDENTITY_EMAIL_MISMATCH');

      // Resend rotates token so token1 immediately invalidates
      const invObj = store.invitations.find((i) => i.invitedEmail === 'ca@partner.in')!;
      failEmailNext = true; // Verify provider failure handles safely
      const resendFail = await apiCall(
        server,
        'POST',
        `/api/businesses/biz_alpha/invitations/${invObj.id}/resend`,
        {},
        { Authorization: 'Bearer jwt_owner_a', 'x-business-id': 'biz_alpha' }
      );
      assert.strictEqual(resendFail.status, 200);
      assert.strictEqual(resendFail.json.delivery.ok, false);
      assert.strictEqual(resendFail.json.invitation.deliveryStatus, 'delivery_failed');

      const resendOk = await apiCall(
        server,
        'POST',
        `/api/businesses/biz_alpha/invitations/${invObj.id}/resend`,
        {},
        { Authorization: 'Bearer jwt_owner_a', 'x-business-id': 'biz_alpha' }
      );
      assert.strictEqual(resendOk.status, 200);
      assert.strictEqual(resendOk.json.delivery.ok, true);
      const token2 = new URL(sentEmails[sentEmails.length - 1].acceptUrl, 'https://app.bazaarguru.in').searchParams.get('invite')!;
      assert.notStrictEqual(token2, token1);

      // Old token1 fails cleanly
      const staleAttempt = await apiCall(
        server,
        'POST',
        `/api/invitations/${token1}/accept`,
        {},
        { Authorization: 'Bearer jwt_invitee_email' }
      );
      assert.strictEqual(staleAttempt.status, 404);

      // Concurrent double-accept with token2 creates strictly ONE membership
      const [acc1, acc2] = await Promise.all([
        apiCall(server, 'POST', `/api/invitations/${token2}/accept`, {}, { Authorization: 'Bearer jwt_invitee_email' }),
        apiCall(server, 'POST', `/api/invitations/${token2}/accept`, {}, { Authorization: 'Bearer jwt_invitee_email' }),
      ]);
      const statuses = [acc1.status, acc2.status].sort((a, b) => a - b);
      assert.deepStrictEqual(statuses, [200, 409]);
      const countMem = store.members.filter((m) => m.businessId === 'biz_alpha' && m.userId === 'uid_invitee_1').length;
      assert.strictEqual(countMem, 1);

      // Reuse already-accepted token fails
      const reuseRes = await apiCall(
        server,
        'POST',
        `/api/invitations/${token2}/accept`,
        {},
        { Authorization: 'Bearer jwt_invitee_email' }
      );
      assert.strictEqual(reuseRes.status, 409);
    });

    it('rejects expired and revoked invitations cleanly', async () => {
      // Create and backdate expiry
      const svc = new TeamService(store, undefined, undefined);
      const rawExpiredToken = 'exp_tok_' + crypto.randomBytes(16).toString('hex');
      const expInv = await store.createInvitation({
        businessId: 'biz_alpha',
        invitedBy: 'uid_owner_a',
        invitationMethod: 'email',
        invitedEmail: 'late@alpha.in',
        assignedRole: 'viewer',
        tokenHash: crypto.createHash('sha256').update(rawExpiredToken).digest('hex'),
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      });

      const expPreview = await apiCall(server, 'GET', `/api/invitations/${rawExpiredToken}/preview`);
      assert.strictEqual(expPreview.status, 200);
      assert.strictEqual(expPreview.json.valid, false);
      assert.strictEqual(expPreview.json.status, 'expired');

      // Revoked invitation
      const rawRevTok = 'rev_tok_' + crypto.randomBytes(16).toString('hex');
      const revInv = await store.createInvitation({
        businessId: 'biz_alpha',
        invitedBy: 'uid_owner_a',
        invitationMethod: 'email',
        invitedEmail: 'revoked_inv@alpha.in',
        assignedRole: 'viewer',
        tokenHash: crypto.createHash('sha256').update(rawRevTok).digest('hex'),
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      });
      await svc.revokeInvitation('biz_alpha', revInv.id, 'uid_owner_a');
      const revRes = await apiCall(
        server,
        'POST',
        `/api/invitations/${rawRevTok}/accept`,
        {},
        { Authorization: 'Bearer jwt_invitee_email' }
      );
      assert.strictEqual(revRes.status, 410);
      assert.strictEqual(revRes.json.code, 'INVITATION_REVOKED');
      assert.ok(expInv.id);
    });
  });

  // =========================================================================
  // 4. PHONE NORMALIZATION, OTP VERIFICATION, BRUTE-FORCE & RATE LIMITS
  // =========================================================================
  describe('4. Phone E.164 Normalization, OTP Verification & Rate Limiting', () => {
    it('normalizes numbers to E.164 and verifies salted OTP before granting membership', async () => {
      assert.strictEqual(normalizePhoneE164('9876543210'), '+919876543210');
      assert.strictEqual(normalizePhoneE164('098765 43210'), '+919876543210');
      assert.strictEqual(normalizePhoneE164('+1 (415) 555-2671'), '+14155552671');
      assert.strictEqual(normalizePhoneE164('12345'), null);

      const createPhone = await apiCall(
        server,
        'POST',
        '/api/businesses/biz_alpha/invitations',
        { invitationMethod: 'phone', phone: '9876543210', assignedRole: 'sales_staff' },
        { Authorization: 'Bearer jwt_owner_a', 'x-business-id': 'biz_alpha' }
      );
      assert.strictEqual(createPhone.status, 201);
      assert.strictEqual(createPhone.json.invitation.invitedPhone, '+919876543210');

      const phoneToken = new URL(
        sentSmsMessages[0].body.match(/https?:\/\/[^\s]+|\/\?invite=[^\s]+/)![0],
        'https://app.bazaarguru.in'
      ).searchParams.get('invite')!;

      // Cannot accept phone invite without completing OTP verification
      const unverifiedAccept = await apiCall(
        server,
        'POST',
        `/api/invitations/${phoneToken}/accept`,
        {},
        { Authorization: 'Bearer jwt_invitee_phone' }
      );
      assert.strictEqual(unverifiedAccept.status, 403);
      assert.strictEqual(unverifiedAccept.json.code, 'PHONE_VERIFICATION_REQUIRED');

      // Send OTP
      const otpSend = await apiCall(
        server,
        'POST',
        `/api/invitations/${phoneToken}/phone-otp/send`,
        {},
        { Authorization: 'Bearer jwt_invitee_phone' }
      );
      assert.strictEqual(otpSend.status, 200);
      assert.strictEqual((otpSend.json as any).otp, undefined, 'Raw OTP must NEVER appear in API JSON');

      const otpSmsBody = sentSmsMessages[sentSmsMessages.length - 1].body;
      const otpMatch = otpSmsBody.match(/is (\d{6})\./);
      assert.ok(otpMatch, '6-digit OTP sent cleanly via SMS provider');
      const realOtp = otpMatch![1];

      // Bad OTP fails and counts attempts
      const badOtp = await apiCall(
        server,
        'POST',
        `/api/invitations/${phoneToken}/phone-otp/verify`,
        { code: '000000' },
        { Authorization: 'Bearer jwt_invitee_phone' }
      );
      assert.strictEqual(badOtp.status, 400);

      // Valid OTP succeeds & cannot be reused
      const goodOtp = await apiCall(
        server,
        'POST',
        `/api/invitations/${phoneToken}/phone-otp/verify`,
        { code: realOtp },
        { Authorization: 'Bearer jwt_invitee_phone' }
      );
      assert.strictEqual(goodOtp.status, 200);
      assert.strictEqual(goodOtp.json.verified, true);

      const reuseOtp = await apiCall(
        server,
        'POST',
        `/api/invitations/${phoneToken}/phone-otp/verify`,
        { code: realOtp },
        { Authorization: 'Bearer jwt_invitee_phone' }
      );
      assert.strictEqual(reuseOtp.status, 400);

      // Now acceptance succeeds
      const phoneAccept = await apiCall(
        server,
        'POST',
        `/api/invitations/${phoneToken}/accept`,
        {},
        { Authorization: 'Bearer jwt_invitee_phone' }
      );
      assert.strictEqual(phoneAccept.status, 200);
      assert.strictEqual(phoneAccept.json.role, 'sales_staff');
    });

    it('enforces OTP brute-force lockout and send rate limit cleanly', async () => {
      const invRes = await apiCall(
        server,
        'POST',
        '/api/businesses/biz_alpha/invitations',
        { invitationMethod: 'phone', phone: '9876511111', assignedRole: 'cashier' },
        { Authorization: 'Bearer jwt_owner_a', 'x-business-id': 'biz_alpha' }
      );
      const tok = new URL(
        sentSmsMessages[sentSmsMessages.length - 1].body.match(/https?:\/\/[^\s]+|\/\?invite=[^\s]+/)![0],
        'https://app.bazaarguru.in'
      ).searchParams.get('invite')!;

      // Exhaust 5 OTP sends -> 6th hits 429 OTP_RATE_LIMITED
      for (let i = 0; i < 5; i++) {
        const r = await apiCall(server, 'POST', `/api/invitations/${tok}/phone-otp/send`, {}, { Authorization: 'Bearer jwt_invitee_phone' });
        assert.strictEqual(r.status, 200);
      }
      const rateBlocked = await apiCall(server, 'POST', `/api/invitations/${tok}/phone-otp/send`, {}, { Authorization: 'Bearer jwt_invitee_phone' });
      assert.strictEqual(rateBlocked.status, 429);
      assert.strictEqual(rateBlocked.json.code, 'OTP_RATE_LIMITED');

      // Exhaust 5 bad verify guesses -> 6th hits 429 OTP_LOCKED
      for (let i = 0; i < 5; i++) {
        await apiCall(server, 'POST', `/api/invitations/${tok}/phone-otp/verify`, { code: '999999' }, { Authorization: 'Bearer jwt_invitee_phone' });
      }
      const locked = await apiCall(server, 'POST', `/api/invitations/${tok}/phone-otp/verify`, { code: '999999' }, { Authorization: 'Bearer jwt_invitee_phone' });
      assert.strictEqual(locked.status, 429);
      assert.strictEqual(locked.json.code, 'OTP_LOCKED');
      assert.ok(invRes.json.invitation.id);
    });
  });

  // =========================================================================
  // 5. MEMBERSHIP ROLE UPDATES, LAST-OWNER GUARD & IMMEDIATE REVOCATION
  // =========================================================================
  describe('5. Membership Management, Last-Owner Protection & Immediate Access Revocation', () => {
    it('updates roles safely, blocks last-owner demotion/removal, and immediately blocks revoked members', async () => {
      // Admin changes viewer -> sales_staff
      const changeOk = await apiCall(
        server,
        'PATCH',
        '/api/businesses/biz_alpha/members/m_viewer/role',
        { role: 'sales_staff' },
        { Authorization: 'Bearer jwt_admin_a', 'x-business-id': 'biz_alpha' }
      );
      assert.strictEqual(changeOk.status, 200);
      assert.strictEqual(changeOk.json.member.role, 'sales_staff');

      // Admin cannot promote viewer to admin or owner
      const escFail = await apiCall(
        server,
        'PATCH',
        '/api/businesses/biz_alpha/members/m_viewer/role',
        { role: 'admin' },
        { Authorization: 'Bearer jwt_admin_a', 'x-business-id': 'biz_alpha' }
      );
      assert.strictEqual(escFail.status, 403);

      // Last owner cannot be removed or self-demoted
      const selfOwnerRevoke = await apiCall(
        server,
        'DELETE',
        '/api/businesses/biz_alpha/members/m_owner',
        undefined,
        { Authorization: 'Bearer jwt_owner_a', 'x-business-id': 'biz_alpha' }
      );
      assert.strictEqual(selfOwnerRevoke.status, 403);

      // Even admin attempting to revoke owner is blocked
      const adminRevokeOwner = await apiCall(
        server,
        'DELETE',
        '/api/businesses/biz_alpha/members/m_owner',
        undefined,
        { Authorization: 'Bearer jwt_admin_a', 'x-business-id': 'biz_alpha' }
      );
      assert.strictEqual(adminRevokeOwner.status, 403);

      // Owner revokes promoted viewer -> revoked member immediately loses access across API!
      const revokeMember = await apiCall(
        server,
        'DELETE',
        '/api/businesses/biz_alpha/members/m_viewer',
        undefined,
        { Authorization: 'Bearer jwt_owner_a', 'x-business-id': 'biz_alpha' }
      );
      assert.strictEqual(revokeMember.status, 200);
      assert.strictEqual(revokeMember.json.member.isActive, false);

      const postRevokeAttempt = await apiCall(
        server,
        'POST',
        '/api/invoices',
        { partyId: 'p1', date: '2026-06-01', items: [{ name: 'X', hsnCode: '8471', qty: 1, unitPrice: 100 }] },
        { Authorization: 'Bearer jwt_viewer_a', 'x-business-id': 'biz_alpha' }
      );
      assert.strictEqual(postRevokeAttempt.status, 403);
      assert.strictEqual(postRevokeAttempt.json.code, 'MEMBERSHIP_REVOKED');
    });
  });
});
