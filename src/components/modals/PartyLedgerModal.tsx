import React, { useEffect, useMemo, useState } from 'react';
import { X, Printer, Download, User } from 'lucide-react';
import { Party, Invoice } from '../../types';
import { CustomerBranch, HierarchicalParty } from '../../types/hierarchy';
import { PaymentVoucher } from '../../types/accounting';
import {
  LedgerScopeMode,
  buildHierarchicalLedger,
  computeHierarchicalOutstanding,
} from '../../services/accounting/hierarchicalLedger';
import { getCustomerHierarchyDetail } from '../../services/parties/customerHierarchyClient';
import { convertToCSV, downloadCSV } from '../../utils/exportHelpers';

interface PartyLedgerModalProps {
  isOpen: boolean;
  onClose: () => void;
  party: HierarchicalParty | null;
  allParties?: HierarchicalParty[];
  invoices: Invoice[];
  vouchers: PaymentVoucher[];
}

export default function PartyLedgerModal({
  isOpen,
  onClose,
  party,
  allParties = [],
  invoices,
  vouchers,
}: PartyLedgerModalProps) {
  const [scope, setScope] = useState<LedgerScopeMode>('entity');
  const [selectedBranchId, setSelectedBranchId] = useState<string>('');
  const [branches, setBranches] = useState<CustomerBranch[]>([]);

  useEffect(() => {
    if (!isOpen || !party) return;
    setScope('entity');
    setSelectedBranchId('');
    getCustomerHierarchyDetail(party.id)
      .then((d) => setBranches(d.branches || []))
      .catch(() => setBranches([]));
  }, [isOpen, party?.id]);

  const effectiveParties = useMemo(() => {
    if (!party) return [];
    const base = allParties.length > 0 ? allParties : [party];
    return base.some((p) => p.id === party.id) ? base : [party, ...base];
  }, [allParties, party]);

  const childEntities = useMemo(
    () => (party ? effectiveParties.filter((p) => p.parentPartyId === party.id) : []),
    [effectiveParties, party]
  );

  const rootParentId = party?.parentPartyId || party?.id || '';
  const hasHierarchyOrBranches = Boolean(
    party && (childEntities.length > 0 || party.parentPartyId || branches.length > 0)
  );

  const ledgerData = useMemo(() => {
    if (!party) return null;
    const targetId = scope === 'parent_consolidated' ? rootParentId : party.id;
    return buildHierarchicalLedger({
      filter: {
        scope,
        partyId: targetId,
        branchId: scope === 'branch' ? selectedBranchId || branches[0]?.id || null : undefined,
      },
      parties: effectiveParties,
      branches,
      invoices,
      vouchers,
    });
  }, [party, scope, selectedBranchId, rootParentId, effectiveParties, branches, invoices, vouchers]);

  const outstandingSummary = useMemo(() => {
    if (!party) return null;
    return computeHierarchicalOutstanding({
      partyId: party.id,
      parties: effectiveParties,
      branches,
      invoices,
      vouchers,
    });
  }, [party, effectiveParties, branches, invoices, vouchers]);

  if (!isOpen || !party || !ledgerData) return null;

  const { entries, totalInvoiced, totalPaid, closingBalance, closingBalanceType } = ledgerData;

  const handleExportCSV = () => {
    const csvRows = entries.map((e) => ({
      Date: e.date,
      Type: e.type,
      Reference: e.referenceNumber,
      Narration: e.narration,
      'Debit (₹)': e.debit || 0,
      'Credit (₹)': e.credit || 0,
      'Balance (₹)': `${e.runningBalance} ${e.balanceType}`,
    }));
    const csv = convertToCSV(csvRows);
    downloadCSV(csv, `${party.name.replace(/\s+/g, '_')}_Statement_${new Date().toISOString().split('T')[0]}.csv`);
  };

  const handlePrint = () => {
    window.print();
  };

  const isCustomer = party.type === 'customer';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 md:p-6 bg-black/60 backdrop-blur-xs print-modal-backdrop">
      <div className="w-full max-w-4xl rounded-xl bg-white shadow-2xl border border-slate-100 overflow-hidden flex flex-col max-h-[92vh] animate-in fade-in zoom-in-95 duration-150 print-modal-card">
        {/* Print-only Header */}
        <div className="hidden print:block border-b-2 border-slate-800 pb-3 mb-4">
          <div className="flex justify-between items-start">
            <div>
              <h1 className="text-lg font-bold text-slate-900">{party.name}</h1>
              <p className="text-xs text-slate-600">
                {party.type.toUpperCase()} LEDGER STATEMENT • GSTIN: {party.gstin || 'Unregistered'}
              </p>
            </div>
            <p className="text-xs text-slate-500">Generated: {new Date().toISOString().split('T')[0]}</p>
          </div>
        </div>

        {/* Screen Header */}
        <div className="flex h-16 items-center justify-between border-b border-slate-200 bg-white px-6 no-print">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-50 text-blue-700 font-bold border border-blue-200">
              <User size={18} />
            </div>
            <div>
              <h2 className="font-bold text-sm md:text-base leading-tight text-slate-900">{party.name}</h2>
              <p className="text-[10px] text-slate-500 font-mono">
                {party.type.toUpperCase()} LEDGER • GSTIN: {party.gstin || 'Unregistered'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={handleExportCSV}
              className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition cursor-pointer"
            >
              <Download size={14} />
              <span className="hidden sm:inline">Export CSV</span>
            </button>
            <button
              onClick={handlePrint}
              className="flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-700 transition cursor-pointer"
            >
              <Printer size={14} />
              <span className="hidden sm:inline">Print Statement</span>
            </button>
            <button
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition ml-2"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Balance Summary Header Cards */}
        <div className="bg-slate-50 border-b border-slate-200 p-6 space-y-4">
          {hasHierarchyOrBranches && (
            <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-xl px-4 py-2.5 no-print">
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="font-semibold text-slate-600 mr-1">Ledger View Scope:</span>
                <button
                  type="button"
                  onClick={() => setScope('entity')}
                  className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer ${
                    scope === 'entity'
                      ? 'bg-blue-600 text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  This Entity
                </button>
                {branches.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setScope('branch');
                      if (!selectedBranchId && branches[0]) setSelectedBranchId(branches[0].id);
                    }}
                    className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer ${
                      scope === 'branch'
                        ? 'bg-blue-600 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    Branch Ledger
                  </button>
                )}
                {(childEntities.length > 0 || party.parentPartyId) && (
                  <button
                    type="button"
                    onClick={() => setScope('parent_consolidated')}
                    className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer ${
                      scope === 'parent_consolidated'
                        ? 'bg-amber-600 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    Consolidated Family (Deduplicated)
                  </button>
                )}
              </div>

              {scope === 'branch' && branches.length > 0 && (
                <select
                  value={selectedBranchId || branches[0]?.id || ''}
                  onChange={(e) => setSelectedBranchId(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium"
                >
                  {branches.map((br) => (
                    <option key={br.id} value={br.id}>
                      {br.branchName} ({br.state})
                    </option>
                  ))}
                </select>
              )}

              {scope === 'parent_consolidated' && outstandingSummary && (
                <span className="text-[11px] text-slate-600 font-medium">
                  Includes {outstandingSummary.entityBreakdown.length} entities (Parent: ₹
                  {outstandingSummary.parentStandaloneReceivable.toLocaleString('en-IN')} + Children: ₹
                  {outstandingSummary.childrenTotalReceivable.toLocaleString('en-IN')})
                </span>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs">
            <p className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">
              {isCustomer ? 'Total Sales Invoiced' : 'Total Bills Received'}
            </p>
            <p className="text-lg font-bold text-slate-900 font-mono mt-1">₹{totalInvoiced.toLocaleString('en-IN')}</p>
          </div>

          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs">
            <p className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">
              {isCustomer ? 'Total Payment Received' : 'Total Payment Disbursed'}
            </p>
            <p className="text-lg font-bold text-emerald-600 font-mono mt-1">₹{totalPaid.toLocaleString('en-IN')}</p>
          </div>

          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs">
            <p className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">Closing Outstanding Balance</p>
            <div className="flex items-center gap-2 mt-1">
              <span className="text-xl font-bold font-mono text-slate-950">
                ₹{closingBalance.toLocaleString('en-IN')}
              </span>
              <span
                className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                  closingBalanceType === 'Dr'
                    ? 'bg-amber-100 text-amber-800'
                    : 'bg-emerald-100 text-emerald-800'
                }`}
              >
                {closingBalanceType === 'Dr' ? 'Dr (Receivable)' : 'Cr (Payable)'}
              </span>
            </div>
          </div>
          </div>
        </div>

        {/* Ledger Transactions Table */}
        <div className="flex-1 overflow-y-auto p-6">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-[10px] font-bold text-slate-500 uppercase tracking-wider">
                <th className="pb-3">Date</th>
                <th className="pb-3">Doc Type</th>
                <th className="pb-3">Ref / Inv #</th>
                <th className="pb-3">Particulars / Narration</th>
                <th className="pb-3 text-right">Debit (₹)</th>
                <th className="pb-3 text-right">Credit (₹)</th>
                <th className="pb-3 text-right">Balance (₹)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {entries.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-slate-400">
                    No transactions recorded for this party yet.
                  </td>
                </tr>
              ) : (
                entries.map((entry) => (
                  <tr key={entry.id} className="hover:bg-slate-50 transition-colors">
                    <td className="py-3 font-medium text-slate-700">{entry.date}</td>
                    <td className="py-3">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded-md text-[10px] font-bold uppercase ${
                          entry.type === 'Invoice'
                            ? 'bg-blue-50 text-blue-700'
                            : entry.type === 'Payment'
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-amber-50 text-amber-700'
                        }`}
                      >
                        {entry.type}
                      </span>
                    </td>
                    <td className="py-3 font-mono font-bold text-slate-900">{entry.referenceNumber}</td>
                    <td className="py-3 text-slate-600 max-w-[200px] truncate" title={entry.narration}>
                      {entry.narration}
                    </td>
                    <td className="py-3 text-right font-mono font-semibold text-slate-800">
                      {entry.debit > 0 ? `₹${entry.debit.toLocaleString('en-IN')}` : '-'}
                    </td>
                    <td className="py-3 text-right font-mono font-semibold text-slate-800">
                      {entry.credit > 0 ? `₹${entry.credit.toLocaleString('en-IN')}` : '-'}
                    </td>
                    <td className="py-3 text-right font-mono font-bold text-slate-950">
                      ₹{entry.runningBalance.toLocaleString('en-IN')}{' '}
                      <span className="text-[10px] text-slate-400">{entry.balanceType}</span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
