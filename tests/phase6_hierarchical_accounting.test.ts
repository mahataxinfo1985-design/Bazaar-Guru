import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createApp } from '../server';
import { MembershipResolver, TokenVerifier } from '../server/auth/authMiddleware';
import { AccountingHierarchyStore } from '../server/routes/accountingHierarchyRoutes';
import {
  buildHierarchicalLedger,
  buildImmutableInvoiceAttribution,
  computeHierarchicalAgeingReport,
  computeHierarchicalOutstanding,
  getIndianFinancialYear,
  verifyHierarchicalCreditLimit,
} from '../src/services/accounting/hierarchicalLedger';
import { Invoice } from '../src/types';
import { JournalEntry, PaymentVoucher } from '../src/types/accounting';
import {
  CustomerBranch,
  CustomerGroup,
  CustomerGroupMember,
  HierarchicalParty,
  PartyGstRegistration,
} from '../src/types/hierarchy';
import { BusinessRole } from '../src/types/workspace';

class InMemoryAccountingHierarchyStore implements AccountingHierarchyStore {
  public parties: HierarchicalParty[] = [];
  public branches: CustomerBranch[] = [];
  public groups: CustomerGroup[] = [];
  public groupMembers: CustomerGroupMember[] = [];
  public invoices: Invoice[] = [];
  public vouchers: PaymentVoucher[] = [];
  public journals: JournalEntry[] = [];
  private lockQueue: Promise<any> = Promise.resolve();

  async listParties(businessId: string) {
    return this.parties.filter((p) => !p.businessId || p.businessId === businessId);
  }
  async listBranches(businessId: string) {
    return this.branches.filter((b) => b.businessId === businessId);
  }
  async listGroups(businessId: string) {
    return this.groups.filter((g) => g.businessId === businessId);
  }
  async listGroupMembers(businessId: string) {
    return this.groupMembers.filter((m) => m.businessId === businessId);
  }
  async listInvoices(businessId: string) {
    return this.invoices.filter((i: any) => !i.businessId || i.businessId === businessId);
  }
  async listPaymentVouchers(businessId: string) {
    return this.vouchers.filter((v) => !v.businessId || v.businessId === businessId);
  }
  async listJournalEntries(businessId: string) {
    return this.journals.filter((j) => !j.businessId || j.businessId === businessId);
  }

  // Serialized mutex simulating SELECT ... FOR UPDATE row lock in Postgres RPC
  async postInvoiceWithCreditLock(businessId: string, invoice: Invoice) {
    const run = this.lockQueue.then(async () => {
      await new Promise((r) => setTimeout(r, 10));
      const check = verifyHierarchicalCreditLimit({
        partyId: invoice.partyId,
        branchId: invoice.branchId || null,
        proposedInvoiceAmount: invoice.grandTotal,
        parties: await this.listParties(businessId),
        branches: await this.listBranches(businessId),
        invoices: await this.listInvoices(businessId),
        vouchers: await this.listPaymentVouchers(businessId),
        journalEntries: await this.listJournalEntries(businessId),
      });
      if (!check.allowed) {
        return { ok: false as const, reason: check.reason || 'Credit limit exceeded.', code: check.scopeViolated || 'CREDIT_LIMIT_EXCEEDED' };
      }
      const saved = { ...invoice, businessId } as Invoice;
      this.invoices.push(saved);
      return { ok: true as const, invoice: saved };
    });
    this.lockQueue = run.catch(() => {});
    return run;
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

function makeInvoice(partial: Partial<Invoice> & { id: string; invoiceNumber: string; partyId: string; grandTotal: number }): Invoice {
  return {
    type: 'Tax Invoice',
    date: '2026-06-15',
    dueDate: '2026-06-30',
    partyType: 'customer',
    items: [],
    subtotal: partial.grandTotal,
    discount: 0,
    taxableAmount: partial.grandTotal,
    cgst: 0,
    sgst: 0,
    igst: 0,
    cess: 0,
    roundOff: 0,
    amountInWords: '',
    paymentMode: 'Credit',
    amountReceived: 0,
    balanceDue: partial.grandTotal,
    paymentStatus: 'Unpaid',
    status: 'Active',
    createdAt: '2026-06-15T10:00:00Z',
    updatedAt: '2026-06-15T10:00:00Z',
    auditTrail: [],
    ...partial,
  };
}

describe('Phase 6: Hierarchical Accounting, Branch Ledgers & Consolidated Financial Reporting', () => {
  const BIZ = '11111111-1111-4111-8111-111111111111';

  const parent: HierarchicalParty = {
    id: 'p_parent',
    businessId: BIZ,
    name: 'Bharat Conglomerate HQ',
    phone: '9800000100',
    billingAddress: 'Nariman Point, Mumbai',
    state: 'Maharashtra',
    gstin: '27AAAAB0001A1Z5',
    outstandingBalance: 0,
    type: 'customer',
    partyKind: 'parent_group',
    creditLimit: 100000,
    creditPolicy: 'both',
    status: 'active',
  };

  const childWest: HierarchicalParty = {
    id: 'p_child_west',
    businessId: BIZ,
    parentPartyId: parent.id,
    name: 'Bharat Logistics West',
    phone: '9800000101',
    billingAddress: 'Vashi, Navi Mumbai',
    state: 'Maharashtra',
    gstin: '27AAAAB0002A1Z5',
    outstandingBalance: 0,
    type: 'customer',
    partyKind: 'child_entity',
    creditLimit: 60000,
    creditPolicy: 'child_independent',
    status: 'active',
  };

  const childSouth: HierarchicalParty = {
    id: 'p_child_south',
    businessId: BIZ,
    parentPartyId: parent.id,
    name: 'Bharat Manufacturing South',
    phone: '9800000102',
    billingAddress: 'Peenya, Bengaluru',
    state: 'Karnataka',
    gstin: '29AAAAB0003A1Z5',
    outstandingBalance: 0,
    type: 'customer',
    partyKind: 'child_entity',
    status: 'active',
  };

  const brPune: CustomerBranch = {
    id: 'br_pune',
    businessId: BIZ,
    partyId: childWest.id,
    branchName: 'Pune Depot',
    address: 'Chakan',
    state: 'Maharashtra',
    creditLimit: 40000,
    isDefault: true,
    isActive: true,
  };

  const brNagpur: CustomerBranch = {
    id: 'br_nagpur',
    businessId: BIZ,
    partyId: childWest.id,
    branchName: 'Nagpur Hub',
    address: 'MIHAN',
    state: 'Maharashtra',
    isDefault: false,
    isActive: true,
  };

  const grpOem: CustomerGroup = {
    id: 'grp_oem',
    businessId: BIZ,
    name: 'Enterprise OEMs',
    status: 'active',
  };

  const grpMembers: CustomerGroupMember[] = [
    { id: 'cgm_1', businessId: BIZ, groupId: grpOem.id, partyId: childWest.id },
    { id: 'cgm_2', businessId: BIZ, groupId: grpOem.id, partyId: childSouth.id },
  ];

  it('Captures immutable billing address & GSTIN snapshots independent of future master edits', () => {
    const gstReg: PartyGstRegistration = {
      id: 'gst_1',
      businessId: BIZ,
      partyId: childWest.id,
      branchId: brPune.id,
      gstin: '27AAAAB0002A1Z5',
      registrationType: 'regular',
      stateCode: '27',
      status: 'active',
      isPrimary: true,
    };

    const snap = buildImmutableInvoiceAttribution({
      party: childWest,
      branch: brPune,
      gstRegistration: gstReg,
      invoiceDate: '2026-06-15',
    });

    assert.strictEqual(snap.parentPartyIdSnapshot, parent.id);
    assert.strictEqual(snap.branchId, brPune.id);
    assert.strictEqual(snap.billedGstinSnapshot, '27AAAAB0002A1Z5');
    assert.strictEqual(snap.billedAddressSnapshot, 'Chakan');
    assert.strictEqual(snap.billedStateSnapshot, 'Maharashtra');
    assert.strictEqual(snap.financialYear, '2026-27');
    assert.strictEqual(getIndianFinancialYear('2026-03-31'), '2025-26');
  });

  it('Maintains strict zero double-counting across branch, child entity, and parent consolidated ledgers', () => {
    const invoices: Invoice[] = [
      makeInvoice({
        id: 'inv_parent_1',
        invoiceNumber: 'INV-P1',
        partyId: parent.id,
        grandTotal: 25000,
        balanceDue: 25000,
      }),
      makeInvoice({
        id: 'inv_west_pune',
        invoiceNumber: 'INV-W1',
        partyId: childWest.id,
        branchId: brPune.id,
        branchNameSnapshot: brPune.branchName,
        parentPartyIdSnapshot: parent.id,
        grandTotal: 30000,
        balanceDue: 30000,
      }),
      makeInvoice({
        id: 'inv_west_nagpur',
        invoiceNumber: 'INV-W2',
        partyId: childWest.id,
        branchId: brNagpur.id,
        branchNameSnapshot: brNagpur.branchName,
        parentPartyIdSnapshot: parent.id,
        grandTotal: 15000,
        balanceDue: 15000,
      }),
      // Duplicate array entry simulating accidental join duplication must still be deduplicated!
      makeInvoice({
        id: 'inv_west_nagpur',
        invoiceNumber: 'INV-W2',
        partyId: childWest.id,
        branchId: brNagpur.id,
        grandTotal: 15000,
        balanceDue: 15000,
      }),
      // Cancelled invoice must NOT count
      makeInvoice({
        id: 'inv_cancelled',
        invoiceNumber: 'INV-X1',
        partyId: childSouth.id,
        grandTotal: 50000,
        balanceDue: 50000,
        status: 'Cancelled',
      }),
      // Proforma memo must NOT affect receivable balance
      makeInvoice({
        id: 'inv_proforma',
        invoiceNumber: 'PRO-1',
        partyId: childSouth.id,
        type: 'Proforma Invoice',
        grandTotal: 99999,
        balanceDue: 99999,
      }),
      // Credit note reduces childSouth receivable by 5,000 against a 20,000 invoice
      makeInvoice({
        id: 'inv_south_1',
        invoiceNumber: 'INV-S1',
        partyId: childSouth.id,
        grandTotal: 20000,
        balanceDue: 20000,
        date: '2026-04-10',
        dueDate: '2026-04-20',
      }),
      makeInvoice({
        id: 'cn_south_1',
        invoiceNumber: 'CN-S1',
        partyId: childSouth.id,
        type: 'Credit Note',
        grandTotal: 5000,
        balanceDue: 0,
      }),
    ];

    const vouchers: PaymentVoucher[] = [
      {
        id: 'pv_west_pune',
        businessId: BIZ,
        voucherNumber: 'REC-01',
        type: 'payment_in',
        partyId: childWest.id,
        branchId: brPune.id,
        date: '2026-06-20',
        paymentMode: 'NEFT',
        amount: 10000,
        status: 'completed',
        createdAt: '2026-06-20T10:00:00Z',
      },
    ];

    const parties = [parent, childWest, childSouth];
    const branches = [brPune, brNagpur];

    // Branch ledger: Pune = 30,000 - 10,000 = 20,000
    const puneLedger = buildHierarchicalLedger({
      filter: { scope: 'branch', partyId: childWest.id, branchId: brPune.id },
      parties,
      branches,
      invoices,
      vouchers,
    });
    assert.strictEqual(puneLedger.netReceivableSigned, 20000);

    // Child West ledger: 20,000 (Pune) + 15,000 (Nagpur) = 35,000 (no double-count of duplicate array row)
    const westLedger = buildHierarchicalLedger({
      filter: { scope: 'entity', partyId: childWest.id },
      parties,
      branches,
      invoices,
      vouchers,
    });
    assert.strictEqual(westLedger.netReceivableSigned, 35000);

    // Consolidated Parent: 25,000 (Parent) + 35,000 (West) + 15,000 (South: 20k - 5k CN) = 75,000
    const summary = computeHierarchicalOutstanding({
      partyId: parent.id,
      parties,
      branches,
      invoices,
      vouchers,
    });
    assert.strictEqual(summary.parentStandaloneReceivable, 25000);
    assert.strictEqual(summary.childrenTotalReceivable, 50000);
    assert.strictEqual(summary.consolidatedNetReceivable, 75000);
    assert.strictEqual(
      summary.parentStandaloneReceivable + summary.childrenTotalReceivable,
      summary.consolidatedNetReceivable
    );

    // Verify hierarchical ageing across parent_consolidated, branch, and customer_group
    const ageingParent = computeHierarchicalAgeingReport({
      groupBy: 'parent_consolidated',
      asOfDate: '2026-07-10',
      parties,
      branches,
      invoices,
    });
    assert.strictEqual(ageingParent.length, 1);
    // Open invoice balanceDue total: 25k + 30k + 15k + 20k = 90k (proforma/cancelled/dup excluded)
    assert.strictEqual(ageingParent[0].totalOutstanding, 90000);

    const ageingGroup = computeHierarchicalAgeingReport({
      groupBy: 'customer_group',
      asOfDate: '2026-07-10',
      parties,
      branches,
      groups: [grpOem],
      groupMembers: grpMembers,
      invoices,
      groupId: grpOem.id,
    });
    assert.strictEqual(ageingGroup[0].label, 'Enterprise OEMs');
    assert.strictEqual(ageingGroup[0].totalOutstanding, 65000); // West (45k) + South (20k)
  });

  it('Enforces configurable credit limits across branch, child, parent consolidated & concurrent invoice race', async () => {
    const store = new InMemoryAccountingHierarchyStore();
    store.parties = [
      parent, // creditLimit: 100,000, policy: 'both'
      { ...childWest, creditPolicy: 'both' }, // creditLimit: 60,000
      { ...childSouth, status: 'inactive' },
    ];
    store.branches = [brPune]; // creditLimit: 40,000

    // Inactive customer blocked immediately
    const inactiveCheck = verifyHierarchicalCreditLimit({
      partyId: childSouth.id,
      proposedInvoiceAmount: 5000,
      parties: store.parties,
      branches: store.branches,
      invoices: store.invoices,
      vouchers: store.vouchers,
    });
    assert.strictEqual(inactiveCheck.allowed, false);
    assert.strictEqual(inactiveCheck.scopeViolated, 'inactive_party');

    // Concurrent invoices race test: Pune branch limit is 40,000; 2 concurrent 25,000 invoices cannot BOTH succeed!
    const [r1, r2] = await Promise.all([
      store.postInvoiceWithCreditLock(
        BIZ,
        makeInvoice({
          id: 'inv_conc_1',
          invoiceNumber: 'CONC-1',
          partyId: childWest.id,
          branchId: brPune.id,
          grandTotal: 25000,
        })
      ),
      store.postInvoiceWithCreditLock(
        BIZ,
        makeInvoice({
          id: 'inv_conc_2',
          invoiceNumber: 'CONC-2',
          partyId: childWest.id,
          branchId: brPune.id,
          grandTotal: 25000,
        })
      ),
    ]);

    const succeeded = [r1, r2].filter((r) => r.ok);
    const failed = [r1, r2].filter((r) => !r.ok);
    assert.strictEqual(succeeded.length, 1);
    assert.strictEqual(failed.length, 1);
    assert.strictEqual((failed[0] as any).code, 'branch_level');
  });

  describe('Phase 6 HTTP Accounting Hierarchy APIs & Permissions', () => {
    let server: http.Server;

    before(async () => {
      const store = new InMemoryAccountingHierarchyStore();
      store.parties = [parent, childWest, childSouth];
      store.branches = [brPune, brNagpur];
      store.groups = [grpOem];
      store.groupMembers = grpMembers;
      store.invoices = [
        makeInvoice({ id: 'http_inv_1', invoiceNumber: 'H-1', partyId: childWest.id, branchId: brPune.id, grandTotal: 18000 }),
      ];

      const tokenVerifier: TokenVerifier = async (token) => {
        if (token === 'acct-a') return { id: 'u-acct', email: 'ca@bazaarguru.in' };
        if (token === 'cashier-a') return { id: 'u-cash', email: 'cashier@bazaarguru.in' };
        return null;
      };
      const membershipResolver: MembershipResolver = async (userId, bizId) => {
        if (bizId !== BIZ) return { found: false, reason: 'NOT_FOUND' };
        if (userId === 'u-acct') return { found: true, businessId: BIZ, role: 'accountant' as BusinessRole, isActive: true };
        if (userId === 'u-cash') return { found: true, businessId: BIZ, role: 'cashier' as BusinessRole, isActive: true };
        return { found: false, reason: 'NOT_FOUND' };
      };

      const app = createApp({
        hsnRepo: {} as any,
        tokenVerifier,
        membershipResolver,
        accountingStore: store,
      });
      await new Promise<void>((resolve) => {
        server = app.listen(0, '127.0.0.1', () => resolve());
      });
    });

    after(async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it('Serves consolidated outstanding & ageing reports to accountant while blocking cashier', async () => {
      const cashierDenied = await apiCall(
        server,
        'GET',
        `/api/accounting/hierarchy/outstanding/${parent.id}`,
        undefined,
        { Authorization: 'Bearer cashier-a', 'x-business-id': BIZ }
      );
      assert.strictEqual(cashierDenied.status, 403);

      const acctOk = await apiCall(
        server,
        'GET',
        `/api/accounting/hierarchy/outstanding/${parent.id}`,
        undefined,
        { Authorization: 'Bearer acct-a', 'x-business-id': BIZ }
      );
      assert.strictEqual(acctOk.status, 200);
      assert.strictEqual(acctOk.json.summary.consolidatedNetReceivable, 18000);

      const ageingOk = await apiCall(
        server,
        'GET',
        `/api/accounting/hierarchy/ageing?groupBy=branch&asOfDate=2026-07-05`,
        undefined,
        { Authorization: 'Bearer acct-a', 'x-business-id': BIZ }
      );
      assert.strictEqual(ageingOk.status, 200);
      assert.strictEqual(ageingOk.json.rows[0].branchId, brPune.id);
    });
  });

  it('Phase 6 SQL migration prepares canonical views, triggers & FOR UPDATE credit lock RPC', () => {
    const sql = fs.readFileSync(
      path.resolve('supabase/migrations/2026121504_phase6_hierarchical_accounting.sql'),
      'utf8'
    );
    assert.ok(sql.includes('v_party_receivable_canonical'));
    assert.ok(sql.includes('v_parent_consolidated_receivables'));
    assert.ok(sql.includes('check_hierarchical_credit_with_lock'));
    assert.ok(sql.includes('FOR UPDATE'));
  });
});
