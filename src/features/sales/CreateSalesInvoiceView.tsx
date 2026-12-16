import React, { useState, useEffect } from 'react';
import { Plus, Trash2, ArrowLeft, Save } from 'lucide-react';
import { Invoice, InvoiceItem, Party, Item, BusinessProfile, InvoiceType, PaymentMode, InvoiceStatus } from '../../types';
import { calculateGstDocument } from '../../utils/gstEngine';
import { ALLOWED_GST_RATES, GstSupplyCategory } from '../../services/gst/gstConstants';
import { round2, safeSub } from '../../utils/decimal';
import HsnSelector from '../../components/shared/HsnSelector';
import { validateDocumentViaBackend } from '../../services/hsn/hsnClientService';
import {
  CustomerBranch,
  HierarchicalParty,
  PartyGstRegistration,
} from '../../types/hierarchy';
import { getCustomerHierarchyDetail } from '../../services/parties/customerHierarchyClient';
import { buildImmutableInvoiceAttribution } from '../../services/accounting/hierarchicalLedger';
import { generateNextDocumentNumber } from '../../services/settings/numberingService';

interface CreateSalesInvoiceViewProps {
  businessProfile: BusinessProfile;
  parties: Party[];
  items: Item[];
  editingInvoice?: Invoice | null;
  onSave: (invoice: Invoice, status: InvoiceStatus) => void;
  onCancel: () => void;
  onOpenPartyModal: () => void;
  onOpenItemModal: () => void;
}

export default function CreateSalesInvoiceView({
  businessProfile,
  parties,
  items,
  editingInvoice,
  onSave,
  onCancel,
  onOpenPartyModal,
  onOpenItemModal,
}: CreateSalesInvoiceViewProps) {
  const [invoiceType, setInvoiceType] = useState<InvoiceType>('Tax Invoice');
  const [invoiceNumber, setInvoiceNumber] = useState(`INV-${Date.now().toString().slice(-6)}`);

  useEffect(() => {
    if (editingInvoice) return;
    let cancelled = false;
    generateNextDocumentNumber('INV', new Date())
      .then((num) => {
        if (!cancelled && num) setInvoiceNumber(num);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [editingInvoice]);
  const [referenceNumber, setReferenceNumber] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(new Date().toISOString().split('T')[0]);
  const [dueDate, setDueDate] = useState(new Date(Date.now() + 15 * 86400000).toISOString().split('T')[0]);
  const [partyId, setPartyId] = useState('');
  const [branchId, setBranchId] = useState('');
  const [gstRegistrationId, setGstRegistrationId] = useState('');
  const [partyBranches, setPartyBranches] = useState<CustomerBranch[]>([]);
  const [partyGstRegs, setPartyGstRegs] = useState<PartyGstRegistration[]>([]);
  const [paymentMode, setPaymentMode] = useState<PaymentMode>('Cash');
  const [amountReceived, setAmountReceived] = useState<number>(0);
  const [invoiceLevelDiscount, setInvoiceLevelDiscount] = useState<number>(0);
  const [cessRate, setCessRate] = useState<number>(0);
  const [supplyCategory, setSupplyCategory] = useState<GstSupplyCategory>('taxable');
  const [isReverseCharge, setIsReverseCharge] = useState(false);
  const [taxInclusiveDefault, setTaxInclusiveDefault] = useState(Boolean(businessProfile.taxInclusiveDefault));
  const [exportType, setExportType] = useState<'with_payment' | 'without_payment'>('without_payment');
  const [lutNumber, setLutNumber] = useState('');
  const [shippingBillNo, setShippingBillNo] = useState('');
  const [shippingBillDate, setShippingBillDate] = useState('');
  const [portCode, setPortCode] = useState('');
  const [destinationCountry, setDestinationCountry] = useState('');
  const [notes, setNotes] = useState('');
  const [terms, setTerms] = useState(businessProfile.termsTemplate || '');

  // Line items state
  const [billItems, setBillItems] = useState<
    Omit<InvoiceItem, 'taxableValue' | 'cgst' | 'sgst' | 'igst' | 'total'>[]
  >([]);

  useEffect(() => {
    if (editingInvoice) {
      setInvoiceType(editingInvoice.type);
      setInvoiceNumber(editingInvoice.invoiceNumber);
      setReferenceNumber(editingInvoice.referenceNumber || '');
      setInvoiceDate(editingInvoice.date);
      setDueDate(editingInvoice.dueDate);
      setPartyId(editingInvoice.partyId);
      setBranchId(editingInvoice.branchId || '');
      setGstRegistrationId(editingInvoice.gstRegistrationId || '');
      setPaymentMode(editingInvoice.paymentMode);
      setAmountReceived(editingInvoice.amountReceived);
      setInvoiceLevelDiscount(editingInvoice.invoiceDiscount || 0);
      setSupplyCategory(editingInvoice.supplyCategory || 'taxable');
      setIsReverseCharge(Boolean(editingInvoice.isReverseCharge || editingInvoice.reverseChargeApplicable));
      setTaxInclusiveDefault(Boolean(editingInvoice.taxInclusiveSnapshot ?? editingInvoice.taxInclusive));
      setExportType(editingInvoice.exportType || 'without_payment');
      setLutNumber(editingInvoice.lutNumber || '');
      setShippingBillNo(editingInvoice.shippingBillNo || editingInvoice.shippingBillNumber || '');
      setShippingBillDate(editingInvoice.shippingBillDate || '');
      setPortCode(editingInvoice.portCode || '');
      setDestinationCountry(editingInvoice.destinationCountry || '');
      setNotes(editingInvoice.notes || '');
      setTerms(editingInvoice.terms || '');
      setBillItems(
        editingInvoice.items.map((it) => ({
          id: it.id,
          itemId: it.itemId,
          name: it.name,
          itemType: it.itemType || (it.sacCode ? 'service' : 'goods'),
          hsnCode: it.hsnCode,
          sacCode: it.sacCode,
          classificationDescription: it.classificationDescription,
          qty: it.qty,
          unit: it.unit,
          unitPrice: it.unitPrice,
          mrp: it.mrp,
          discount: it.discount,
          discountType: it.discountType,
          gstRate: it.gstRate,
        }))
      );
    }
  }, [editingInvoice]);

  useEffect(() => {
    if (!partyId) {
      setPartyBranches([]);
      setPartyGstRegs([]);
      setBranchId('');
      setGstRegistrationId('');
      return;
    }
    let cancelled = false;
    getCustomerHierarchyDetail(partyId)
      .then((detail) => {
        if (cancelled) return;
        const activeBranches = detail.branches.filter((b) => b.isActive);
        setPartyBranches(activeBranches);
        setPartyGstRegs(detail.gstRegistrations.filter((r) => r.status === 'active'));
        if (!editingInvoice) {
          const defBr = activeBranches.find((b) => b.isDefault) || null;
          setBranchId(defBr?.id || '');
          const defGst =
            detail.gstRegistrations.find((r) => r.status === 'active' && (defBr ? r.branchId === defBr.id : r.isPrimary)) ||
            detail.gstRegistrations.find((r) => r.status === 'active' && r.isPrimary) ||
            null;
          setGstRegistrationId(defGst?.id || '');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPartyBranches([]);
          setPartyGstRegs([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [partyId]);

  const selectedParty = parties.find((p) => p.id === partyId) as HierarchicalParty | undefined;
  const selectedBranch = partyBranches.find((b) => b.id === branchId) || null;
  const selectedGstReg = partyGstRegs.find((r) => r.id === gstRegistrationId) || null;
  const partyState =
    editingInvoice?.billedStateSnapshot ||
    selectedBranch?.state ||
    selectedParty?.state ||
    businessProfile.state;

  // Real-time GST calculation via unified calculateGstDocument engine
  const calculationResults = calculateGstDocument(billItems, {
    businessState: businessProfile.state,
    businessGstin: businessProfile.gstin,
    partyState,
    partyGstin: selectedGstReg?.gstin || selectedParty?.gstin,
    documentType: invoiceType,
    businessRegime: businessProfile.gstRegime || (businessProfile.isComposition ? 'composition' : 'regular'),
    supplyCategory,
    exportType: invoiceType === 'Export Invoice' || invoiceType === 'SEZ Invoice' ? exportType : undefined,
    isReverseCharge,
    taxInclusiveDefault,
    roundOffTaxMode: businessProfile.roundOffTaxMode || 'total',
    roundOffEnabled: true,
    invoiceDiscount: invoiceLevelDiscount,
    invoiceDiscountType: 'fixed',
    invoiceCessRate: cessRate,
  });

  const balanceDue = Math.max(0, safeSub(calculationResults.grandTotal, amountReceived));

  const handleAddLineItem = (itemId: string) => {
    const it = items.find((i) => i.id === itemId);
    if (!it) return;

    const existingIdx = billItems.findIndex((bi) => bi.itemId === itemId);
    if (existingIdx > -1) {
      const updated = [...billItems];
      updated[existingIdx].qty += 1;
      setBillItems(updated);
    } else {
      setBillItems([
        ...billItems,
        {
          id: `li_${Date.now()}_${it.id}`,
          itemId: it.id,
          name: it.name,
          itemType: it.itemType === 'service' ? 'service' : 'goods',
          hsnCode: it.hsnCode,
          sacCode: it.sacCode,
          classificationDescription: it.classificationDescription,
          qty: 1,
          unit: it.unit,
          unitPrice: it.unitPrice,
          mrp: it.mrp,
          discount: 0,
          discountType: 'percentage',
          gstRate: it.gstRate,
        },
      ]);
    }
  };

  const handleRemoveLineItem = (id: string) => {
    setBillItems(billItems.filter((bi) => bi.id !== id));
  };

  const handleUpdateLineItem = (id: string, property: string, value: any) => {
    setBillItems(
      billItems.map((item) => {
        if (item.id === id) {
          return { ...item, [property]: value };
        }
        return item;
      })
    );
  };

  const handleSave = async (status: InvoiceStatus) => {
    if (!partyId) {
      alert('Please select a Customer first!');
      return;
    }
    if (billItems.length === 0) {
      alert('Please add at least one line item.');
      return;
    }

    let paymentStatus: 'Paid' | 'Partial' | 'Unpaid' = 'Unpaid';
    if (amountReceived >= calculationResults.grandTotal) {
      paymentStatus = 'Paid';
    } else if (amountReceived > 0) {
      paymentStatus = 'Partial';
    }

    if (!selectedParty || selectedParty.status === 'inactive') {
      alert('Selected customer is inactive and cannot receive new invoices.');
      return;
    }

    const attribution = editingInvoice
      ? {
          parentPartyIdSnapshot: editingInvoice.parentPartyIdSnapshot ?? selectedParty.parentPartyId ?? null,
          branchId: editingInvoice.branchId ?? (branchId || null),
          branchNameSnapshot: editingInvoice.branchNameSnapshot ?? selectedBranch?.branchName,
          gstRegistrationId: editingInvoice.gstRegistrationId ?? (gstRegistrationId || null),
          billedGstinSnapshot: editingInvoice.billedGstinSnapshot ?? selectedGstReg?.gstin ?? selectedParty.gstin,
          billedAddressSnapshot: editingInvoice.billedAddressSnapshot ?? (selectedBranch?.address || selectedParty.billingAddress),
          billedStateSnapshot: editingInvoice.billedStateSnapshot ?? partyState,
          financialYear: editingInvoice.financialYear,
        }
      : buildImmutableInvoiceAttribution({
          party: selectedParty,
          branch: selectedBranch,
          gstRegistration: selectedGstReg,
          invoiceDate,
        });

    const payload: Invoice = {
      id: editingInvoice?.id || `inv_${Date.now()}`,
      invoiceNumber,
      referenceNumber: referenceNumber.trim() || undefined,
      type: invoiceType,
      date: invoiceDate,
      dueDate,
      partyId,
      partyType: 'customer',
      ...attribution,
      items: calculationResults.items,
      subtotal: calculationResults.subtotal,
      discount: calculationResults.discount,
      invoiceDiscount: invoiceLevelDiscount > 0 ? invoiceLevelDiscount : undefined,
      taxableAmount: calculationResults.taxableAmount,
      cgst: calculationResults.cgst,
      sgst: calculationResults.sgst,
      utgst: calculationResults.utgst,
      igst: calculationResults.igst,
      cess: calculationResults.cess,
      roundOff: calculationResults.roundOff,
      grandTotal: calculationResults.grandTotal,
      amountInWords: calculationResults.amountInWords,
      placeOfSupplyCode: calculationResults.placeOfSupplyCode,
      placeOfSupplyState: calculationResults.placeOfSupplyState,
      placeOfSupply: calculationResults.placeOfSupplyState,
      supplyType: calculationResults.isInterstate ? 'INTER' : 'INTRA',
      supplyCategory,
      isReverseCharge,
      reverseChargeApplicable: isReverseCharge,
      isComposition: businessProfile.gstRegime === 'composition' || Boolean(businessProfile.isComposition),
      taxInclusive: taxInclusiveDefault,
      taxInclusiveSnapshot: taxInclusiveDefault,
      exportType: invoiceType === 'Export Invoice' || invoiceType === 'SEZ Invoice' ? exportType : undefined,
      lutNumber: lutNumber.trim() || undefined,
      shippingBillNo: shippingBillNo.trim() || undefined,
      shippingBillNumber: shippingBillNo.trim() || undefined,
      shippingBillDate: shippingBillDate || undefined,
      portCode: portCode.trim().toUpperCase() || undefined,
      destinationCountry: destinationCountry.trim() || undefined,
      calculationMetadata: calculationResults.calculationMetadata,
      paymentMode,
      amountReceived: status === 'Draft' ? 0 : amountReceived,
      balanceDue: status === 'Draft' ? calculationResults.grandTotal : balanceDue,
      paymentStatus: status === 'Draft' ? 'Unpaid' : paymentStatus,
      notes: notes.trim() || undefined,
      terms: terms.trim() || undefined,
      status,
      createdAt: editingInvoice?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      auditTrail: [
        ...(editingInvoice?.auditTrail || []),
        {
          timestamp: new Date().toISOString(),
          action: editingInvoice ? `Invoice Edited (${status})` : `Invoice Created (${status})`,
          user: businessProfile.email,
        },
      ],
    };

    const hsnCheck = await validateDocumentViaBackend('sales', payload);
    if (!hsnCheck.valid) {
      alert(hsnCheck.error || 'This HSN code does not exist in the HSN master. Please enter a valid HSN code.');
      return;
    }

    onSave(payload, status);
  };

  return (
    <div className="space-y-6">
      {/* Top Bar */}
      <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-4 border-b border-[#E8DFCF] pb-4">
        <div className="flex items-center gap-3">
          <button
            onClick={onCancel}
            className="p-2 hover:bg-[#EAF5FD] text-[#3E5368] rounded-lg transition cursor-pointer"
            title="Back to Sales"
          >
            <ArrowLeft size={20} />
          </button>
          <div>
            <h2 className="text-2xl font-semibold text-[#12263A] tracking-tight">
              {editingInvoice ? `Edit Invoice: ${editingInvoice.invoiceNumber}` : 'Create Sales Invoice'}
            </h2>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <button
            onClick={() => handleSave('Draft')}
            className="rounded-lg border border-[#14689F] bg-white px-4 py-2 text-[14px] font-semibold text-[#14689F] hover:bg-[#EAF5FD] transition cursor-pointer min-h-[40px]"
          >
            Save as Draft
          </button>
          <button
            onClick={() => handleSave('Active')}
            className="flex items-center gap-1.5 rounded-lg bg-[#E0771A] hover:bg-[#B85D0F] px-5 py-2 text-[14px] font-semibold text-white shadow-xs transition cursor-pointer min-h-[40px]"
          >
            <Save size={16} />
            <span>Save & Issue Invoice</span>
          </button>
        </div>
      </div>

      {/* Main Grid: Form Left, Summary Right */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left 2 Cols: Form Details */}
        <div className="lg:col-span-2 space-y-6">
          {/* Document Particulars Card */}
          <div className="rounded-xl border border-[#E8DFCF] bg-white p-5 shadow-xs space-y-4">
            <h3 className="font-semibold text-base text-[#12263A] border-b border-[#E8DFCF] pb-2">Invoice Particulars</h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-[13px]">
              <div>
                <label className="block text-[13px] font-medium text-[#12263A] mb-1">Document type</label>
                <select
                  value={invoiceType}
                  onChange={(e) => setInvoiceType(e.target.value as any)}
                  className="w-full h-10 rounded-lg border border-[#E8DFCF] px-3 text-[13px] text-[#12263A] focus:border-[#1F86CC] focus:ring-2 focus:ring-[#3BA0E6]/20 focus:outline-hidden bg-white"
                >
                  <option value="Tax Invoice">Tax Invoice</option>
                  <option value="Bill of Supply">Bill of Supply (Exempt / Comp)</option>
                  <option value="Non-GST Invoice">Non-GST Invoice</option>
                  <option value="Export Invoice">Export Invoice</option>
                  <option value="SEZ Invoice">SEZ Invoice</option>
                  <option value="Proforma Invoice">Proforma Invoice</option>
                  <option value="Credit Note">Credit Note</option>
                  <option value="Sales Debit Note">Sales Debit Note</option>
                  <option value="Debit Note">Debit Note</option>
                </select>
              </div>

              <div>
                <label className="block text-[13px] font-medium text-[#12263A] mb-1">Invoice number</label>
                <input
                  type="text"
                  required
                  value={invoiceNumber}
                  onChange={(e) => setInvoiceNumber(e.target.value)}
                  className="w-full h-10 rounded-lg border border-[#E8DFCF] px-3 text-[13px] font-medium text-[#12263A] focus:border-[#1F86CC] focus:ring-2 focus:ring-[#3BA0E6]/20 focus:outline-hidden"
                />
              </div>

              <div>
                <label className="block text-[13px] font-medium text-[#12263A] mb-1">Reference number</label>
                <input
                  type="text"
                  value={referenceNumber}
                  onChange={(e) => setReferenceNumber(e.target.value)}
                  placeholder="Optional PO / Ref"
                  className="w-full h-10 rounded-lg border border-[#E8DFCF] px-3 text-[13px] text-[#12263A] focus:border-[#1F86CC] focus:ring-2 focus:ring-[#3BA0E6]/20 focus:outline-hidden"
                />
              </div>

              <div>
                <label className="block text-[13px] font-medium text-[#12263A] mb-1">Invoice date</label>
                <input
                  type="date"
                  required
                  value={invoiceDate}
                  onChange={(e) => setInvoiceDate(e.target.value)}
                  className="w-full h-10 rounded-lg border border-[#E8DFCF] px-3 text-[13px] text-[#12263A] focus:border-[#1F86CC] focus:ring-2 focus:ring-[#3BA0E6]/20 focus:outline-hidden"
                />
              </div>

              <div>
                <label className="block text-[13px] font-medium text-[#12263A] mb-1">Due date</label>
                <input
                  type="date"
                  required
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="w-full h-10 rounded-lg border border-[#E8DFCF] px-3 text-[13px] text-[#12263A] focus:border-[#1F86CC] focus:ring-2 focus:ring-[#3BA0E6]/20 focus:outline-hidden"
                />
              </div>

              <div>
                <label className="block text-[13px] font-medium text-[#12263A] mb-1">Payment mode</label>
                <select
                  value={paymentMode}
                  onChange={(e) => setPaymentMode(e.target.value as any)}
                  className="w-full h-10 rounded-lg border border-[#E8DFCF] px-3 text-[13px] text-[#12263A] focus:border-[#1F86CC] focus:ring-2 focus:ring-[#3BA0E6]/20 focus:outline-hidden bg-white"
                >
                  <option value="Cash">Cash</option>
                  <option value="UPI">UPI</option>
                  <option value="Bank">Bank Transfer (NEFT/RTGS)</option>
                  <option value="Card">Card</option>
                  <option value="Cheque">Cheque</option>
                  <option value="Credit">Credit (Unpaid)</option>
                </select>
              </div>
              <div>
                <label className="block text-[13px] font-medium text-[#12263A] mb-1">Supply Tax Category</label>
                <select
                  value={supplyCategory}
                  onChange={(e) => setSupplyCategory(e.target.value as GstSupplyCategory)}
                  className="w-full h-10 rounded-lg border border-[#E8DFCF] px-3 text-[13px] text-[#12263A] bg-white focus:border-[#1F86CC] focus:outline-hidden"
                >
                  <option value="taxable">Taxable Supply</option>
                  <option value="nil_rated">Nil-Rated (0%)</option>
                  <option value="exempt">Exempt Supply</option>
                  <option value="non_gst">Non-GST Supply</option>
                  <option value="zero_rated_export">Export Zero-Rated</option>
                  <option value="sez_supply">SEZ Supply</option>
                </select>
              </div>

              <div className="flex flex-col justify-end gap-1.5 pb-1">
                <label className="flex items-center gap-2 text-[12px] font-medium text-[#12263A] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isReverseCharge}
                    onChange={(e) => setIsReverseCharge(e.target.checked)}
                    className="w-4 h-4 rounded text-[#E0771A]"
                  />
                  <span>Reverse Charge (RCM)</span>
                </label>
                <label className="flex items-center gap-2 text-[12px] font-medium text-[#12263A] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={taxInclusiveDefault}
                    onChange={(e) => setTaxInclusiveDefault(e.target.checked)}
                    className="w-4 h-4 rounded text-[#E0771A]"
                  />
                  <span>Tax-Inclusive Unit Rates</span>
                </label>
              </div>

              <div>
                <label className="block text-[13px] font-medium text-[#12263A] mb-1">Invoice Cess (%) & Extra Disc (₹)</label>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    min="0"
                    step="0.1"
                    placeholder="Cess %"
                    value={cessRate || ''}
                    onChange={(e) => setCessRate(parseFloat(e.target.value) || 0)}
                    className="w-full h-10 rounded-lg border border-[#E8DFCF] px-2.5 text-[13px] text-[#12263A]"
                  />
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="Disc ₹"
                    value={invoiceLevelDiscount || ''}
                    onChange={(e) => setInvoiceLevelDiscount(parseFloat(e.target.value) || 0)}
                    className="w-full h-10 rounded-lg border border-[#E8DFCF] px-2.5 text-[13px] text-[#12263A]"
                  />
                </div>
              </div>
            </div>

            {(invoiceType === 'Export Invoice' || invoiceType === 'SEZ Invoice') && (
              <div className="pt-3 border-t border-[#E8DFCF] grid grid-cols-1 sm:grid-cols-3 gap-3 text-[13px]">
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Zero-Rated Option</label>
                  <select
                    value={exportType}
                    onChange={(e) => setExportType(e.target.value as any)}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs bg-white"
                  >
                    <option value="without_payment">Without Tax Payment (Under LUT)</option>
                    <option value="with_payment">With IGST Payment</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">LUT Number</label>
                  <input
                    type="text"
                    placeholder="AD27..."
                    value={lutNumber}
                    onChange={(e) => setLutNumber(e.target.value.toUpperCase())}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Shipping Bill / Endorsement</label>
                  <input
                    type="text"
                    placeholder="SB Number"
                    value={shippingBillNo}
                    onChange={(e) => setShippingBillNo(e.target.value)}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Shipping Bill Date</label>
                  <input
                    type="date"
                    value={shippingBillDate}
                    onChange={(e) => setShippingBillDate(e.target.value)}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Port Code</label>
                  <input
                    type="text"
                    placeholder="INNSA1"
                    value={portCode}
                    onChange={(e) => setPortCode(e.target.value.toUpperCase())}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Destination Country</label>
                  <input
                    type="text"
                    placeholder="e.g. UAE / USA"
                    value={destinationCountry}
                    onChange={(e) => setDestinationCountry(e.target.value)}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Customer Selection Card */}
          <div className="rounded-xl border border-[#E8DFCF] bg-white p-5 shadow-xs space-y-4">
            <div className="flex justify-between items-center border-b border-[#E8DFCF] pb-2">
              <h3 className="font-semibold text-base text-[#12263A]">Customer Details</h3>
              <button
                type="button"
                onClick={onOpenPartyModal}
                className="text-[13px] font-semibold text-[#14689F] hover:underline flex items-center gap-1 cursor-pointer"
              >
                <Plus size={15} /> Add customer
              </button>
            </div>

            <div>
              <label className="block text-[13px] font-medium text-[#12263A] mb-1">
                Select customer <span className="text-[#C23B3B]">*</span>
              </label>
              <select
                value={partyId}
                onChange={(e) => setPartyId(e.target.value)}
                className="w-full h-10 rounded-lg border border-[#E8DFCF] px-3 text-[13px] font-medium text-[#12263A] focus:border-[#1F86CC] focus:ring-2 focus:ring-[#3BA0E6]/20 focus:outline-hidden bg-white cursor-pointer"
              >
                <option value="">-- Choose registered customer --</option>
                {parties
                  .filter((p) => p.type === 'customer')
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} {p.gstin ? `(${p.gstin})` : '(Unregistered)'} - {p.state}
                    </option>
                  ))}
              </select>

              {selectedParty && (
                <div className="mt-3 space-y-3">
                  {(partyBranches.length > 0 || partyGstRegs.length > 0) && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {partyBranches.length > 0 && (
                        <div>
                          <label className="block text-[12px] font-medium text-[#12263A] mb-1">
                            Billing Branch
                          </label>
                          <select
                            value={branchId}
                            onChange={(e) => setBranchId(e.target.value)}
                            className="w-full h-9 rounded-lg border border-[#E8DFCF] px-3 text-xs bg-white text-[#12263A]"
                          >
                            <option value="">Entity / Head Office ({selectedParty.state})</option>
                            {partyBranches.map((br) => (
                              <option key={br.id} value={br.id}>
                                {br.branchName} ({br.state})
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                      {partyGstRegs.length > 0 && (
                        <div>
                          <label className="block text-[12px] font-medium text-[#12263A] mb-1">
                            Customer GSTIN Snapshot
                          </label>
                          <select
                            value={gstRegistrationId}
                            onChange={(e) => setGstRegistrationId(e.target.value)}
                            className="w-full h-9 rounded-lg border border-[#E8DFCF] px-3 text-xs font-mono bg-white text-[#12263A]"
                          >
                            <option value="">Default ({selectedParty.gstin || 'Unregistered'})</option>
                            {partyGstRegs.map((reg) => (
                              <option key={reg.id} value={reg.id}>
                                {reg.gstin} ({reg.registrationType})
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="p-3.5 bg-[#FFFBF3] rounded-lg border border-[#E8DFCF] grid grid-cols-2 gap-3 text-[13px] text-[#3E5368]">
                    <div>
                      <span className="font-semibold text-[#12263A]">Billing address: </span>
                      {selectedBranch?.address || selectedParty.billingAddress}
                    </div>
                    <div>
                      <span className="font-semibold text-[#12263A]">GSTIN Snapshot: </span>
                      <span className="font-mono">{selectedGstReg?.gstin || selectedParty.gstin || 'Unregistered'}</span>
                    </div>
                    <div>
                      <span className="font-semibold text-[#12263A]">Place of supply: </span>
                      {partyState} (
                      {partyState.toLowerCase() === businessProfile.state.toLowerCase()
                        ? 'Intrastate CGST + SGST'
                        : 'Interstate IGST'}
                      )
                    </div>
                    <div>
                      <span className="font-semibold text-[#12263A]">Outstanding: </span>
                      <span className="font-semibold tabular-nums text-[#12263A]">
                        ₹{selectedParty.outstandingBalance || 0}
                      </span>
                    </div>
                  </div>
                </div>
              )}
              <div>
                <label className="block text-[13px] font-medium text-[#12263A] mb-1">Supply Tax Category</label>
                <select
                  value={supplyCategory}
                  onChange={(e) => setSupplyCategory(e.target.value as GstSupplyCategory)}
                  className="w-full h-10 rounded-lg border border-[#E8DFCF] px-3 text-[13px] text-[#12263A] bg-white focus:border-[#1F86CC] focus:outline-hidden"
                >
                  <option value="taxable">Taxable Supply</option>
                  <option value="nil_rated">Nil-Rated (0%)</option>
                  <option value="exempt">Exempt Supply</option>
                  <option value="non_gst">Non-GST Supply</option>
                  <option value="zero_rated_export">Export Zero-Rated</option>
                  <option value="sez_supply">SEZ Supply</option>
                </select>
              </div>

              <div className="flex flex-col justify-end gap-1.5 pb-1">
                <label className="flex items-center gap-2 text-[12px] font-medium text-[#12263A] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isReverseCharge}
                    onChange={(e) => setIsReverseCharge(e.target.checked)}
                    className="w-4 h-4 rounded text-[#E0771A]"
                  />
                  <span>Reverse Charge (RCM)</span>
                </label>
                <label className="flex items-center gap-2 text-[12px] font-medium text-[#12263A] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={taxInclusiveDefault}
                    onChange={(e) => setTaxInclusiveDefault(e.target.checked)}
                    className="w-4 h-4 rounded text-[#E0771A]"
                  />
                  <span>Tax-Inclusive Unit Rates</span>
                </label>
              </div>

              <div>
                <label className="block text-[13px] font-medium text-[#12263A] mb-1">Invoice Cess (%) & Extra Disc (₹)</label>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    min="0"
                    step="0.1"
                    placeholder="Cess %"
                    value={cessRate || ''}
                    onChange={(e) => setCessRate(parseFloat(e.target.value) || 0)}
                    className="w-full h-10 rounded-lg border border-[#E8DFCF] px-2.5 text-[13px] text-[#12263A]"
                  />
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="Disc ₹"
                    value={invoiceLevelDiscount || ''}
                    onChange={(e) => setInvoiceLevelDiscount(parseFloat(e.target.value) || 0)}
                    className="w-full h-10 rounded-lg border border-[#E8DFCF] px-2.5 text-[13px] text-[#12263A]"
                  />
                </div>
              </div>
            </div>

            {(invoiceType === 'Export Invoice' || invoiceType === 'SEZ Invoice') && (
              <div className="pt-3 border-t border-[#E8DFCF] grid grid-cols-1 sm:grid-cols-3 gap-3 text-[13px]">
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Zero-Rated Option</label>
                  <select
                    value={exportType}
                    onChange={(e) => setExportType(e.target.value as any)}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs bg-white"
                  >
                    <option value="without_payment">Without Tax Payment (Under LUT)</option>
                    <option value="with_payment">With IGST Payment</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">LUT Number</label>
                  <input
                    type="text"
                    placeholder="AD27..."
                    value={lutNumber}
                    onChange={(e) => setLutNumber(e.target.value.toUpperCase())}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Shipping Bill / Endorsement</label>
                  <input
                    type="text"
                    placeholder="SB Number"
                    value={shippingBillNo}
                    onChange={(e) => setShippingBillNo(e.target.value)}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Shipping Bill Date</label>
                  <input
                    type="date"
                    value={shippingBillDate}
                    onChange={(e) => setShippingBillDate(e.target.value)}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Port Code</label>
                  <input
                    type="text"
                    placeholder="INNSA1"
                    value={portCode}
                    onChange={(e) => setPortCode(e.target.value.toUpperCase())}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Destination Country</label>
                  <input
                    type="text"
                    placeholder="e.g. UAE / USA"
                    value={destinationCountry}
                    onChange={(e) => setDestinationCountry(e.target.value)}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Line Items Card */}
          <div className="rounded-xl border border-[#E8DFCF] bg-white p-5 shadow-xs space-y-4">
            <div className="flex justify-between items-center border-b border-[#E8DFCF] pb-2">
              <h3 className="font-semibold text-base text-[#12263A]">Invoice Items</h3>
              <button
                type="button"
                onClick={onOpenItemModal}
                className="text-[13px] font-semibold text-[#14689F] hover:underline flex items-center gap-1 cursor-pointer"
              >
                <Plus size={15} /> Add product to catalogue
              </button>
            </div>

            {/* Quick Add Dropdown */}
            <div>
              <label className="block text-[13px] font-medium text-[#12263A] mb-1">
                Select item from catalogue
              </label>
              <select
                value=""
                onChange={(e) => {
                  if (e.target.value) handleAddLineItem(e.target.value);
                }}
                className="w-full h-10 rounded-lg border border-[#E8DFCF] px-3 text-[13px] font-medium text-[#12263A] focus:border-[#1F86CC] focus:ring-2 focus:ring-[#3BA0E6]/20 focus:outline-hidden bg-white cursor-pointer"
              >
                <option value="">-- Choose item to add line --</option>
                {items.map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.name} (HSN: {it.hsnCode} | ₹{it.unitPrice} | Stock: {it.stockQty})
                  </option>
                ))}
              </select>
            </div>

            {/* Line Items Container with Sticky Columns */}
            <div className="overflow-x-auto">
              <div className="min-w-[650px] space-y-3">
                {billItems.length === 0 ? (
                  <div className="p-8 text-center text-[13px] text-[#3E5368] bg-[#FFFBF3] rounded-lg border border-dashed border-[#E8DFCF]">
                    No line items added yet. Choose an item from the dropdown above.
                  </div>
                ) : (
                  billItems.map((item, idx) => (
                    <div key={item.id} className="p-3.5 bg-[#FFFBF3] rounded-lg border border-[#E8DFCF] space-y-2 text-[13px]">
                      <div className="flex justify-between items-center">
                        <span className="font-semibold text-[#12263A]">
                          #{idx + 1}. {item.name}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleRemoveLineItem(item.id)}
                          className="p-1.5 text-[#C23B3B] hover:bg-[#FDECEC] rounded-md transition cursor-pointer"
                          title="Remove item"
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>

                      <div className="mb-2">
                        <label className="block text-[11px] font-medium text-[#3E5368] mb-1">
                          {item.itemType === 'service' ? 'SAC Service Code *' : 'HSN Goods Code *'}
                        </label>
                        <HsnSelector
                          codeType={item.itemType === 'service' ? 'SAC' : 'HSN'}
                          value={item.itemType === 'service' ? (item.sacCode || item.hsnCode || '') : item.hsnCode}
                          asOfDate={invoiceDate}
                          compact
                          required
                          onChange={(code, val) => {
                            if (item.itemType === 'service') {
                              handleUpdateLineItem(item.id, 'sacCode', code);
                              if (val?.valid) handleUpdateLineItem(item.id, 'classificationDescription', val.description);
                            } else {
                              handleUpdateLineItem(item.id, 'hsnCode', code);
                              if (val?.valid) handleUpdateLineItem(item.id, 'classificationDescription', val.description);
                            }
                          }}
                        />
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                        <div>
                          <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Quantity</label>
                          <input
                            type="number"
                            min="1"
                            value={item.qty}
                            onChange={(e) => handleUpdateLineItem(item.id, 'qty', parseFloat(e.target.value) || 0)}
                            className="w-full h-9 rounded-md border border-[#E8DFCF] bg-white px-2 text-[13px] tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Rate (₹)</label>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={item.unitPrice}
                            onChange={(e) =>
                              handleUpdateLineItem(item.id, 'unitPrice', parseFloat(e.target.value) || 0)
                            }
                            className="w-full h-9 rounded-md border border-[#E8DFCF] bg-white px-2 text-[13px] tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Discount (%)</label>
                          <input
                            type="number"
                            min="0"
                            max="100"
                            value={item.discount}
                            onChange={(e) =>
                              handleUpdateLineItem(item.id, 'discount', parseFloat(e.target.value) || 0)
                            }
                            className="w-full h-9 rounded-md border border-[#E8DFCF] bg-white px-2 text-[13px] tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-[12px] font-medium text-[#3E5368] mb-1">GST slab</label>
                          <select
                            value={item.gstRate}
                            onChange={(e) =>
                              handleUpdateLineItem(item.id, 'gstRate', parseFloat(e.target.value) || 0)
                            }
                            className="w-full h-9 rounded-md border border-[#E8DFCF] bg-white px-2 text-[13px] cursor-pointer"
                          >
                            {ALLOWED_GST_RATES.map((r) => (
                              <option key={r} value={r}>{r}%</option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-[12px] font-medium text-[#3E5368] mb-1 text-right">Line total</label>
                          <div className="pt-1.5 text-right font-semibold tabular-nums text-[#12263A]">
                            ₹{(calculationResults.items.find((ci) => ci.id === item.id)?.total ?? 0).toFixed(2)}
                          </div>
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
              <div>
                <label className="block text-[13px] font-medium text-[#12263A] mb-1">Supply Tax Category</label>
                <select
                  value={supplyCategory}
                  onChange={(e) => setSupplyCategory(e.target.value as GstSupplyCategory)}
                  className="w-full h-10 rounded-lg border border-[#E8DFCF] px-3 text-[13px] text-[#12263A] bg-white focus:border-[#1F86CC] focus:outline-hidden"
                >
                  <option value="taxable">Taxable Supply</option>
                  <option value="nil_rated">Nil-Rated (0%)</option>
                  <option value="exempt">Exempt Supply</option>
                  <option value="non_gst">Non-GST Supply</option>
                  <option value="zero_rated_export">Export Zero-Rated</option>
                  <option value="sez_supply">SEZ Supply</option>
                </select>
              </div>

              <div className="flex flex-col justify-end gap-1.5 pb-1">
                <label className="flex items-center gap-2 text-[12px] font-medium text-[#12263A] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isReverseCharge}
                    onChange={(e) => setIsReverseCharge(e.target.checked)}
                    className="w-4 h-4 rounded text-[#E0771A]"
                  />
                  <span>Reverse Charge (RCM)</span>
                </label>
                <label className="flex items-center gap-2 text-[12px] font-medium text-[#12263A] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={taxInclusiveDefault}
                    onChange={(e) => setTaxInclusiveDefault(e.target.checked)}
                    className="w-4 h-4 rounded text-[#E0771A]"
                  />
                  <span>Tax-Inclusive Unit Rates</span>
                </label>
              </div>

              <div>
                <label className="block text-[13px] font-medium text-[#12263A] mb-1">Invoice Cess (%) & Extra Disc (₹)</label>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    min="0"
                    step="0.1"
                    placeholder="Cess %"
                    value={cessRate || ''}
                    onChange={(e) => setCessRate(parseFloat(e.target.value) || 0)}
                    className="w-full h-10 rounded-lg border border-[#E8DFCF] px-2.5 text-[13px] text-[#12263A]"
                  />
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="Disc ₹"
                    value={invoiceLevelDiscount || ''}
                    onChange={(e) => setInvoiceLevelDiscount(parseFloat(e.target.value) || 0)}
                    className="w-full h-10 rounded-lg border border-[#E8DFCF] px-2.5 text-[13px] text-[#12263A]"
                  />
                </div>
              </div>
            </div>

            {(invoiceType === 'Export Invoice' || invoiceType === 'SEZ Invoice') && (
              <div className="pt-3 border-t border-[#E8DFCF] grid grid-cols-1 sm:grid-cols-3 gap-3 text-[13px]">
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Zero-Rated Option</label>
                  <select
                    value={exportType}
                    onChange={(e) => setExportType(e.target.value as any)}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs bg-white"
                  >
                    <option value="without_payment">Without Tax Payment (Under LUT)</option>
                    <option value="with_payment">With IGST Payment</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">LUT Number</label>
                  <input
                    type="text"
                    placeholder="AD27..."
                    value={lutNumber}
                    onChange={(e) => setLutNumber(e.target.value.toUpperCase())}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Shipping Bill / Endorsement</label>
                  <input
                    type="text"
                    placeholder="SB Number"
                    value={shippingBillNo}
                    onChange={(e) => setShippingBillNo(e.target.value)}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Shipping Bill Date</label>
                  <input
                    type="date"
                    value={shippingBillDate}
                    onChange={(e) => setShippingBillDate(e.target.value)}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Port Code</label>
                  <input
                    type="text"
                    placeholder="INNSA1"
                    value={portCode}
                    onChange={(e) => setPortCode(e.target.value.toUpperCase())}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Destination Country</label>
                  <input
                    type="text"
                    placeholder="e.g. UAE / USA"
                    value={destinationCountry}
                    onChange={(e) => setDestinationCountry(e.target.value)}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs"
                  />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right 1 Col: Summary & Payment Allocation */}
        <div className="space-y-6">
          {/* Real-time Tax & Totals Card */}
          <div className="rounded-xl border border-[#E8DFCF] bg-white p-5 shadow-xs space-y-3.5">
            <h3 className="font-semibold text-base text-[#12263A] border-b border-[#E8DFCF] pb-2">Calculation Summary</h3>

            <div className="space-y-2 text-[13px] text-[#3E5368]">
              <div className="flex justify-between">
                <span>Subtotal (gross)</span>
                <span className="font-semibold tabular-nums text-[#12263A]">₹{calculationResults.subtotal.toFixed(2)}</span>
              </div>
              <div className="flex justify-between">
                <span>Total discount</span>
                <span className="font-semibold tabular-nums text-[#1E8E5A]">-₹{calculationResults.discount.toFixed(2)}</span>
              </div>
              <div className="flex justify-between pt-1 border-t border-[#E8DFCF]/60">
                <span className="font-semibold text-[#12263A]">Taxable value</span>
                <span className="font-semibold tabular-nums text-[#12263A]">₹{calculationResults.taxableAmount.toFixed(2)}</span>
              </div>

              {calculationResults.cgst > 0 && (
                <div className="flex justify-between text-[#14689F]">
                  <span>CGST</span>
                  <span className="font-semibold tabular-nums">+₹{calculationResults.cgst.toFixed(2)}</span>
                </div>
              )}
              {calculationResults.sgst > 0 && (
                <div className="flex justify-between text-[#14689F]">
                  <span>SGST</span>
                  <span className="font-semibold tabular-nums">+₹{calculationResults.sgst.toFixed(2)}</span>
                </div>
              )}
              {calculationResults.utgst > 0 && (
                <div className="flex justify-between text-[#14689F]">
                  <span>UTGST</span>
                  <span className="font-semibold tabular-nums">+₹{calculationResults.utgst.toFixed(2)}</span>
                </div>
              )}
              {calculationResults.igst > 0 && (
                <div className="flex justify-between text-[#14689F]">
                  <span>IGST</span>
                  <span className="font-semibold tabular-nums">+₹{calculationResults.igst.toFixed(2)}</span>
                </div>
              )}
              {calculationResults.cess > 0 && (
                <div className="flex justify-between text-[#14689F]">
                  <span>Cess</span>
                  <span className="font-semibold tabular-nums">+₹{calculationResults.cess.toFixed(2)}</span>
                </div>
              )}

              {calculationResults.roundOff !== 0 && (
                <div className="flex justify-between text-[#3E5368]">
                  <span>Round off</span>
                  <span className="font-semibold tabular-nums">{calculationResults.roundOff > 0 ? `+₹${calculationResults.roundOff.toFixed(2)}` : `-₹${Math.abs(calculationResults.roundOff).toFixed(2)}`}</span>
                </div>
              )}

              <div className="flex justify-between pt-2 border-t border-[#E8DFCF] text-base font-bold text-[#12263A]">
                <span>Grand Total</span>
                <span className="tabular-nums text-[#E0771A]">₹{calculationResults.grandTotal.toFixed(2)}</span>
              </div>
              <p className="text-[12px] text-[#3E5368] italic pt-1">{calculationResults.amountInWords}</p>
            </div>

            {/* Payment Collection */}
            <div className="pt-3 border-t border-[#E8DFCF] space-y-3">
              <div>
                <label className="block text-[13px] font-medium text-[#12263A] mb-1">
                  Amount received (₹)
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={amountReceived}
                  onChange={(e) => setAmountReceived(parseFloat(e.target.value) || 0)}
                  className="w-full h-10 rounded-lg border border-[#E8DFCF] px-3 text-[14px] font-semibold text-[#12263A] tabular-nums focus:border-[#1F86CC] focus:ring-2 focus:ring-[#3BA0E6]/20 focus:outline-hidden"
                />
              </div>

              <div className="flex justify-between text-[13px] font-semibold pt-1">
                <span className="text-[#3E5368]">Balance due</span>
                <span className={`tabular-nums ${balanceDue > 0 ? 'text-[#C23B3B]' : 'text-[#1E8E5A]'}`}>
                  ₹{balanceDue.toFixed(2)}
                </span>
              </div>
              <div>
                <label className="block text-[13px] font-medium text-[#12263A] mb-1">Supply Tax Category</label>
                <select
                  value={supplyCategory}
                  onChange={(e) => setSupplyCategory(e.target.value as GstSupplyCategory)}
                  className="w-full h-10 rounded-lg border border-[#E8DFCF] px-3 text-[13px] text-[#12263A] bg-white focus:border-[#1F86CC] focus:outline-hidden"
                >
                  <option value="taxable">Taxable Supply</option>
                  <option value="nil_rated">Nil-Rated (0%)</option>
                  <option value="exempt">Exempt Supply</option>
                  <option value="non_gst">Non-GST Supply</option>
                  <option value="zero_rated_export">Export Zero-Rated</option>
                  <option value="sez_supply">SEZ Supply</option>
                </select>
              </div>

              <div className="flex flex-col justify-end gap-1.5 pb-1">
                <label className="flex items-center gap-2 text-[12px] font-medium text-[#12263A] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isReverseCharge}
                    onChange={(e) => setIsReverseCharge(e.target.checked)}
                    className="w-4 h-4 rounded text-[#E0771A]"
                  />
                  <span>Reverse Charge (RCM)</span>
                </label>
                <label className="flex items-center gap-2 text-[12px] font-medium text-[#12263A] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={taxInclusiveDefault}
                    onChange={(e) => setTaxInclusiveDefault(e.target.checked)}
                    className="w-4 h-4 rounded text-[#E0771A]"
                  />
                  <span>Tax-Inclusive Unit Rates</span>
                </label>
              </div>

              <div>
                <label className="block text-[13px] font-medium text-[#12263A] mb-1">Invoice Cess (%) & Extra Disc (₹)</label>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    min="0"
                    step="0.1"
                    placeholder="Cess %"
                    value={cessRate || ''}
                    onChange={(e) => setCessRate(parseFloat(e.target.value) || 0)}
                    className="w-full h-10 rounded-lg border border-[#E8DFCF] px-2.5 text-[13px] text-[#12263A]"
                  />
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="Disc ₹"
                    value={invoiceLevelDiscount || ''}
                    onChange={(e) => setInvoiceLevelDiscount(parseFloat(e.target.value) || 0)}
                    className="w-full h-10 rounded-lg border border-[#E8DFCF] px-2.5 text-[13px] text-[#12263A]"
                  />
                </div>
              </div>
            </div>

            {(invoiceType === 'Export Invoice' || invoiceType === 'SEZ Invoice') && (
              <div className="pt-3 border-t border-[#E8DFCF] grid grid-cols-1 sm:grid-cols-3 gap-3 text-[13px]">
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Zero-Rated Option</label>
                  <select
                    value={exportType}
                    onChange={(e) => setExportType(e.target.value as any)}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs bg-white"
                  >
                    <option value="without_payment">Without Tax Payment (Under LUT)</option>
                    <option value="with_payment">With IGST Payment</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">LUT Number</label>
                  <input
                    type="text"
                    placeholder="AD27..."
                    value={lutNumber}
                    onChange={(e) => setLutNumber(e.target.value.toUpperCase())}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Shipping Bill / Endorsement</label>
                  <input
                    type="text"
                    placeholder="SB Number"
                    value={shippingBillNo}
                    onChange={(e) => setShippingBillNo(e.target.value)}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Shipping Bill Date</label>
                  <input
                    type="date"
                    value={shippingBillDate}
                    onChange={(e) => setShippingBillDate(e.target.value)}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Port Code</label>
                  <input
                    type="text"
                    placeholder="INNSA1"
                    value={portCode}
                    onChange={(e) => setPortCode(e.target.value.toUpperCase())}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Destination Country</label>
                  <input
                    type="text"
                    placeholder="e.g. UAE / USA"
                    value={destinationCountry}
                    onChange={(e) => setDestinationCountry(e.target.value)}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Notes & Terms Card */}
          <div className="rounded-xl border border-[#E8DFCF] bg-white p-5 shadow-xs space-y-3">
            <h3 className="font-semibold text-base text-[#12263A] border-b border-[#E8DFCF] pb-2">Notes & Terms</h3>
            <div>
              <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Invoice notes</label>
              <textarea
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Remarks visible to customer..."
                className="w-full rounded-lg border border-[#E8DFCF] p-2.5 text-[13px] text-[#12263A] focus:border-[#1F86CC] focus:outline-hidden"
              />
            </div>
            <div>
              <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Terms & Conditions</label>
              <textarea
                rows={2}
                value={terms}
                onChange={(e) => setTerms(e.target.value)}
                placeholder="Payment terms..."
                className="w-full rounded-lg border border-[#E8DFCF] p-2.5 text-[13px] text-[#12263A] focus:border-[#1F86CC] focus:outline-hidden"
              />
              <div>
                <label className="block text-[13px] font-medium text-[#12263A] mb-1">Supply Tax Category</label>
                <select
                  value={supplyCategory}
                  onChange={(e) => setSupplyCategory(e.target.value as GstSupplyCategory)}
                  className="w-full h-10 rounded-lg border border-[#E8DFCF] px-3 text-[13px] text-[#12263A] bg-white focus:border-[#1F86CC] focus:outline-hidden"
                >
                  <option value="taxable">Taxable Supply</option>
                  <option value="nil_rated">Nil-Rated (0%)</option>
                  <option value="exempt">Exempt Supply</option>
                  <option value="non_gst">Non-GST Supply</option>
                  <option value="zero_rated_export">Export Zero-Rated</option>
                  <option value="sez_supply">SEZ Supply</option>
                </select>
              </div>

              <div className="flex flex-col justify-end gap-1.5 pb-1">
                <label className="flex items-center gap-2 text-[12px] font-medium text-[#12263A] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isReverseCharge}
                    onChange={(e) => setIsReverseCharge(e.target.checked)}
                    className="w-4 h-4 rounded text-[#E0771A]"
                  />
                  <span>Reverse Charge (RCM)</span>
                </label>
                <label className="flex items-center gap-2 text-[12px] font-medium text-[#12263A] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={taxInclusiveDefault}
                    onChange={(e) => setTaxInclusiveDefault(e.target.checked)}
                    className="w-4 h-4 rounded text-[#E0771A]"
                  />
                  <span>Tax-Inclusive Unit Rates</span>
                </label>
              </div>

              <div>
                <label className="block text-[13px] font-medium text-[#12263A] mb-1">Invoice Cess (%) & Extra Disc (₹)</label>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    min="0"
                    step="0.1"
                    placeholder="Cess %"
                    value={cessRate || ''}
                    onChange={(e) => setCessRate(parseFloat(e.target.value) || 0)}
                    className="w-full h-10 rounded-lg border border-[#E8DFCF] px-2.5 text-[13px] text-[#12263A]"
                  />
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="Disc ₹"
                    value={invoiceLevelDiscount || ''}
                    onChange={(e) => setInvoiceLevelDiscount(parseFloat(e.target.value) || 0)}
                    className="w-full h-10 rounded-lg border border-[#E8DFCF] px-2.5 text-[13px] text-[#12263A]"
                  />
                </div>
              </div>
            </div>

            {(invoiceType === 'Export Invoice' || invoiceType === 'SEZ Invoice') && (
              <div className="pt-3 border-t border-[#E8DFCF] grid grid-cols-1 sm:grid-cols-3 gap-3 text-[13px]">
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Zero-Rated Option</label>
                  <select
                    value={exportType}
                    onChange={(e) => setExportType(e.target.value as any)}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs bg-white"
                  >
                    <option value="without_payment">Without Tax Payment (Under LUT)</option>
                    <option value="with_payment">With IGST Payment</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">LUT Number</label>
                  <input
                    type="text"
                    placeholder="AD27..."
                    value={lutNumber}
                    onChange={(e) => setLutNumber(e.target.value.toUpperCase())}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Shipping Bill / Endorsement</label>
                  <input
                    type="text"
                    placeholder="SB Number"
                    value={shippingBillNo}
                    onChange={(e) => setShippingBillNo(e.target.value)}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Shipping Bill Date</label>
                  <input
                    type="date"
                    value={shippingBillDate}
                    onChange={(e) => setShippingBillDate(e.target.value)}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Port Code</label>
                  <input
                    type="text"
                    placeholder="INNSA1"
                    value={portCode}
                    onChange={(e) => setPortCode(e.target.value.toUpperCase())}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#3E5368] mb-1">Destination Country</label>
                  <input
                    type="text"
                    placeholder="e.g. UAE / USA"
                    value={destinationCountry}
                    onChange={(e) => setDestinationCountry(e.target.value)}
                    className="w-full h-9 rounded-lg border border-[#E8DFCF] px-2.5 text-xs"
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
