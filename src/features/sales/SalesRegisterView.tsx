import React, { useState } from 'react';
import {
  Plus,
  Search,
  Eye,
  Edit3,
  Copy,
  X,
  Trash2,
  IndianRupee,
  MoreHorizontal,
  RotateCcw,
  CheckCircle2,
} from 'lucide-react';
import { Invoice, Party, BusinessProfile } from '../../types';
import ExportDropdown from '../../components/shared/ExportDropdown';
import { isPurchaseScopeDocumentType } from '../../services/auth/rbacService';

interface SalesRegisterViewProps {
  invoices: Invoice[];
  parties: Party[];
  businessProfile: BusinessProfile;
  onCreateInvoice: () => void;
  onViewInvoice: (inv: Invoice) => void;
  onEditInvoice: (inv: Invoice) => void;
  onDuplicateInvoice: (inv: Invoice) => void;
  onPostDraft?: (inv: Invoice) => void;
  onReturnInvoice?: (inv: Invoice) => void;
  onCancelInvoice: (inv: Invoice) => void;
  onSoftDeleteInvoice: (inv: Invoice) => void;
  onRecordPayment: (party: Party, inv?: Invoice) => void;
  onExportExcel: () => void;
  onExportCSV: () => void;
  onExportJSON: () => void;
}

const NON_RETURNABLE_SALES_TYPES = new Set<string>([
  'Credit Note',
  'Debit Note',
  'Sales Debit Note',
  'Purchase Credit Note',
  'Quotation',
  'Proforma Invoice',
  'Delivery Challan',
]);

function formatInr(value: number): string {
  return `₹${Number(value || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatCompactTaxSplit(inv: Invoice): string {
  const cgst = Number(inv.cgst || 0);
  const sgst = Number(inv.sgst || 0);
  const utgst = Number(inv.utgst || 0);
  const igst = Number(inv.igst || 0);
  const cess = Number(inv.cess || 0);
  const parts: string[] = [];
  if (igst > 0) parts.push(`I ${formatInr(igst)}`);
  if (cgst > 0) parts.push(`C ${formatInr(cgst)}`);
  if (sgst > 0) parts.push(`S ${formatInr(sgst)}`);
  if (utgst > 0) parts.push(`U ${formatInr(utgst)}`);
  if (cess > 0) parts.push(`Cess ${formatInr(cess)}`);
  if (parts.length === 0) return 'GST ₹0.00';
  return parts.join(' • ');
}

export default function SalesRegisterView({
  invoices,
  parties,
  businessProfile: _businessProfile,
  onCreateInvoice,
  onViewInvoice,
  onEditInvoice,
  onDuplicateInvoice,
  onPostDraft,
  onReturnInvoice,
  onCancelInvoice,
  onSoftDeleteInvoice,
  onRecordPayment,
  onExportExcel,
  onExportCSV,
  onExportJSON,
}: SalesRegisterViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState('All');
  const [statusFilter, setStatusFilter] = useState('All');
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);

  const filteredInvoices = invoices.filter((inv) => {
    if (inv.deleted) return false;
    if (isPurchaseScopeDocumentType(inv.type)) return false;

    const party = parties.find((p) => p.id === inv.partyId);
    const q = searchQuery.toLowerCase();
    const matchesSearch =
      !q ||
      inv.invoiceNumber.toLowerCase().includes(q) ||
      (party?.name || '').toLowerCase().includes(q) ||
      (inv.items || []).some((it) => String(it.hsnCode || '').toLowerCase().includes(q));
    const matchesType = typeFilter === 'All' || inv.type === typeFilter;
    const matchesStatus =
      statusFilter === 'All' ||
      (statusFilter === 'Draft' ? inv.status === 'Draft' : statusFilter === 'Cancelled' ? inv.status === 'Cancelled' : inv.status !== 'Cancelled' && inv.status !== 'Draft' && inv.paymentStatus === statusFilter);
    return matchesSearch && matchesType && matchesStatus;
  });

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-4">
        <div>
          <h2 className="text-2xl font-semibold text-[#12263A] tracking-tight">Sales Register</h2>
        </div>
        <div className="flex items-center gap-3">
          <ExportDropdown
            label="Export Register"
            options={[
              { label: 'Export as Excel (.xlsx)', onClick: onExportExcel },
              { label: 'Export as CSV', onClick: onExportCSV },
              { label: 'Export as JSON', onClick: onExportJSON },
            ]}
          />
          <button
            onClick={onCreateInvoice}
            className="flex items-center gap-1.5 rounded-lg bg-[#E0771A] hover:bg-[#B85D0F] px-4 py-2 text-[14px] font-semibold text-white shadow-xs transition cursor-pointer min-h-[40px]"
          >
            <Plus size={16} />
            <span>Create Invoice</span>
          </button>
        </div>
      </div>

      {/* Search & Filter Bar */}
      <div className="rounded-xl border border-[#E8DFCF] bg-white p-4 shadow-xs flex flex-col md:flex-row items-center gap-3">
        <div className="relative w-full md:flex-1">
          <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#3E5368]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by invoice number, customer name, HSN..."
            className="w-full h-10 rounded-lg border border-[#E8DFCF] pl-10 pr-4 text-[13px] text-[#12263A] focus:border-[#1F86CC] focus:ring-2 focus:ring-[#3BA0E6]/20 focus:outline-hidden bg-white"
          />
        </div>

        <div className="flex items-center gap-3 w-full md:w-auto">
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="w-full md:w-44 h-10 rounded-lg border border-[#E8DFCF] px-3 text-[13px] text-[#12263A] focus:border-[#1F86CC] focus:outline-hidden bg-white cursor-pointer"
          >
            <option value="All">All Types</option>
            <option value="Tax Invoice">Tax Invoice</option>
            <option value="Non-GST Invoice">Non-GST Invoice</option>
            <option value="Proforma Invoice">Proforma Invoice</option>
            <option value="Bill of Supply">Bill of Supply</option>
            <option value="Export Invoice">Export Invoice</option>
            <option value="SEZ Invoice">SEZ Invoice</option>
            <option value="Credit Note">Credit Note</option>
            <option value="Debit Note">Debit Note</option>
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="w-full md:w-44 h-10 rounded-lg border border-[#E8DFCF] px-3 text-[13px] text-[#12263A] focus:border-[#1F86CC] focus:outline-hidden bg-white cursor-pointer"
          >
            <option value="All">All Statuses</option>
            <option value="Draft">Draft</option>
            <option value="Paid">Paid</option>
            <option value="Partial">Partially Paid</option>
            <option value="Unpaid">Unpaid</option>
            <option value="Overdue">Overdue</option>
            <option value="Cancelled">Cancelled</option>
          </select>
        </div>
      </div>

      {/* Invoices Table (Phase 8 Spec: 7 columns; Due Date & Balance Due removed from table only, data kept) */}
      <div className="rounded-xl border border-[#E8DFCF] bg-white shadow-xs overflow-visible">
        <div className="overflow-x-auto min-h-[360px] pb-24">
          <table className="w-full text-left border-collapse text-[13px]">
            <thead>
              <tr className="bg-[#FFFBF3] border-b border-[#E8DFCF] text-[#3E5368] text-[12px] font-semibold">
                <th className="p-3.5">Invoice Number</th>
                <th className="p-3.5">Customer</th>
                <th className="p-3.5">Date</th>
                <th className="p-3.5 text-right">Taxable Value</th>
                <th className="p-3.5 text-right">GST / Grand Total</th>
                <th className="p-3.5">Status</th>
                <th className="p-3.5 text-center w-28">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E8DFCF]/60">
              {filteredInvoices.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-8 text-center text-[#3E5368]">
                    No sales invoices found matching your filters.
                  </td>
                </tr>
              ) : (
                filteredInvoices.map((inv, idx) => {
                  const party = parties.find((p) => p.id === inv.partyId);
                  const isCancelled = inv.status === 'Cancelled';
                  const isDraft = inv.status === 'Draft';
                  const isReturnEligible =
                    inv.status === 'Active' && !NON_RETURNABLE_SALES_TYPES.has(inv.type);
                  const isMenuOpen = openMenuId === inv.id;
                  const openUpwards =
                    filteredInvoices.length > 4 && idx >= filteredInvoices.length - 2;
                  const totalTax =
                    Number(inv.cgst || 0) +
                    Number(inv.sgst || 0) +
                    Number(inv.utgst || 0) +
                    Number(inv.igst || 0) +
                    Number(inv.cess || 0);

                  return (
                    <tr
                      key={inv.id}
                      className={`hover:bg-[#FFFBF3] transition-colors relative ${
                        isMenuOpen ? 'z-40' : 'z-0'
                      } ${isCancelled ? 'opacity-70 bg-[#FDECEC]/30' : ''}`}
                    >
                      <td className="p-3.5 font-medium text-[#12263A]">
                        {inv.invoiceNumber}
                        <span className="block text-[12px] text-[#3E5368]">{inv.type}</span>
                        {inv.originalInvoiceNumber && (
                          <span className="block text-[11px] text-[#14689F]">
                            Ref: {inv.originalInvoiceNumber}
                          </span>
                        )}
                        {inv.invoiceMode && (
                          <span
                            className={`inline-block mt-0.5 px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                              inv.invoiceMode === 'inventory_linked'
                                ? 'bg-[#E6F6EE] text-[#147A4B]'
                                : 'bg-[#FFF3E0] text-[#B85D0F]'
                            }`}
                          >
                            {inv.invoiceMode === 'inventory_linked'
                              ? `Inventory-Linked${inv.warehouseName ? ` • ${inv.warehouseName}` : ''}`
                              : 'Non-Inventory'}
                          </span>
                        )}
                      </td>
                      <td className="p-3.5">
                        <p className="font-medium text-[#12263A]">{party?.name || 'Customer'}</p>
                        <p className="text-[12px] text-[#3E5368] font-mono">
                          {party?.gstin || 'Unregistered'}
                        </p>
                      </td>
                      <td className="p-3.5 text-[#3E5368] whitespace-nowrap">{inv.date}</td>
                      <td className="p-3.5 text-right font-medium tabular-nums text-[#12263A]">
                        {formatInr(inv.taxableAmount)}
                      </td>
                      <td className="p-3.5 text-right tabular-nums">
                        <div className="font-semibold text-[#12263A]">
                          {formatInr(inv.grandTotal)}
                        </div>
                        <div
                          className="text-[11px] text-[#3E5368] whitespace-nowrap"
                          title={`Total GST: ${formatInr(totalTax)}`}
                        >
                          {formatCompactTaxSplit(inv)}
                        </div>
                      </td>
                      <td className="p-3.5">
                        <span
                          className={`badge-status ${
                            isCancelled || isDraft
                              ? 'badge-draft'
                              : inv.paymentStatus === 'Paid'
                              ? 'badge-paid'
                              : inv.paymentStatus === 'Partial'
                              ? 'badge-partial'
                              : 'badge-overdue'
                          }`}
                        >
                          {isCancelled ? 'Cancelled' : isDraft ? 'Draft' : inv.paymentStatus}
                        </span>
                      </td>
                      <td className="p-3.5 text-center relative">
                        <div className="flex items-center justify-center gap-1">
                          <button
                            onClick={() => onViewInvoice(inv)}
                            className="p-1.5 hover:bg-[#EAF5FD] text-[#14689F] rounded-md transition cursor-pointer min-w-[32px] min-h-[32px] flex items-center justify-center"
                            title="View document"
                          >
                            <Eye size={16} />
                          </button>

                          {party && inv.balanceDue > 0 && inv.status === 'Active' && (
                            <button
                              onClick={() => onRecordPayment(party, inv)}
                              className="p-1.5 hover:bg-[#E6F6EE] text-[#1E8E5A] rounded-md transition cursor-pointer min-w-[32px] min-h-[32px] flex items-center justify-center"
                              title="Record payment"
                            >
                              <IndianRupee size={16} />
                            </button>
                          )}

                          <div className={`relative ${isMenuOpen ? 'z-50' : 'z-10'}`}>
                            <button
                              onClick={() => setOpenMenuId(isMenuOpen ? null : inv.id)}
                              className="p-1.5 hover:bg-[#EAF5FD] text-[#3E5368] hover:text-[#12263A] rounded-md transition cursor-pointer min-w-[32px] min-h-[32px] flex items-center justify-center"
                              title="More actions"
                            >
                              <MoreHorizontal size={16} />
                            </button>

                            {isMenuOpen && (
                              <div
                                className={`absolute right-0 ${
                                  openUpwards ? 'bottom-9 mb-1' : 'top-8 mt-1'
                                } w-52 bg-white rounded-xl shadow-xl border border-[#E8DFCF] z-50 py-1.5 text-left text-[13px] animate-in fade-in zoom-in-95 duration-100`}
                                onMouseLeave={() => setOpenMenuId(null)}
                              >
                                {isDraft && (
                                  <>
                                    <button
                                      onClick={() => {
                                        setOpenMenuId(null);
                                        onEditInvoice(inv);
                                      }}
                                      className="w-full px-3.5 py-2 hover:bg-[#FFFBF3] text-[#12263A] flex items-center gap-2 cursor-pointer"
                                    >
                                      <Edit3 size={14} className="text-[#14689F]" />
                                      <span>Edit draft</span>
                                    </button>
                                    {onPostDraft && (
                                      <button
                                        onClick={() => {
                                          setOpenMenuId(null);
                                          onPostDraft(inv);
                                        }}
                                        className="w-full px-3.5 py-2 hover:bg-[#E6F6EE] text-[#147A4B] flex items-center gap-2 cursor-pointer font-medium"
                                      >
                                        <CheckCircle2 size={14} />
                                        <span>Accept / Post invoice</span>
                                      </button>
                                    )}
                                  </>
                                )}
                                {!isCancelled && !isDraft && (
                                  <>
                                    <button
                                      onClick={() => {
                                        setOpenMenuId(null);
                                        onEditInvoice(inv);
                                      }}
                                      className="w-full px-3.5 py-2 hover:bg-[#FFFBF3] text-[#12263A] flex items-center gap-2 cursor-pointer"
                                    >
                                      <Edit3 size={14} className="text-[#14689F]" />
                                      <span>Edit invoice</span>
                                    </button>
                                  </>
                                )}
                                {!isCancelled && (
                                  <button
                                    onClick={() => {
                                      setOpenMenuId(null);
                                      onDuplicateInvoice(inv);
                                    }}
                                    className="w-full px-3.5 py-2 hover:bg-[#FFFBF3] text-[#12263A] flex items-center gap-2 cursor-pointer"
                                  >
                                    <Copy size={14} className="text-[#1E8E5A]" />
                                    <span>Duplicate as draft</span>
                                  </button>
                                )}
                                {isReturnEligible && onReturnInvoice && (
                                  <button
                                    onClick={() => {
                                      setOpenMenuId(null);
                                      onReturnInvoice(inv);
                                    }}
                                    className="w-full px-3.5 py-2 hover:bg-[#EAF5FD] text-[#14689F] flex items-center gap-2 cursor-pointer"
                                  >
                                    <RotateCcw size={14} />
                                    <span>Sales Return (Credit Note)</span>
                                  </button>
                                )}
                                {!isCancelled && !isDraft && (
                                  <button
                                    onClick={() => {
                                      setOpenMenuId(null);
                                      onCancelInvoice(inv);
                                    }}
                                    className="w-full px-3.5 py-2 hover:bg-[#FFFBF3] text-[#B7791F] flex items-center gap-2 cursor-pointer"
                                  >
                                    <X size={14} />
                                    <span>Cancel invoice</span>
                                  </button>
                                )}
                                <button
                                  onClick={() => {
                                    setOpenMenuId(null);
                                    if (confirm('Delete this invoice?')) {
                                      onSoftDeleteInvoice(inv);
                                    }
                                  }}
                                  className="w-full px-3.5 py-2 hover:bg-[#FDECEC] text-[#C23B3B] flex items-center gap-2 cursor-pointer"
                                >
                                  <Trash2 size={14} />
                                  <span>Delete</span>
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
