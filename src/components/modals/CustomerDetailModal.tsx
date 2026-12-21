import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Building2,
  GitBranch,
  MapPin,
  FileBadge2,
  PhoneCall,
  Tags,
  Plus,
  Archive,
  CheckCircle2,
  AlertCircle,
  Edit3,
  Link2Off,
  Receipt,
  IndianRupee,
  BookOpen,
  Power,
  Eye,
} from 'lucide-react';
import LucidTabBar from '../shared/LucidTabBar';
import { INDIAN_STATES } from '../../utils/gstEngine';
import { Invoice } from '../../types';
import { JournalEntry, PaymentVoucher } from '../../types/accounting';
import { buildHierarchicalLedger, LedgerScopeMode } from '../../services/accounting/hierarchicalLedger';
import {
  CustomerBranch,
  CustomerGroup,
  GstRegistrationStatus,
  HierarchicalParty,
  PartyContact,
  PartyGstRegistration,
} from '../../types/hierarchy';
import { GSTRegistrationType } from '../../types/workspace';
import {
  CustomerWorkspaceDTO,
  addPartyContact,
  addPartyGstRegistration,
  archiveCustomerBranch,
  assignCustomerParent,
  assignPartyToGroup,
  createCustomerBranch,
  createCustomerGroup,
  getCustomerWorkspace,
  removePartyFromGroup,
  updateCustomerBranch,
  updateHierarchicalCustomer,
  updatePartyContact,
  updatePartyGstRegistration,
} from '../../services/parties/customerHierarchyClient';

interface CustomerDetailModalProps {
  isOpen: boolean;
  party: HierarchicalParty | null;
  allParties: HierarchicalParty[];
  allGroups: CustomerGroup[];
  invoices?: Invoice[];
  paymentVouchers?: PaymentVoucher[];
  journalEntries?: JournalEntry[];
  onClose: () => void;
  onEditParty: (party: HierarchicalParty) => void;
  onCreateInvoice?: (party: HierarchicalParty, branchId?: string, gstRegistrationId?: string) => void;
  onRecordPayment?: (party: HierarchicalParty, direction: 'payment_in' | 'payment_out') => void;
  onViewLedger?: (party: HierarchicalParty) => void;
  onViewInvoice?: (invoice: Invoice) => void;
  onToggleStatus?: (party: HierarchicalParty, nextStatus: 'active' | 'inactive') => Promise<void> | void;
  onRefreshHierarchy: () => void;
}

type DetailTab =
  | 'overview'
  | 'transactions'
  | 'payments'
  | 'ledger'
  | 'hierarchy'
  | 'branches'
  | 'gst'
  | 'contacts'
  | 'groups';

export default function CustomerDetailModal({
  isOpen,
  party,
  allParties,
  allGroups,
  invoices = [],
  paymentVouchers = [],
  journalEntries = [],
  onClose,
  onEditParty,
  onCreateInvoice,
  onRecordPayment,
  onViewLedger,
  onViewInvoice,
  onToggleStatus,
  onRefreshHierarchy,
}: CustomerDetailModalProps) {
  const [activeTab, setActiveTab] = useState<DetailTab>('overview');
  const [detail, setDetail] = useState<CustomerWorkspaceDTO | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [ledgerScope, setLedgerScope] = useState<LedgerScopeMode>('entity');
  const [filterBranchId, setFilterBranchId] = useState<string>('');
  const [filterGstRegId, setFilterGstRegId] = useState<string>('');

  // Form states
  const [selectedParentId, setSelectedParentId] = useState('');
  const [branchForm, setBranchForm] = useState({
    branchName: '',
    branchCode: '',
    address: '',
    city: '',
    state: 'Maharashtra',
    pincode: '',
    phone: '',
    email: '',
    isDefault: false,
  });
  const [gstForm, setGstForm] = useState({
    gstin: '',
    branchId: '',
    registrationType: 'regular' as GSTRegistrationType | 'uin_holder',
    legalName: '',
    tradeName: '',
    effectiveFrom: '',
    isPrimary: false,
  });
  const [contactForm, setContactForm] = useState({
    contactName: '',
    designation: '',
    email: '',
    phone: '',
    branchId: '',
    isPrimary: false,
  });
  const [newGroupName, setNewGroupName] = useState('');
  const [selectedGroupId, setSelectedGroupId] = useState('');

  const buildLocalFallbackWorkspace = (
    targetParty: HierarchicalParty,
    scope: LedgerScopeMode,
    brId: string,
    gstId: string
  ): CustomerWorkspaceDTO => {
    const children = allParties.filter((p) => p.parentPartyId === targetParty.id);
    const parent = targetParty.parentPartyId
      ? allParties.find((p) => p.id === targetParty.parentPartyId) || null
      : null;
    const allowedPartyIds = new Set(
      scope === 'parent_consolidated' ? [targetParty.id, ...children.map((c) => c.id)] : [targetParty.id]
    );
    const scopedInv = invoices.filter(
      (inv) =>
        inv.partyId &&
        allowedPartyIds.has(inv.partyId) &&
        (!brId || inv.branchId === brId) &&
        (!gstId || inv.gstRegistrationId === gstId)
    );
    const scopedPay = paymentVouchers.filter(
      (v) =>
        v.partyId &&
        allowedPartyIds.has(v.partyId) &&
        (!brId || v.branchId === brId) &&
        (!gstId || v.gstRegistrationId === gstId)
    );
    const fallbackLedger = buildHierarchicalLedger({
      filter: { scope: brId ? 'branch' : scope === 'branch' ? 'entity' : scope, partyId: targetParty.id, branchId: brId || undefined },
      parties: allParties,
      branches: [],
      invoices: scopedInv,
      vouchers: scopedPay,
      journalEntries,
    });
    return {
      party: targetParty,
      parent,
      children,
      groups: [],
      branches: [],
      gstRegistrations: [],
      contacts: [],
      invoices: scopedInv,
      paymentVouchers: scopedPay,
      ledger: fallbackLedger,
      outstandingSummary: {
        partyId: targetParty.id,
        partyName: targetParty.name,
        scopeType: children.length > 0 ? 'parent_group' : targetParty.parentPartyId ? 'child_entity' : 'standalone',
        consolidatedNetReceivable: fallbackLedger.netReceivableSigned,
        parentStandaloneReceivable: fallbackLedger.netReceivableSigned,
        childrenTotalReceivable: 0,
        totalInvoiced: fallbackLedger.totalInvoiced,
        totalPaid: fallbackLedger.totalPaid,
        unallocatedToBranchNet: fallbackLedger.netReceivableSigned,
        entityBreakdown: [],
        branchBreakdown: [],
      },
      appliedFilter: {
        scope: brId ? 'branch' : scope,
        branchId: brId || null,
        gstRegistrationId: gstId || null,
      },
    };
  };

  const loadDetail = async (
    scopeOverride?: LedgerScopeMode,
    branchOverride?: string,
    gstOverride?: string
  ) => {
    if (!party) return;
    const effScope = scopeOverride ?? ledgerScope;
    const effBranch = branchOverride ?? filterBranchId;
    const effGst = gstOverride ?? filterGstRegId;
    setLoading(true);
    setError('');
    try {
      const data = await getCustomerWorkspace(party.id, {
        scope: effBranch ? 'branch' : effScope,
        branchId: effBranch || undefined,
        gstRegistrationId: effGst || undefined,
      });
      setDetail(data);
      setSelectedParentId(data.party.parentPartyId || '');
    } catch (err: any) {
      // Graceful fallback to strictly ID-filtered local view when offline or remote record is queued
      setDetail(buildLocalFallbackWorkspace(party, effScope, effBranch, effGst));
      if (!String(err?.message || '').includes('Failed to fetch')) {
        setError(err?.message || 'Showing local workspace snapshot.');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen && party) {
      setActiveTab('overview');
      setLedgerScope('entity');
      setFilterBranchId('');
      setFilterGstRegId('');
      setNotice('');
      setError('');
      loadDetail('entity', '', '');
    }
  }, [isOpen, party?.id]);

  const activeParty = detail?.party || party;
  const partyBranches = detail?.branches || [];
  const partyGstRegs = detail?.gstRegistrations || [];

  const workspaceInvoices = useMemo(() => {
    const source = detail?.invoices || [];
    return source.filter((inv) => {
      if (!activeParty) return false;
      const validPartyIds = new Set(
        ledgerScope === 'parent_consolidated'
          ? [activeParty.id, ...(detail?.children || []).map((c) => c.id)]
          : [activeParty.id]
      );
      if (!inv.partyId || !validPartyIds.has(inv.partyId)) return false;
      if (filterBranchId && inv.branchId !== filterBranchId) return false;
      if (filterGstRegId && inv.gstRegistrationId !== filterGstRegId) return false;
      return true;
    });
  }, [detail, activeParty?.id, ledgerScope, filterBranchId, filterGstRegId]);

  const workspacePayments = useMemo(() => {
    const source = detail?.paymentVouchers || [];
    return source.filter((v) => {
      if (!activeParty) return false;
      const validPartyIds = new Set(
        ledgerScope === 'parent_consolidated'
          ? [activeParty.id, ...(detail?.children || []).map((c) => c.id)]
          : [activeParty.id]
      );
      if (!v.partyId || !validPartyIds.has(v.partyId)) return false;
      if (filterBranchId && v.branchId !== filterBranchId) return false;
      if (filterGstRegId && v.gstRegistrationId !== filterGstRegId) return false;
      return true;
    });
  }, [detail, activeParty?.id, ledgerScope, filterBranchId, filterGstRegId]);

  if (!isOpen || !party || !activeParty) return null;

  const eligibleParents = allParties.filter(
    (p) =>
      p.id !== activeParty.id &&
      !p.parentPartyId &&
      p.status !== 'inactive'
  );

  const runAction = async (fn: () => Promise<void>, successMessage: string) => {
    setError('');
    setNotice('');
    try {
      await fn();
      await loadDetail();
      onRefreshHierarchy();
      setNotice(successMessage);
    } catch (err: any) {
      setError(err?.message || 'Operation failed.');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs">
      <div className="w-full max-w-4xl rounded-xl bg-white shadow-xl border border-[#E8DFCF] overflow-hidden flex flex-col max-h-[88vh]">
        {/* Header */}
        <div className="flex items-center justify-between bg-[#FFFBF3] px-6 py-4 border-b border-[#E8DFCF]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2.5 rounded-lg bg-[#EAF5FD] text-[#1F86CC] border border-[#3BA0E6]/30 shrink-0">
              <Building2 size={18} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base font-bold text-[#12263A] truncate">
                  {activeParty.displayName || activeParty.name}
                </h2>
                <span className="px-2 py-0.5 rounded-sm text-[10px] font-semibold bg-[#EAF5FD] text-[#1F86CC] border border-[#3BA0E6]/30 uppercase">
                  {activeParty.parentPartyId
                    ? 'Child Customer'
                    : (detail?.children.length || 0) > 0 || activeParty.partyKind === 'parent_group'
                    ? 'Parent Customer'
                    : 'Standalone'}
                </span>
                {activeParty.status === 'inactive' && (
                  <span className="px-2 py-0.5 rounded-sm text-[10px] font-semibold bg-[#FDECEC] text-[#C23B3B] border border-[#C23B3B]/30">
                    Inactive
                  </span>
                )}
              </div>
              <p className="text-xs text-[#3E5368] truncate mt-0.5">
                {activeParty.legalName && activeParty.legalName !== activeParty.name
                  ? `Legal: ${activeParty.legalName} • `
                  : ''}
                {activeParty.gstin ? `Primary GSTIN: ${activeParty.gstin}` : 'Unregistered'} •{' '}
                {activeParty.state}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {onCreateInvoice && activeParty.status !== 'inactive' && (activeParty.type === 'customer' || activeParty.dualRole) && (
              <button
                type="button"
                onClick={() => onCreateInvoice(activeParty, filterBranchId || undefined, filterGstRegId || undefined)}
                className="flex items-center gap-1 rounded-lg bg-[#E0771A] hover:bg-[#B85D0F] px-3 py-1.5 text-xs font-semibold text-white transition cursor-pointer"
              >
                <Receipt size={13} /> New Invoice
              </button>
            )}
            {onRecordPayment && (
              <button
                type="button"
                onClick={() =>
                  onRecordPayment(
                    activeParty,
                    activeParty.type === 'supplier' ? 'payment_out' : 'payment_in'
                  )
                }
                className="flex items-center gap-1 rounded-lg border border-[#1E8E5A]/30 bg-[#E6F6EE] hover:bg-[#1E8E5A]/15 px-3 py-1.5 text-xs font-semibold text-[#1E8E5A] transition cursor-pointer"
              >
                <IndianRupee size={13} /> {activeParty.type === 'supplier' ? 'Pay' : 'Receive Payment'}
              </button>
            )}
            {onViewLedger && (
              <button
                type="button"
                onClick={() => onViewLedger(activeParty)}
                className="flex items-center gap-1 rounded-lg border border-[#E8DFCF] bg-white hover:bg-[#EAF5FD] px-3 py-1.5 text-xs font-semibold text-[#1F86CC] transition cursor-pointer"
              >
                <BookOpen size={13} /> Statement
              </button>
            )}
            <button
              type="button"
              onClick={() => onEditParty(activeParty)}
              className="flex items-center gap-1 rounded-lg border border-[#E8DFCF] bg-white hover:bg-[#EAF5FD] px-3 py-1.5 text-xs font-semibold text-[#12263A] transition cursor-pointer"
            >
              <Edit3 size={13} /> Edit
            </button>
            <button
              type="button"
              onClick={() =>
                runAction(async () => {
                  const nextStatus = activeParty.status === 'inactive' ? 'active' : 'inactive';
                  try {
                    await updateHierarchicalCustomer(activeParty.id, { status: nextStatus });
                  } catch {
                    // Fallback to caller handler when local-only/offline
                  }
                  if (onToggleStatus) {
                    await onToggleStatus(activeParty, nextStatus);
                  }
                }, activeParty.status === 'inactive' ? 'Customer reactivated.' : 'Customer marked inactive.')
              }
              className={`flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition cursor-pointer ${
                activeParty.status === 'inactive'
                  ? 'border-[#1E8E5A]/30 bg-[#E6F6EE] text-[#1E8E5A]'
                  : 'border-[#C23B3B]/30 bg-[#FDECEC] text-[#C23B3B]'
              }`}
              title={activeParty.status === 'inactive' ? 'Reactivate Customer' : 'Deactivate Customer'}
            >
              <Power size={13} />
              <span>{activeParty.status === 'inactive' ? 'Activate' : 'Deactivate'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-[#3E5368] hover:bg-[#EAF5FD] hover:text-[#12263A] transition cursor-pointer"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="px-6 pt-3 bg-[#FFF8EC]/60 border-b border-[#E8DFCF] overflow-x-auto">
          <LucidTabBar
            layoutId="customer-detail-tabs"
            activeTab={activeTab}
            onChange={(id) => setActiveTab(id as DetailTab)}
            tabs={[
              { id: 'overview', label: 'Overview' },
              { id: 'transactions', label: `Invoices (${workspaceInvoices.length})` },
              { id: 'payments', label: `Payments (${workspacePayments.length})` },
              { id: 'ledger', label: 'Ledger' },
              { id: 'hierarchy', label: `Hierarchy (${detail?.children.length || 0})` },
              { id: 'branches', label: `Branches (${detail?.branches.length || 0})` },
              { id: 'gst', label: `GSTINs (${detail?.gstRegistrations.length || 0})` },
              { id: 'contacts', label: `Contacts (${detail?.contacts.length || 0})` },
              { id: 'groups', label: `Groups (${detail?.groups.length || 0})` },
            ]}
          />
        </div>

        {/* Customer-Scoped Branch / GSTIN Context Filter */}
        {(partyBranches.length > 0 || partyGstRegs.length > 0 || (detail?.children.length || 0) > 0) && (
          <div className="px-6 py-2 bg-[#FFFBF3] border-b border-[#E8DFCF] flex flex-wrap items-center gap-2 text-xs">
            <span className="font-semibold text-[#3E5368]">Workspace Scope:</span>
            <select
              value={filterBranchId ? `branch:${filterBranchId}` : ledgerScope}
              onChange={(e) => {
                const v = e.target.value;
                if (v.startsWith('branch:')) {
                  const brId = v.slice('branch:'.length);
                  setFilterBranchId(brId);
                  setLedgerScope('branch');
                  loadDetail('branch', brId, filterGstRegId);
                } else {
                  const sc = (v === 'parent_consolidated' ? 'parent_consolidated' : 'entity') as LedgerScopeMode;
                  setFilterBranchId('');
                  setLedgerScope(sc);
                  loadDetail(sc, '', filterGstRegId);
                }
              }}
              className="rounded-lg border border-[#E8DFCF] bg-white px-2.5 py-1 text-xs text-[#12263A]"
            >
              <option value="entity">This Customer Only ({activeParty.name})</option>
              {(detail?.children.length || 0) > 0 && (
                <option value="parent_consolidated">Consolidated Family ({1 + (detail?.children.length || 0)} entities)</option>
              )}
              {partyBranches.map((br) => (
                <option key={br.id} value={`branch:${br.id}`}>
                  Branch: {br.branchName} ({br.state})
                </option>
              ))}
            </select>
            {partyGstRegs.length > 0 && (
              <select
                value={filterGstRegId}
                onChange={(e) => {
                  const gId = e.target.value;
                  setFilterGstRegId(gId);
                  loadDetail(ledgerScope, filterBranchId, gId);
                }}
                className="rounded-lg border border-[#E8DFCF] bg-white px-2.5 py-1 text-xs text-[#12263A]"
              >
                <option value="">All Customer GSTINs</option>
                {partyGstRegs.map((g) => (
                  <option key={g.id} value={g.id}>
                    GSTIN: {g.gstin}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-4 flex-1 bg-white">
          {error && (
            <div className="flex items-center gap-2 rounded-lg bg-[#FDECEC] border border-[#C23B3B]/30 px-3.5 py-2.5 text-xs text-[#C23B3B] font-medium">
              <AlertCircle size={15} className="shrink-0" />
              <span>{error}</span>
            </div>
          )}
          {notice && (
            <div className="flex items-center gap-2 rounded-lg bg-[#E6F6EE] border border-[#1E8E5A]/30 px-3.5 py-2.5 text-xs text-[#1E8E5A] font-medium">
              <CheckCircle2 size={15} className="shrink-0" />
              <span>{notice}</span>
            </div>
          )}

          {loading ? (
            <div className="py-10 text-center text-xs text-[#3E5368]">
              Loading customer hierarchy records...
            </div>
          ) : (
            <>
              {/* OVERVIEW TAB */}
              {activeTab === 'overview' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div className="rounded-xl border border-[#E8DFCF] bg-[#FFFBF3] p-3">
                      <span className="text-[11px] text-[#3E5368] block">Closing Balance</span>
                      <span className="text-base font-bold text-[#E0771A] tabular-nums">
                        ₹{Number(detail?.ledger?.closingBalance ?? Math.abs(activeParty.outstandingBalance || 0)).toLocaleString('en-IN')}{' '}
                        <span className="text-[11px] font-semibold">
                          ({detail?.ledger?.closingBalanceType || (activeParty.type === 'supplier' ? 'Cr' : 'Dr')})
                        </span>
                      </span>
                    </div>
                    <div className="rounded-xl border border-[#E8DFCF] bg-white p-3">
                      <span className="text-[11px] text-[#3E5368] block">Total Billed</span>
                      <span className="text-base font-bold text-[#12263A] tabular-nums">
                        ₹{Number(detail?.ledger?.totalInvoiced ?? 0).toLocaleString('en-IN')}
                      </span>
                    </div>
                    <div className="rounded-xl border border-[#E8DFCF] bg-white p-3">
                      <span className="text-[11px] text-[#3E5368] block">Total Paid / Received</span>
                      <span className="text-base font-bold text-[#1E8E5A] tabular-nums">
                        ₹{Number(detail?.ledger?.totalPaid ?? 0).toLocaleString('en-IN')}
                      </span>
                    </div>
                    <div className="rounded-xl border border-[#E8DFCF] bg-white p-3">
                      <span className="text-[11px] text-[#3E5368] block">Credit Terms</span>
                      <span className="text-sm font-bold text-[#12263A]">
                        {activeParty.creditLimit && activeParty.creditLimit > 0
                          ? `₹${activeParty.creditLimit.toLocaleString('en-IN')}`
                          : 'No Limit'}{' '}
                        • {activeParty.creditPeriodDays ?? 30}d
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="rounded-xl border border-[#E8DFCF] bg-[#FFFBF3] p-4 space-y-2 text-xs">
                      <h3 className="font-bold text-[#12263A] uppercase tracking-wider text-[11px]">
                        Identity, Contact & Tax Profile
                      </h3>
                      <div className="grid grid-cols-2 gap-y-1.5 text-[#3E5368]">
                        <span>Commercial Name:</span>
                        <span className="font-semibold text-[#12263A]">{activeParty.name}</span>
                        <span>Legal / Display:</span>
                        <span className="font-semibold text-[#12263A]">
                          {activeParty.legalName || activeParty.name}
                          {activeParty.displayName && activeParty.displayName !== activeParty.name
                            ? ` (${activeParty.displayName})`
                            : ''}
                        </span>
                        <span>Phone / Email:</span>
                        <span className="font-medium text-[#12263A] truncate">
                          {activeParty.phone || 'N/A'} {activeParty.email ? `• ${activeParty.email}` : ''}
                        </span>
                        <span>PAN / GST Type:</span>
                        <span className="font-mono text-[#12263A]">
                          {activeParty.pan || 'N/A'} • {activeParty.registrationType || 'regular'}
                        </span>
                        <span>Primary GSTIN:</span>
                        <span className="font-mono text-[#12263A]">{activeParty.gstin || 'Unregistered'}</span>
                        <span>Role Mode:</span>
                        <span className="font-semibold text-[#12263A]">
                          {activeParty.dualRole
                            ? 'Customer & Supplier (Dual Role)'
                            : activeParty.type === 'customer'
                            ? 'Customer'
                            : 'Supplier'}
                        </span>
                        <span>Opening Balance:</span>
                        <span className="font-semibold text-[#12263A]">
                          ₹{Number(activeParty.openingBalance || 0).toLocaleString('en-IN')} (
                          {activeParty.openingBalanceType === 'credit' ? 'Cr' : 'Dr'})
                        </span>
                      </div>
                    </div>

                    <div className="rounded-xl border border-[#E8DFCF] bg-[#FFFBF3] p-4 space-y-2 text-xs">
                      <h3 className="font-bold text-[#12263A] uppercase tracking-wider text-[11px]">
                        Relationship, Policy & Addresses
                      </h3>
                      <div className="grid grid-cols-2 gap-y-1.5 text-[#3E5368]">
                        <span>Parent Entity:</span>
                        <span className="font-semibold text-[#12263A]">{detail?.parent?.name || 'None (Top-Level)'}</span>
                        <span>Child Customers:</span>
                        <span className="font-semibold text-[#12263A]">{detail?.children.length || 0}</span>
                        <span>Active Branches:</span>
                        <span className="font-semibold text-[#12263A]">
                          {detail?.branches.filter((b) => b.isActive).length || 0}
                        </span>
                        <span>Credit Policy:</span>
                        <span className="font-semibold text-[#12263A]">
                          {activeParty.creditPolicy || 'child_independent'}
                        </span>
                        <span>Customer Groups:</span>
                        <span className="font-semibold text-[#12263A]">
                          {detail?.groups.length ? detail.groups.map((g) => g.name).join(', ') : 'Ungrouped'}
                        </span>
                      </div>
                      <p className="pt-2 border-t border-[#E8DFCF] text-[#3E5368]">
                        Billing Address: <span className="text-[#12263A]">{activeParty.billingAddress || 'N/A'}</span>
                      </p>
                      {activeParty.shippingAddress && (
                        <p className="text-[#3E5368]">
                          Shipping Address: <span className="text-[#12263A]">{activeParty.shippingAddress}</span>
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* TRANSACTIONS TAB */}
              {activeTab === 'transactions' && (
                <div className="space-y-3 text-xs">
                  <div className="flex items-center justify-between">
                    <p className="text-[#3E5368]">
                      Showing strictly ID-matched documents for <strong>{activeParty.name}</strong>
                      {filterBranchId ? ' (filtered by selected branch)' : ''}.
                    </p>
                    {onCreateInvoice && activeParty.status !== 'inactive' && (
                      <button
                        type="button"
                        onClick={() => onCreateInvoice(activeParty, filterBranchId || undefined, filterGstRegId || undefined)}
                        className="flex items-center gap-1 rounded-lg bg-[#E0771A] hover:bg-[#B85D0F] px-3 py-1.5 font-semibold text-white cursor-pointer"
                      >
                        <Plus size={13} /> New Invoice
                      </button>
                    )}
                  </div>
                  <div className="divide-y divide-[#E8DFCF] rounded-xl border border-[#E8DFCF]">
                    {workspaceInvoices.length === 0 ? (
                      <div className="p-6 text-center text-[#3E5368]">
                        No invoices or bills recorded for this scope yet.
                      </div>
                    ) : (
                      workspaceInvoices.map((inv) => (
                        <div key={inv.id} className="p-3.5 flex items-center justify-between gap-3 hover:bg-[#FFFBF3]">
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-bold text-[#12263A]">{inv.invoiceNumber}</span>
                              <span className="px-2 py-0.5 rounded-sm text-[10px] font-semibold bg-[#EAF5FD] text-[#1F86CC]">
                                {inv.type}
                              </span>
                              <span className="text-[11px] text-[#3E5368]">{inv.date}</span>
                            </div>
                            <p className="text-[11px] text-[#3E5368] mt-0.5">
                              Status: {inv.status} • Payment: {inv.paymentStatus}
                              {inv.billedGstinSnapshot ? ` • GSTIN: ${inv.billedGstinSnapshot}` : ''}
                            </p>
                          </div>
                          <div className="flex items-center gap-3">
                            <div className="text-right">
                              <span className="font-bold text-[#12263A] tabular-nums block">
                                ₹{Number(inv.grandTotal || 0).toLocaleString('en-IN')}
                              </span>
                              {inv.balanceDue > 0 && (
                                <span className="text-[11px] text-[#E0771A] tabular-nums">
                                  Due: ₹{Number(inv.balanceDue).toLocaleString('en-IN')}
                                </span>
                              )}
                            </div>
                            {onViewInvoice && (
                              <button
                                type="button"
                                onClick={() => onViewInvoice(inv)}
                                className="flex items-center gap-1 rounded-lg border border-[#E8DFCF] px-2.5 py-1 text-xs font-semibold text-[#1F86CC] hover:bg-[#EAF5FD] cursor-pointer"
                              >
                                <Eye size={12} /> View
                              </button>
                            )}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}

              {/* PAYMENTS TAB */}
              {activeTab === 'payments' && (
                <div className="space-y-3 text-xs">
                  <div className="flex items-center justify-between">
                    <p className="text-[#3E5368]">
                      Receipts & supplier disbursements linked strictly by party ID.
                    </p>
                    {onRecordPayment && (
                      <div className="flex items-center gap-2">
                        {(activeParty.type === 'customer' || activeParty.dualRole) && (
                          <button
                            type="button"
                            onClick={() => onRecordPayment(activeParty, 'payment_in')}
                            className="flex items-center gap-1 rounded-lg bg-[#1E8E5A] hover:bg-[#166D45] px-3 py-1.5 font-semibold text-white cursor-pointer"
                          >
                            <Plus size={13} /> Receive Payment
                          </button>
                        )}
                        {(activeParty.type === 'supplier' || activeParty.dualRole) && (
                          <button
                            type="button"
                            onClick={() => onRecordPayment(activeParty, 'payment_out')}
                            className="flex items-center gap-1 rounded-lg bg-[#E0771A] hover:bg-[#B85D0F] px-3 py-1.5 font-semibold text-white cursor-pointer"
                          >
                            <Plus size={13} /> Pay Supplier
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="divide-y divide-[#E8DFCF] rounded-xl border border-[#E8DFCF]">
                    {workspacePayments.length === 0 ? (
                      <div className="p-6 text-center text-[#3E5368]">
                        No payment vouchers found for this customer scope.
                      </div>
                    ) : (
                      workspacePayments.map((v) => (
                        <div key={v.id} className="p-3.5 flex items-center justify-between gap-3">
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-bold text-[#12263A]">{v.voucherNumber}</span>
                              <span
                                className={`px-2 py-0.5 rounded-sm text-[10px] font-semibold ${
                                  v.type === 'payment_in'
                                    ? 'bg-[#E6F6EE] text-[#1E8E5A]'
                                    : 'bg-[#FFF8EC] text-[#E0771A]'
                                }`}
                              >
                                {v.type === 'payment_in' ? 'Receipt' : 'Disbursement'}
                              </span>
                              <span className="text-[11px] text-[#3E5368]">{v.date}</span>
                            </div>
                            <p className="text-[11px] text-[#3E5368] mt-0.5">
                              Mode: {v.paymentMode} {v.referenceNumber ? `• Ref: ${v.referenceNumber}` : ''}
                            </p>
                          </div>
                          <span className="font-bold text-[#12263A] tabular-nums">
                            ₹{Number(v.amount || 0).toLocaleString('en-IN')}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}

              {/* LEDGER TAB */}
              {activeTab === 'ledger' && (
                <div className="space-y-3 text-xs">
                  <div className="flex items-center justify-between rounded-xl border border-[#E8DFCF] bg-[#FFFBF3] p-3">
                    <div>
                      <span className="text-[#3E5368] block text-[11px]">
                        Reconciled Ledger Closing ({detail?.ledger?.scope || ledgerScope})
                      </span>
                      <span className="text-base font-bold text-[#E0771A] tabular-nums">
                        ₹{Number(detail?.ledger?.closingBalance ?? 0).toLocaleString('en-IN')}{' '}
                        ({detail?.ledger?.closingBalanceType || 'Dr'})
                      </span>
                    </div>
                    {onViewLedger && (
                      <button
                        type="button"
                        onClick={() => onViewLedger(activeParty)}
                        className="flex items-center gap-1.5 rounded-lg bg-[#1F86CC] hover:bg-[#166EA8] px-3 py-1.5 font-semibold text-white cursor-pointer"
                      >
                        <BookOpen size={13} /> Open Printable Statement
                      </button>
                    )}
                  </div>
                  <div className="overflow-x-auto rounded-xl border border-[#E8DFCF]">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="bg-[#FFFBF3] border-b border-[#E8DFCF] text-[11px] text-[#3E5368]">
                          <th className="py-2 px-3">Date</th>
                          <th className="py-2 px-3">Ref</th>
                          <th className="py-2 px-3">Narration</th>
                          <th className="py-2 px-3 text-right">Debit</th>
                          <th className="py-2 px-3 text-right">Credit</th>
                          <th className="py-2 px-3 text-right">Balance</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E8DFCF]">
                        {(detail?.ledger?.entries || []).length === 0 ? (
                          <tr>
                            <td colSpan={6} className="py-6 text-center text-[#3E5368]">
                              No ledger entries posted for this scope.
                            </td>
                          </tr>
                        ) : (
                          (detail?.ledger?.entries || []).map((entry) => (
                            <tr key={entry.id}>
                              <td className="py-2 px-3 whitespace-nowrap">{entry.date}</td>
                              <td className="py-2 px-3 font-medium text-[#12263A] whitespace-nowrap">
                                {entry.referenceNumber}
                              </td>
                              <td className="py-2 px-3 text-[#3E5368]">{entry.narration}</td>
                              <td className="py-2 px-3 text-right tabular-nums">
                                {entry.debit > 0 ? `₹${entry.debit.toLocaleString('en-IN')}` : '-'}
                              </td>
                              <td className="py-2 px-3 text-right tabular-nums">
                                {entry.credit > 0 ? `₹${entry.credit.toLocaleString('en-IN')}` : '-'}
                              </td>
                              <td className="py-2 px-3 text-right font-semibold tabular-nums whitespace-nowrap">
                                ₹{entry.runningBalance.toLocaleString('en-IN')} ({entry.balanceType})
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* HIERARCHY TAB */}
              {activeTab === 'hierarchy' && (
                <div className="space-y-4">
                  <div className="rounded-xl border border-[#E8DFCF] bg-[#FFFBF3] p-4 space-y-3">
                    <div className="flex items-center gap-2">
                      <GitBranch size={16} className="text-[#1F86CC]" />
                      <h3 className="text-sm font-bold text-[#12263A]">Parent Customer Link (Max 1 Level)</h3>
                    </div>
                    <p className="text-xs text-[#3E5368]">
                      Link this customer beneath a parent customer group head. Circular links and 3-level chains are blocked by database constraints.
                    </p>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <select
                        value={selectedParentId}
                        onChange={(e) => setSelectedParentId(e.target.value)}
                        disabled={(detail?.children.length || 0) > 0}
                        className="flex-1 rounded-lg border border-[#E8DFCF] bg-white px-3 py-2 text-xs text-[#12263A] disabled:opacity-60"
                      >
                        <option value="">-- No Parent (Top-level Customer) --</option>
                        {eligibleParents.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} {p.gstin ? `(${p.gstin})` : ''}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={(detail?.children.length || 0) > 0}
                        onClick={() =>
                          runAction(
                            async () => {
                              await assignCustomerParent(activeParty.id, selectedParentId || null);
                            },
                            selectedParentId
                              ? 'Parent customer linked cleanly.'
                              : 'Parent customer relationship removed.'
                          )
                        }
                        className="rounded-lg bg-[#E0771A] hover:bg-[#B85D0F] disabled:opacity-50 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
                      >
                        Update Parent
                      </button>
                      {activeParty.parentPartyId && (
                        <button
                          type="button"
                          onClick={() =>
                            runAction(async () => {
                              setSelectedParentId('');
                              await assignCustomerParent(activeParty.id, null);
                            }, 'Unlinked from parent customer.')
                          }
                          className="flex items-center gap-1 rounded-lg border border-[#E8DFCF] bg-white px-3 py-2 text-xs font-semibold text-[#C23B3B] hover:bg-[#FDECEC] cursor-pointer"
                        >
                          <Link2Off size={13} /> Unlink
                        </button>
                      )}
                    </div>
                    {(detail?.children.length || 0) > 0 && (
                      <p className="text-[11px] text-[#E0771A] font-medium">
                        This entity currently manages {detail?.children.length} child customer(s) and cannot be made a child entity.
                      </p>
                    )}
                  </div>

                  <div className="rounded-xl border border-[#E8DFCF] p-4 space-y-2.5">
                    <h3 className="text-sm font-bold text-[#12263A]">Linked Child Customers ({detail?.children.length || 0})</h3>
                    {detail?.children.length ? (
                      <div className="divide-y divide-[#E8DFCF]">
                        {detail.children.map((child) => (
                          <div key={child.id} className="py-2.5 flex items-center justify-between text-xs">
                            <div>
                              <span className="font-bold text-[#12263A]">{child.name}</span>
                              <span className="ml-2 text-[#3E5368] font-mono">
                                {child.gstin || 'Unregistered'}
                              </span>
                              <p className="text-[11px] text-[#3E5368]">
                                {child.state} • {child.phone}
                              </p>
                            </div>
                            <span
                              className={`px-2 py-0.5 rounded-sm text-[10px] font-semibold ${
                                child.status === 'inactive'
                                  ? 'bg-[#FDECEC] text-[#C23B3B]'
                                  : 'bg-[#E6F6EE] text-[#1E8E5A]'
                              }`}
                            >
                              {child.status || 'active'}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-[#3E5368]">No child entities linked under this customer.</p>
                    )}
                  </div>
                </div>
              )}

              {/* BRANCHES TAB */}
              {activeTab === 'branches' && (
                <div className="space-y-4">
                  <div className="rounded-xl border border-[#E8DFCF] bg-[#FFFBF3] p-4 space-y-3">
                    <div className="flex items-center gap-2">
                      <MapPin size={16} className="text-[#1F86CC]" />
                      <h3 className="text-sm font-bold text-[#12263A]">Add Physical / Operational Branch</h3>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                      <input
                        placeholder="Branch Name * (e.g. Pune Plant)"
                        value={branchForm.branchName}
                        onChange={(e) => setBranchForm((s) => ({ ...s, branchName: e.target.value }))}
                        className="rounded-lg border border-[#E8DFCF] bg-white px-3 py-2"
                      />
                      <input
                        placeholder="Branch Code (optional)"
                        value={branchForm.branchCode}
                        onChange={(e) => setBranchForm((s) => ({ ...s, branchCode: e.target.value }))}
                        className="rounded-lg border border-[#E8DFCF] bg-white px-3 py-2"
                      />
                      <select
                        value={branchForm.state}
                        onChange={(e) => setBranchForm((s) => ({ ...s, state: e.target.value }))}
                        className="rounded-lg border border-[#E8DFCF] bg-white px-3 py-2"
                      >
                        {INDIAN_STATES.map((st) => (
                          <option key={st} value={st}>{st}</option>
                        ))}
                      </select>
                      <input
                        placeholder="Street Address"
                        value={branchForm.address}
                        onChange={(e) => setBranchForm((s) => ({ ...s, address: e.target.value }))}
                        className="sm:col-span-2 rounded-lg border border-[#E8DFCF] bg-white px-3 py-2"
                      />
                      <input
                        placeholder="PIN Code (6 digits)"
                        maxLength={6}
                        value={branchForm.pincode}
                        onChange={(e) => setBranchForm((s) => ({ ...s, pincode: e.target.value }))}
                        className="rounded-lg border border-[#E8DFCF] bg-white px-3 py-2 font-mono"
                      />
                    </div>
                    <div className="flex items-center justify-between">
                      <label className="flex items-center gap-2 text-xs text-[#3E5368] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={branchForm.isDefault}
                          onChange={(e) => setBranchForm((s) => ({ ...s, isDefault: e.target.checked }))}
                        />
                        Set as default billing branch
                      </label>
                      <button
                        type="button"
                        onClick={() =>
                          runAction(async () => {
                            await createCustomerBranch(activeParty.id, branchForm);
                            setBranchForm({
                              branchName: '',
                              branchCode: '',
                              address: '',
                              city: '',
                              state: activeParty.state || 'Maharashtra',
                              pincode: '',
                              phone: '',
                              email: '',
                              isDefault: false,
                            });
                          }, 'Branch saved.')
                        }
                        className="flex items-center gap-1 rounded-lg bg-[#E0771A] hover:bg-[#B85D0F] px-3.5 py-2 text-xs font-semibold text-white cursor-pointer"
                      >
                        <Plus size={14} /> Add Branch
                      </button>
                    </div>
                  </div>

                  <div className="divide-y divide-[#E8DFCF] rounded-xl border border-[#E8DFCF]">
                    {detail?.branches.length ? (
                      detail.branches.map((br) => (
                        <div key={br.id} className="p-3.5 flex items-center justify-between gap-3 text-xs">
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-bold text-[#12263A]">{br.branchName}</span>
                              {br.branchCode && (
                                <span className="font-mono text-[10px] px-1.5 py-0.5 bg-[#FFFBF3] border border-[#E8DFCF] rounded-sm">
                                  {br.branchCode}
                                </span>
                              )}
                              {br.isDefault && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded-sm bg-[#EAF5FD] text-[#1F86CC] font-semibold">
                                  Default
                                </span>
                              )}
                              {!br.isActive && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded-sm bg-[#FDECEC] text-[#C23B3B] font-semibold">
                                  Archived
                                </span>
                              )}
                            </div>
                            <p className="text-[#3E5368] mt-0.5">
                              {br.address || 'No street address'} • {br.state} {br.pincode ? `- ${br.pincode}` : ''}
                            </p>
                          </div>
                          {br.isActive && (
                            <div className="flex items-center gap-2 shrink-0">
                              {!br.isDefault && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    runAction(
                                      async () => {
                                        await updateCustomerBranch(activeParty.id, br.id, { isDefault: true });
                                      },
                                      'Default branch updated.'
                                    )
                                  }
                                  className="px-2.5 py-1 rounded-md border border-[#E8DFCF] text-[#1F86CC] hover:bg-[#EAF5FD] cursor-pointer"
                                >
                                  Make Default
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  runAction(
                                    async () => {
                                      await archiveCustomerBranch(activeParty.id, br.id);
                                    },
                                    'Branch archived (historical invoices preserved).'
                                  )
                                }
                                className="flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#E8DFCF] text-[#C23B3B] hover:bg-[#FDECEC] cursor-pointer"
                              >
                                <Archive size={12} /> Archive
                              </button>
                            </div>
                          )}
                        </div>
                      ))
                    ) : (
                      <div className="p-6 text-center text-xs text-[#3E5368]">
                        No operational branches added yet. Shipping addresses are never auto-converted into branches.
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* GST REGISTRATIONS TAB */}
              {activeTab === 'gst' && (
                <div className="space-y-4">
                  <div className="rounded-xl border border-[#E8DFCF] bg-[#FFFBF3] p-4 space-y-3">
                    <div className="flex items-center gap-2">
                      <FileBadge2 size={16} className="text-[#1F86CC]" />
                      <h3 className="text-sm font-bold text-[#12263A]">Add GST Registration</h3>
                    </div>
                    <p className="text-[11px] text-[#3E5368]">
                      Validates 15-character GSTIN syntax and state-code prefix consistency. Historical GSTINs stay attached to past invoices without alteration.
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                      <input
                        placeholder="15-char GSTIN * (e.g. 27AABCU9603R1ZM)"
                        maxLength={15}
                        value={gstForm.gstin}
                        onChange={(e) => setGstForm((s) => ({ ...s, gstin: e.target.value.toUpperCase() }))}
                        className="rounded-lg border border-[#E8DFCF] bg-white px-3 py-2 font-mono uppercase"
                      />
                      <select
                        value={gstForm.registrationType}
                        onChange={(e) => setGstForm((s) => ({ ...s, registrationType: e.target.value as any }))}
                        className="rounded-lg border border-[#E8DFCF] bg-white px-3 py-2"
                      >
                        <option value="regular">Regular</option>
                        <option value="composition">Composition</option>
                        <option value="sez">SEZ</option>
                        <option value="uin_holder">UIN Holder</option>
                      </select>
                      <select
                        value={gstForm.branchId}
                        onChange={(e) => setGstForm((s) => ({ ...s, branchId: e.target.value }))}
                        className="rounded-lg border border-[#E8DFCF] bg-white px-3 py-2"
                      >
                        <option value="">-- Entity-Wide (No Specific Branch) --</option>
                        {(detail?.branches || []).filter((b) => b.isActive).map((b) => (
                          <option key={b.id} value={b.id}>{b.branchName}</option>
                        ))}
                      </select>
                    </div>
                    <div className="flex items-center justify-between">
                      <label className="flex items-center gap-2 text-xs text-[#3E5368] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={gstForm.isPrimary}
                          onChange={(e) => setGstForm((s) => ({ ...s, isPrimary: e.target.checked }))}
                        />
                        Mark as Primary GSTIN
                      </label>
                      <button
                        type="button"
                        onClick={() =>
                          runAction(async () => {
                            await addPartyGstRegistration(activeParty.id, {
                              gstin: gstForm.gstin,
                              branchId: gstForm.branchId || null,
                              registrationType: gstForm.registrationType,
                              legalName: gstForm.legalName || activeParty.legalName || activeParty.name,
                              tradeName: gstForm.tradeName || activeParty.displayName || activeParty.name,
                              isPrimary: gstForm.isPrimary,
                            });
                            setGstForm({
                              gstin: '',
                              branchId: '',
                              registrationType: 'regular',
                              legalName: '',
                              tradeName: '',
                              effectiveFrom: '',
                              isPrimary: false,
                            });
                          }, 'GST registration added (format checked).')
                        }
                        className="flex items-center gap-1 rounded-lg bg-[#E0771A] hover:bg-[#B85D0F] px-3.5 py-2 text-xs font-semibold text-white cursor-pointer"
                      >
                        <Plus size={14} /> Add GSTIN
                      </button>
                    </div>
                  </div>

                  <div className="divide-y divide-[#E8DFCF] rounded-xl border border-[#E8DFCF]">
                    {detail?.gstRegistrations.length ? (
                      detail.gstRegistrations.map((reg) => {
                        const branchName = detail.branches.find((b) => b.id === reg.branchId)?.branchName;
                        return (
                          <div key={reg.id} className="p-3.5 flex items-center justify-between gap-3 text-xs">
                            <div>
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-mono font-bold text-[#12263A]">{reg.gstin}</span>
                                <span className="px-1.5 py-0.5 rounded-sm text-[10px] bg-[#FFFBF3] border border-[#E8DFCF] uppercase">
                                  State {reg.stateCode} • {reg.registrationType}
                                </span>
                                {reg.isPrimary && (
                                  <span className="px-1.5 py-0.5 rounded-sm text-[10px] bg-[#EAF5FD] text-[#1F86CC] font-semibold">
                                    Primary
                                  </span>
                                )}
                                <span
                                  className={`px-1.5 py-0.5 rounded-sm text-[10px] font-semibold uppercase ${
                                    reg.status === 'active'
                                      ? 'bg-[#E6F6EE] text-[#1E8E5A]'
                                      : 'bg-[#FDECEC] text-[#C23B3B]'
                                  }`}
                                >
                                  {reg.status}
                                </span>
                              </div>
                              <p className="text-[#3E5368] mt-0.5">
                                {branchName ? `Linked Branch: ${branchName}` : 'Entity-wide registration'} • Format Validated (Not Gov. Portal Verified)
                              </p>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <select
                                value={reg.status}
                                onChange={(e) =>
                                  runAction(async () => {
                                    await updatePartyGstRegistration(activeParty.id, reg.id, {
                                      status: e.target.value as GstRegistrationStatus,
                                    });
                                  }, 'GST registration status updated.')
                                }
                                className="rounded-md border border-[#E8DFCF] bg-white px-2 py-1 text-[11px]"
                              >
                                <option value="active">Active</option>
                                <option value="inactive">Inactive</option>
                                <option value="cancelled">Cancelled</option>
                                <option value="historical">Historical</option>
                              </select>
                            </div>
                          </div>
                        );
                      })
                    ) : (
                      <div className="p-6 text-center text-xs text-[#3E5368]">
                        No additional GST registrations recorded for this customer.
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* CONTACTS TAB */}
              {activeTab === 'contacts' && (
                <div className="space-y-4">
                  <div className="rounded-xl border border-[#E8DFCF] bg-[#FFFBF3] p-4 space-y-3">
                    <div className="flex items-center gap-2">
                      <PhoneCall size={16} className="text-[#1F86CC]" />
                      <h3 className="text-sm font-bold text-[#12263A]">Add Contact Person</h3>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                      <input
                        placeholder="Contact Name *"
                        value={contactForm.contactName}
                        onChange={(e) => setContactForm((s) => ({ ...s, contactName: e.target.value }))}
                        className="rounded-lg border border-[#E8DFCF] bg-white px-3 py-2"
                      />
                      <input
                        placeholder="Designation (e.g. Accounts Head)"
                        value={contactForm.designation}
                        onChange={(e) => setContactForm((s) => ({ ...s, designation: e.target.value }))}
                        className="rounded-lg border border-[#E8DFCF] bg-white px-3 py-2"
                      />
                      <select
                        value={contactForm.branchId}
                        onChange={(e) => setContactForm((s) => ({ ...s, branchId: e.target.value }))}
                        className="rounded-lg border border-[#E8DFCF] bg-white px-3 py-2"
                      >
                        <option value="">-- Head Office / All Branches --</option>
                        {(detail?.branches || []).filter((b) => b.isActive).map((b) => (
                          <option key={b.id} value={b.id}>{b.branchName}</option>
                        ))}
                      </select>
                      <input
                        placeholder="Phone"
                        value={contactForm.phone}
                        onChange={(e) => setContactForm((s) => ({ ...s, phone: e.target.value }))}
                        className="rounded-lg border border-[#E8DFCF] bg-white px-3 py-2 font-mono"
                      />
                      <input
                        placeholder="Email"
                        value={contactForm.email}
                        onChange={(e) => setContactForm((s) => ({ ...s, email: e.target.value }))}
                        className="sm:col-span-2 rounded-lg border border-[#E8DFCF] bg-white px-3 py-2"
                      />
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() =>
                          runAction(async () => {
                            await addPartyContact(activeParty.id, {
                              ...contactForm,
                              branchId: contactForm.branchId || null,
                            });
                            setContactForm({
                              contactName: '',
                              designation: '',
                              email: '',
                              phone: '',
                              branchId: '',
                              isPrimary: false,
                            });
                          }, 'Contact person added.')
                        }
                        className="flex items-center gap-1 rounded-lg bg-[#E0771A] hover:bg-[#B85D0F] px-3.5 py-2 text-xs font-semibold text-white cursor-pointer"
                      >
                        <Plus size={14} /> Add Contact
                      </button>
                    </div>
                  </div>

                  <div className="divide-y divide-[#E8DFCF] rounded-xl border border-[#E8DFCF]">
                    {detail?.contacts.length ? (
                      detail.contacts.map((cnt) => {
                        const br = detail.branches.find((b) => b.id === cnt.branchId);
                        return (
                          <div key={cnt.id} className="p-3.5 flex items-center justify-between text-xs">
                            <div>
                              <span className="font-bold text-[#12263A]">{cnt.contactName}</span>
                              {cnt.designation && (
                                <span className="ml-2 text-[#3E5368]">({cnt.designation})</span>
                              )}
                              <p className="text-[#3E5368] mt-0.5">
                                {cnt.phone || 'No phone'} • {cnt.email || 'No email'} •{' '}
                                {br ? `Branch: ${br.branchName}` : 'All branches'}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                runAction(
                                  async () => {
                                    await updatePartyContact(activeParty.id, cnt.id, {
                                      isActive: !cnt.isActive,
                                    });
                                  },
                                  cnt.isActive ? 'Contact deactivated.' : 'Contact reactivated.'
                                )
                              }
                              className="px-2.5 py-1 rounded-md border border-[#E8DFCF] text-[#3E5368] hover:bg-[#FFFBF3] cursor-pointer"
                            >
                              {cnt.isActive ? 'Deactivate' : 'Reactivate'}
                            </button>
                          </div>
                        );
                      })
                    ) : (
                      <div className="p-6 text-center text-xs text-[#3E5368]">
                        No contacts listed for this customer yet.
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* GROUPS TAB */}
              {activeTab === 'groups' && (
                <div className="space-y-4">
                  <div className="rounded-xl border border-[#E8DFCF] bg-[#FFFBF3] p-4 space-y-3">
                    <div className="flex items-center gap-2">
                      <Tags size={16} className="text-[#1F86CC]" />
                      <h3 className="text-sm font-bold text-[#12263A]">Customer Groups / Segments</h3>
                    </div>
                    <p className="text-xs text-[#3E5368]">
                      Customer groups organize customers for reporting and pricing segments without changing legal ownership or accounting ledgers.
                    </p>
                    <div className="flex flex-col sm:flex-row gap-2 text-xs">
                      <select
                        value={selectedGroupId}
                        onChange={(e) => setSelectedGroupId(e.target.value)}
                        className="flex-1 rounded-lg border border-[#E8DFCF] bg-white px-3 py-2"
                      >
                        <option value="">-- Select Existing Group --</option>
                        {allGroups.map((g) => (
                          <option key={g.id} value={g.id}>{g.name}</option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={!selectedGroupId}
                        onClick={() =>
                          runAction(async () => {
                            await assignPartyToGroup(selectedGroupId, activeParty.id);
                            setSelectedGroupId('');
                          }, 'Assigned customer to group.')
                        }
                        className="rounded-lg bg-[#1F86CC] hover:bg-[#166EA8] disabled:opacity-50 px-3.5 py-2 font-semibold text-white cursor-pointer"
                      >
                        Assign Group
                      </button>
                    </div>

                    <div className="flex gap-2 text-xs pt-2 border-t border-[#E8DFCF]">
                      <input
                        placeholder="Create new customer group (e.g. OEM Distributors)"
                        value={newGroupName}
                        onChange={(e) => setNewGroupName(e.target.value)}
                        className="flex-1 rounded-lg border border-[#E8DFCF] bg-white px-3 py-2"
                      />
                      <button
                        type="button"
                        disabled={!newGroupName.trim()}
                        onClick={() =>
                          runAction(async () => {
                            const grp = await createCustomerGroup({ name: newGroupName.trim() });
                            await assignPartyToGroup(grp.id, activeParty.id);
                            setNewGroupName('');
                          }, 'Created and assigned new customer group.')
                        }
                        className="rounded-lg bg-[#E0771A] hover:bg-[#B85D0F] disabled:opacity-50 px-3.5 py-2 font-semibold text-white cursor-pointer"
                      >
                        Create & Assign
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {detail?.groups.length ? (
                      detail.groups.map((grp) => (
                        <div
                          key={grp.id}
                          className="flex items-center gap-2 rounded-lg border border-[#3BA0E6]/30 bg-[#EAF5FD] px-3 py-1.5 text-xs font-semibold text-[#1F86CC]"
                        >
                          <span>{grp.name}</span>
                          <button
                            type="button"
                            onClick={() =>
                              runAction(
                                async () => {
                                  await removePartyFromGroup(grp.id, activeParty.id);
                                },
                                `Removed from group ${grp.name}.`
                              )
                            }
                            className="text-[#C23B3B] hover:opacity-75 cursor-pointer"
                          >
                            <X size={13} />
                          </button>
                        </div>
                      ))
                    ) : (
                      <p className="text-xs text-[#3E5368]">Not assigned to any customer group.</p>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
