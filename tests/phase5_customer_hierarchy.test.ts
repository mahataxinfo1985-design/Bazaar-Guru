import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createApp } from '../server';
import { MembershipResolver, TokenVerifier } from '../server/auth/authMiddleware';
import {
  CustomerHierarchyService,
  CustomerHierarchyStore,
  validateGstinFormat,
} from '../server/services/customerHierarchyService';
import {
  CustomerBranch,
  CustomerGroup,
  CustomerGroupMember,
  HierarchicalParty,
  PartyContact,
  PartyGstRegistration,
} from '../src/types/hierarchy';
import { BusinessRole } from '../src/types/workspace';

class InMemoryCustomerHierarchyStore implements CustomerHierarchyStore {
  public parties = new Map<string, HierarchicalParty>();
  public groups = new Map<string, CustomerGroup>();
  public groupMembers: CustomerGroupMember[] = [];
  public branches = new Map<string, CustomerBranch>();
  public gstRegs = new Map<string, PartyGstRegistration>();
  public contacts = new Map<string, PartyContact>();
  public partyInvoiceCounts = new Map<string, number>();
  public branchInvoiceCounts = new Map<string, number>();

  async listParties(businessId: string): Promise<HierarchicalParty[]> {
    return Array.from(this.parties.values()).filter((p) => p.businessId === businessId);
  }
  async getParty(businessId: string, partyId: string): Promise<HierarchicalParty | null> {
    const p = this.parties.get(partyId);
    return p && p.businessId === businessId ? { ...p } : null;
  }
  async createParty(businessId: string, party: HierarchicalParty): Promise<HierarchicalParty> {
    const saved = { ...party, businessId };
    this.parties.set(saved.id, saved);
    return { ...saved };
  }
  async updateParty(
    businessId: string,
    partyId: string,
    patch: Partial<HierarchicalParty>
  ): Promise<HierarchicalParty> {
    const existing = await this.getParty(businessId, partyId);
    if (!existing) throw new Error('Party not found');
    const updated: HierarchicalParty = { ...existing, ...patch, businessId };
    this.parties.set(partyId, updated);
    return { ...updated };
  }
  async deleteParty(businessId: string, partyId: string): Promise<void> {
    const p = await this.getParty(businessId, partyId);
    if (p) this.parties.delete(partyId);
  }
  async countPartyInvoices(businessId: string, partyId: string): Promise<number> {
    return this.partyInvoiceCounts.get(`${businessId}::${partyId}`) || 0;
  }
  async countBranchInvoices(businessId: string, branchId: string): Promise<number> {
    return this.branchInvoiceCounts.get(`${businessId}::${branchId}`) || 0;
  }

  async listGroups(businessId: string): Promise<CustomerGroup[]> {
    return Array.from(this.groups.values()).filter((g) => g.businessId === businessId);
  }
  async getGroup(businessId: string, groupId: string): Promise<CustomerGroup | null> {
    const g = this.groups.get(groupId);
    return g && g.businessId === businessId ? { ...g } : null;
  }
  async createGroup(businessId: string, group: CustomerGroup): Promise<CustomerGroup> {
    const saved = { ...group, businessId };
    this.groups.set(saved.id, saved);
    return { ...saved };
  }
  async updateGroup(
    businessId: string,
    groupId: string,
    patch: Partial<CustomerGroup>
  ): Promise<CustomerGroup> {
    const existing = await this.getGroup(businessId, groupId);
    if (!existing) throw new Error('Group not found');
    const updated = { ...existing, ...patch, businessId };
    this.groups.set(groupId, updated);
    return { ...updated };
  }

  async listGroupMembers(businessId: string): Promise<CustomerGroupMember[]> {
    return this.groupMembers.filter((m) => m.businessId === businessId);
  }
  async addGroupMember(
    businessId: string,
    groupId: string,
    partyId: string
  ): Promise<CustomerGroupMember> {
    const rec: CustomerGroupMember = {
      id: `cgm_${this.groupMembers.length + 1}`,
      businessId,
      groupId,
      partyId,
    };
    this.groupMembers.push(rec);
    return rec;
  }
  async removeGroupMember(businessId: string, groupId: string, partyId: string): Promise<void> {
    this.groupMembers = this.groupMembers.filter(
      (m) => !(m.businessId === businessId && m.groupId === groupId && m.partyId === partyId)
    );
  }

  async listBranches(businessId: string, partyId?: string): Promise<CustomerBranch[]> {
    return Array.from(this.branches.values()).filter(
      (b) => b.businessId === businessId && (!partyId || b.partyId === partyId)
    );
  }
  async getBranch(businessId: string, branchId: string): Promise<CustomerBranch | null> {
    const b = this.branches.get(branchId);
    return b && b.businessId === businessId ? { ...b } : null;
  }
  async createBranch(businessId: string, branch: CustomerBranch): Promise<CustomerBranch> {
    const saved = { ...branch, businessId };
    this.branches.set(saved.id, saved);
    return { ...saved };
  }
  async updateBranch(
    businessId: string,
    branchId: string,
    patch: Partial<CustomerBranch>
  ): Promise<CustomerBranch> {
    const existing = await this.getBranch(businessId, branchId);
    if (!existing) throw new Error('Branch not found');
    const updated = { ...existing, ...patch, businessId };
    this.branches.set(branchId, updated);
    return { ...updated };
  }

  async listGstRegistrations(
    businessId: string,
    partyId?: string
  ): Promise<PartyGstRegistration[]> {
    return Array.from(this.gstRegs.values()).filter(
      (r) => r.businessId === businessId && (!partyId || r.partyId === partyId)
    );
  }
  async findGstRegistrationByGstin(
    businessId: string,
    gstin: string
  ): Promise<PartyGstRegistration | null> {
    const norm = gstin.trim().toUpperCase();
    return (
      Array.from(this.gstRegs.values()).find(
        (r) => r.businessId === businessId && r.gstin.toUpperCase() === norm
      ) || null
    );
  }
  async getGstRegistration(
    businessId: string,
    regId: string
  ): Promise<PartyGstRegistration | null> {
    const r = this.gstRegs.get(regId);
    return r && r.businessId === businessId ? { ...r } : null;
  }
  async createGstRegistration(
    businessId: string,
    reg: PartyGstRegistration
  ): Promise<PartyGstRegistration> {
    const saved = { ...reg, businessId };
    this.gstRegs.set(saved.id, saved);
    return { ...saved };
  }
  async updateGstRegistration(
    businessId: string,
    regId: string,
    patch: Partial<PartyGstRegistration>
  ): Promise<PartyGstRegistration> {
    const existing = await this.getGstRegistration(businessId, regId);
    if (!existing) throw new Error('GST reg not found');
    const updated = { ...existing, ...patch, businessId };
    this.gstRegs.set(regId, updated);
    return { ...updated };
  }

  async listContacts(businessId: string, partyId?: string): Promise<PartyContact[]> {
    return Array.from(this.contacts.values()).filter(
      (c) => c.businessId === businessId && (!partyId || c.partyId === partyId)
    );
  }
  async getContact(businessId: string, contactId: string): Promise<PartyContact | null> {
    const c = this.contacts.get(contactId);
    return c && c.businessId === businessId ? { ...c } : null;
  }
  async createContact(businessId: string, contact: PartyContact): Promise<PartyContact> {
    const saved = { ...contact, businessId };
    this.contacts.set(saved.id, saved);
    return { ...saved };
  }
  async updateContact(
    businessId: string,
    contactId: string,
    patch: Partial<PartyContact>
  ): Promise<PartyContact> {
    const existing = await this.getContact(businessId, contactId);
    if (!existing) throw new Error('Contact not found');
    const updated = { ...existing, ...patch, businessId };
    this.contacts.set(contactId, updated);
    return { ...updated };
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

describe('Phase 5: Customer Hierarchy, Branches, Groups & Multi-GST Registrations', () => {
  const BIZ_A = '11111111-1111-4111-8111-111111111111';
  const BIZ_B = '22222222-2222-4222-8222-222222222222';

  it('Enforces max 1 parent level, anti-cycle, no self-parenting, and same-business parent constraints', async () => {
    const store = new InMemoryCustomerHierarchyStore();
    const svc = new CustomerHierarchyService(store);

    const parent = await svc.createCustomer(BIZ_A, {
      name: 'Reliance Industries Corporate',
      phone: '9820000001',
      state: 'Maharashtra',
      partyKind: 'parent_group',
      billingAddress: 'Maker Chambers, Mumbai',
    });

    const child = await svc.createCustomer(BIZ_A, {
      name: 'Reliance Retail West',
      phone: '9820000002',
      state: 'Maharashtra',
      parentPartyId: parent.id,
      billingAddress: 'Navi Mumbai',
    });

    assert.strictEqual(child.parentPartyId, parent.id);
    assert.strictEqual(child.partyKind, 'child_entity');

    // Reject self-parenting
    await assert.rejects(
      () => svc.assignParentCustomer(BIZ_A, parent.id, parent.id),
      (err: any) => err.code === 'HIERARCHY_SELF_PARENT'
    );

    // Reject > 1 parent level (cannot link grandchild beneath child)
    await assert.rejects(
      () =>
        svc.createCustomer(BIZ_A, {
          name: 'Reliance Fresh Store 12',
          phone: '9820000003',
          state: 'Maharashtra',
          parentPartyId: child.id,
          billingAddress: 'Thane',
        }),
      (err: any) => err.code === 'HIERARCHY_MAX_DEPTH'
    );

    // Reject assigning a parent to an entity that already has children (anti-cycle / 3-level guard)
    const otherTop = await svc.createCustomer(BIZ_A, {
      name: 'Other Top Holdings',
      phone: '9820000004',
      state: 'Delhi',
      billingAddress: 'Connaught Place',
    });
    await assert.rejects(
      () => svc.assignParentCustomer(BIZ_A, parent.id, otherTop.id),
      (err: any) => err.code === 'HIERARCHY_CYCLE_OR_DEPTH'
    );

    // Reject cross-business parent assignment
    await assert.rejects(
      () =>
        svc.createCustomer(BIZ_B, {
          name: 'Biz B Child Attempting Biz A Parent',
          phone: '9820000005',
          state: 'Gujarat',
          parentPartyId: parent.id,
          billingAddress: 'Ahmedabad',
        }),
      (err: any) => err.code === 'HIERARCHY_PARENT_NOT_FOUND'
    );
  });

  it('Manages independent Customer Groups without altering ownership or duplicates', async () => {
    const store = new InMemoryCustomerHierarchyStore();
    const svc = new CustomerHierarchyService(store);

    const cust = await svc.createCustomer(BIZ_A, {
      name: 'Apex Distributors',
      phone: '9811111111',
      state: 'Karnataka',
      billingAddress: 'Bengaluru',
    });
    const grp = await svc.createGroup(BIZ_A, { name: 'OEM Tier-1' });
    await assert.rejects(
      () => svc.createGroup(BIZ_A, { name: 'oem tier-1' }),
      (err: any) => err.code === 'DUPLICATE_GROUP'
    );

    const m1 = await svc.assignCustomerToGroup(BIZ_A, grp.id, cust.id);
    const m2 = await svc.assignCustomerToGroup(BIZ_A, grp.id, cust.id); // idempotent duplicate handling
    assert.strictEqual(m1.id, m2.id);

    const listed = await svc.listCustomers(BIZ_A, { groupId: grp.id });
    assert.strictEqual(listed.items.length, 1);
    assert.deepStrictEqual(listed.items[0].groupNames, ['OEM Tier-1']);
  });

  it('Supports physical Branches, Multiple GST Registrations, Contacts & honest non-gov verification flag', async () => {
    const store = new InMemoryCustomerHierarchyStore();
    const svc = new CustomerHierarchyService(store);

    const cust = await svc.createCustomer(BIZ_A, {
      name: 'Tata AutoComp Systems',
      legalName: 'Tata AutoComp Systems Limited',
      phone: '9822222222',
      state: 'Maharashtra',
      gstin: '27AAACT1234A1Z5',
      billingAddress: 'Chinchwad, Pune',
    });

    const puneBranch = await svc.createBranch(BIZ_A, cust.id, {
      branchName: 'Pune Chakan Plant',
      branchCode: 'PNQ-01',
      address: 'MIDC Chakan Phase II',
      state: 'Maharashtra',
      pincode: '410501',
    });
    const gujaratBranch = await svc.createBranch(BIZ_A, cust.id, {
      branchName: 'Sanand Plant',
      branchCode: 'AMD-02',
      address: 'Sanand GIDC',
      state: 'Gujarat',
      pincode: '382110',
    });

    // Reject duplicate GSTIN in same business
    await assert.rejects(
      () =>
        svc.addGstRegistration(BIZ_A, cust.id, {
          gstin: '27AAACT1234A1Z5',
          branchId: puneBranch.id,
        }),
      (err: any) => err.code === 'DUPLICATE_GSTIN'
    );

    // Reject mismatched GST state code vs explicit state_code
    await assert.rejects(
      () =>
        svc.addGstRegistration(BIZ_A, cust.id, {
          gstin: '24AAACT1234A1Z5',
          stateCode: '27',
          branchId: gujaratBranch.id,
        }),
      (err: any) => err.code === 'GSTIN_STATE_MISMATCH'
    );

    // Add second valid GSTIN linked to Gujarat branch
    const gjReg = await svc.addGstRegistration(BIZ_A, cust.id, {
      gstin: '24AAACT1234A1Z2',
      branchId: gujaratBranch.id,
      registrationType: 'regular',
    });
    assert.strictEqual(gjReg.stateCode, '24');
    assert.strictEqual(gjReg.branchId, gujaratBranch.id);

    // Mark an older registration historical cleanly without touching invoices
    const regs = await svc.listGstRegistrations(BIZ_A, cust.id);
    assert.strictEqual(regs.length, 2);
    const updatedHistorical = await svc.updateGstRegistration(BIZ_A, cust.id, regs[0].id, {
      status: 'historical',
    });
    assert.strictEqual(updatedHistorical.status, 'historical');

    // Add branch-level contact & archive branch safely while keeping historical invoice count
    const contact = await svc.addContact(BIZ_A, cust.id, {
      contactName: 'Ramesh Kulkarni',
      designation: 'Plant Accounts Manager',
      branchId: puneBranch.id,
      phone: '9822223333',
    });
    assert.strictEqual(contact.branchId, puneBranch.id);

    store.branchInvoiceCounts.set(`${BIZ_A}::${gujaratBranch.id}`, 4);
    const archived = await svc.archiveBranch(BIZ_A, cust.id, gujaratBranch.id);
    assert.strictEqual(archived.branch.isActive, false);
    assert.strictEqual(archived.linkedInvoicesCount, 4);

    // Verify GSTIN format checker explicitly returns governmentVerified: false
    const check = validateGstinFormat('27AAACT1234A1Z5');
    assert.strictEqual(check.valid, true);
    assert.strictEqual(check.governmentVerified, false);
    assert.strictEqual(check.stateName, 'Maharashtra');
  });

  it('Protects parents with children from deletion and performs non-destructive legacy preview with 0 auto-branches', async () => {
    const store = new InMemoryCustomerHierarchyStore();
    const svc = new CustomerHierarchyService(store);

    const parent = await svc.createCustomer(BIZ_A, {
      name: 'Parent Corp',
      phone: '9800000010',
      state: 'Maharashtra',
      billingAddress: 'Billing 1',
      shippingAddress: 'Warehouse Dock 9, Bhiwandi',
      gstin: '27AAAAA0001A1Z5',
    });
    await svc.createCustomer(BIZ_A, {
      name: 'Child Div',
      phone: '9800000011',
      state: 'Maharashtra',
      parentPartyId: parent.id,
      billingAddress: 'Andheri',
    });

    // Cannot delete parent while child exists
    await assert.rejects(
      () => svc.deleteOrDeactivateCustomer(BIZ_A, parent.id, 'delete'),
      (err: any) => err.code === 'PARENT_HAS_CHILDREN'
    );

    // Seed a raw legacy party directly in store (no normalized gst_registrations or contacts yet)
    await store.createParty(BIZ_A, {
      id: 'legacy_pty_1',
      name: 'Legacy Rubber Client',
      phone: '9812345678',
      billingAddress: 'Vasai East',
      shippingAddress: 'Godown B, Vasai East',
      state: 'Maharashtra',
      gstin: '27AAAAA0002A1Z5',
      outstandingBalance: 12000,
      type: 'customer',
    });

    const preview = await svc.previewLegacyMigration(BIZ_A);
    assert.strictEqual(preview.branchesAutoCreated, 0);
    assert.strictEqual(preview.newGstRegistrationsCount, 1);
    assert.strictEqual(preview.newContactsCount, 3); // parent + child + legacy_pty_1 have phone without contacts
  });

  it('Supports structured hierarchy export/import and rejects invalid GSTIN rows upfront', async () => {
    const store = new InMemoryCustomerHierarchyStore();
    const svc = new CustomerHierarchyService(store);

    // Invalid GSTIN in import rejects entire batch cleanly
    await assert.rejects(
      () =>
        svc.importCustomersHierarchy(BIZ_A, [
          {
            name: 'Valid Row',
            phone: '9800000020',
            billingAddress: 'Pune',
            state: 'Maharashtra',
            gstin: '27BBBBB1111B1Z5',
          },
          {
            name: 'Broken GSTIN Row',
            phone: '9800000021',
            billingAddress: 'Pune',
            state: 'Maharashtra',
            gstin: 'BAD_GSTIN',
          },
        ]),
      (err: any) => err.code === 'IMPORT_VALIDATION_FAILED'
    );
    assert.strictEqual((await store.listParties(BIZ_A)).length, 0);

    // Valid hierarchical import (child before or after parent sorted automatically)
    const result = await svc.importCustomersHierarchy(BIZ_A, [
      {
        name: 'Metro Cash Division',
        phone: '9800000031',
        billingAddress: 'Surat',
        state: 'Gujarat',
        parentPartyName: 'Metro Group India',
        groupNames: ['Key Accounts'],
      },
      {
        name: 'Metro Group India',
        phone: '9800000030',
        billingAddress: 'Mumbai HQ',
        state: 'Maharashtra',
        gstin: '27CCCCC2222C1Z5',
        branches: [{ branchName: 'HQ Billing Desk', state: 'Maharashtra', isDefault: true }],
        contacts: [{ contactName: 'Neha Mehta', phone: '9800000099' }],
      },
    ]);
    assert.strictEqual(result.createdCount, 2);

    const exported = await svc.exportCustomersHierarchy(BIZ_A);
    assert.strictEqual(exported.schemaVersion, 'phase5.customer_hierarchy.v1');
    assert.strictEqual(exported.customers.length, 2);
    assert.strictEqual(exported.groups.length, 1);
  });

  describe('HTTP API RBAC & Tenant Isolation Enforcement', () => {
    let server: http.Server;
    let store: InMemoryCustomerHierarchyStore;

    before(async () => {
      store = new InMemoryCustomerHierarchyStore();

      const tokenVerifier: TokenVerifier = async (token) => {
        if (token === 'owner-a') return { id: 'user-a', email: 'a@bazaarguru.in' };
        if (token === 'viewer-a') return { id: 'user-v', email: 'v@bazaarguru.in' };
        if (token === 'owner-b') return { id: 'user-b', email: 'b@bazaarguru.in' };
        return null;
      };

      const membershipResolver: MembershipResolver = async (userId, bizId) => {
        if (userId === 'user-a' && bizId === BIZ_A) return { found: true, businessId: BIZ_A, role: 'owner' as BusinessRole, isActive: true };
        if (userId === 'user-v' && bizId === BIZ_A) return { found: true, businessId: BIZ_A, role: 'viewer' as BusinessRole, isActive: true };
        if (userId === 'user-b' && bizId === BIZ_B) return { found: true, businessId: BIZ_B, role: 'owner' as BusinessRole, isActive: true };
        return { found: false, reason: 'NOT_FOUND' };
      };

      const app = createApp({
        hsnRepo: {} as any,
        tokenVerifier,
        membershipResolver,
        customerStore: store,
      });
      await new Promise<void>((resolve) => {
        server = app.listen(0, '127.0.0.1', () => resolve());
      });
    });

    after(async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it('Enforces RBAC and strict tenant isolation over /api/customers routes', async () => {
      // Viewer cannot create customer (403)
      const viewerCreate = await apiCall(
        server,
        'POST',
        '/api/customers',
        { name: 'Unauthorized', phone: '9800000001', state: 'Maharashtra', billingAddress: 'X' },
        { Authorization: 'Bearer viewer-a', 'x-business-id': BIZ_A }
      );
      assert.strictEqual(viewerCreate.status, 403);

      // Owner A creates parent & branch in Biz A
      const created = await apiCall(
        server,
        'POST',
        '/api/customers',
        { name: 'Biz A Prime', phone: '9811111101', state: 'Maharashtra', billingAddress: 'Mumbai' },
        { Authorization: 'Bearer owner-a', 'x-business-id': BIZ_A }
      );
      assert.strictEqual(created.status, 201);
      const custId = created.json.customer.id;

      // Viewer CAN read (200)
      const viewerRead = await apiCall(server, 'GET', `/api/customers/${custId}`, undefined, {
        Authorization: 'Bearer viewer-a',
        'x-business-id': BIZ_A,
      });
      assert.strictEqual(viewerRead.status, 200);

      // Owner B cannot access Owner A's customer via x-business-id=BIZ_B (404) or BIZ_A (403)
      const crossTenantRead = await apiCall(server, 'GET', `/api/customers/${custId}`, undefined, {
        Authorization: 'Bearer owner-b',
        'x-business-id': BIZ_B,
      });
      assert.strictEqual(crossTenantRead.status, 404);

      const forgedHeaderRead = await apiCall(server, 'GET', `/api/customers/${custId}`, undefined, {
        Authorization: 'Bearer owner-b',
        'x-business-id': BIZ_A,
      });
      assert.strictEqual(forgedHeaderRead.status, 403);
    });
  });

  it('Migration SQL enables RLS and anti-cycle triggers on all Phase 5 hierarchy tables', () => {
    const sqlPath = path.resolve('supabase/migrations/2026121503_phase5_customer_hierarchy.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');
    for (const tbl of [
      'customer_groups',
      'customer_group_members',
      'customer_branches',
      'party_gst_registrations',
      'party_contacts',
    ]) {
      assert.ok(sql.includes(`ALTER TABLE public.${tbl} ENABLE ROW LEVEL SECURITY;`), `Missing RLS on ${tbl}`);
      assert.ok(sql.includes(`public.is_business_member(business_id)`), `Missing membership guard on ${tbl}`);
    }
    assert.ok(sql.includes('guard_party_hierarchy()'));
  });
});
