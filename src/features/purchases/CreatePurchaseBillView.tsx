import React, { useEffect, useState } from 'react';
import { Plus, Trash2, ArrowLeft, Save } from 'lucide-react';
import { Invoice, InvoiceItem, InvoiceMode, LineEntryMode, Party, Item, BusinessProfile, PaymentMode, InvoiceStatus } from '../../types';
import { Warehouse } from '../../types/inventory';
import { INVOICE_MODE_OPTIONS, resolveEffectiveWarehouse } from '../../services/inventory/invoiceModeService';
import { calculateGstDocument, INDIAN_STATES } from '../../utils/gstEngine';
import { ALLOWED_GST_RATES, GstSupplyCategory } from '../../services/gst/gstConstants';
import { safeSub } from '../../utils/decimal';
import HsnSelector from '../../components/shared/HsnSelector';
import { validateDocumentViaBackend } from '../../services/hsn/hsnClientService';
import { generateNextDocumentNumber } from '../../services/settings/numberingService';

interface CreatePurchaseBillViewProps {
  businessProfile: BusinessProfile;
  parties: Party[];
  items: Item[];
  warehouses?: Warehouse[];
  editingBill?: Invoice | null;
  onSave: (invoice: Invoice, status: InvoiceStatus) => void;
  onCancel: () => void;
  onOpenPartyModal: () => void;
  onOpenItemModal: () => void;
}

export default function CreatePurchaseBillView({
  businessProfile,
  parties,
  items,
  warehouses = [],
  editingBill = null,
  onSave,
  onCancel,
  onOpenPartyModal,
  onOpenItemModal,
}: CreatePurchaseBillViewProps) {
  const [billNumber, setBillNumber] = useState(
    editingBill?.invoiceNumber || `PUR-${Date.now().toString().slice(-6)}`
  );
  const [invoiceMode, setInvoiceMode] = useState<InvoiceMode>(
    editingBill?.invoiceMode || 'non_inventory'
  );
  const [warehouseId, setWarehouseId] = useState<string>(() =>
    resolveEffectiveWarehouse(warehouses, editingBill?.warehouseId).id
  );
  const [customLineName, setCustomLineName] = useState('');

  useEffect(() => {
    if (editingBill) return;
    let cancelled = false;
    generateNextDocumentNumber('PB', new Date())
      .then((num) => {
        if (!cancelled && num) setBillNumber(num);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [editingBill]);
  const [supplierBillRef, setSupplierBillRef] = useState(editingBill?.referenceNumber || '');
  const [billDate, setBillDate] = useState(
    editingBill?.date || new Date().toISOString().split('T')[0]
  );
  const [dueDate, setDueDate] = useState(
    editingBill?.dueDate || new Date(Date.now() + 30 * 86400000).toISOString().split('T')[0]
  );
  const [partyId, setPartyId] = useState(editingBill?.partyId || '');
  const [paymentMode, setPaymentMode] = useState<PaymentMode>(editingBill?.paymentMode || 'Cash');
  const [amountPaid, setAmountPaid] = useState<number>(editingBill?.amountReceived || 0);
  const [itcEligibility, setItcEligibility] = useState<'eligible' | 'ineligible' | 'partial'>(
    editingBill?.itcEligibility || 'eligible'
  );
  const [isReverseCharge, setIsReverseCharge] = useState(
    Boolean(editingBill?.isReverseCharge || editingBill?.reverseChargeApplicable)
  );
  const [taxInclusiveDefault, setTaxInclusiveDefault] = useState(
    Boolean(editingBill?.taxInclusive ?? businessProfile.taxInclusiveDefault)
  );
  const [placeOfSupplyOverride, setPlaceOfSupplyOverride] = useState(
    editingBill?.placeOfSupplyState || ''
  );
  const [supplyCategory, setSupplyCategory] = useState<GstSupplyCategory>(
    (editingBill?.supplyCategory as GstSupplyCategory) || 'taxable'
  );
  const [billOfEntryNumber, setBillOfEntryNumber] = useState(editingBill?.billOfEntryNumber || '');
  const [portDetails, setPortDetails] = useState(editingBill?.portDetails || '');
  const [notes, setNotes] = useState(editingBill?.notes || '');

  const [billItems, setBillItems] = useState<
    Omit<InvoiceItem, 'taxableValue' | 'cgst' | 'sgst' | 'igst' | 'total'>[]
  >(
    editingBill?.items
      ? editingBill.items.map(({ taxableValue: _tv, cgst: _c, sgst: _s, igst: _i, total: _t, ...rest }) => rest)
      : []
  );

  const selectedParty = parties.find((p) => p.id === partyId);
  const supplierState = selectedParty?.state || businessProfile.state;
  const placeOfSupplyState = placeOfSupplyOverride.trim() || businessProfile.state;

  const calculationResults = calculateGstDocument(billItems, {
    businessState: supplierState,
    businessGstin: selectedParty?.gstin,
    supplierState,
    supplierGstin: selectedParty?.gstin,
    partyState: placeOfSupplyState,
    partyGstin: placeOfSupplyOverride.trim() ? undefined : businessProfile.gstin,
    placeOfSupplyState: placeOfSupplyOverride.trim() || undefined,
    documentType: 'Purchase Invoice',
    businessRegime: businessProfile.gstRegime || (businessProfile.isComposition ? 'composition' : 'regular'),
    supplyCategory,
    isReverseCharge,
    taxInclusiveDefault,
    roundOffTaxMode: businessProfile.roundOffTaxMode || 'total',
    roundOffEnabled: true,
  });

  const balanceDue = Math.max(0, safeSub(calculationResults.grandTotal, amountPaid));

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

  const handleAddCustomLine = () => {
    const cleanName = customLineName.trim() || 'Custom Service / Expense Item';
    setBillItems((prev) => [
      ...prev,
      {
        id: `li_custom_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        itemId: '',
        name: cleanName,
        itemType: 'service',
        hsnCode: '',
        sacCode: '998314',
        qty: 1,
        unit: 'NOS',
        unitPrice: 0,
        discount: 0,
        discountType: 'percentage',
        gstRate: 18,
      },
    ]);
    setCustomLineName('');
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
      alert('Please select a Supplier first!');
      return;
    }
    if (billItems.length === 0) {
      alert('Please add at least one line item.');
      return;
    }

    let paymentStatus: 'Paid' | 'Partial' | 'Unpaid' = 'Unpaid';
    if (amountPaid >= calculationResults.grandTotal) {
      paymentStatus = 'Paid';
    } else if (amountPaid > 0) {
      paymentStatus = 'Partial';
    }

    const resolvedWh = resolveEffectiveWarehouse(warehouses, warehouseId);
    const payload: Invoice = {
      id: editingBill?.id || `pur_${Date.now()}`,
      invoiceNumber: billNumber,
      referenceNumber: supplierBillRef.trim() || undefined,
      type: editingBill?.type || 'Purchase Invoice',
      invoiceMode,
      warehouseId: invoiceMode === 'inventory_linked' ? resolvedWh.id : undefined,
      warehouseName: invoiceMode === 'inventory_linked' ? resolvedWh.name : undefined,
      date: billDate,
      dueDate,
      partyId,
      partyType: 'supplier',
      items: calculationResults.items,
      subtotal: calculationResults.subtotal,
      discount: calculationResults.discount,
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
      itcEligibility,
      isReverseCharge,
      reverseChargeApplicable: isReverseCharge,
      billOfEntryNumber: billOfEntryNumber.trim() || undefined,
      portDetails: portDetails.trim() || undefined,
      calculationMetadata: calculationResults.calculationMetadata,
      paymentMode,
      amountReceived: status === 'Draft' ? 0 : amountPaid,
      balanceDue: status === 'Draft' ? calculationResults.grandTotal : balanceDue,
      paymentStatus: status === 'Draft' ? 'Unpaid' : paymentStatus,
      autoStockAddition: invoiceMode === 'inventory_linked',
      notes: notes.trim() || undefined,
      status,
      createdAt: editingBill?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      auditTrail: [
        ...(editingBill?.auditTrail || []),
        {
          timestamp: new Date().toISOString(),
          action: editingBill
            ? `Purchase Bill Updated (${status})`
            : `Purchase Bill Logged (${status})`,
          user: businessProfile.email,
        },
      ],
    };

    const hsnCheck = await validateDocumentViaBackend('purchase', payload);
    if (!hsnCheck.valid) {
      alert(hsnCheck.error || 'This HSN code does not exist in the HSN master. Please enter a valid HSN code.');
      return;
    }

    onSave(payload, status);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-4 border-b border-[#E8DFCF] pb-4">
        <div className="flex items-center gap-3">
          <button
            onClick={onCancel}
            className="p-2 hover:bg-[#EAF5FD] text-[#3E5368] rounded-lg transition cursor-pointer"
            title="Back to Purchases"
          >
            <ArrowLeft size={20} />
          </button>
          <div>
            <h2 className="text-2xl font-semibold text-[#12263A] tracking-tight">
              {editingBill ? `Edit Purchase Bill (${editingBill.invoiceNumber})` : 'Log Supplier Purchase Bill'}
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
            <span>Post Purchase Bill</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          {/* Bill Particulars Card */}
          <div className="rounded-xl border border-[#E8DFCF] bg-white p-5 shadow-xs space-y-4">
            <h3 className="font-semibold text-base text-[#12263A] border-b border-[#E8DFCF] pb-2">Bill Information</h3>

            <div className="rounded-xl border border-[#E8DFCF] bg-[#FFF8EC] p-3.5 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div>
                  <span className="block text-[12px] font-bold uppercase tracking-wider text-[#B85D0F]">
                    Purchase Mode
                  </span>
                  <span className="text-[12px] text-[#3E5368]">
                    {invoiceMode === 'inventory_linked'
                      ? 'Adds purchased goods into selected godown stock & valuation layers on posting.'
                      : 'Non-inventory purchase bill — posts GST & accounts without altering stock.'}
                  </span>
                </div>
                <div className="inline-flex rounded-lg border border-[#E8DFCF] bg-white p-1 gap-1 shrink-0">
                  {INVOICE_MODE_OPTIONS.map((opt) => {
                    const active = invoiceMode === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setInvoiceMode(opt.value)}
                        className={`px-3 py-1.5 rounded-md text-[12px] font-semibold transition cursor-pointer ${
                          active
                            ? opt.value === 'inventory_linked'
                              ? 'bg-[#1F86CC] text-white shadow-xs'
                              : 'bg-[#E0771A] text-white shadow-xs'
                            : 'text-[#3E5368] hover:bg-[#FFFBF3]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {invoiceMode === 'inventory_linked' && (
                <div className="pt-2 border-t border-[#E8DFCF]">
                  <label className="block text-[12px] font-semibold text-[#12263A] mb-1">
                    Receiving Godown / Warehouse *
                  </label>
                  <select
                    value={warehouseId}
                    onChange={(e) => setWarehouseId(e.target.value)}
                    className="w-full sm:w-1/2 h-9 rounded-lg border border-[#1F86CC]/40 bg-white px-2.5 text-[12px] font-medium text-[#12263A]"
                  >
                    {(warehouses.length > 0 ? warehouses : [resolveEffectiveWarehouse([])]).map((wh) => (
                      <option key={wh.id} value={wh.id}>
                        {wh.name} {wh.isDefault ? '(Default)' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-[13px]">
              <div>
                <label className="block text-[13px] font-medium text-[#12263A] mb-1">
                  Internal bill ref
                </label>
                <input
                  type="text"
                  required
                  value={billNumber}
                  onChange={(e) => setBillNumber(e.target.value)}
                  className="w-full h-10 rounded-lg border border-[#E8DFCF] px-3 text-[13px] font-medium text-[#12263A] focus:border-[#1F86CC] focus:ring-2 focus:ring-[#3BA0E6]/20 focus:outline-hidden"
                />
              </div>

              <div>
                <label className="block text-[13px] font-medium text-[#12263A] mb-1">
                  Supplier invoice no
                </label>
                <input
                  type="text"
                  value={supplierBillRef}
                  onChange={(e) => setSupplierBillRef(e.target.value)}
                  placeholder="e.g. SUP-1049"
                  className="w-full h-10 rounded-lg border border-[#E8DFCF] px-3 text-[13px] text-[#12263A] focus:border-[#1F86CC] focus:ring-2 focus:ring-[#3BA0E6]/20 focus:outline-hidden"
                />
              </div>

              <div>
                <label className="block text-[13px] font-medium text-[#12263A] mb-1">
                  Bill date
                </label>
                <input
                  type="date"
                  required
                  value={billDate}
                  onChange={(e) => setBillDate(e.target.value)}
                  className="w-full h-10 rounded-lg border border-[#E8DFCF] px-3 text-[13px] text-[#12263A] focus:border-[#1F86CC] focus:ring-2 focus:ring-[#3BA0E6]/20 focus:outline-hidden"
                />
              </div>

              <div>
                <label className="block text-[13px] font-medium text-[#12263A] mb-1">
                  Payment due date
                </label>
                <input
                  type="date"
                  required
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="w-full h-10 rounded-lg border border-[#E8DFCF] px-3 text-[13px] text-[#12263A] focus:border-[#1F86CC] focus:ring-2 focus:ring-[#3BA0E6]/20 focus:outline-hidden"
                />
              </div>

              <div>
                <label className="block text-[13px] font-medium text-[#12263A] mb-1">
                  Payment mode
                </label>
                <select
                  value={paymentMode}
                  onChange={(e) => setPaymentMode(e.target.value as any)}
                  className="w-full h-10 rounded-lg border border-[#E8DFCF] px-3 text-[13px] text-[#12263A] focus:border-[#1F86CC] focus:outline-hidden bg-white cursor-pointer"
                >
                  <option value="Cash">Cash</option>
                  <option value="Bank">Bank Transfer</option>
                  <option value="UPI">UPI</option>
                  <option value="Cheque">Cheque</option>
                  <option value="Credit">Credit (Pay Later)</option>
                </select>
              </div>

              <div className="flex items-center pt-6">
                <span className="text-[12px] font-medium text-[#3E5368]">
                  Mode: <strong>{invoiceMode === 'inventory_linked' ? 'Inventory-Linked' : 'Non-Inventory'}</strong>
                </span>
              </div>

              <div>
                <label className="block text-[13px] font-medium text-[#12263A] mb-1">ITC Eligibility</label>
                <select
                  value={itcEligibility}
                  onChange={(e) => setItcEligibility(e.target.value as any)}
                  className="w-full h-10 rounded-lg border border-[#E8DFCF] px-3 text-[13px] text-[#12263A] bg-white focus:border-[#1F86CC] focus:outline-hidden"
                >
                  <option value="eligible">Eligible Input Tax Credit</option>
                  <option value="ineligible">Ineligible (Sec 17(5) Blocked)</option>
                  <option value="partial">Partial / Proportionate ITC</option>
                </select>
              </div>

              <div>
                <label className="block text-[13px] font-medium text-[#12263A] mb-1">Supply Tax Category</label>
                <select
                  value={supplyCategory}
                  onChange={(e) => setSupplyCategory(e.target.value as any)}
                  className="w-full h-10 rounded-lg border border-[#E8DFCF] px-3 text-[13px] text-[#12263A] bg-white focus:border-[#1F86CC] focus:outline-hidden"
                >
                  <option value="taxable">Taxable Purchase</option>
                  <option value="exempt">Exempt Inward Supply</option>
                  <option value="nil_rated">Nil-Rated (0%)</option>
                  <option value="non_gst">Non-GST Inward Supply</option>
                </select>
              </div>

              <div className="flex flex-col justify-end gap-1.5 pt-3">
                <label className="flex items-center gap-2 cursor-pointer text-[13px] font-medium text-[#12263A]">
                  <input
                    type="checkbox"
                    checked={isReverseCharge}
                    onChange={(e) => setIsReverseCharge(e.target.checked)}
                    className="w-4 h-4 rounded text-[#E0771A]"
                  />
                  <span>Reverse Charge (RCM)</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer text-[13px] font-medium text-[#12263A]">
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
                <label className="block text-[13px] font-medium text-[#12263A] mb-1">Place of Supply State</label>
                <select
                  value={placeOfSupplyOverride}
                  onChange={(e) => setPlaceOfSupplyOverride(e.target.value)}
                  className="w-full h-10 rounded-lg border border-[#E8DFCF] px-3 text-[13px] text-[#12263A] bg-white focus:border-[#1F86CC] focus:outline-hidden"
                >
                  <option value="">Business Default ({businessProfile.state})</option>
                  {INDIAN_STATES.map((st) => (
                    <option key={st} value={st}>{st}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[13px] font-medium text-[#12263A] mb-1">Bill of Entry No (Imports)</label>
                <input
                  type="text"
                  value={billOfEntryNumber}
                  onChange={(e) => setBillOfEntryNumber(e.target.value)}
                  placeholder="Optional (Import Goods)"
                  className="w-full h-10 rounded-lg border border-[#E8DFCF] px-3 text-[13px] text-[#12263A]"
                />
              </div>

              <div>
                <label className="block text-[13px] font-medium text-[#12263A] mb-1">Port Code / Details</label>
                <input
                  type="text"
                  value={portDetails}
                  onChange={(e) => setPortDetails(e.target.value)}
                  placeholder="Optional (e.g. INNSA1)"
                  className="w-full h-10 rounded-lg border border-[#E8DFCF] px-3 text-[13px] text-[#12263A]"
                />
              </div>
            </div>
          </div>

          {/* Supplier Selection Card */}
          <div className="rounded-xl border border-[#E8DFCF] bg-white p-5 shadow-xs space-y-4">
            <div className="flex justify-between items-center border-b border-[#E8DFCF] pb-2">
              <h3 className="font-semibold text-base text-[#12263A]">Supplier Details</h3>
              <button
                type="button"
                onClick={onOpenPartyModal}
                className="text-[13px] font-semibold text-[#14689F] hover:underline flex items-center gap-1 cursor-pointer"
              >
                <Plus size={15} /> Add supplier
              </button>
            </div>

            <div>
              <label className="block text-[13px] font-medium text-[#12263A] mb-1">
                Select supplier <span className="text-[#C23B3B]">*</span>
              </label>
              <select
                value={partyId}
                onChange={(e) => setPartyId(e.target.value)}
                className="w-full h-10 rounded-lg border border-[#E8DFCF] px-3 text-[13px] font-medium text-[#12263A] focus:border-[#1F86CC] focus:outline-hidden bg-white cursor-pointer"
              >
                <option value="">-- Choose registered supplier --</option>
                {parties
                  .filter((p) => p.type === 'supplier' || Boolean((p as any).dualRole))
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} {p.gstin ? `(${p.gstin})` : '(Unregistered)'} - {p.state}
                    </option>
                  ))}
              </select>

              {selectedParty && (
                <div className="mt-3 p-3.5 bg-[#FFFBF3] rounded-lg border border-[#E8DFCF] grid grid-cols-2 gap-3 text-[13px] text-[#3E5368]">
                  <div>
                    <span className="font-semibold text-[#12263A]">Address: </span>
                    {selectedParty.billingAddress}
                  </div>
                  <div>
                    <span className="font-semibold text-[#12263A]">GSTIN: </span>
                    <span className="font-mono">{selectedParty.gstin || 'Unregistered'}</span>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Line Items Card */}
          <div className="rounded-xl border border-[#E8DFCF] bg-white p-5 shadow-xs space-y-4">
            <div className="flex justify-between items-center border-b border-[#E8DFCF] pb-2">
              <h3 className="font-semibold text-base text-[#12263A]">Bill Line Items</h3>
              <button
                type="button"
                onClick={onOpenItemModal}
                className="text-[13px] font-semibold text-[#14689F] hover:underline flex items-center gap-1 cursor-pointer"
              >
                <Plus size={15} /> Add item to catalogue
              </button>
            </div>

            <div>
              <label className="block text-[13px] font-medium text-[#12263A] mb-1">
                Select item to add
              </label>
              <select
                value=""
                onChange={(e) => {
                  if (e.target.value) handleAddLineItem(e.target.value);
                }}
                className="w-full h-10 rounded-lg border border-[#E8DFCF] px-3 text-[13px] font-medium text-[#12263A] focus:border-[#1F86CC] focus:outline-hidden bg-white cursor-pointer"
              >
                <option value="">-- Choose item --</option>
                {items.map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.name} (HSN: {it.hsnCode} | Price: ₹{it.unitPrice})
                  </option>
                ))}
              </select>
              {invoiceMode === 'non_inventory' && (
                <div className="mt-2 flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    placeholder="Custom purchase line / service description"
                    value={customLineName}
                    onChange={(e) => setCustomLineName(e.target.value)}
                    className="flex-1 h-9 rounded-lg border border-[#E8DFCF] bg-[#FFFBF3] px-2.5 text-[12px] text-[#12263A]"
                  />
                  <button
                    type="button"
                    onClick={handleAddCustomLine}
                    className="h-9 px-3 rounded-lg bg-[#1F86CC] hover:bg-[#14689F] text-white text-[12px] font-semibold cursor-pointer shrink-0"
                  >
                    + Add Custom Line
                  </button>
                </div>
              )}
            </div>

            <div className="overflow-x-auto">
              <div className="min-w-[650px] space-y-3">
                {billItems.length === 0 ? (
                  <div className="p-8 text-center text-[13px] text-[#3E5368] bg-[#FFFBF3] rounded-lg border border-dashed border-[#E8DFCF]">
                    No line items added yet. Choose an item from the dropdown above.
                  </div>
                ) : (
                  billItems.map((item, idx) => (
                    <div key={item.id} className="p-3.5 bg-[#FFFBF3] rounded-lg border border-[#E8DFCF] space-y-2 text-[13px]">
                      <div className="flex justify-between items-center gap-2 flex-wrap">
                        <span className="font-semibold text-[#12263A]">
                          #{idx + 1}. {item.name}
                        </span>
                        <div className="flex items-center gap-2">
                          <div className="inline-flex rounded-md border border-[#E8DFCF] bg-white p-0.5 text-[11px]">
                            <button
                              type="button"
                              onClick={() => handleUpdateLineItem(item.id, 'entryMode', 'rate' as LineEntryMode)}
                              className={`px-2 py-0.5 rounded font-semibold cursor-pointer ${
                                (item.entryMode || 'rate') === 'rate'
                                  ? 'bg-[#E0771A] text-white'
                                  : 'text-[#3E5368]'
                              }`}
                            >
                              Qty × Rate
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const computed = calculationResults.items.find((ci) => ci.id === item.id);
                                const lineInclusive = Boolean(item.taxInclusive ?? taxInclusiveDefault);
                                const initialTotal = lineInclusive
                                  ? Number(computed?.total ?? 0)
                                  : Number(computed?.taxableValue ?? 0);
                                setBillItems((prev) =>
                                  prev.map((bi) =>
                                    bi.id === item.id
                                      ? {
                                          ...bi,
                                          entryMode: 'line_total',
                                          enteredLineTotal: bi.enteredLineTotal ?? initialTotal,
                                        }
                                      : bi
                                  )
                                );
                              }}
                              className={`px-2 py-0.5 rounded font-semibold cursor-pointer ${
                                item.entryMode === 'line_total'
                                  ? 'bg-[#1F86CC] text-white'
                                  : 'text-[#3E5368]'
                              }`}
                            >
                              Qty + Line Total
                            </button>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleRemoveLineItem(item.id)}
                            className="p-1.5 text-[#C23B3B] hover:bg-[#FDECEC] rounded-md transition cursor-pointer"
                            title="Remove item"
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>
                      </div>

                      <div className="mb-2">
                        <label className="block text-[11px] font-medium text-[#3E5368] mb-1">
                          {item.itemType === 'service' ? 'SAC Service Code *' : 'HSN Goods Code *'}
                        </label>
                        <HsnSelector
                          codeType={item.itemType === 'service' ? 'SAC' : 'HSN'}
                          value={item.itemType === 'service' ? (item.sacCode || item.hsnCode || '') : item.hsnCode}
                          asOfDate={billDate}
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
                        {item.entryMode === 'line_total' ? (
                          <div>
                            <label className="block text-[11px] font-medium text-[#14689F] mb-1">
                              {(item.taxInclusive ?? taxInclusiveDefault)
                                ? 'Line Total (₹, Incl. GST)'
                                : 'Taxable Total (₹, Excl. GST)'}
                            </label>
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              value={item.enteredLineTotal ?? ''}
                              onChange={(e) =>
                                handleUpdateLineItem(item.id, 'enteredLineTotal', parseFloat(e.target.value) || 0)
                              }
                              className="w-full h-9 rounded-md border border-[#1F86CC]/50 bg-white px-2 text-[13px] tabular-nums"
                            />
                            <span className="block text-[10.5px] text-[#3E5368] mt-0.5 tabular-nums">
                              Derived Rate: ₹{(calculationResults.items.find((ci) => ci.id === item.id)?.unitPrice ?? 0).toFixed(2)}
                            </span>
                          </div>
                        ) : (
                          <div>
                            <label className="block text-[11px] font-medium text-[#3E5368] mb-1">
                              {(item.taxInclusive ?? taxInclusiveDefault)
                                ? 'Cost Rate (₹, Incl. GST)'
                                : 'Cost Rate (₹, Excl. GST)'}
                            </label>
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
                        )}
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
                          <label className="block text-[12px] font-medium text-[#3E5368] mb-1">GST rate</label>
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
            </div>
          </div>
        </div>

        {/* Right 1 Col: Summary & Amount Paid */}
        <div className="space-y-6">
          <div className="rounded-xl border border-[#E8DFCF] bg-white p-5 shadow-xs space-y-3.5">
            <h3 className="font-semibold text-base text-[#12263A] border-b border-[#E8DFCF] pb-2">Purchase Summary</h3>

            <div className="space-y-2 text-[13px] text-[#3E5368]">
              <div className="flex justify-between">
                <span>Taxable purchases</span>
                <span className="font-semibold tabular-nums text-[#12263A]">₹{calculationResults.taxableAmount.toFixed(2)}</span>
              </div>
              <div className="flex justify-between text-[#14689F]">
                <span>Input Tax Credit (ITC)</span>
                <span className="font-semibold tabular-nums">+₹{(calculationResults.cgst + calculationResults.sgst + calculationResults.utgst + calculationResults.igst + calculationResults.cess).toFixed(2)}</span>
              </div>
              <div className="flex justify-between pt-2 border-t border-[#E8DFCF] text-base font-bold text-[#12263A]">
                <span>Total Bill Amount</span>
                <span className="tabular-nums text-[#E0771A]">₹{calculationResults.grandTotal.toFixed(2)}</span>
              </div>
            </div>

            <div className="pt-3 border-t border-[#E8DFCF] space-y-3">
              <div>
                <label className="block text-[13px] font-medium text-[#12263A] mb-1">
                  Amount paid to supplier (₹)
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={amountPaid}
                  onChange={(e) => setAmountPaid(parseFloat(e.target.value) || 0)}
                  className="w-full h-10 rounded-lg border border-[#E8DFCF] px-3 text-[14px] font-semibold text-[#12263A] tabular-nums focus:border-[#1F86CC] focus:ring-2 focus:ring-[#3BA0E6]/20 focus:outline-hidden"
                />
              </div>

              <div className="flex justify-between text-[13px] font-semibold pt-1">
                <span className="text-[#3E5368]">Balance payable</span>
                <span className={`tabular-nums ${balanceDue > 0 ? 'text-[#C23B3B]' : 'text-[#1E8E5A]'}`}>
                  ₹{balanceDue.toFixed(2)}
                </span>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-[#E8DFCF] bg-white p-5 shadow-xs space-y-3">
            <h3 className="font-semibold text-base text-[#12263A] border-b border-[#E8DFCF] pb-2">Internal Notes</h3>
            <div>
              <textarea
                rows={3}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Remarks about goods received or supplier credit..."
                className="w-full rounded-lg border border-[#E8DFCF] p-2.5 text-[13px] text-[#12263A] focus:border-[#1F86CC] focus:outline-hidden"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
