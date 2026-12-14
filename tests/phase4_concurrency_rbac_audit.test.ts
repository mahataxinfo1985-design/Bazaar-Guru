import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createApp } from '../server';
import { MembershipResolver, TokenVerifier } from '../server/auth/authMiddleware';
import { BusinessDirectoryStore, UserBusinessSummary } from '../server/routes/businessRoutes';
import {
  ConcurrencyError,
  ConcurrencyStore,
  DocSequenceCode,
  IdempotencyRecord,
  SequenceRuleRecord,
  computeIndianFY,
  computeObjectDiff,
  formatSequenceNumber,
} from '../server/services/concurrencyService';
import { canAccessNavigationTab } from '../src/context/PermissionContext';
import { BusinessRole } from '../src/types/workspace';

class InMemoryConcurrencyStore implements ConcurrencyStore {
  public sequences = new Map<string, SequenceRuleRecord>();
  public idempotencies = new Map<string, IdempotencyRecord>();
  private lockQueue: Promise<any> = Promise.resolve();

  private withMutex<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lockQueue.then(fn, fn);
    this.lockQueue = run.catch(() => {});
    return run;
  }

  async allocateNextSequence(businessId: string, docType: DocSequenceCode, dateStr?: string) {
    return this.withMutex(async () => {
      await new Promise((r) => setTimeout(r, 2)); // force async interleaving across Promise.all callers
      const fy = computeIndianFY(dateStr);
      const key = `${businessId}::${docType}::${fy}`;
      let rule = this.sequences.get(key);
      if (!rule) {
        rule = {
          id: `seq_${docType}_${fy}`,
          businessId,
          docType,
          financialYear: fy,
          prefix: docType,
          suffix: '',
          separator: '-',
          padding: 4,
          currentNumber: 0,
        };
      }
      const next = rule.currentNumber + 1;
      rule = { ...rule, currentNumber: next };
      this.sequences.set(key, rule);
      return {
        formattedNumber: formatSequenceNumber(rule, next),
        sequenceNumber: next,
        financialYear: fy,
      };
    });
  }

  async listSequences(businessId: string): Promise<SequenceRuleRecord[]> {
    return Array.from(this.sequences.values()).filter((s) => s.businessId === businessId);
  }

  async updateSequenceRule(
    businessId: string,
    docType: DocSequenceCode,
    financialYear: string,
    patch: Partial<Pick<SequenceRuleRecord, 'prefix' | 'suffix' | 'separator' | 'padding' | 'currentNumber'>>
  ): Promise<SequenceRuleRecord> {
    const key = `${businessId}::${docType}::${financialYear}`;
    const existing = this.sequences.get(key);
    if (existing && patch.currentNumber !== undefined && patch.currentNumber < existing.currentNumber) {
      throw new ConcurrencyError(
        `Cannot rewind sequence below ${existing.currentNumber}`,
        'SEQUENCE_REWIND_FORBIDDEN',
        409
      );
    }
    const updated: SequenceRuleRecord = {
      id: existing?.id || `seq_${docType}_${financialYear}`,
      businessId,
      docType,
      financialYear,
      prefix: patch.prefix ?? existing?.prefix ?? docType,
      suffix: patch.suffix ?? existing?.suffix ?? '',
      separator: patch.separator ?? existing?.separator ?? '-',
      padding: patch.padding ?? existing?.padding ?? 4,
      currentNumber: patch.currentNumber ?? existing?.currentNumber ?? 0,
    };
    this.sequences.set(key, updated);
    return updated;
  }

  async getIdempotencyRecord(businessId: string, key: string) {
    return this.idempotencies.get(`${businessId}::${key}`) || null;
  }

  async saveIdempotencyRecord(record: IdempotencyRecord) {
    this.idempotencies.set(`${record.businessId}::${record.idempotencyKey}`, record);
  }
}

class InMemoryOwnershipBusinessStore implements BusinessDirectoryStore {
  public ownerByBiz = new Map<string, string>([['11111111-1111-4111-8111-111111111111', 'u-owner']]);
  public activeMembers = new Map<string, Set<string>>([
    ['11111111-1111-4111-8111-111111111111', new Set(['u-owner', 'u-sales'])],
  ]);
  async listUserBusinesses(): Promise<UserBusinessSummary[]> {
    return [];
  }
  async createBusiness(): Promise<UserBusinessSummary> {
    throw new Error('Not used');
  }
  async switchActiveBusiness(): Promise<UserBusinessSummary | null> {
    return null;
  }
  async transferOwnership(businessId: string, currentOwnerId: string, newOwnerUserId: string) {
    if (this.ownerByBiz.get(businessId) !== currentOwnerId) {
      throw new Error('PERMISSION_DENIED: Only current owner can transfer.');
    }
    if (!this.activeMembers.get(businessId)?.has(newOwnerUserId)) {
      throw new Error('TARGET_NOT_ACTIVE_MEMBER: New owner must be active member.');
    }
    this.ownerByBiz.set(businessId, newOwnerUserId);
    return { businessId, newOwnerUserId };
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

describe('Phase 4: Concurrent Operations, Atomic Sequences, Frontend RBAC & Audit Trail', () => {
  const BIZ = '11111111-1111-4111-8111-111111111111';

  it('Enforces role-based tab navigation access across all 9 canonical business roles', () => {
    // Sales staff: sales & customers allowed, accounting & settings blocked
    assert.strictEqual(canAccessNavigationTab('sales_staff', 'sales'), true);
    assert.strictEqual(canAccessNavigationTab('sales_staff', 'parties'), true);
    assert.strictEqual(canAccessNavigationTab('sales_staff', 'accounting'), false);
    assert.strictEqual(canAccessNavigationTab('sales_staff', 'settings'), false);
    assert.strictEqual(canAccessNavigationTab('sales_staff', 'reports'), false);

    // Inventory manager: inventory & reports allowed, banking & sales-create blocked
    assert.strictEqual(canAccessNavigationTab('inventory_manager', 'items'), true);
    assert.strictEqual(canAccessNavigationTab('inventory_manager', 'reports'), true);
    assert.strictEqual(canAccessNavigationTab('inventory_manager', 'banking'), false);
    assert.strictEqual(canAccessNavigationTab('inventory_manager', 'sales-create'), false);

    // Viewer: read-only views allowed, creation & settings blocked
    assert.strictEqual(canAccessNavigationTab('viewer', 'dashboard'), true);
    assert.strictEqual(canAccessNavigationTab('viewer', 'sales'), true);
    assert.strictEqual(canAccessNavigationTab('viewer', 'sales-create'), false);
    assert.strictEqual(canAccessNavigationTab('viewer', 'settings'), false);

    // Owner & Admin have full navigation access
    assert.strictEqual(canAccessNavigationTab('owner', 'settings'), true);
    assert.strictEqual(canAccessNavigationTab('admin', 'accounting'), true);
  });

  it('Computes structured before/after audit diffs ignoring timestamp noise', () => {
    const diff = computeObjectDiff(
      { name: 'Old Name', creditLimit: 50000, updatedAt: '2026-01-01' },
      { name: 'New Name', creditLimit: 75000, updatedAt: '2026-01-02' }
    );
    assert.deepStrictEqual(diff, {
      name: { before: 'Old Name', after: 'New Name' },
      creditLimit: { before: 50000, after: 75000 },
    });
  });

  describe('HTTP Concurrent Numbering, Optimistic Locks, Idempotency & Ownership Transfer', () => {
    let server: http.Server;
    let concurrencyStore: InMemoryConcurrencyStore;
    let bizStore: InMemoryOwnershipBusinessStore;

    before(async () => {
      concurrencyStore = new InMemoryConcurrencyStore();
      bizStore = new InMemoryOwnershipBusinessStore();

      const mockHsnRepo: any = {
        validateCode: (code: string) => ({ valid: true, code, codeType: 'HSN', description: 'Rubber goods' }),
        validateHSNCode: (code: string) => ({ valid: true, code, codeType: 'HSN', description: 'Rubber goods' }),
        validateSACCode: (code: string) => ({ valid: true, code, codeType: 'SAC', description: 'Services' }),
      };

      const tokenVerifier: TokenVerifier = async (token) => {
        if (token === 'owner') return { id: 'u-owner', email: 'owner@bg.in' };
        if (token === 'sales') return { id: 'u-sales', email: 'sales@bg.in' };
        if (token === 'viewer') return { id: 'u-viewer', email: 'viewer@bg.in' };
        return null;
      };
      const membershipResolver: MembershipResolver = async (userId, bizId) => {
        if (bizId !== BIZ) return { found: false, reason: 'NOT_FOUND' };
        if (userId === 'u-owner') return { found: true, businessId: BIZ, role: 'owner' as BusinessRole, isActive: true };
        if (userId === 'u-sales') return { found: true, businessId: BIZ, role: 'sales_staff' as BusinessRole, isActive: true };
        if (userId === 'u-viewer') return { found: true, businessId: BIZ, role: 'viewer' as BusinessRole, isActive: true };
        return { found: false, reason: 'NOT_FOUND' };
      };

      const app = createApp({
        hsnRepo: mockHsnRepo,
        tokenVerifier,
        membershipResolver,
        concurrencyStore,
        businessStore: bizStore,
      });
      await new Promise<void>((resolve) => {
        server = app.listen(0, '127.0.0.1', () => resolve());
      });
    });

    after(async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it('Allocates 20 parallel sequence numbers with zero duplicates & separates FY series', async () => {
      const parallelCalls = Array.from({ length: 20 }, () =>
        apiCall(
          server,
          'POST',
          '/api/sequences/next',
          { docType: 'INV', date: '2026-06-15' },
          { Authorization: 'Bearer sales', 'x-business-id': BIZ }
        )
      );
      const responses = await Promise.all(parallelCalls);
      assert.ok(responses.every((r) => r.status === 201));

      const allocatedNumbers = responses.map((r) => r.json.formattedNumber);
      const uniqueNumbers = new Set(allocatedNumbers);
      assert.strictEqual(uniqueNumbers.size, 20, '20 concurrent sequence calls must produce 20 unique invoice numbers');
      assert.ok(allocatedNumbers[0].includes('2026-27'));

      // Prior Indian FY uses independent sequence counter
      const lastFy = await apiCall(
        server,
        'POST',
        '/api/sequences/next',
        { docType: 'INV', date: '2026-03-31' },
        { Authorization: 'Bearer sales', 'x-business-id': BIZ }
      );
      assert.strictEqual(lastFy.status, 201);
      assert.strictEqual(lastFy.json.financialYear, '2025-26');
      assert.strictEqual(lastFy.json.sequenceNumber, 1);

      // Viewer cannot allocate sequence (403); sales_staff cannot configure sequence prefix (403)
      const viewerSeq = await apiCall(
        server,
        'POST',
        '/api/sequences/next',
        { docType: 'INV' },
        { Authorization: 'Bearer viewer', 'x-business-id': BIZ }
      );
      assert.strictEqual(viewerSeq.status, 403);

      const salesConfig = await apiCall(
        server,
        'PUT',
        '/api/sequences/INV',
        { prefix: 'GSTINV' },
        { Authorization: 'Bearer sales', 'x-business-id': BIZ }
      );
      assert.strictEqual(salesConfig.status, 403);

      // Sequence rewind below current 20 is rejected cleanly (409)
      const ownerRewind = await apiCall(
        server,
        'PUT',
        '/api/sequences/INV',
        { financialYear: '2026-27', currentNumber: 5 },
        { Authorization: 'Bearer owner', 'x-business-id': BIZ }
      );
      assert.strictEqual(ownerRewind.status, 409);
    });

    it('Rejects stale expectedVersion edits (409) & replays Idempotency-Key safely', async () => {
      const payload = {
        partyId: 'pty_1',
        date: '2026-06-20',
        expectedVersion: 1,
        currentVersion: 2,
        items: [{ name: 'Rubber Sheet', itemType: 'goods', hsnCode: '4008', qty: 2, unitPrice: 100 }],
      };

      const staleRes = await apiCall(server, 'POST', '/api/invoices', payload, {
        Authorization: 'Bearer sales',
        'x-business-id': BIZ,
      });
      assert.strictEqual(staleRes.status, 409);
      assert.strictEqual(staleRes.json.code, 'CONFLICT_STALE_VERSION');

      // Idempotency key replay
      const validPayload = { ...payload, expectedVersion: 2, currentVersion: 2 };
      const first = await apiCall(server, 'POST', '/api/invoices', validPayload, {
        Authorization: 'Bearer sales',
        'x-business-id': BIZ,
        'Idempotency-Key': 'idem-key-123',
      });
      assert.strictEqual(first.status, 201);
      assert.strictEqual(first.json.idempotentReplay, undefined);

      const replay = await apiCall(server, 'POST', '/api/invoices', validPayload, {
        Authorization: 'Bearer sales',
        'x-business-id': BIZ,
        'Idempotency-Key': 'idem-key-123',
      });
      assert.strictEqual(replay.status, 201);
      assert.strictEqual(replay.json.idempotentReplay, true);
    });

    it('Enforces business ownership transfer rules (owner only, active target member)', async () => {
      // Non-owner cannot transfer ownership
      const nonOwner = await apiCall(
        server,
        'POST',
        `/api/businesses/${BIZ}/transfer-ownership`,
        { newOwnerUserId: 'u-sales' },
        { Authorization: 'Bearer sales' }
      );
      assert.strictEqual(nonOwner.status, 403);

      // Non-member target cannot receive ownership
      const nonMember = await apiCall(
        server,
        'POST',
        `/api/businesses/${BIZ}/transfer-ownership`,
        { newOwnerUserId: 'u-stranger' },
        { Authorization: 'Bearer owner' }
      );
      assert.strictEqual(nonMember.status, 409);

      // Owner transfers to active team member
      const ok = await apiCall(
        server,
        'POST',
        `/api/businesses/${BIZ}/transfer-ownership`,
        { newOwnerUserId: 'u-sales' },
        { Authorization: 'Bearer owner' }
      );
      assert.strictEqual(ok.status, 200);
      assert.strictEqual(ok.json.newOwnerUserId, 'u-sales');
    });
  });

  it('Phase 4 SQL migration provisions atomic numbering RPC, version bumps, idempotency & audit triggers', () => {
    const sql = fs.readFileSync(
      path.resolve('supabase/migrations/20261215025_phase4_concurrency_numbering_and_audit.sql'),
      'utf8'
    );
    assert.ok(sql.includes('document_number_sequences'));
    assert.ok(sql.includes('next_document_number'));
    assert.ok(sql.includes('FOR UPDATE'));
    assert.ok(sql.includes('bump_record_version'));
    assert.ok(sql.includes('create_invoice_atomic'));
    assert.ok(sql.includes('transfer_business_ownership'));
    assert.ok(sql.includes('audit_business_membership_changes'));
  });
});
