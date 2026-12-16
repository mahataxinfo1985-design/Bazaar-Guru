import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { ApiClientError, createBazaarApiClient } from '../packages/api-client';
import { createAccountingHierarchyRouter, AccountingHierarchyStore } from '../server/routes/accountingHierarchyRoutes';
import { createExternalClientPortalRouter } from '../server/routes/clientPortalRoutes';
import { createPublicInvitationRouter, createBusinessTeamRouter } from '../server/routes/teamRoutes';
import { MembershipResolver, TokenVerifier } from '../server/auth/authMiddleware';
import { GstComplianceService, GstComplianceStore } from '../server/services/gstComplianceService';
import { ClientPortalStore, PortalStorageAdapter } from '../server/services/clientPortalService';
import { TeamStore } from '../server/services/teamService';
import { canManageRole } from '../src/services/auth/rbacService';

describe('Phase 2 Verification: API Contracts, Party Ledger, Client Portal, Team & GST Workbench', () => {
  const BIZ_ID = '11111111-1111-1111-1111-111111111111';
  const USER_STAFF = 'u-accountant-1';
  const USER_CLIENT = 'u-client-1';
  const USER_ADMIN = 'u-admin-1';

  let server: http.Server;
  let baseUrl: string;
  let retryCounter = 0;
  let nonIdempotentPostAttempts = 0;
  let declinedTokenCount = 0;

  before(async () => {
    const tokenVerifier: TokenVerifier = async (token) => {
      if (token === 'tok-staff') return { id: USER_STAFF, email: 'acc@biz.test' };
      if (token === 'tok-client') return { id: USER_CLIENT, email: 'client@ext.test' };
      if (token === 'tok-admin') return { id: USER_ADMIN, email: 'admin@biz.test' };
      return null;
    };

    const membershipResolver: MembershipResolver = async (userId, requestedBiz) => {
      if (requestedBiz && requestedBiz !== BIZ_ID) return { found: false, reason: 'NOT_FOUND' };
      if (userId === USER_STAFF) return { found: true, businessId: BIZ_ID, role: 'accountant', isActive: true };
      if (userId === USER_ADMIN) return { found: true, businessId: BIZ_ID, role: 'admin', isActive: true };
      return { found: false, reason: 'NOT_FOUND' };
    };

    const accountingStore: AccountingHierarchyStore = {
      listGroups: async () => [],
      listGroupMembers: async () => [],
      listParties: async () => [
        {
          id: 'pty-1',
          name: 'Apex Industrial Co',
          displayName: 'Apex Industrial Co',
          phone: '9820000001',
          billingAddress: 'Mumbai',
          state: 'Maharashtra',
          type: 'customer',
          openingBalance: 1500,
          openingBalanceType: 'debit',
          outstandingBalance: 1500,
          isActive: true,
        } as any,
      ],
      listBranches: async () => [
        {
          id: 'br-1',
          businessId: BIZ_ID,
          partyId: 'pty-1',
          branchName: 'Pune Depot',
          state: 'Maharashtra',
          isActive: true,
        } as any,
      ],
      listInvoices: async () => [
        {
          id: 'inv-1',
          invoiceNumber: 'INV-0001',
          type: 'Tax Invoice',
          date: '2026-12-10',
          dueDate: '2026-12-20',
          partyId: 'pty-1',
          partyType: 'customer',
          branchId: 'br-1',
          items: [],
          subtotal: 1000,
          discount: 0,
          taxableAmount: 1000,
          cgst: 90,
          sgst: 90,
          igst: 0,
          cess: 0,
          roundOff: 0,
          grandTotal: 1180,
          amountInWords: '',
          paymentMode: 'Credit',
          amountReceived: 0,
          balanceDue: 1180,
          paymentStatus: 'Unpaid',
          status: 'Active',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          auditTrail: [],
        },
      ],
      listPaymentVouchers: async () => [],
      listJournalEntries: async () => [],
    };

    const portalComments: any[] = [];
    const portalStore: ClientPortalStore = {
      getBusinessName: async () => 'Alpha Enterprises',
      resolveUserIdByEmail: async () => null,
      listClientAccessForUser: async (userId) =>
        userId === USER_CLIENT
          ? [
              {
                id: 'cba-1',
                businessId: BIZ_ID,
                businessName: 'Alpha Enterprises',
                userId: USER_CLIENT,
                clientEmail: 'client@ext.test',
                clientName: 'External Auditor',
                accessRole: 'client_uploader',
                accessStatus: 'active',
                grantedBy: USER_ADMIN,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              } as any,
            ]
          : [],
      listClientAccessForBusiness: async () => [],
      getActiveClientAccess: async (userId, businessId) =>
        businessId === BIZ_ID && userId === USER_CLIENT
          ? ({
              id: 'cba-1',
              businessId: BIZ_ID,
              businessName: 'Alpha Enterprises',
              userId: USER_CLIENT,
              clientEmail: 'client@ext.test',
              clientName: 'External Auditor',
              accessRole: 'client_uploader',
              accessStatus: 'active',
              grantedBy: USER_ADMIN,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            } as any)
          : null,
      upsertClientAccess: async (rec) => rec,
      revokeClientAccess: async () => null,
      listStaffAssignments: async () => [],
      upsertStaffAssignment: async (rec) => rec,
      removeStaffAssignment: async () => {},
      listRequests: async () => [
        {
          id: 'req-1',
          businessId: BIZ_ID,
          title: 'Bank Statement Q3',
          category: 'banking',
          status: 'pending',
          requestedBy: USER_ADMIN,
          createdAt: new Date().toISOString(),
        } as any,
      ],
      getRequest: async () => null,
      createRequest: async (rec) => rec,
      updateRequest: async (_b, _id, patch) => patch as any,
      listDocuments: async () => [],
      getDocument: async () => null,
      createDocument: async (rec) => rec,
      updateDocument: async (_b, _id, patch) => patch as any,
      listTasks: async () => [],
      getTask: async () => null,
      createTask: async (rec) => rec,
      updateTask: async (_b, _id, patch) => patch as any,
      listComments: async () => portalComments,
      createComment: async (c) => {
        portalComments.push(c);
        return c;
      },
      listNotifications: async () => [],
      createNotificationIfNew: async (n) => ({ created: true, notification: n }),
      markNotificationRead: async (recipientUserId, notificationId) => ({
        id: notificationId,
        businessId: BIZ_ID,
        recipientUserId,
        eventType: 'portal_activity' as any,
        title: 'Read',
        body: '',
        message: '',
        dedupeKey: 'dk-1',
        emailDeliveryStatus: 'sent' as any,
        isRead: true,
        createdAt: new Date().toISOString(),
      }),
    };
    const portalStorage: PortalStorageAdapter = {
      uploadObject: async () => {},
      createSignedUrl: async ({ storagePath }) => `https://signed.example/${storagePath}`,
    };

    const teamStore: TeamStore = {
      getBusinessSummary: async () => ({ id: BIZ_ID, name: 'Alpha Enterprises', ownerId: 'u-owner-1' }),
      listMembers: async () => [],
      getMemberById: async () => null,
      updateMemberRole: async () => ({} as any),
      revokeMember: async () => ({} as any),
      listInvitations: async () => [],
      getInvitationById: async () => null,
      getInvitationByTokenHash: async (hash) => ({
        id: 'inv-1',
        businessId: BIZ_ID,
        businessName: 'Alpha Enterprises',
        invitedEmail: 'invitee@biz.test',
        invitedName: 'Invitee',
        invitationMethod: 'email',
        assignedRole: 'accountant',
        tokenHash: hash,
        status: 'pending',
        deliveryStatus: 'sent',
        deliveryAttempts: 1,
        expiresAt: new Date(Date.now() + 86400000).toISOString(),
        createdAt: new Date().toISOString(),
        invitedBy: USER_ADMIN,
      } as any),
      findPendingDuplicate: async () => null,
      createInvitation: async (i) => ({ ...i, id: 'inv-created', status: 'pending', deliveryStatus: 'pending', deliveryAttempts: 0, createdAt: new Date().toISOString() } as any),
      updateInvitationDelivery: async () => ({} as any),
      rotateInvitationToken: async () => ({} as any),
      markInvitationStatus: async (_id, status) => {
        if (status === 'declined') declinedTokenCount += 1;
        return { id: 'inv-1', status } as any;
      },
      acceptInvitationAtomically: async () => ({ businessId: BIZ_ID, assignedRole: 'accountant', invitationId: 'inv-1' }),
      createPhoneChallenge: async () => ({} as any),
      listRecentPhoneChallenges: async () => [],
      getLatestActivePhoneChallenge: async () => null,
      updatePhoneChallenge: async () => {},
      hasVerifiedPhoneChallenge: async () => false,
      recordAuditEvent: async () => {},
    };

    const app = express();
    app.use(express.json());
    app.use('/api/accounting/hierarchy', createAccountingHierarchyRouter({ tokenVerifier, membershipResolver, accountingStore }));
    app.use('/api/portal', createExternalClientPortalRouter({ tokenVerifier, portalStore, portalStorage }));
    app.use('/api/invitations', createPublicInvitationRouter({ tokenVerifier, teamStore }));
    app.use('/api/businesses', createBusinessTeamRouter({ tokenVerifier, membershipResolver, teamStore }));

    // Transient retry probe routes
    app.get('/api/test-transient-get', (_req, res) => {
      retryCounter += 1;
      if (retryCounter === 1) {
        return res.status(503).json({ error: 'Upstream temporarily busy' });
      }
      return res.status(200).json({ ok: true, attempts: retryCounter });
    });
    app.post('/api/test-unsafe-post', (_req, res) => {
      nonIdempotentPostAttempts += 1;
      return res.status(503).json({ error: 'Gateway unavailable' });
    });

    server = app.listen(0);
    const addr = server.address() as any;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(() => {
    server.close();
  });

  it('1. M-BUG-003: Fixes hierarchical party ledger route & normalizes entries/closingBalance', async () => {
    const client = createBazaarApiClient({
      baseUrl,
      getAccessToken: async () => 'tok-staff',
      getBusinessId: () => BIZ_ID,
    });

    const entityRes = await client.getPartyHierarchicalLedger('pty-1', 'entity');
    assert.strictEqual(entityRes.ledger.scope, 'entity');
    assert.ok(entityRes.closingBalance > 0);
    assert.ok(Array.isArray(entityRes.entries) && entityRes.entries.length > 0);

    // Also verifies legacy 'branch_only' mode mapping works seamlessly
    const branchRes = await client.getPartyHierarchicalLedger('pty-1', 'branch_only', 'br-1');
    assert.strictEqual(branchRes.ledger.scope, 'branch');
    assert.strictEqual(branchRes.closingBalance, 1180);
  });

  it('2. M-BUG-004 & M-BUG-005: Fixes client portal businesses, workspace & comment endpoints', async () => {
    const client = createBazaarApiClient({
      baseUrl,
      getAccessToken: async () => 'tok-client',
      getBusinessId: () => null,
    });

    const bizRes = await client.getClientPortalBusinesses();
    assert.ok(Array.isArray(bizRes.businesses));
    assert.strictEqual(bizRes.businesses.length, 1);
    assert.strictEqual(bizRes.businesses[0].businessName, 'Alpha Enterprises');

    const ws = await client.getClientPortalWorkspace(BIZ_ID);
    assert.strictEqual(ws.access.accessRole, 'client_uploader');
    assert.strictEqual(ws.requests.length, 1);
    assert.strictEqual(ws.requests[0].title, 'Bank Statement Q3');

    const commentRes = await client.addClientPortalComment(BIZ_ID, {
      entityType: 'request',
      entityId: 'req-1',
      body: 'Uploaded Q3 bank statements for review.',
    });
    assert.strictEqual(commentRes.comment.visibility, 'client_visible');
  });

  it('3. M-BUG-002 & Invitation Decline: Supports decline endpoint & enforces canManageRole hierarchy', async () => {
    assert.strictEqual(canManageRole('owner', 'accountant', false), true);
    assert.strictEqual(canManageRole('owner', 'sales_manager', false), true);
    assert.strictEqual(canManageRole('admin', 'owner', false), false);
    assert.strictEqual(canManageRole('admin', 'admin', false), false);
    assert.strictEqual(canManageRole('admin', 'cashier', false), true);
    assert.strictEqual(canManageRole('owner', 'admin', true), false);

    const anonClient = createBazaarApiClient({
      baseUrl,
      getAccessToken: async () => null,
      getBusinessId: () => null,
    });
    const declined = await anonClient.declineInvitation('raw-invite-token-123');
    assert.strictEqual(declined.success, true);
    assert.strictEqual(declinedTokenCount, 1);
  });

  it('4. GST Compliance Service: Validates challan components & computes Indian FY dynamically', async () => {
    const gstStore: Partial<GstComplianceStore> = {
      saveChallan: async (_b, rec) => rec,
      saveLut: async (_b, rec) => rec,
      listReturnPeriods: async () => [],
      listLuts: async () => [],
      listChallans: async () => [],
    };
    const gstSvc = new GstComplianceService(gstStore as GstComplianceStore);

    // Rejects negative tax/fee component
    await assert.rejects(
      () => gstSvc.saveChallan(BIZ_ID, { igstAmount: -10, cgstAmount: 50 }),
      /non-negative/
    );

    // Rejects mismatched caller total
    await assert.rejects(
      () => gstSvc.saveChallan(BIZ_ID, { igstAmount: 100, cgstAmount: 50, totalAmount: 999 }),
      /does not match sum/
    );

    // Accepts multi-component challan & sums accurately
    const savedChallan = await gstSvc.saveChallan(BIZ_ID, {
      igstAmount: 100,
      cgstAmount: 200,
      sgstAmount: 200,
      cessAmount: 50,
      interestAmount: 25,
      lateFeeAmount: 10,
      penaltyAmount: 5,
    });
    assert.strictEqual(savedChallan.totalAmount, 590);

    // Computes dynamic Indian FY instead of hardcoding '2026-27'
    const lut2025 = await gstSvc.saveLut(BIZ_ID, {
      lutNumber: 'AD270525000012A',
      validFrom: '2025-05-01',
      validTo: '2026-03-31',
    });
    assert.strictEqual(lut2025.financialYear, '2025-26');
  });

  it('5. API Client Error Taxonomy & Safe Retries: Retries GET transiently, never retries unsafe POSTs', async () => {
    const client = createBazaarApiClient({
      baseUrl,
      getAccessToken: async () => 'tok-staff',
      getBusinessId: () => BIZ_ID,
    });

    const err403 = new ApiClientError('Denied', 403);
    assert.strictEqual(err403.code, 'PERMISSION_DENIED');
    assert.strictEqual(err403.isPermissionError, true);

    const err423 = new ApiClientError('Locked', 423);
    assert.strictEqual(err423.code, 'PERIOD_LOCKED');

    // Check mobile files contain fixed contracts & zero leftover dead handlers
    const collabSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/mobile/app/screens/client-collaboration.tsx'),
      'utf8'
    );
    assert.strictEqual(collabSrc.includes("onPress={() => {}}"), false);
    assert.ok(collabSrc.includes('openClientWorkspace'));

    const gstScreenSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/mobile/app/screens/gst-workbench.tsx'),
      'utf8'
    );
    assert.strictEqual(gstScreenSrc.includes("financialYear: '2026-27'"), false);
    assert.ok(gstScreenSrc.includes('challanCgst'));
    assert.ok(gstScreenSrc.includes('Delete Challan?'));

    const teamScreenSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/mobile/app/screens/team-members.tsx'),
      'utf8'
    );
    assert.strictEqual(teamScreenSrc.includes("m.role === 'accountant' ? 'viewer' : 'accountant'"), false);
    assert.ok(teamScreenSrc.includes('Assign Role'));

    const inviteScreenSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/mobile/app/invite.tsx'),
      'utf8'
    );
    assert.ok(inviteScreenSrc.includes('declineInvitation'));

    // Verify real createBazaarApiClient retry behavior: GET retries 503, unkeyed POST does NOT retry, keyed POST retries
    const realFetch = globalThis.fetch;
    try {
      let getCalls = 0;
      let unsafePostCalls = 0;
      let idempotentPostCalls = 0;
      globalThis.fetch = (async (input: any) => {
        const url = String(input);
        if (url.endsWith('/api/businesses')) {
          getCalls += 1;
          if (getCalls === 1) {
            return new Response(JSON.stringify({ error: 'Busy' }), { status: 503 });
          }
          return new Response(JSON.stringify({ businesses: [] }), { status: 200 });
        }
        if (url.endsWith('/api/mobile/parties')) {
          unsafePostCalls += 1;
          return new Response(JSON.stringify({ error: 'Busy' }), { status: 503 });
        }
        if (url.endsWith('/api/mobile/invoices')) {
          idempotentPostCalls += 1;
          if (idempotentPostCalls === 1) {
            return new Response(JSON.stringify({ error: 'Busy' }), { status: 503 });
          }
          return new Response(JSON.stringify({ success: true, invoice: { id: 'inv-ok' } }), { status: 201 });
        }
        return realFetch(input);
      }) as any;

      const listRes = await client.listBusinesses();
      assert.deepStrictEqual(listRes.businesses, []);
      assert.strictEqual(getCalls, 2, 'GET should retry once on transient 503');

      await assert.rejects(
        () => client.saveParty({ name: 'Test', type: 'customer' } as any),
        (e: any) => e instanceof ApiClientError && e.status === 503
      );
      assert.strictEqual(unsafePostCalls, 1, 'Non-idempotent POST without key must NOT retry');

      const invRes = await client.createDocument({ type: 'Tax Invoice' } as any, 'idem-key-xyz');
      assert.strictEqual((invRes as any).success, true);
      assert.strictEqual(idempotentPostCalls, 2, 'POST with idempotencyKey should safely retry 503');
    } finally {
      globalThis.fetch = realFetch;
    }
    void retryCounter;
    void nonIdempotentPostAttempts;
  });
});
