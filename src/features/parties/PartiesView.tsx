import React, { useState, useMemo } from 'react';
import {
  Plus,
  BookOpen,
  IndianRupee,
  Search,
  Filter,
  GitBranch,
  MapPin,
  FileBadge2,
  Building2,
  Download,
} from 'lucide-react';
import { Party, PartyType } from '../../types';
import { CustomerGroup, HierarchicalParty } from '../../types/hierarchy';
import { CustomerSummaryDTO } from '../../services/parties/customerHierarchyClient';
import LucidTabBar from '../../components/shared/LucidTabBar';

interface PartiesViewProps {
  parties: HierarchicalParty[];
  hierarchySummaries?: CustomerSummaryDTO[];
  customerGroups?: CustomerGroup[];
  onAddParty: (type: PartyType) => void;
  onEditParty?: (party: HierarchicalParty) => void;
  onInspectParty?: (party: HierarchicalParty) => void;
  onViewLedger: (party: Party) => void;
  onRecordPayment: (party: Party, direction?: 'payment_in' | 'payment_out') => void;
  onExportHierarchy?: () => void;
}

export default function PartiesView({
  parties,
  hierarchySummaries = [],
  customerGroups = [],
  onAddParty,
  onInspectParty,
  onViewLedger,
  onRecordPayment,
  onExportHierarchy,
}: PartiesViewProps) {
  const [activeType, setActiveType] = useState<PartyType>('customer');
  const [searchQuery, setSearchQuery] = useState('');
  const [gstFilter, setGstFilter] = useState<'all' | 'registered' | 'unregistered'>('all');
  const [groupFilter, setGroupFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'active' | 'inactive' | 'all'>('active');

  const summaryMap = useMemo(() => {
    const map = new Map<string, CustomerSummaryDTO>();
    hierarchySummaries.forEach((s) => map.set(s.party.id, s));
    return map;
  }, [hierarchySummaries]);

  const partyNameById = useMemo(() => {
    const map = new Map<string, string>();
    parties.forEach((p) => map.set(p.id, p.name));
    return map;
  }, [parties]);

  const filteredParties = useMemo(() => {
    return parties
      .filter((p) => p.type === activeType || Boolean(p.dualRole))
      .filter((p) => {
        const st = p.status || (p.isActive === false ? 'inactive' : 'active');
        if (statusFilter === 'all') return true;
        return st === statusFilter;
      })
      .filter((p) => {
        if (groupFilter === 'all') return true;
        const sum = summaryMap.get(p.id);
        return Boolean(sum?.groupIds.includes(groupFilter));
      })
      .filter((p) => {
        if (!searchQuery.trim()) return true;
        const q = searchQuery.toLowerCase();
        return (
          p.name.toLowerCase().includes(q) ||
          (p.legalName && p.legalName.toLowerCase().includes(q)) ||
          (p.phone && p.phone.toLowerCase().includes(q)) ||
          (p.gstin && p.gstin.toLowerCase().includes(q)) ||
          (p.billingAddress && p.billingAddress.toLowerCase().includes(q))
        );
      })
      .filter((p) => {
        if (gstFilter === 'registered') return Boolean(p.gstin && p.gstin.trim());
        if (gstFilter === 'unregistered') return !p.gstin || !p.gstin.trim();
        return true;
      });
  }, [parties, activeType, searchQuery, gstFilter, groupFilter, statusFilter, summaryMap]);

  return (
    <div className="space-y-5 animate-in fade-in duration-200">
      {/* Type Toggle Tabs */}
      <LucidTabBar
        layoutId="parties-tabs"
        activeTab={activeType}
        onChange={(id) => setActiveType(id as PartyType)}
        tabs={[
          { id: 'customer', label: 'Customers Database' },
          { id: 'supplier', label: 'Suppliers Database' },
        ]}
      />

      {/* Header, Search & Add Button */}
      <div className="flex flex-col md:flex-row justify-between md:items-center gap-3">
        <div>
          <h2 className="text-xl font-bold text-[#12263A] tracking-tight">
            Registered {activeType === 'customer' ? 'Customers' : 'Suppliers'} ({filteredParties.length})
          </h2>
          <p className="text-xs text-[#3E5368] mt-0.5">
            Manage customer hierarchy, physical branches, GST registrations, groups, and ledgers.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {onExportHierarchy && (
            <button
              type="button"
              onClick={onExportHierarchy}
              className="flex items-center gap-1.5 rounded-lg border border-[#E8DFCF] bg-white hover:bg-[#FFFBF3] px-3.5 py-2 text-xs font-semibold text-[#12263A] transition cursor-pointer"
            >
              <Download size={14} /> Export Hierarchy
            </button>
          )}
          <button
            onClick={() => onAddParty(activeType)}
            className="flex items-center gap-1.5 rounded-lg bg-[#E0771A] hover:bg-[#B85D0F] px-4 py-2 text-xs font-semibold text-white shadow-2xs transition-all cursor-pointer"
          >
            <Plus size={15} /> Add {activeType === 'customer' ? 'Customer' : 'Supplier'}
          </button>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="flex flex-col lg:flex-row items-stretch lg:items-center gap-2.5 bg-white p-2.5 rounded-xl border border-[#E8DFCF] shadow-2xs">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#3E5368]" />
          <input
            type="text"
            placeholder={`Search ${activeType}s by name, legal entity, phone, GSTIN...`}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-9 pr-3 h-10 text-xs rounded-lg border border-[#E8DFCF] bg-[#FFFBF3] text-[#12263A] placeholder-[#3E5368]/60 focus:bg-white focus:outline-hidden focus:border-[#3BA0E6] focus:ring-1 focus:ring-[#3BA0E6]"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Filter className="w-4 h-4 text-[#3E5368]" />
          <select
            value={gstFilter}
            onChange={(e) => setGstFilter(e.target.value as any)}
            className="h-10 text-xs px-3 rounded-lg border border-[#E8DFCF] bg-[#FFFBF3] text-[#12263A] focus:outline-hidden focus:border-[#3BA0E6]"
          >
            <option value="all">All GST Statuses</option>
            <option value="registered">GST Registered</option>
            <option value="unregistered">Unregistered</option>
          </select>

          {customerGroups.length > 0 && (
            <select
              value={groupFilter}
              onChange={(e) => setGroupFilter(e.target.value)}
              className="h-10 text-xs px-3 rounded-lg border border-[#E8DFCF] bg-[#FFFBF3] text-[#12263A] focus:outline-hidden focus:border-[#3BA0E6]"
            >
              <option value="all">All Customer Groups</option>
              {customerGroups.map((g) => (
                <option key={g.id} value={g.id}>{g.name}</option>
              ))}
            </select>
          )}

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as any)}
            className="h-10 text-xs px-3 rounded-lg border border-[#E8DFCF] bg-[#FFFBF3] text-[#12263A] focus:outline-hidden focus:border-[#3BA0E6]"
          >
            <option value="active">Active Only</option>
            <option value="inactive">Inactive Only</option>
            <option value="all">All Records</option>
          </select>
        </div>
      </div>

      {/* Grid of Party Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {filteredParties.length === 0 ? (
          <div className="col-span-2 p-8 text-center text-[#3E5368] bg-white rounded-xl border border-[#E8DFCF]">
            No {activeType === 'customer' ? 'customers' : 'suppliers'} match your filters. Click "Add {activeType === 'customer' ? 'Customer' : 'Supplier'}" to register one.
          </div>
        ) : (
          filteredParties.map((p) => {
            const isDr = (p.outstandingBalance || 0) >= 0;
            const summary = summaryMap.get(p.id);
            const parentName =
              summary?.parentName ||
              (p.parentPartyId ? partyNameById.get(p.parentPartyId) : undefined);
            const childCount =
              summary?.childCount ?? parties.filter((c) => c.parentPartyId === p.id).length;

            return (
              <div
                key={p.id}
                className="rounded-xl border border-[#E8DFCF] bg-white p-4 shadow-2xs flex flex-col justify-between hover:border-[#3BA0E6]/50 transition"
              >
                <div>
                  <div className="flex items-start justify-between gap-2 mb-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <h4 className="font-bold text-[#12263A] text-sm truncate">{p.name}</h4>
                        {p.dualRole && (
                          <span className="px-1.5 py-0.5 rounded-sm text-[10px] font-semibold bg-[#FFF8EC] text-[#E0771A] border border-[#E0771A]/30">
                            Dual Role
                          </span>
                        )}
                        {p.status === 'inactive' && (
                          <span className="px-1.5 py-0.5 rounded-sm text-[10px] font-semibold bg-[#FDECEC] text-[#C23B3B]">
                            Inactive
                          </span>
                        )}
                      </div>
                      {parentName && (
                        <p className="text-[11px] text-[#1F86CC] font-medium flex items-center gap-1 mt-0.5">
                          <GitBranch size={11} /> Parent: {parentName}
                        </p>
                      )}
                      {childCount > 0 && (
                        <p className="text-[11px] text-[#E0771A] font-medium flex items-center gap-1 mt-0.5">
                          <GitBranch size={11} /> Parent Group Head ({childCount} child entities)
                        </p>
                      )}
                    </div>

                    <span
                      className={`px-2 py-0.5 rounded-sm text-[10px] font-semibold shrink-0 ${
                        p.gstin
                          ? 'bg-[#EAF5FD] text-[#1F86CC] border border-[#3BA0E6]/30'
                          : 'bg-[#EEF2F6] text-[#3E5368] border border-[#E8DFCF]'
                      }`}
                    >
                      {p.gstin ? 'GST Registered' : 'Unregistered'}
                    </span>
                  </div>

                  <p className="text-xs text-[#3E5368] font-medium">GSTIN: {p.gstin || 'N/A'}</p>
                  <p className="text-xs text-[#3E5368] font-medium mt-0.5">Phone: {p.phone || 'N/A'}</p>
                  <p className="text-xs text-[#3E5368]/80 mt-1.5 truncate">Address: {p.billingAddress || 'N/A'}</p>

                  {/* Hierarchy / Branch / GST / Group Pills */}
                  {(summary?.branchCount || summary?.gstRegistrationCount || summary?.groupNames.length) ? (
                    <div className="flex flex-wrap items-center gap-1.5 mt-2.5">
                      {(summary?.branchCount || 0) > 0 && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-sm text-[10px] font-medium bg-[#FFFBF3] border border-[#E8DFCF] text-[#3E5368]">
                          <MapPin size={10} /> {summary!.branchCount} Branches
                        </span>
                      )}
                      {(summary?.gstRegistrationCount || 0) > 1 && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-sm text-[10px] font-medium bg-[#EAF5FD] border border-[#3BA0E6]/30 text-[#1F86CC]">
                          <FileBadge2 size={10} /> {summary!.gstRegistrationCount} GSTINs
                        </span>
                      )}
                      {summary?.groupNames.map((gn) => (
                        <span
                          key={gn}
                          className="px-2 py-0.5 rounded-sm text-[10px] font-medium bg-[#EEF2F6] text-[#3E5368]"
                        >
                          {gn}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>

                <div className="mt-4 pt-3 border-t border-[#E8DFCF]">
                  <div className="flex items-center justify-between mb-3">
                    <span className="text-xs font-semibold text-[#3E5368]">Ledger Outstanding:</span>
                    <span
                      className={`text-xs font-bold tabular-nums ${
                        isDr ? 'text-[#12263A]' : 'text-[#1E8E5A]'
                      }`}
                    >
                      ₹{Math.abs(p.outstandingBalance || 0).toLocaleString('en-IN')}{' '}
                      <span className="text-[10px] text-[#3E5368] font-normal">{isDr ? '(Dr)' : '(Cr)'}</span>
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {onInspectParty && (
                      <button
                        type="button"
                        onClick={() => onInspectParty(p)}
                        className="flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E8DFCF] bg-white hover:bg-[#FFFBF3] text-xs font-semibold text-[#12263A] transition cursor-pointer"
                      >
                        <Building2 size={13} />
                        <span>Open Workspace</span>
                      </button>
                    )}
                    <button
                      onClick={() => onViewLedger(p)}
                      className="flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg border border-[#E8DFCF] bg-[#FFFBF3] hover:bg-[#EAF5FD] text-xs font-semibold text-[#1F86CC] transition cursor-pointer"
                    >
                      <BookOpen size={13} />
                      <span>View Statement</span>
                    </button>
                    <button
                      onClick={() => onRecordPayment(p, activeType === 'supplier' ? 'payment_out' : 'payment_in')}
                      className="flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg border border-[#1E8E5A]/30 bg-[#E6F6EE] hover:bg-[#1E8E5A]/15 text-xs font-semibold text-[#1E8E5A] transition cursor-pointer"
                    >
                      <IndianRupee size={13} />
                      <span>{activeType === 'customer' ? 'Receive Payment' : 'Pay Supplier'}</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
