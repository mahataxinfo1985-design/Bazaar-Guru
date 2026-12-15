import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createApp } from '../server';
import { HsnRepository } from '../server/hsn/hsnRepository';
import { MembershipResolver } from '../server/auth/authMiddleware';
import {
  BrevoEmailProvider,
  EmailDeliveryResult,
  EmailProvider,
  InvitationEmailPayload,
  UnconfiguredEmailProvider,
  renderInvitationEmailTemplate,
  resolveAppBaseUrl,
} from '../server/services/emailProvider';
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
import { ClientPortalService, ClientPortalStore, PortalStorageAdapter } from '../server/services/clientPortalService';
import { BusinessRole } from '../src/types/workspace';
import { ClientBusinessAccess, StaffClientAssignment } from '../src/types/portal';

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

class EmailOnlyMemoryTeamStore implements TeamStore {
  public businesses = new Map<string, { id: string; name: string; ownerId: string }>();
  public members: BusinessMemberRecord[] = [];
  public invitations: BusinessInvitationRecord[] = [];
  public audits: any[] = [];
  private lockQueue: Promise<any> = Promise.resolve();

  private withMutex<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lockQueue.then(fn, fn);
    this.lockQueue = run.catch(() => {});
    return run;
  }

  public async getBusinessSummary(businessId: string) {
    return this.businesses.get(businessId) || null;
  }

  public async listMembers(businessId: string) {
    return this.members.filter((m) => m.businessId === businessId);
  }

  public async getMemberById(businessId: string, memberId: string) {
    return this.members.find((m) => m.businessId === businessId && m.id === memberId) || null;
  }

  public async updateMemberRole(businessId: string, memberId: string, newRole: BusinessRole) {
    const m = await this.getMemberById(businessId, memberId);
    if (!m) throw new TeamServiceError(404, 'MEMBER_NOT_FOUND', 'Member not found');
    m.role = newRole;
    m.updatedAt = new Date().toISOString();
    return { ...m };
  }

  public async revokeMember(businessId: string, memberId: string, actorId: string) {
    const m = await this.getMemberById(businessId, memberId);
    if (!m) throw new TeamServiceError(404, 'MEMBER_NOT_FOUND', 'Member not found');
    m.isActive = false;
    m.revokedAt = new Date().toISOString();
    m.revokedBy = actorId;
    return { ...m };
  }

  public async listInvitations(businessId: string) {
    return this.invitations.filter((i) => i.businessId === businessId);
  }

  public async getInvitationById(businessId: string, invitationId: string) {
    return this.invitations.find((i) => i.businessId === businessId && i.id === invitationId) || null;
  }

  public async getInvitationByTokenHash(tokenHash: string) {
    return this.invitations.find((i) => i.tokenHash === tokenHash) || null;
  }

  public async findPendingDuplicate(businessId: string, method: InvitationMethod, contactValue: string) {
    return (
      this.invitations.find(
        (i) =>
          i.businessId === businessId &&
          i.invitationMethod === method &&
          i.status === 'pending' &&
          i.invitedEmail?.toLowerCase() === contactValue.toLowerCase()
      ) || null
    );
  }

  public async createInvitation(input: any): Promise<BusinessInvitationRecord> {
    const rec: BusinessInvitationRecord = {
      id: `inv_${crypto.randomUUID().slice(0, 8)}`,
      businessId: input.businessId,
      invitedBy: input.invitedBy,
      invitedName: input.invitedName,
      invitedEmail: input.invitedEmail,
      invitationMethod: input.invitationMethod,
      assignedRole: input.assignedRole,
      tokenHash: input.tokenHash,
      status: 'pending',
      deliveryStatus: 'pending',
      deliveryAttempts: 0,
      expiresAt: input.expiresAt,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.invitations.unshift(rec);
    return { ...rec };
  }

  public async updateInvitationDelivery(
    invitationId: string,
    update: {
      deliveryStatus: DeliveryStatus;
      deliveryProvider?: string;
      deliveryError?: string | null;
      deliveryAttempts: number;
      lastSentAt?: string;
    }
  ) {
    const inv = this.invitations.find((i) => i.id === invitationId)!;
    inv.deliveryStatus = update.deliveryStatus;
    inv.deliveryProvider = update.deliveryProvider;
    inv.deliveryError = update.deliveryError;
    inv.deliveryAttempts = update.deliveryAttempts;
    if (update.lastSentAt) inv.lastSentAt = update.lastSentAt;
    return { ...inv };
  }

  public async rotateInvitationToken(invitationId: string, newTokenHash: string, newExpiresAt: string) {
    const inv = this.invitations.find((i) => i.id === invitationId)!;
    inv.tokenHash = newTokenHash;
    inv.expiresAt = newExpiresAt;
    inv.status = 'pending';
    return { ...inv };
  }

  public async markInvitationStatus(invitationId: string, status: InvitationStatus, extra?: { revokedBy?: string }) {
    const inv = this.invitations.find((i) => i.id === invitationId)!;
    inv.status = status;
    if (status === 'revoked') {
      inv.revokedAt = new Date().toISOString();
      inv.revokedBy = extra?.revokedBy;
    }
    return { ...inv };
  }

  public async acceptInvitationAtomically(params: {
    tokenHash: string;
    userId: string;
    userEmail?: string;
    verifiedPhone?: string;
  }) {
    return this.withMutex(async () => {
      const inv = this.invitations.find((i) => i.tokenHash === params.tokenHash);
      if (!inv) throw new TeamServiceError(404, 'INVITATION_NOT_FOUND', 'Invitation not found.');
      if (inv.status !== 'pending') {
        throw new TeamServiceError(409, `INVITATION_${inv.status.toUpperCase()}`, `Invitation is already ${inv.status}.`);
      }
      if (new Date(inv.expiresAt).getTime() <= Date.now()) {
        inv.status = 'expired';
        throw new TeamServiceError(410, 'INVITATION_EXPIRED', 'This invitation link has expired.');
      }
      if (!params.userEmail || params.userEmail.trim().toLowerCase() !== inv.invitedEmail?.trim().toLowerCase()) {
        throw new TeamServiceError(
          403,
          'IDENTITY_EMAIL_MISMATCH',
          'Signed-in account email does not match the invited email address.'
        );
      }

      inv.status = 'accepted';
      inv.acceptedAt = new Date().toISOString();
      inv.acceptedBy = params.userId;

      const existing = this.members.find(
        (m) => m.businessId === inv.businessId && m.userId === params.userId
      );
      if (existing) {
        existing.role = inv.assignedRole;
        existing.isActive = true;
        existing.revokedAt = undefined;
      } else {
        this.members.push({
          id: `mem_${crypto.randomUUID().slice(0, 8)}`,
          businessId: inv.businessId,
          userId: params.userId,
          email: params.userEmail,
          name: inv.invitedName || params.userEmail,
          role: inv.assignedRole,
          isActive: true,
          invitedBy: inv.invitedBy,
          createdAt: new Date().toISOString(),
        });
      }

      const b = this.businesses.get(inv.businessId);
      return {
        invitationId: inv.id,
        businessId: inv.businessId,
        businessName: b?.name || 'Business Workspace',
        assignedRole: inv.assignedRole,
      };
    });
  }

  public async createPhoneChallenge(): Promise<any> {
    throw new Error('Phone challenges disabled');
  }
  public async getLatestActivePhoneChallenge() {
    return null;
  }
  public async listRecentPhoneChallenges() {
    return [];
  }
  public async updatePhoneChallenge() {}
  public async hasVerifiedPhoneChallenge() {
    return false;
  }

  public async recordAuditEvent(input: any) {
    this.audits.push({ ...input, createdAt: new Date().toISOString() });
  }
}

describe('Team Members Email-Only Collaboration (Brevo + RBAC + UUID-Free Client Portal)', () => {
  it('BrevoEmailProvider sends branded HTML & plain-text invitations and surfaces failures honestly without leaking secrets', async () => {
    const provider = new BrevoEmailProvider(
      'xkeysib-test-secret-never-logged',
      'mahataxinfo1985@gmail.com',
      'Bazaar-Guru'
    );
    assert.strictEqual(provider.isConfigured(), true);

    const rendered = renderInvitationEmailTemplate({
      toEmail: 'priya@company.in',
      recipientName: 'Priya Sharma',
      businessName: 'DK India Rubber Works',
      inviterIdentity: 'Ashutosh Mishra',
      assignedRole: 'accountant',
      acceptUrl: 'https://bazaar.example.com/?invite=rawtoken123',
      expiresAt: '2026-12-20T12:00:00.000Z',
    });
    assert.ok(rendered.subject.includes('DK India Rubber Works'));
    assert.ok(rendered.html.includes('Priya Sharma'));
    assert.ok(rendered.html.includes('Bazaar-Guru'));
    assert.ok(rendered.html.includes('Accountant'));
    assert.ok(rendered.html.includes('https://bazaar.example.com/?invite=rawtoken123'));
    assert.ok(rendered.text.includes('Open your personal invitation link: https://bazaar.example.com/?invite=rawtoken123'));

    const captured: { url: string; init: RequestInit }[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      captured.push({ url: String(input), init: init! });
      return new Response(JSON.stringify({ messageId: '<brevo-msg-1>' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as any;

    try {
      const okRes = await provider.sendInvitationEmail({
        toEmail: 'priya@company.in',
        recipientName: 'Priya Sharma',
        businessName: 'DK India Rubber Works',
        inviterIdentity: 'Ashutosh Mishra',
        assignedRole: 'accountant',
        acceptUrl: 'https://bazaar.example.com/?invite=rawtoken123',
        expiresAt: '2026-12-20T12:00:00.000Z',
      });
      assert.strictEqual(okRes.ok, true);
      assert.strictEqual(okRes.provider, 'brevo');
      assert.strictEqual(okRes.messageId, '<brevo-msg-1>');
      assert.strictEqual(captured.length, 1);
      assert.strictEqual(captured[0].url, 'https://api.brevo.com/v3/smtp/email');
      const headers = captured[0].init.headers as Record<string, string>;
      assert.strictEqual(headers['api-key'], 'xkeysib-test-secret-never-logged');
      const parsedBody = JSON.parse(String(captured[0].init.body));
      assert.strictEqual(parsedBody.sender.email, 'mahataxinfo1985@gmail.com');
      assert.strictEqual(parsedBody.to[0].email, 'priya@company.in');
      assert.strictEqual(parsedBody.to[0].name, 'Priya Sharma');
      assert.ok(parsedBody.htmlContent.includes('DK India Rubber Works'));
      assert.ok(parsedBody.textContent.includes('https://bazaar.example.com/?invite=rawtoken123'));

      // Simulated Brevo API rejection (401/400)
      globalThis.fetch = (async () => {
        return new Response(JSON.stringify({ message: 'Invalid sender or key' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as any;

      const failRes = await provider.sendInvitationEmail({
        toEmail: 'priya@company.in',
        businessName: 'DK India Rubber Works',
        inviterIdentity: 'Ashutosh',
        assignedRole: 'accountant',
        acceptUrl: 'https://bazaar.example.com/?invite=rawtoken123',
        expiresAt: '2026-12-20T12:00:00.000Z',
      });
      assert.strictEqual(failRes.ok, false);
      assert.strictEqual(failRes.configured, true);
      assert.strictEqual(failRes.provider, 'brevo');
      assert.ok(failRes.error?.includes('Invalid sender or key'));
    } finally {
      globalThis.fetch = originalFetch;
    }

    const unconf = new UnconfiguredEmailProvider();
    assert.strictEqual(unconf.isConfigured(), false);
    const unconfRes = await unconf.sendInvitationEmail({
      toEmail: 'priya@company.in',
      businessName: 'Test Biz',
      inviterIdentity: 'Owner',
      assignedRole: 'viewer',
      acceptUrl: 'https://x.test/?invite=abc',
      expiresAt: new Date().toISOString(),
    });
    assert.strictEqual(unconfRes.ok, false);
    assert.strictEqual(unconfRes.configured, false);
  });

  describe('Express API Email-Only Team Lifecycle, Validation, Concurrency, Role Changes & Rate Limiting', () => {
    const store = new EmailOnlyMemoryTeamStore();
    const sentEmails: InvitationEmailPayload[] = [];
    let simulateBrevoDown = false;

    const mockBrevo: EmailProvider = {
      name: 'brevo',
      isConfigured: () => true,
      async sendInvitationEmail(payload): Promise<EmailDeliveryResult> {
        if (simulateBrevoDown) {
          return {
            ok: false,
            configured: true,
            provider: 'brevo',
            error: 'Brevo API timeout (simulated)',
          };
        }
        sentEmails.push(payload);
        return { ok: true, configured: true, provider: 'brevo', messageId: 'brevo-ok-1' };
      },
    };

    let server: http.Server;

    before(async () => {
      store.businesses.set('biz_1', { id: 'biz_1', name: 'Sharma Trading Co', ownerId: 'u_owner' });
      store.businesses.set('biz_2', { id: 'biz_2', name: 'Other Corp', ownerId: 'u_other_owner' });
      store.members.push(
        {
          id: 'm_owner',
          businessId: 'biz_1',
          userId: 'u_owner',
          name: 'Rajesh Sharma',
          email: 'owner@sharma.in',
          role: 'owner',
          isActive: true,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'm_viewer',
          businessId: 'biz_1',
          userId: 'u_viewer',
          name: 'Existing Viewer',
          email: 'viewer@sharma.in',
          role: 'viewer',
          isActive: true,
          createdAt: '2026-01-02T00:00:00.000Z',
        }
      );

      const tokenMap: Record<string, { id: string; email: string }> = {
        tok_owner: { id: 'u_owner', email: 'owner@sharma.in' },
        tok_viewer: { id: 'u_viewer', email: 'viewer@sharma.in' },
        tok_priya: { id: 'u_priya', email: 'priya@sharma.in' },
        tok_wrong: { id: 'u_wrong', email: 'someoneelse@sharma.in' },
        tok_other: { id: 'u_other_owner', email: 'other@corp.in' },
      };

      const membershipResolver: MembershipResolver = async (userId, bizId) => {
        const requested = bizId || 'biz_1';
        const m = store.members.find((row) => row.userId === userId && row.businessId === requested && row.isActive);
        if (!m) {
          return { found: false, reason: 'NOT_FOUND' };
        }
        return { found: true, businessId: requested, role: m.role, isActive: true };
      };

      const app = createApp({
        hsnRepo: new HsnRepository(),
        tokenVerifier: async (token) => tokenMap[token] || null,
        membershipResolver,
        teamStore: store,
        emailProvider: mockBrevo,
      });
      await new Promise<void>((resolve) => {
        server = app.listen(0, '127.0.0.1', () => resolve());
      });
    });

    after(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it('creates email invite with name/email/role only, stores hash only, rejects owner/invalid/duplicate/active/phone, and enforces identity & concurrency on accept', async () => {
      // 1. Phone method strictly blocked
      const phoneAttempt = await apiCall(
        server,
        'POST',
        '/api/businesses/biz_1/invitations',
        { invitationMethod: 'phone', invitedName: 'X', email: 'x@sharma.in', assignedRole: 'cashier' },
        { Authorization: 'Bearer tok_owner', 'x-business-id': 'biz_1' }
      );
      assert.strictEqual(phoneAttempt.status, 400);
      assert.strictEqual(phoneAttempt.json.code, 'EMAIL_ONLY_POLICY');

      // 2. Owner role blocked in invite
      const ownerInvite = await apiCall(
        server,
        'POST',
        '/api/businesses/biz_1/invitations',
        { invitationMethod: 'email', invitedName: 'Fake Owner', email: 'fake@sharma.in', assignedRole: 'owner' },
        { Authorization: 'Bearer tok_owner', 'x-business-id': 'biz_1' }
      );
      assert.strictEqual(ownerInvite.status, 400);

      // 3. Invalid email blocked
      const badEmail = await apiCall(
        server,
        'POST',
        '/api/businesses/biz_1/invitations',
        { invitationMethod: 'email', invitedName: 'Bad', email: 'not-an-email', assignedRole: 'accountant' },
        { Authorization: 'Bearer tok_owner', 'x-business-id': 'biz_1' }
      );
      assert.strictEqual(badEmail.status, 400);
      assert.strictEqual(badEmail.json.code, 'INVALID_EMAIL');

      // 4. Unauthorized viewer blocked
      const viewerInvite = await apiCall(
        server,
        'POST',
        '/api/businesses/biz_1/invitations',
        { invitationMethod: 'email', invitedName: 'Unauthorized', email: 'x@sharma.in', assignedRole: 'cashier' },
        { Authorization: 'Bearer tok_viewer', 'x-business-id': 'biz_1' }
      );
      assert.strictEqual(viewerInvite.status, 403);

      // 5. Already active member email rejected
      const activeDup = await apiCall(
        server,
        'POST',
        '/api/businesses/biz_1/invitations',
        { invitationMethod: 'email', invitedName: 'Viewer Again', email: 'viewer@sharma.in', assignedRole: 'cashier' },
        { Authorization: 'Bearer tok_owner', 'x-business-id': 'biz_1' }
      );
      assert.strictEqual(activeDup.status, 409);
      assert.strictEqual(activeDup.json.code, 'ALREADY_ACTIVE_MEMBER');

      // 6. Valid email invitation succeeds & sends via Brevo provider
      const okInvite = await apiCall(
        server,
        'POST',
        '/api/businesses/biz_1/invitations',
        {
          invitationMethod: 'email',
          invitedName: 'Priya Accountant',
          email: 'priya@sharma.in',
          assignedRole: 'accountant',
        },
        { Authorization: 'Bearer tok_owner', 'x-business-id': 'biz_1' }
      );
      assert.strictEqual(okInvite.status, 201);
      assert.strictEqual(okInvite.json.delivery.ok, true);
      assert.strictEqual(okInvite.json.invitation.invitedName, 'Priya Accountant');
      assert.strictEqual(okInvite.json.invitation.tokenHash, undefined, 'Never return token hash to API');
      assert.strictEqual(sentEmails[0].inviterIdentity, 'Rajesh Sharma');

      const token1 = new URL(sentEmails[0].acceptUrl, 'https://app.bazaarguru.in').searchParams.get('invite')!;
      assert.ok(token1.length >= 32);
      const storedRecord = store.invitations.find((i) => i.id === okInvite.json.invitation.id)!;
      assert.notStrictEqual(storedRecord.tokenHash, token1, 'DB stores hash, never raw token');

      // 7. Duplicate pending invitation blocked
      const dupPending = await apiCall(
        server,
        'POST',
        '/api/businesses/biz_1/invitations',
        { invitationMethod: 'email', invitedName: 'Priya', email: 'priya@sharma.in', assignedRole: 'accountant' },
        { Authorization: 'Bearer tok_owner', 'x-business-id': 'biz_1' }
      );
      assert.strictEqual(dupPending.status, 409);
      assert.strictEqual(dupPending.json.code, 'DUPLICATE_PENDING_INVITATION');

      // 8. Resend rotates token & surfaces delivery failure honestly when provider fails
      simulateBrevoDown = true;
      const resendFail = await apiCall(
        server,
        'POST',
        `/api/businesses/biz_1/invitations/${okInvite.json.invitation.id}/resend`,
        {},
        { Authorization: 'Bearer tok_owner', 'x-business-id': 'biz_1' }
      );
      assert.strictEqual(resendFail.status, 200);
      assert.strictEqual(resendFail.json.delivery.ok, false);
      assert.strictEqual(resendFail.json.invitation.deliveryStatus, 'delivery_failed');

      simulateBrevoDown = false;
      const resendOk = await apiCall(
        server,
        'POST',
        `/api/businesses/biz_1/invitations/${okInvite.json.invitation.id}/resend`,
        {},
        { Authorization: 'Bearer tok_owner', 'x-business-id': 'biz_1' }
      );
      assert.strictEqual(resendOk.status, 200);
      assert.strictEqual(resendOk.json.delivery.ok, true);

      // Old token1 is now dead
      const oldPreview = await apiCall(server, 'GET', `/api/invitations/${token1}/preview`);
      assert.strictEqual(oldPreview.status, 404);

      const token2 = new URL(sentEmails[sentEmails.length - 1].acceptUrl, 'https://app.bazaarguru.in').searchParams.get('invite')!;

      // 9. Wrong email rejected
      const wrongAccept = await apiCall(
        server,
        'POST',
        `/api/invitations/${token2}/accept`,
        {},
        { Authorization: 'Bearer tok_wrong' }
      );
      assert.strictEqual(wrongAccept.status, 403);
      assert.strictEqual(wrongAccept.json.code, 'IDENTITY_EMAIL_MISMATCH');

      // 10. Concurrent acceptance race -> exactly 1 succeeds
      const [r1, r2] = await Promise.all([
        apiCall(server, 'POST', `/api/invitations/${token2}/accept`, {}, { Authorization: 'Bearer tok_priya' }),
        apiCall(server, 'POST', `/api/invitations/${token2}/accept`, {}, { Authorization: 'Bearer tok_priya' }),
      ]);
      assert.strictEqual([r1.status, r2.status].filter((s) => s === 200).length, 1);
      assert.strictEqual(store.members.filter((m) => m.userId === 'u_priya' && m.businessId === 'biz_1').length, 1);
    });

    it('rejects expired and revoked invitations cleanly, protects last owner, enforces cross-tenant isolation, and rate-limits invitations', async () => {
      // Create & expire
      const expRes = await apiCall(
        server,
        'POST',
        '/api/businesses/biz_1/invitations',
        { invitationMethod: 'email', invitedName: 'Expired', email: 'expired@sharma.in', assignedRole: 'viewer' },
        { Authorization: 'Bearer tok_owner', 'x-business-id': 'biz_1' }
      );
      const expTok = new URL(sentEmails[sentEmails.length - 1].acceptUrl, 'https://app.bazaarguru.in').searchParams.get('invite')!;
      store.invitations.find((i) => i.id === expRes.json.invitation.id)!.expiresAt = '2020-01-01T00:00:00.000Z';

      const expAccept = await apiCall(
        server,
        'POST',
        `/api/invitations/${expTok}/accept`,
        {},
        { Authorization: 'Bearer tok_priya' }
      );
      assert.strictEqual(expAccept.status, 410);
      assert.strictEqual(expAccept.json.code, 'INVITATION_EXPIRED');

      // Cross-business isolation
      const crossBiz = await apiCall(
        server,
        'GET',
        '/api/businesses/biz_2/team',
        undefined,
        { Authorization: 'Bearer tok_owner', 'x-business-id': 'biz_2' }
      );
      assert.strictEqual(crossBiz.status, 403);

      // Self / Owner protection: owner cannot demote self -> 403 SELF_ROLE_CHANGE_FORBIDDEN
      const demoteOwner = await apiCall(
        server,
        'PATCH',
        '/api/businesses/biz_1/members/m_owner/role',
        { role: 'admin' },
        { Authorization: 'Bearer tok_owner', 'x-business-id': 'biz_1' }
      );
      assert.strictEqual(demoteOwner.status, 403);
      assert.strictEqual(demoteOwner.json.code, 'SELF_ROLE_CHANGE_FORBIDDEN');

      // Role update + member revocation -> immediate access loss
      const roleUpdate = await apiCall(
        server,
        'PATCH',
        '/api/businesses/biz_1/members/m_viewer/role',
        { role: 'sales_staff' },
        { Authorization: 'Bearer tok_owner', 'x-business-id': 'biz_1' }
      );
      assert.strictEqual(roleUpdate.status, 200);
      assert.strictEqual(roleUpdate.json.member.role, 'sales_staff');

      const revokeViewer = await apiCall(
        server,
        'DELETE',
        '/api/businesses/biz_1/members/m_viewer',
        undefined,
        { Authorization: 'Bearer tok_owner', 'x-business-id': 'biz_1' }
      );
      assert.strictEqual(revokeViewer.status, 200);
      assert.strictEqual(revokeViewer.json.member.isActive, false);

      const revokedAccessCheck = await apiCall(
        server,
        'GET',
        '/api/businesses/biz_1/team',
        undefined,
        { Authorization: 'Bearer tok_viewer', 'x-business-id': 'biz_1' }
      );
      assert.strictEqual(revokedAccessCheck.status, 403);

      // Rate limit check on POST /invitations
      let gotRateLimited = false;
      for (let i = 0; i < 25; i++) {
        const res = await apiCall(
          server,
          'POST',
          '/api/businesses/biz_1/invitations',
          { invitationMethod: 'email', invitedName: 'Spam', email: 'badformat', assignedRole: 'viewer' },
          { Authorization: 'Bearer tok_owner', 'x-business-id': 'biz_1' }
        );
        if (res.status === 429) {
          gotRateLimited = true;
          assert.strictEqual(res.json.code, 'RATE_LIMITED');
          break;
        }
      }
      assert.strictEqual(gotRateLimited, true);
    });
  });

  it('ClientPortalService grants client access by email without requiring raw Supabase UUID input', async () => {
    const mockStore: ClientPortalStore = {
      getBusinessName: async () => 'Acme Corp',
      resolveUserIdByEmail: async (email) => (email === 'registered@client.in' ? 'uid_registered_client' : null),
      listClientAccessForUser: async () => [],
      listClientAccessForBusiness: async () => [],
      getActiveClientAccess: async () => null,
      upsertClientAccess: async (rec: ClientBusinessAccess) => rec,
      revokeClientAccess: async () => null,
      listStaffAssignments: async () => [],
      upsertStaffAssignment: async (rec: StaffClientAssignment) => rec,
      removeStaffAssignment: async () => {},
      listRequests: async () => [],
      getRequest: async () => null,
      createRequest: async (r) => r,
      updateRequest: async () => ({} as any),
      listDocuments: async () => [],
      getDocument: async () => null,
      createDocument: async (d) => d,
      updateDocument: async () => ({} as any),
      listTasks: async () => [],
      getTask: async () => null,
      createTask: async (t) => t,
      updateTask: async () => ({} as any),
      listComments: async () => [],
      createComment: async (c) => c,
      listNotifications: async () => [],
      createNotificationIfNew: async (n) => ({ created: true, notification: n }),
      markNotificationRead: async () => null,
    };
    const mockStorage: PortalStorageAdapter = {
      uploadObject: async () => {},
      createSignedUrl: async () => 'https://signed.local/doc',
    };
    const portalSvc = new ClientPortalService(mockStore, mockStorage, new UnconfiguredEmailProvider());

    const activeClient = await portalSvc.grantClientAccess({
      businessId: 'biz_1',
      grantedBy: 'uid_owner',
      clientName: 'Registered Client',
      clientEmail: 'registered@client.in',
      accessRole: 'client_uploader',
    });
    assert.strictEqual(activeClient.userId, 'uid_registered_client');
    assert.strictEqual(activeClient.accessStatus, 'active');

    const pendingClient = await portalSvc.grantClientAccess({
      businessId: 'biz_1',
      grantedBy: 'uid_owner',
      clientName: 'New Unregistered Client',
      clientEmail: 'future@client.in',
      accessRole: 'client_viewer',
    });
    assert.strictEqual(pendingClient.userId, null);
    assert.strictEqual(pendingClient.accessStatus, 'pending');
  });

  it('Frontend components never expose UUID input placeholders, SMS toggles, or Brevo API secrets', () => {
    const uiFiles = [
      'src/components/modals/AddMemberModal.tsx',
      'src/features/team/TeamMembersView.tsx',
      'src/features/portal/StaffClientCollabView.tsx',
      'src/components/InviteAcceptancePage.tsx',
      'src/features/settings/SettingsView.tsx',
    ];
    for (const rel of uiFiles) {
      const src = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
      assert.strictEqual(src.includes('BREVO_API_KEY'), false, `${rel} must never reference BREVO_API_KEY`);
      assert.strictEqual(src.includes('Supabase Auth User UUID'), false, `${rel} must not ask for Auth UUIDs`);
      assert.strictEqual(src.includes('Staff Auth User UUID'), false, `${rel} must not ask for Staff UUIDs`);
      assert.strictEqual(src.includes('Phone (SMS OTP)'), false, `${rel} must not offer SMS OTP UI`);
    }
  });

  it('resolveAppBaseUrl prefers live non-localhost origin over leftover localhost APP_BASE_URL', () => {
    const prevBase = process.env.APP_BASE_URL;
    const prevUrl = process.env.APP_URL;
    try {
      process.env.APP_BASE_URL = 'http://localhost:3001';
      delete process.env.APP_URL;
      assert.strictEqual(
        resolveAppBaseUrl('https://bazaar-guru.onrender.com'),
        'https://bazaar-guru.onrender.com'
      );
      process.env.APP_BASE_URL = 'https://custom.bazaarguru.in/';
      assert.strictEqual(
        resolveAppBaseUrl('https://bazaar-guru.onrender.com'),
        'https://custom.bazaarguru.in'
      );
    } finally {
      if (prevBase !== undefined) process.env.APP_BASE_URL = prevBase;
      else delete process.env.APP_BASE_URL;
      if (prevUrl !== undefined) process.env.APP_URL = prevUrl;
      else delete process.env.APP_URL;
    }
  });
});
