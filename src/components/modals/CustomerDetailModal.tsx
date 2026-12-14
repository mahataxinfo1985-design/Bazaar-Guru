import React, { useEffect, useState } from 'react';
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
} from 'lucide-react';
import LucidTabBar from '../shared/LucidTabBar';
import { INDIAN_STATES } from '../../utils/gstEngine';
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
  CustomerDetailDTO,
  addPartyContact,
  addPartyGstRegistration,
  archiveCustomerBranch,
  assignCustomerParent,
  assignPartyToGroup,
  createCustomerBranch,
  createCustomerGroup,
  getCustomerHierarchyDetail,
  removePartyFromGroup,
  updateCustomerBranch,
  updatePartyContact,
  updatePartyGstRegistration,
} from '../../services/parties/customerHierarchyClient';

interface CustomerDetailModalProps {
  isOpen: boolean;
  party: HierarchicalParty | null;
  allParties: HierarchicalParty[];
  allGroups: CustomerGroup[];
  onClose: () => void;
  onEditParty: (party: HierarchicalParty) => void;
  onRefreshHierarchy: () => void;
}

type DetailTab = 'overview' | 'hierarchy' | 'branches' | 'gst' | 'contacts' | 'groups';

export default function CustomerDetailModal({
  isOpen,
  party,
  allParties,
  allGroups,
  onClose,
  onEditParty,
  onRefreshHierarchy,
}: CustomerDetailModalProps) {
  const [activeTab, setActiveTab] = useState<DetailTab>('overview');
  const [detail, setDetail] = useState<CustomerDetailDTO | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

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

  const loadDetail = async () => {
    if (!party) return;
    setLoading(true);
    setError('');
    try {
      const data = await getCustomerHierarchyDetail(party.id);
      setDetail(data);
      setSelectedParentId(data.party.parentPartyId || '');
    } catch (err: any) {
      // Graceful fallback to local party view if party has not synced to normalized tables yet
      setDetail({
        party,
        parent: party.parentPartyId
          ? allParties.find((p) => p.id === party.parentPartyId) || null
          : null,
        children: allParties.filter((p) => p.parentPartyId === party.id),
        groups: [],
        branches: [],
        gstRegistrations: [],
        contacts: [],
      });
      setError(err?.message || 'Unable to load remote hierarchy details.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen && party) {
      setActiveTab('overview');
      setNotice('');
      setError('');
      loadDetail();
    }
  }, [isOpen, party?.id]);

  if (!isOpen || !party) return null;

  const activeParty = detail?.party || party;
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

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onEditParty(activeParty)}
              className="flex items-center gap-1.5 rounded-lg border border-[#E8DFCF] bg-white hover:bg-[#EAF5FD] px-3 py-1.5 text-xs font-semibold text-[#1F86CC] transition cursor-pointer"
            >
              <Edit3 size={13} /> Edit Party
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
              { id: 'hierarchy', label: `Hierarchy (${detail?.children.length || 0})` },
              { id: 'branches', label: `Branches (${detail?.branches.length || 0})` },
              { id: 'gst', label: `GST Registrations (${detail?.gstRegistrations.length || 0})` },
              { id: 'contacts', label: `Contacts (${detail?.contacts.length || 0})` },
              { id: 'groups', label: `Groups (${detail?.groups.length || 0})` },
            ]}
          />
        </div>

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
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="rounded-xl border border-[#E8DFCF] bg-[#FFFBF3] p-4 space-y-2 text-xs">
                    <h3 className="font-bold text-[#12263A] uppercase tracking-wider text-[11px]">
                      Identity & Tax Profile
                    </h3>
                    <div className="grid grid-cols-2 gap-y-1.5 text-[#3E5368]">
                      <span>Commercial Name:</span>
                      <span className="font-semibold text-[#12263A]">{activeParty.name}</span>
                      <span>Legal Entity Name:</span>
                      <span className="font-semibold text-[#12263A]">{activeParty.legalName || activeParty.name}</span>
                      <span>PAN:</span>
                      <span className="font-mono text-[#12263A]">{activeParty.pan || 'N/A'}</span>
                      <span>Primary GSTIN:</span>
                      <span className="font-mono text-[#12263A]">{activeParty.gstin || 'Unregistered'}</span>
                      <span>Dual Role:</span>
                      <span className="font-semibold text-[#12263A]">
                        {activeParty.dualRole ? 'Customer & Supplier' : activeParty.type === 'customer' ? 'Customer' : 'Supplier'}
                      </span>
                    </div>
                  </div>

                  <div className="rounded-xl border border-[#E8DFCF] bg-[#FFFBF3] p-4 space-y-2 text-xs">
                    <h3 className="font-bold text-[#12263A] uppercase tracking-wider text-[11px]">
                      Relationship & Address Summary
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
                      <span>Customer Groups:</span>
                      <span className="font-semibold text-[#12263A]">
                        {detail?.groups.length ? detail.groups.map((g) => g.name).join(', ') : 'Ungrouped'}
                      </span>
                    </div>
                    <p className="pt-2 border-t border-[#E8DFCF] text-[#3E5368]">
                      Billing Address: <span className="text-[#12263A]">{activeParty.billingAddress || 'N/A'}</span>
                    </p>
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
