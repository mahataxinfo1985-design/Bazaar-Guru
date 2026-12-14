import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApp } from '../server';
import { HsnRepository } from '../server/hsn/hsnRepository';
import { MembershipResolver } from '../server/auth/authMiddleware';
import {
  hasPermission,
  assertPermission,
  AuthorizationError,
  normalizeBusinessRole,
  canManageRole,
  CANONICAL_ROLES,
} from '../src/services/auth/rbacService';
import {
  resolveActiveBusinessContext,
  BusinessResolutionError,
  clearBusinessIdCache,
} from '../src/lib/db';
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

/**
 * Minimal deterministic mock Supabase client for testing business resolution invariants
 * cleanly without relying on a live remote database.
 */
function buildMockSupabaseClient(opts: {
  profileRow?: { active_business_id?: string | null } | null;
  profileError?: { code?: string; message: string } | null;
  memberships?: Array<{ business_id: string; role: string; is_active: boolean; revoked_at?: string | null }>;
  membershipError?: { code?: string; message: string } | null;
  onInsertAttempt?: (table: string) => void;
}) {
  return {
    from(table: string) {
      const filters: Record<string, any> = {};
      const chain: any = {
        select() {
          return chain;
        },
        eq(col: string, val: any) {
          filters[col] = val;
          return chain;
        },
        limit() {
          return chain;
        },
        insert() {
          opts.onInsertAttempt?.(table);
          return Promise.resolve({ data: null, error: null });
        },
        async maybeSingle() {
          if (table === 'profiles') {
            if (opts.profileError) return { data: null, error: opts.profileError };
            return { data: opts.profileRow ?? null, error: null };
          }
          if (table === 'business_members') {
            if (opts.membershipError) return { data: null, error: opts.membershipError };
            const found = (opts.memberships || []).find(
              (m) =>
                (!filters.business_id || m.business_id === filters.business_id) &&
                (!filters.user_id || filters.user_id !== '__unknown__')
            );
            return { data: found || null, error: null };
          }
          return { data: null, error: null };
        },
        then(resolve: any) {
          if (table === 'business_members') {
            if (opts.membershipError) {
              return Promise.resolve({ data: null, error: opts.membershipError }).then(resolve);
            }
            const rows = (opts.memberships || []).filter((m) =>
              filters.is_active !== undefined ? m.is_active === filters.is_active : true
            );
            return Promise.resolve({ data: rows, error: null }).then(resolve);
          }
          return Promise.resolve({ data: [], error: null }).then(resolve);
        },
      };
      return chain;
    },
  };
}

describe('Phase 1: Security, Membership, Ownership & Backend RBAC Suite', () => {
  let tmpDir: string;
  let repo: HsnRepository;
  let server: http.Server;

  // Deterministic directory of users and their roles in biz_alpha / biz_beta
  const userDirectory: Record<
    string,
    { id: string; email: string; memberships: Record<string, { role: BusinessRole; isActive: boolean; revokedAt?: string }> }
  > = {
    jwt_owner_a: {
      id: 'user_owner_a',
      email: 'owner@alpha.in',
      memberships: { biz_alpha: { role: 'owner', isActive: true } },
    },
    jwt_admin_a: {
      id: 'user_admin_a',
      email: 'admin@alpha.in',
      memberships: { biz_alpha: { role: 'admin', isActive: true } },
    },
    jwt_accountant_a: {
      id: 'user_accountant_a',
      email: 'ca@alpha.in',
      memberships: { biz_alpha: { role: 'accountant', isActive: true } },
    },
    jwt_sales_a: {
      id: 'user_sales_a',
      email: 'sales@alpha.in',
      memberships: { biz_alpha: { role: 'sales_staff', isActive: true } },
    },
    jwt_inventory_a: {
      id: 'user_inventory_a',
      email: 'inv@alpha.in',
      memberships: { biz_alpha: { role: 'inventory_manager', isActive: true } },
    },
    jwt_viewer_a: {
      id: 'user_viewer_a',
      email: 'viewer@alpha.in',
      memberships: { biz_alpha: { role: 'viewer', isActive: true } },
    },
    jwt_revoked_a: {
      id: 'user_revoked_a',
      email: 'revoked@alpha.in',
      memberships: { biz_alpha: { role: 'admin', isActive: false, revokedAt: '2026-12-01T00:00:00Z' } },
    },
    jwt_outsider_b: {
      id: 'user_outsider_b',
      email: 'owner@beta.in',
      memberships: { biz_beta: { role: 'owner', isActive: true } },
    },
    jwt_no_biz: {
      id: 'user_no_biz',
      email: 'unassigned@test.in',
      memberships: {},
    },
  };

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-phase1-sec-'));
    repo = new HsnRepository(path.join(tmpDir, 'hsn.db'));
    repo.upsertBatch([
      {
        code: '8471',
        codeType: 'HSN',
        chapter: '84',
        heading: '8471',
        subheading: null,
        tariffItem: null,
        description: 'Automatic data processing machines',
        parentCode: '84',
        effectiveFrom: '2017-07-01',
        effectiveTo: null,
        isActive: true,
        source: 'Test',
        datasetVersion: 'v1',
      },
      {
        code: '998313',
        codeType: 'SAC',
        chapter: '99',
        heading: '9983',
        subheading: '998313',
        tariffItem: null,
        description: 'IT consulting services',
        parentCode: '99',
        effectiveFrom: '2017-07-01',
        effectiveTo: null,
        isActive: true,
        source: 'Test',
        datasetVersion: 'v1',
      },
    ]);

    const membershipResolver: MembershipResolver = async (userId, requestedBizId) => {
      if (!requestedBizId) {
        return { found: false, reason: 'MISSING_BUSINESS_CONTEXT' };
      }
      const userEntry = Object.values(userDirectory).find((u) => u.id === userId);
      const mem = userEntry?.memberships[requestedBizId];
      if (!mem) return { found: false, reason: 'NOT_FOUND' };
      if (!mem.isActive || mem.revokedAt) return { found: false, reason: 'REVOKED' };
      return { found: true, businessId: requestedBizId, role: mem.role, isActive: true };
    };

    const app = createApp({
      hsnRepo: repo,
      tokenVerifier: async (token) => {
        if (token === 'expired_jwt') return null;
        const entry = userDirectory[token];
        return entry ? { id: entry.id, email: entry.email } : null;
      },
      membershipResolver,
    });

    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
  });

  after(() => {
    server.close();
    repo.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    clearBusinessIdCache();
  });

  // =========================================================================
  // 1. AUTHENTICATION REJECTION
  // =========================================================================
  describe('1. Authentication & Session Enforcement', () => {
    it('rejects unauthenticated, empty, invalid, and expired JWTs with 401', async () => {
      const noHeader = await apiCall(server, 'POST', '/api/products', { name: 'Laptop', hsnCode: '8471' });
      assert.strictEqual(noHeader.status, 401);

      const emptyToken = await apiCall(server, 'POST', '/api/products', { name: 'Laptop' }, { Authorization: 'Bearer   ' });
      assert.strictEqual(emptyToken.status, 401);

      const expired = await apiCall(
        server,
        'POST',
        '/api/products',
        { name: 'Laptop', hsnCode: '8471' },
        { Authorization: 'Bearer expired_jwt', 'x-business-id': 'biz_alpha' }
      );
      assert.strictEqual(expired.status, 401);
      assert.strictEqual(expired.json.code, 'INVALID_SESSION');
    });
  });

  // =========================================================================
  // 2. TENANT MEMBERSHIP & CROSS-BUSINESS ISOLATION
  // =========================================================================
  describe('2. Tenant Membership, Revocation & Spoofing Protection', () => {
    it('denies missing business context and never falls back to userId as businessId', async () => {
      // Sending x-business-id equal to user's own ID must FAIL when user is not a member of a business with that UUID
      const spoofUserIdAsBiz = await apiCall(
        server,
        'POST',
        '/api/invoices',
        { partyId: 'p1', date: '2026-06-01', items: [{ name: 'PC', hsnCode: '8471', qty: 1, unitPrice: 100 }] },
        { Authorization: 'Bearer jwt_owner_a', 'x-business-id': 'user_owner_a' }
      );
      assert.strictEqual(spoofUserIdAsBiz.status, 403);
      assert.strictEqual(spoofUserIdAsBiz.json.code, 'TENANT_FORBIDDEN');

      // Omitting x-business-id when no active_business_id exists must return 403 BUSINESS_CONTEXT_REQUIRED
      const missingContext = await apiCall(
        server,
        'GET',
        '/api/workspace/snapshot',
        undefined,
        { Authorization: 'Bearer jwt_no_biz' }
      );
      assert.strictEqual(missingContext.status, 403);
      assert.strictEqual(missingContext.json.code, 'BUSINESS_CONTEXT_REQUIRED');
    });

    it('rejects cross-tenant access, header/body mismatch, and revoked members immediately', async () => {
      // User B (owner of biz_beta) trying to read or mutate biz_alpha
      const crossRead = await apiCall(
        server,
        'GET',
        '/api/workspace/snapshot',
        undefined,
        { Authorization: 'Bearer jwt_outsider_b', 'x-business-id': 'biz_alpha' }
      );
      assert.strictEqual(crossRead.status, 403);

      const crossWrite = await apiCall(
        server,
        'POST',
        '/api/products',
        { name: 'Hijack', hsnCode: '8471', unitPrice: 100 },
        { Authorization: 'Bearer jwt_outsider_b', 'x-business-id': 'biz_alpha' }
      );
      assert.strictEqual(crossWrite.status, 403);

      // Conflicting header and body businessId -> 400 BUSINESS_CONTEXT_CONFLICT
      const conflictRes = await apiCall(
        server,
        'POST',
        '/api/products',
        { name: 'Laptop', hsnCode: '8471', unitPrice: 100, businessId: 'biz_beta' },
        { Authorization: 'Bearer jwt_owner_a', 'x-business-id': 'biz_alpha' }
      );
      assert.strictEqual(conflictRes.status, 400);
      assert.strictEqual(conflictRes.json.code, 'BUSINESS_CONTEXT_CONFLICT');

      // Revoked admin immediately blocked
      const revoked = await apiCall(
        server,
        'POST',
        '/api/products',
        { name: 'Laptop', hsnCode: '8471', unitPrice: 100 },
        { Authorization: 'Bearer jwt_revoked_a', 'x-business-id': 'biz_alpha' }
      );
      assert.strictEqual(revoked.status, 403);
      assert.strictEqual(revoked.json.code, 'MEMBERSHIP_REVOKED');
    });
  });

  // =========================================================================
  // 3. BACKEND RBAC ENFORCEMENT PER ROLE
  // =========================================================================
  describe('3. Backend Role-Based Access Control (Express Routes)', () => {
    const validInvoice = {
      partyId: 'p1',
      date: '2026-06-01',
      items: [{ name: 'Server', hsnCode: '8471', qty: 1, unitPrice: 50000, gstRate: 18 }],
    };
    const validProduct = { name: 'Laptop', itemType: 'goods', hsnCode: '8471', unitPrice: 50000 };

    it('permits owner and admin operational writes and settings inspection while blocking self-escalation', async () => {
      const ownerProduct = await apiCall(
        server,
        'POST',
        '/api/products',
        validProduct,
        { Authorization: 'Bearer jwt_owner_a', 'x-business-id': 'biz_alpha' }
      );
      assert.strictEqual(ownerProduct.status, 201);

      const adminInvoice = await apiCall(
        server,
        'POST',
        '/api/invoices',
        validInvoice,
        { Authorization: 'Bearer jwt_admin_a', 'x-business-id': 'biz_alpha' }
      );
      assert.strictEqual(adminInvoice.status, 201);

      // Even if a request body tries to forge role='owner', backend resolves role strictly from verified membership
      assert.strictEqual(canManageRole('admin', 'owner', false), false);
      assert.strictEqual(canManageRole('admin', 'admin', false), false);
      assert.strictEqual(canManageRole('admin', 'sales_staff', false), true);
      assert.strictEqual(canManageRole('owner', 'admin', true), false); // Cannot target self
    });

    it('blocks viewer from creating invoices, editing inventory, writing snapshots, or reading audits', async () => {
      const h = { Authorization: 'Bearer jwt_viewer_a', 'x-business-id': 'biz_alpha' };

      const vInv = await apiCall(server, 'POST', '/api/invoices', validInvoice, h);
      assert.strictEqual(vInv.status, 403);
      assert.strictEqual(vInv.json.code, 'PERMISSION_DENIED');

      const vProd = await apiCall(server, 'POST', '/api/products', validProduct, h);
      assert.strictEqual(vProd.status, 403);

      const vSnap = await apiCall(server, 'PUT', '/api/workspace/snapshot', { data: { foo: 1 } }, h);
      assert.strictEqual(vSnap.status, 403);

      const vAudit = await apiCall(server, 'GET', '/api/audit-events', undefined, h);
      assert.strictEqual(vAudit.status, 403);

      const vImport = await apiCall(server, 'POST', '/api/backup/vyb/import', { contentBase64: 'QQ==' }, h);
      assert.strictEqual(vImport.status, 403);
    });

    it('restricts sales_staff, inventory_manager, and accountant strictly to authorized scopes', async () => {
      // sales_staff can create sales invoice, blocked from purchase bill, product master edit, audit logs, and backup import
      const salesHeaders = { Authorization: 'Bearer jwt_sales_a', 'x-business-id': 'biz_alpha' };
      assert.strictEqual((await apiCall(server, 'POST', '/api/invoices', validInvoice, salesHeaders)).status, 201);
      assert.strictEqual((await apiCall(server, 'POST', '/api/purchases', validInvoice, salesHeaders)).status, 403);
      assert.strictEqual((await apiCall(server, 'POST', '/api/products', validProduct, salesHeaders)).status, 403);
      assert.strictEqual((await apiCall(server, 'GET', '/api/audit-events', undefined, salesHeaders)).status, 403);
      assert.strictEqual((await apiCall(server, 'POST', '/api/backup/vyb/import', { contentBase64: 'QQ==' }, salesHeaders)).status, 403);

      // inventory_manager can create/edit products, blocked from sales invoices and settings backup import
      const invHeaders = { Authorization: 'Bearer jwt_inventory_a', 'x-business-id': 'biz_alpha' };
      assert.strictEqual((await apiCall(server, 'POST', '/api/products', validProduct, invHeaders)).status, 201);
      assert.strictEqual((await apiCall(server, 'POST', '/api/invoices', validInvoice, invHeaders)).status, 403);
      assert.strictEqual((await apiCall(server, 'POST', '/api/backup/vyb/import', { contentBase64: 'QQ==' }, invHeaders)).status, 403);

      // accountant cannot run backup import or product master creation or team administration
      const accHeaders = { Authorization: 'Bearer jwt_accountant_a', 'x-business-id': 'biz_alpha' };
      assert.strictEqual((await apiCall(server, 'POST', '/api/backup/vyb/import', { contentBase64: 'QQ==' }, accHeaders)).status, 403);
      assert.strictEqual((await apiCall(server, 'POST', '/api/products', validProduct, accHeaders)).status, 403);
      assert.strictEqual(hasPermission('accountant', 'manage_users', 'team'), false);
      assert.strictEqual(hasPermission('accountant', 'manage_settings', 'settings'), false);
    });

    it('rejects audit updates/deletes cleanly and blocks unprivileged audit modifications in RBAC', async () => {
      const ownerHeaders = { Authorization: 'Bearer jwt_owner_a', 'x-business-id': 'biz_alpha' };
      const putAudit = await apiCall(server, 'PUT', '/api/audit-events/audit_1', { action: 'TAMPER' }, ownerHeaders);
      assert.strictEqual(putAudit.status, 405);
      assert.strictEqual(putAudit.json.code, 'AUDIT_IMMUTABLE');

      const delAudit = await apiCall(server, 'DELETE', '/api/audit-events/audit_1', undefined, ownerHeaders);
      assert.strictEqual(delAudit.status, 405);

      // Canonical registry denies audit edit/delete even for owner
      assert.strictEqual(hasPermission('owner', 'edit', 'audit'), false);
      assert.strictEqual(hasPermission('owner', 'delete_draft', 'audit'), false);
      assert.throws(() => assertPermission('owner', 'cancel', 'audit'), AuthorizationError);
    });
  });

  // =========================================================================
  // 4. CANONICAL ROLE NORMALIZATION & OWNERSHIP INVARIANTS
  // =========================================================================
  describe('4. Canonical Roles & Business Ownership Resolution Invariants', () => {
    it('maps legacy roles safely and fails closed on unknown roles', () => {
      assert.strictEqual(CANONICAL_ROLES.length, 9);
      assert.strictEqual(normalizeBusinessRole('salesperson'), 'sales_staff');
      assert.strictEqual(normalizeBusinessRole('ADMINISTRATOR'), 'admin');
      assert.strictEqual(normalizeBusinessRole('super_hacker'), null);
      assert.strictEqual(normalizeBusinessRole(''), null);
    });

    it('rejects invalid active_business_id without fallback or business auto-creation', async () => {
      clearBusinessIdCache();
      let insertedTable: string | null = null;
      const mockClient = buildMockSupabaseClient({
        profileRow: { active_business_id: 'guessed_other_biz_uuid' },
        memberships: [{ business_id: 'legit_biz_uuid', role: 'owner', is_active: true }],
        onInsertAttempt: (t) => {
          insertedTable = t;
        },
      });

      await assert.rejects(
        () => resolveActiveBusinessContext('user_123', mockClient),
        (err: any) => err instanceof BusinessResolutionError && err.code === 'INVALID_ACTIVE_BUSINESS'
      );
      assert.strictEqual(insertedTable, null, 'Must never create business automatically on invalid pointer');
    });

    it('rejects missing membership and DB schema errors without userId fallback or auto-creation', async () => {
      clearBusinessIdCache();
      let insertedTable: string | null = null;

      // Zero memberships
      const emptyClient = buildMockSupabaseClient({
        profileRow: { active_business_id: null },
        memberships: [],
        onInsertAttempt: (t) => {
          insertedTable = t;
        },
      });
      await assert.rejects(
        () => resolveActiveBusinessContext('user_zero_mem', emptyClient),
        (err: any) => err instanceof BusinessResolutionError && err.code === 'NO_ACTIVE_MEMBERSHIP'
      );
      assert.strictEqual(insertedTable, null);

      // Schema not ready (PGRST205)
      const schemaErrClient = buildMockSupabaseClient({
        profileError: { code: 'PGRST205', message: "Could not find the table 'public.profiles'" },
        onInsertAttempt: (t) => {
          insertedTable = t;
        },
      });
      await assert.rejects(
        () => resolveActiveBusinessContext('user_schema_err', schemaErrClient),
        (err: any) => err instanceof BusinessResolutionError && err.code === 'SCHEMA_NOT_READY'
      );
      assert.strictEqual(insertedTable, null);

      // Multiple unselected memberships -> must NOT arbitrarily pick first one
      const multiClient = buildMockSupabaseClient({
        profileRow: { active_business_id: null },
        memberships: [
          { business_id: 'biz_one', role: 'owner', is_active: true },
          { business_id: 'biz_two', role: 'accountant', is_active: true },
        ],
      });
      await assert.rejects(
        () => resolveActiveBusinessContext('user_multi', multiClient),
        (err: any) => err instanceof BusinessResolutionError && err.code === 'MULTIPLE_MEMBERSHIPS_UNSELECTED'
      );
    });
  });

  // =========================================================================
  // 5. SQL MIGRATION SECURITY REGRESSION VERIFICATION
  // =========================================================================
  describe('5. Hardened SQL Migration Security Checks', () => {
    it('ensures dangerous self-join, viewer-update, userId-fallback, and mutable audit SQL patterns are eliminated', () => {
      const m2 = fs.readFileSync(
        path.resolve(process.cwd(), 'supabase/migrations/2026121402_phase1_security_definer_helpers_and_membership_rls.sql'),
        'utf8'
      );
      const m3 = fs.readFileSync(
        path.resolve(process.cwd(), 'supabase/migrations/2026121403_phase1_business_ownership_and_provisioning.sql'),
        'utf8'
      );
      const m4 = fs.readFileSync(
        path.resolve(process.cwd(), 'supabase/migrations/2026121404_phase1_tenant_and_audit_rls.sql'),
        'utf8'
      );
      const master = fs.readFileSync(path.resolve(process.cwd(), 'supabase/all_migrations.sql'), 'utf8');

      const stripSqlComments = (sql: string) =>
        sql
          .split(/\r?\n/)
          .filter((line) => !line.trimStart().startsWith('--'))
          .join('\n');
      const m2Code = stripSqlComments(m2);
      const m4Code = stripSqlComments(m4);
      const masterCode = stripSqlComments(master);

      // Ensure vulnerable self-join WITH CHECK is nowhere active
      assert.strictEqual(m2Code.includes('WITH CHECK (user_id = auth.uid()'), false);
      assert.strictEqual(masterCode.includes('WITH CHECK (user_id = auth.uid()'), false);
      assert.ok(m2.includes('SET search_path = public, auth'));
      assert.ok(m2.includes('REVOKE ALL ON FUNCTION public.is_business_member'));

      // Ensure businesses_update restricts to owner/admin
      assert.ok(m3.includes("public.has_business_role(id, ARRAY['owner', 'admin'])"));
      assert.ok(m3.includes('guard_businesses_owner_change'));
      assert.ok(m3.includes('validate_profile_active_business'));

      // Ensure audit_events revokes UPDATE/DELETE and has no OR business_id = auth.uid() bypass
      assert.ok(m4.includes('REVOKE UPDATE, DELETE, TRUNCATE ON public.audit_events FROM anon, authenticated'));
      assert.strictEqual(m4Code.includes('OR business_id = auth.uid()'), false);
      assert.strictEqual(masterCode.includes('OR business_id = auth.uid()'), false);
    });
  });
});
