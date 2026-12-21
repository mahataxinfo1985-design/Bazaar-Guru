import { Invoice, InvoiceType, Party } from '../../types';
import {
  CustomerBranch,
  CustomerGroup,
  CustomerGroupMember,
  HierarchicalParty,
  PartyCreditPolicy,
  PartyGstRegistration,
} from '../../types/hierarchy';
import { JournalEntry, PartyLedgerEntry, PaymentVoucher } from '../../types/accounting';
import { round2, safeAdd, safeSub } from '../../utils/decimal';
import { calculateDaysOverdue, assignToAgeingBucket } from '../banking/ageingService';

const NON_POSTING_INVOICE_TYPES = new Set<InvoiceType>([
  'Proforma Invoice',
  'Delivery Challan',
  'Purchase Order',
]);

export type LedgerScopeMode = 'entity' | 'branch' | 'parent_consolidated';

export interface HierarchicalLedgerFilter {
  scope: LedgerScopeMode;
  partyId: string;
  branchId?: string | null;
  financialYear?: string;
  startDate?: string;
  endDate?: string;
  asOfDate?: string;
}

export interface HierarchicalLedgerResult {
  scope: LedgerScopeMode;
  party: HierarchicalParty;
  branch?: CustomerBranch | null;
  includedPartyIds: string[];
  entries: Array<PartyLedgerEntry & { canonicalId: string; branchId?: string | null; entityPartyId: string }>;
  openingBalance: number;
  openingBalanceType: 'Dr' | 'Cr';
  totalInvoiced: number;
  totalCredited: number;
  totalPaid: number;
  closingBalance: number;
  closingBalanceType: 'Dr' | 'Cr';
  netReceivableSigned: number; // positive = Dr (customer owes), negative = Cr (advance/payable)
}

export interface HierarchicalOutstandingSummary {
  partyId: string;
  partyName: string;
  scopeType: 'standalone' | 'parent_group' | 'child_entity';
  consolidatedNetReceivable: number;
  parentStandaloneReceivable: number;
  childrenTotalReceivable: number;
  totalInvoiced: number;
  totalPaid: number;
  unallocatedToBranchNet: number;
  entityBreakdown: Array<{
    partyId: string;
    partyName: string;
    role: 'parent' | 'child' | 'standalone';
    netReceivable: number;
    totalInvoiced: number;
    totalPaid: number;
    branchCount: number;
  }>;
  branchBreakdown: Array<{
    branchId: string | null;
    branchName: string;
    partyId: string;
    partyName: string;
    netReceivable: number;
    totalInvoiced: number;
    totalPaid: number;
  }>;
}

export interface CreditCheckRequest {
  partyId: string;
  branchId?: string | null;
  proposedInvoiceAmount: number;
  parties: HierarchicalParty[];
  branches: CustomerBranch[];
  invoices: Invoice[];
  vouchers: PaymentVoucher[];
  journalEntries?: JournalEntry[];
}

export interface CreditCheckResult {
  allowed: boolean;
  policy: PartyCreditPolicy;
  scopeViolated?: 'inactive_party' | 'inactive_branch' | 'child_independent' | 'branch_level' | 'parent_consolidated';
  reason?: string;
  limit?: number;
  currentOutstanding: number;
  projectedOutstanding: number;
}

export interface HierarchicalAgeingRow {
  rowId: string;
  label: string;
  subLabel?: string;
  entityType: 'party' | 'parent_consolidated' | 'branch' | 'customer_group';
  partyId?: string;
  branchId?: string | null;
  groupId?: string;
  current: number;
  days1to30: number;
  days31to60: number;
  days61to90: number;
  days90Plus: number;
  totalOutstanding: number;
  openInvoiceCount: number;
}

/**
 * Computes Indian Financial Year label (e.g. '2025-26' for 2025-04-01 through 2026-03-31).
 */
export function getIndianFinancialYear(dateStr: string): string {
  const clean = String(dateStr || '').slice(0, 10);
  const parts = clean.split('-');
  if (parts.length < 2) return '';
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  if (!Number.isFinite(year) || !Number.isFinite(month)) return '';
  const fyStart = month >= 4 ? year : year - 1;
  return `${fyStart}-${String(fyStart + 1).slice(-2)}`;
}

/**
 * Resolves immutable invoice billing snapshots at transaction creation time.
 * Updating master branch or GST registrations later MUST NOT alter saved invoice snapshots.
 */
export function buildImmutableInvoiceAttribution(params: {
  party: HierarchicalParty;
  branch?: CustomerBranch | null;
  gstRegistration?: PartyGstRegistration | null;
  invoiceDate: string;
}): {
  parentPartyIdSnapshot: string | null;
  branchId: string | null;
  branchNameSnapshot?: string;
  gstRegistrationId: string | null;
  billedGstinSnapshot?: string;
  billedAddressSnapshot: string;
  billedStateSnapshot: string;
  financialYear: string;
} {
  const { party, branch, gstRegistration, invoiceDate } = params;
  return {
    parentPartyIdSnapshot: party.parentPartyId || null,
    branchId: branch ? branch.id : null,
    branchNameSnapshot: branch ? branch.branchName : undefined,
    gstRegistrationId: gstRegistration ? gstRegistration.id : null,
    billedGstinSnapshot: gstRegistration?.gstin || party.gstin || undefined,
    billedAddressSnapshot: branch?.address || party.billingAddress || '',
    billedStateSnapshot: branch?.state || party.state || 'Maharashtra',
    financialYear: getIndianFinancialYear(invoiceDate),
  };
}

function getSignedOpening(party: HierarchicalParty): number {
  const op = Number(party.openingBalance || 0);
  if (op <= 0) return 0;
  const isDebit = party.openingBalanceType ? party.openingBalanceType === 'debit' : party.type === 'customer';
  return isDebit ? round2(op) : round2(-op);
}

/**
 * Builds an authoritative scoped ledger with strict canonical-ID deduplication.
 * Zero double-counting guarantee across parent, child, and branch levels.
 */
export function buildHierarchicalLedger(params: {
  filter: HierarchicalLedgerFilter;
  parties: HierarchicalParty[];
  branches?: CustomerBranch[];
  invoices: Invoice[];
  vouchers: PaymentVoucher[];
  journalEntries?: JournalEntry[];
}): HierarchicalLedgerResult {
  const { filter, parties, branches = [], invoices, vouchers, journalEntries = [] } = params;
  const targetParty = parties.find((p) => p.id === filter.partyId);
  if (!targetParty) {
    throw new Error(`PARTY_NOT_FOUND: Party '${filter.partyId}' not found.`);
  }

  let includedParties: HierarchicalParty[] = [targetParty];
  let selectedBranch: CustomerBranch | null = null;

  if (filter.scope === 'parent_consolidated') {
    const children = parties.filter((p) => p.parentPartyId === targetParty.id);
    includedParties = [targetParty, ...children];
  } else if (filter.scope === 'branch') {
    if (!filter.branchId) {
      throw new Error('BRANCH_ID_REQUIRED: Branch scope requires branchId.');
    }
    selectedBranch = branches.find((b) => b.id === filter.branchId) || null;
    if (!selectedBranch || selectedBranch.partyId !== targetParty.id) {
      throw new Error('BRANCH_PARTY_MISMATCH: Selected branch does not belong to this customer.');
    }
  }

  const includedPartySet = new Set(includedParties.map((p) => p.id));

  // Canonical deduplicated transaction stream
  const seenCanonicalIds = new Set<string>();
  const rawEvents: Array<{
    canonicalId: string;
    date: string;
    type: PartyLedgerEntry['type'];
    ref: string;
    narration: string;
    debit: number;
    credit: number;
    branchId?: string | null;
    entityPartyId: string;
  }> = [];

  // Master opening balances apply at entity/parent scope (branch-scoped views track branch-attributed transactions cleanly)
  if (filter.scope !== 'branch') {
    for (const p of includedParties) {
      const op = getSignedOpening(p);
      if (op !== 0) {
        const canonicalId = `op:${p.id}`;
        if (!seenCanonicalIds.has(canonicalId)) {
          seenCanonicalIds.add(canonicalId);
          rawEvents.push({
            canonicalId,
            date: '2024-04-01',
            type: 'Opening Balance',
            ref: 'OP-BAL',
            narration: includedParties.length > 1
              ? `Opening balance (${p.name})`
              : 'Opening balance brought forward',
            debit: op > 0 ? op : 0,
            credit: op < 0 ? Math.abs(op) : 0,
            branchId: null,
            entityPartyId: p.id,
          });
        }
      }
    }
  }

  const matchesDateBounds = (dateStr: string, fy?: string): boolean => {
    const d = String(dateStr || '').slice(0, 10);
    if (filter.asOfDate && d > filter.asOfDate) return false;
    if (filter.financialYear) {
      const effectiveFy = fy || getIndianFinancialYear(d);
      if (effectiveFy !== filter.financialYear) return false;
    }
    return true;
  };

  // Pre-compute voucher allocations per invoice so partial/full vouchers are never double-counted with inv.amountReceived
  const allocatedByInvoiceId = new Map<string, number>();
  for (const v of vouchers) {
    if (!v.partyId || !includedPartySet.has(v.partyId)) continue;
    const status = String(v.status || '').toLowerCase();
    if (status === 'cancelled' || status === 'voided' || status === 'draft') continue;
    if (filter.scope === 'branch' && v.branchId !== filter.branchId) continue;
    if (!matchesDateBounds(v.date)) continue;
    for (const alloc of v.allocations || []) {
      allocatedByInvoiceId.set(
        alloc.invoiceId,
        round2(safeAdd(allocatedByInvoiceId.get(alloc.invoiceId) || 0, alloc.amount || 0))
      );
    }
  }

  // Invoices (strictly deduplicated by `inv:${inv.id}`)
  for (const inv of invoices) {
    if (inv.deleted || inv.status === 'Cancelled' || inv.status === 'Draft') continue;
    if (NON_POSTING_INVOICE_TYPES.has(inv.type)) continue;
    if (!includedPartySet.has(inv.partyId)) continue;
    if (filter.scope === 'branch' && inv.branchId !== filter.branchId) continue;
    if (!matchesDateBounds(inv.date, inv.financialYear)) continue;

    const invKey = `inv:${inv.id}`;
    if (seenCanonicalIds.has(invKey)) continue;
    seenCanonicalIds.add(invKey);

    const initialPaidAtCreation = Math.max(
      0,
      round2(safeSub(inv.amountReceived || 0, allocatedByInvoiceId.get(inv.id) || 0))
    );
    const isSales = !inv.type.includes('Purchase') && inv.type !== 'Purchase Return' && inv.type !== 'Debit Note' && inv.type !== 'Purchase Credit Note';
    if (isSales) {
      if (inv.type === 'Credit Note') {
        rawEvents.push({
          canonicalId: invKey,
          date: inv.date,
          type: 'Credit Note',
          ref: inv.invoiceNumber,
          narration: `Credit Note / Sales Return: ${inv.invoiceNumber}`,
          debit: 0,
          credit: round2(inv.grandTotal),
          branchId: inv.branchId || null,
          entityPartyId: inv.partyId,
        });
      } else {
        rawEvents.push({
          canonicalId: invKey,
          date: inv.date,
          type: 'Invoice',
          ref: inv.invoiceNumber,
          narration: `${inv.type}: ${inv.invoiceNumber}${inv.branchNameSnapshot ? ` [${inv.branchNameSnapshot}]` : ''}`,
          debit: round2(inv.grandTotal),
          credit: 0,
          branchId: inv.branchId || null,
          entityPartyId: inv.partyId,
        });
        if (initialPaidAtCreation > 0) {
          const recKey = `inv_rec:${inv.id}`;
          seenCanonicalIds.add(recKey);
          rawEvents.push({
            canonicalId: recKey,
            date: inv.date,
            type: 'Payment',
            ref: `REC-${inv.invoiceNumber}`,
            narration: `Payment received on invoice (${inv.paymentMode})`,
            debit: 0,
            credit: round2(initialPaidAtCreation),
            branchId: inv.branchId || null,
            entityPartyId: inv.partyId,
          });
        }
      }
    } else {
      if (inv.type === 'Purchase Return' || inv.type === 'Debit Note' || inv.type === 'Purchase Credit Note') {
        rawEvents.push({
          canonicalId: invKey,
          date: inv.date,
          type: 'Debit Note',
          ref: inv.invoiceNumber,
          narration: `${inv.type}: ${inv.invoiceNumber}`,
          debit: round2(inv.grandTotal),
          credit: 0,
          branchId: inv.branchId || null,
          entityPartyId: inv.partyId,
        });
      } else {
        rawEvents.push({
          canonicalId: invKey,
          date: inv.date,
          type: 'Invoice',
          ref: inv.invoiceNumber,
          narration: `Purchase Bill: ${inv.invoiceNumber}`,
          debit: 0,
          credit: round2(inv.grandTotal),
          branchId: inv.branchId || null,
          entityPartyId: inv.partyId,
        });
        if (initialPaidAtCreation > 0) {
          const payKey = `inv_pay:${inv.id}`;
          seenCanonicalIds.add(payKey);
          rawEvents.push({
            canonicalId: payKey,
            date: inv.date,
            type: 'Payment',
            ref: `PAY-${inv.invoiceNumber}`,
            narration: `Payment made on bill (${inv.paymentMode})`,
            debit: round2(initialPaidAtCreation),
            credit: 0,
            branchId: inv.branchId || null,
            entityPartyId: inv.partyId,
          });
        }
      }
    }
  }

  // Standalone Payment Vouchers (strictly deduplicated by `pv:${v.id}`)
  for (const v of vouchers) {
    if (!v.partyId || !includedPartySet.has(v.partyId)) continue;
    const status = String(v.status || '').toLowerCase();
    if (status === 'cancelled' || status === 'voided' || status === 'draft') continue;
    if (filter.scope === 'branch' && v.branchId !== filter.branchId) continue;
    if (!matchesDateBounds(v.date)) continue;

    const pvKey = `pv:${v.id}`;
    if (seenCanonicalIds.has(pvKey)) continue;
    seenCanonicalIds.add(pvKey);

    rawEvents.push({
      canonicalId: pvKey,
      date: v.date,
      type: 'Payment',
      ref: v.voucherNumber,
      narration:
        v.type === 'payment_in'
          ? `Payment Received (${v.paymentMode})`
          : `Payment Disbursed (${v.paymentMode})`,
      debit: v.type === 'payment_out' ? round2(v.amount) : 0,
      credit: v.type === 'payment_in' ? round2(v.amount) : 0,
      branchId: v.branchId || null,
      entityPartyId: v.partyId,
    });
  }

  // Direct manual / adjustment journal entries referencing partyId without duplicating invoices/payments
  for (const j of journalEntries) {
    if (j.status !== 'posted') continue;
    if (['sales_invoice', 'invoice', 'purchase_invoice', 'purchase', 'payment_in', 'payment_out', 'receipt', 'payment', 'opening_balance'].includes(j.sourceType)) {
      continue;
    }
    if (!matchesDateBounds(j.date)) continue;
    for (const line of j.lines || []) {
      if (!line.partyId || !includedPartySet.has(line.partyId)) continue;
      if (filter.scope === 'branch' && line.branchId !== filter.branchId) continue;
      const lineKey = `jrn:${j.id}:${line.id}`;
      if (seenCanonicalIds.has(lineKey)) continue;
      seenCanonicalIds.add(lineKey);
      rawEvents.push({
        canonicalId: lineKey,
        date: j.date,
        type: 'Journal',
        ref: j.entryNumber,
        narration: line.description || j.narration || 'Journal adjustment',
        debit: round2(line.debit),
        credit: round2(line.credit),
        branchId: line.branchId || j.branchId || null,
        entityPartyId: line.partyId,
      });
    }
  }

  rawEvents.sort((a, b) => (a.date !== b.date ? a.date.localeCompare(b.date) : a.canonicalId.localeCompare(b.canonicalId)));

  let runningNet = 0;
  let prePeriodNet = 0;
  let totalInvoiced = 0;
  let totalCredited = 0;
  let totalPaid = 0;
  const entries: HierarchicalLedgerResult['entries'] = [];

  for (let i = 0; i < rawEvents.length; i += 1) {
    const ev = rawEvents[i];
    if (filter.startDate && ev.date < filter.startDate) {
      prePeriodNet = round2(safeSub(safeAdd(prePeriodNet, ev.debit), ev.credit));
      continue;
    }
    if (filter.endDate && ev.date > filter.endDate) continue;

    if (ev.type === 'Invoice' || ev.type === 'Debit Note') totalInvoiced = round2(safeAdd(totalInvoiced, ev.debit));
    if (ev.type === 'Credit Note') totalCredited = round2(safeAdd(totalCredited, ev.credit));
    if (ev.type === 'Payment') totalPaid = round2(safeAdd(totalPaid, targetParty.type === 'customer' ? ev.credit : ev.debit));

    if (entries.length === 0 && filter.startDate && prePeriodNet !== 0) {
      runningNet = prePeriodNet;
    }
    runningNet = round2(safeSub(safeAdd(runningNet, ev.debit), ev.credit));

    entries.push({
      id: `hle_${i + 1}`,
      canonicalId: ev.canonicalId,
      branchId: ev.branchId,
      entityPartyId: ev.entityPartyId,
      date: ev.date,
      type: ev.type,
      referenceNumber: ev.ref,
      narration: ev.narration,
      debit: ev.debit,
      credit: ev.credit,
      runningBalance: Math.abs(runningNet),
      balanceType: runningNet >= 0 ? 'Dr' : 'Cr',
    });
  }

  const finalNet = entries.length > 0 ? runningNet : prePeriodNet;

  return {
    scope: filter.scope,
    party: targetParty,
    branch: selectedBranch,
    includedPartyIds: Array.from(includedPartySet),
    entries,
    openingBalance: Math.abs(prePeriodNet),
    openingBalanceType: prePeriodNet >= 0 ? 'Dr' : 'Cr',
    totalInvoiced,
    totalCredited,
    totalPaid,
    closingBalance: Math.abs(finalNet),
    closingBalanceType: finalNet >= 0 ? 'Dr' : 'Cr',
    netReceivableSigned: finalNet,
  };
}

/**
 * Computes hierarchical outstanding breakdown guaranteeing:
 * `parentStandalone + sum(children) === consolidatedNetReceivable` (zero double-counting).
 */
export function computeHierarchicalOutstanding(params: {
  partyId: string;
  parties: HierarchicalParty[];
  branches: CustomerBranch[];
  invoices: Invoice[];
  vouchers: PaymentVoucher[];
  journalEntries?: JournalEntry[];
  financialYear?: string;
  asOfDate?: string;
}): HierarchicalOutstandingSummary {
  const { partyId, parties, branches, invoices, vouchers, journalEntries = [], financialYear, asOfDate } = params;
  const party = parties.find((p) => p.id === partyId);
  if (!party) throw new Error(`PARTY_NOT_FOUND: Party '${partyId}' not found.`);

  const rootParty = party.parentPartyId
    ? parties.find((p) => p.id === party.parentPartyId) || party
    : party;
  const children = parties.filter((p) => p.parentPartyId === rootParty.id);

  const entityList = [rootParty, ...children];
  const entityBreakdown: HierarchicalOutstandingSummary['entityBreakdown'] = [];
  const branchBreakdown: HierarchicalOutstandingSummary['branchBreakdown'] = [];

  for (const ent of entityList) {
    const ledger = buildHierarchicalLedger({
      filter: { scope: 'entity', partyId: ent.id, financialYear, asOfDate },
      parties,
      branches,
      invoices,
      vouchers,
      journalEntries,
    });
    const entBranches = branches.filter((b) => b.partyId === ent.id);
    entityBreakdown.push({
      partyId: ent.id,
      partyName: ent.name,
      role: ent.id === rootParty.id ? (children.length > 0 ? 'parent' : 'standalone') : 'child',
      netReceivable: ledger.netReceivableSigned,
      totalInvoiced: ledger.totalInvoiced,
      totalPaid: ledger.totalPaid,
      branchCount: entBranches.length,
    });

    for (const br of entBranches) {
      const brLedger = buildHierarchicalLedger({
        filter: { scope: 'branch', partyId: ent.id, branchId: br.id, financialYear, asOfDate },
        parties,
        branches,
        invoices,
        vouchers,
        journalEntries,
      });
      branchBreakdown.push({
        branchId: br.id,
        branchName: br.branchName,
        partyId: ent.id,
        partyName: ent.name,
        netReceivable: brLedger.netReceivableSigned,
        totalInvoiced: brLedger.totalInvoiced,
        totalPaid: brLedger.totalPaid,
      });
    }
  }

  const consolidated = buildHierarchicalLedger({
    filter: { scope: 'parent_consolidated', partyId: rootParty.id, financialYear, asOfDate },
    parties,
    branches,
    invoices,
    vouchers,
    journalEntries,
  });

  const parentStandaloneReceivable = entityBreakdown[0]?.netReceivable || 0;
  const childrenTotalReceivable = round2(
    entityBreakdown.slice(1).reduce((acc, c) => safeAdd(acc, c.netReceivable), 0)
  );
  const sumBranches = round2(branchBreakdown.reduce((acc, b) => safeAdd(acc, b.netReceivable), 0));

  return {
    partyId: rootParty.id,
    partyName: rootParty.name,
    scopeType: children.length > 0 ? 'parent_group' : party.parentPartyId ? 'child_entity' : 'standalone',
    consolidatedNetReceivable: consolidated.netReceivableSigned,
    parentStandaloneReceivable,
    childrenTotalReceivable,
    totalInvoiced: consolidated.totalInvoiced,
    totalPaid: consolidated.totalPaid,
    unallocatedToBranchNet: round2(safeSub(consolidated.netReceivableSigned, sumBranches)),
    entityBreakdown,
    branchBreakdown,
  };
}

/**
 * Enforces configurable credit policy across child, branch, parent consolidated, or both.
 */
export function verifyHierarchicalCreditLimit(req: CreditCheckRequest): CreditCheckResult {
  const { partyId, branchId, proposedInvoiceAmount, parties, branches, invoices, vouchers, journalEntries = [] } = req;
  const party = parties.find((p) => p.id === partyId);
  if (!party) {
    throw new Error(`PARTY_NOT_FOUND: Party '${partyId}' not found.`);
  }

  const policy: PartyCreditPolicy =
    party.creditPolicy ||
    (party.parentPartyId
      ? parties.find((p) => p.id === party.parentPartyId)?.creditPolicy || 'child_independent'
      : 'child_independent');

  if (party.status === 'inactive' || party.isActive === false) {
    return {
      allowed: false,
      policy,
      scopeViolated: 'inactive_party',
      reason: `Customer '${party.name}' is inactive and cannot receive new invoices.`,
      currentOutstanding: 0,
      projectedOutstanding: proposedInvoiceAmount,
    };
  }

  const selectedBranch = branchId ? branches.find((b) => b.id === branchId && b.partyId === partyId) : null;
  if (branchId && (!selectedBranch || !selectedBranch.isActive)) {
    return {
      allowed: false,
      policy,
      scopeViolated: 'inactive_branch',
      reason: 'Selected branch is inactive or invalid for this customer.',
      currentOutstanding: 0,
      projectedOutstanding: proposedInvoiceAmount,
    };
  }

  const childLedger = buildHierarchicalLedger({
    filter: { scope: 'entity', partyId },
    parties,
    branches,
    invoices,
    vouchers,
    journalEntries,
  });

  // 1. Branch-level limit check if applicable
  if (
    selectedBranch &&
    selectedBranch.creditLimit &&
    selectedBranch.creditLimit > 0 &&
    (policy === 'branch_level' || policy === 'both')
  ) {
    const branchLedger = buildHierarchicalLedger({
      filter: { scope: 'branch', partyId, branchId: selectedBranch.id },
      parties,
      branches,
      invoices,
      vouchers,
      journalEntries,
    });
    const projected = round2(safeAdd(branchLedger.netReceivableSigned, proposedInvoiceAmount));
    if (projected > selectedBranch.creditLimit) {
      return {
        allowed: false,
        policy,
        scopeViolated: 'branch_level',
        reason: `Branch '${selectedBranch.branchName}' credit limit ₹${selectedBranch.creditLimit.toLocaleString('en-IN')} exceeded (Projected: ₹${projected.toLocaleString('en-IN')}).`,
        limit: selectedBranch.creditLimit,
        currentOutstanding: branchLedger.netReceivableSigned,
        projectedOutstanding: projected,
      };
    }
  }

  // 2. Child / Entity independent limit check
  if (
    party.creditLimit &&
    party.creditLimit > 0 &&
    (policy === 'child_independent' || policy === 'both')
  ) {
    const projected = round2(safeAdd(childLedger.netReceivableSigned, proposedInvoiceAmount));
    if (projected > party.creditLimit) {
      return {
        allowed: false,
        policy,
        scopeViolated: 'child_independent',
        reason: `Customer '${party.name}' credit limit ₹${party.creditLimit.toLocaleString('en-IN')} exceeded (Projected: ₹${projected.toLocaleString('en-IN')}).`,
        limit: party.creditLimit,
        currentOutstanding: childLedger.netReceivableSigned,
        projectedOutstanding: projected,
      };
    }
  }

  // 3. Parent consolidated limit check
  const parent = party.parentPartyId ? parties.find((p) => p.id === party.parentPartyId) : party;
  const effectiveParentPolicy = parent?.creditPolicy || policy;
  const parentLimit = parent?.creditLimit;
  if (
    parent &&
    parentLimit &&
    parentLimit > 0 &&
    (effectiveParentPolicy === 'parent_consolidated' || effectiveParentPolicy === 'both' || policy === 'parent_consolidated')
  ) {
    const consolidatedLedger = buildHierarchicalLedger({
      filter: { scope: 'parent_consolidated', partyId: parent.id },
      parties,
      branches,
      invoices,
      vouchers,
      journalEntries,
    });
    const projected = round2(safeAdd(consolidatedLedger.netReceivableSigned, proposedInvoiceAmount));
    if (projected > parentLimit) {
      return {
        allowed: false,
        policy,
        scopeViolated: 'parent_consolidated',
        reason: `Consolidated parent '${parent.name}' credit limit ₹${parentLimit.toLocaleString('en-IN')} exceeded (Projected: ₹${projected.toLocaleString('en-IN')}).`,
        limit: parentLimit,
        currentOutstanding: consolidatedLedger.netReceivableSigned,
        projectedOutstanding: projected,
      };
    }
  }

  return {
    allowed: true,
    policy,
    currentOutstanding: childLedger.netReceivableSigned,
    projectedOutstanding: round2(safeAdd(childLedger.netReceivableSigned, proposedInvoiceAmount)),
  };
}

/**
 * Generates zero-double-counting ageing report grouped by entity, parent_consolidated, branch, or customer_group.
 */
export function computeHierarchicalAgeingReport(params: {
  groupBy: 'party' | 'parent_consolidated' | 'branch' | 'customer_group';
  asOfDate: string;
  parties: HierarchicalParty[];
  branches: CustomerBranch[];
  groups?: CustomerGroup[];
  groupMembers?: CustomerGroupMember[];
  invoices: Invoice[];
  financialYear?: string;
  groupId?: string;
}): HierarchicalAgeingRow[] {
  const {
    groupBy,
    asOfDate,
    parties,
    branches,
    groups = [],
    groupMembers = [],
    invoices,
    financialYear,
    groupId,
  } = params;

  const partyById = new Map(parties.map((p) => [p.id, p]));
  const branchById = new Map(branches.map((b) => [b.id, b]));
  const seenInvIds = new Set<string>();

  const validOpenInvoices = invoices.filter((inv) => {
    if (inv.deleted || inv.status === 'Cancelled') return false;
    if (NON_POSTING_INVOICE_TYPES.has(inv.type)) return false;
    if (inv.type.includes('Purchase') || inv.type === 'Credit Note' || inv.type === 'Purchase Return') return false;
    if (String(inv.date).slice(0, 10) > asOfDate) return false;
    if (financialYear && (inv.financialYear || getIndianFinancialYear(inv.date)) !== financialYear) return false;
    if (round2(inv.balanceDue) <= 0.01) return false;
    if (seenInvIds.has(inv.id)) return false;
    seenInvIds.add(inv.id);
    return true;
  });

  const rows = new Map<string, HierarchicalAgeingRow>();

  const addInvoiceToBucket = (
    rowId: string,
    label: string,
    entityType: HierarchicalAgeingRow['entityType'],
    inv: Invoice,
    meta?: { subLabel?: string; partyId?: string; branchId?: string | null; groupId?: string }
  ) => {
    const days = calculateDaysOverdue(inv.dueDate || inv.date, asOfDate);
    const amt = round2(inv.balanceDue);

    let row = rows.get(rowId);
    if (!row) {
      row = {
        rowId,
        label,
        subLabel: meta?.subLabel,
        entityType,
        partyId: meta?.partyId,
        branchId: meta?.branchId,
        groupId: meta?.groupId,
        current: 0,
        days1to30: 0,
        days31to60: 0,
        days61to90: 0,
        days90Plus: 0,
        totalOutstanding: 0,
        openInvoiceCount: 0,
      };
      rows.set(rowId, row);
    }

    const bucket = {
      notDue: row.current,
      days1_30: row.days1to30,
      days31_60: row.days31to60,
      days61_90: row.days61to90,
      above90: row.days90Plus,
      total: row.totalOutstanding,
    };
    assignToAgeingBucket(amt, days, bucket);
    row.current = round2(bucket.notDue);
    row.days1to30 = round2(bucket.days1_30);
    row.days31to60 = round2(bucket.days31_60);
    row.days61to90 = round2(bucket.days61_90);
    row.days90Plus = round2(bucket.above90);
    row.totalOutstanding = round2(bucket.total);
    row.openInvoiceCount += 1;
  };

  for (const inv of validOpenInvoices) {
    const p = partyById.get(inv.partyId);
    if (!p) continue;

    if (groupBy === 'party') {
      addInvoiceToBucket(p.id, p.name, 'party', inv, {
        partyId: p.id,
        subLabel: p.parentPartyId ? `Child of ${partyById.get(p.parentPartyId)?.name || ''}` : undefined,
      });
    } else if (groupBy === 'parent_consolidated') {
      const rootId = p.parentPartyId || p.id;
      const root = partyById.get(rootId) || p;
      addInvoiceToBucket(root.id, root.name, 'parent_consolidated', inv, {
        partyId: root.id,
        subLabel: root.id === p.id ? 'Direct' : `Includes Child: ${p.name}`,
      });
    } else if (groupBy === 'branch') {
      const br = inv.branchId ? branchById.get(inv.branchId) : null;
      const rowKey = br ? `br:${br.id}` : `unalloc:${p.id}`;
      const label = br ? `${p.name} — ${br.branchName}` : `${p.name} (Entity Level / Unallocated)`;
      addInvoiceToBucket(rowKey, label, 'branch', inv, {
        partyId: p.id,
        branchId: br?.id || null,
        subLabel: br?.state || p.state,
      });
    } else if (groupBy === 'customer_group') {
      const partyGroups = groupMembers
        .filter((m) => m.partyId === p.id)
        .filter((m) => !groupId || m.groupId === groupId);
      if (partyGroups.length === 0 && !groupId) {
        addInvoiceToBucket('grp:ungrouped', 'Ungrouped Customers', 'customer_group', inv);
      } else {
        // Assign invoice to matching group(s); filtered single-group mode or distinct group rows
        const seenGroupsForInv = new Set<string>();
        for (const gm of partyGroups) {
          if (seenGroupsForInv.has(gm.groupId)) continue;
          seenGroupsForInv.add(gm.groupId);
          const grp = groups.find((g) => g.id === gm.groupId);
          addInvoiceToBucket(gm.groupId, grp?.name || gm.groupId, 'customer_group', inv, {
            groupId: gm.groupId,
          });
        }
      }
    }
  }

  return Array.from(rows.values()).sort((a, b) => b.totalOutstanding - a.totalOutstanding);
}
