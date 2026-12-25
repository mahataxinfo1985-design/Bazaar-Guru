import React, { useEffect, useState } from 'react';
import { X, RotateCcw, AlertTriangle } from 'lucide-react';
import { BusinessProfile, Invoice, Party, StockMovement } from '../../types';
import { ReturnItemRequest, ReturnProcessingResult, ReturnReason } from '../../types/workspace';
import {
  getPreviouslyReturnedByItem,
  processSalesReturn,
  processPurchaseReturn,
} from '../../services/workflows/returnService';
import { isPurchaseScopeDocumentType } from '../../services/auth/rbacService';
import { generateNextDocumentNumber } from '../../services/settings/numberingService';

interface ReturnModalProps {
  isOpen: boolean;
  onClose: () => void;
  originalInvoice: Invoice | null;
  businessProfile?: Partial<BusinessProfile>;
  party?: Partial<Party>;
  allInvoices?: Invoice[];
  stockMovements?: StockMovement[];
  onSuccess: (returnNumber: string, result?: ReturnProcessingResult) => void;
}

const RETURN_REASONS: { value: ReturnReason; label: string }[] = [
  { value: 'defective_goods', label: 'Defective Goods' },
  { value: 'damaged_in_transit', label: 'Damaged in Transit' },
  { value: 'incorrect_item', label: 'Incorrect Item Shipped' },
  { value: 'customer_cancellation', label: 'Customer Cancellation' },
  { value: 'quality_issue', label: 'Quality Issue' },
  { value: 'price_difference', label: 'Price Difference' },
  { value: 'other', label: 'Other Reason' },
];

function round3(n: number): number {
  return Math.round((Number(n) || 0) * 1000) / 1000;
}

export default function ReturnModal({
  isOpen,
  onClose,
  originalInvoice,
  businessProfile,
  party,
  allInvoices,
  stockMovements,
  onSuccess,
}: ReturnModalProps) {
  const [returnQtys, setReturnQtys] = useState<Record<string, number>>({});
  const [returnReasons, setReturnReasons] = useState<Record<string, ReturnReason>>({});
  const [prevReturnedMap, setPrevReturnedMap] = useState<Record<string, number>>({});
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen || !originalInvoice) return;
    const qtyInit: Record<string, number> = {};
    const reasonInit: Record<string, ReturnReason> = {};
    for (const item of originalInvoice.items) {
      const key = item.itemId || item.id;
      qtyInit[key] = 0;
      reasonInit[key] = 'defective_goods';
    }
    setReturnQtys(qtyInit);
    setReturnReasons(reasonInit);
    setError(null);

    let cancelled = false;
    getPreviouslyReturnedByItem(originalInvoice, allInvoices)
      .then((map) => {
        if (!cancelled) setPrevReturnedMap(map);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen, originalInvoice, allInvoices]);

  if (!isOpen || !originalInvoice) return null;

  const isPurchase = isPurchaseScopeDocumentType(originalInvoice.type);
  const isSale = !isPurchase;
  const docTypeLabel = isSale ? 'Sales Return (Credit Note)' : 'Purchase Return (Debit Note)';

  const handleQtyChange = (itemKey: string, maxEligible: number, val: string) => {
    const parsed = parseFloat(val);
    if (Number.isNaN(parsed)) {
      setReturnQtys((prev) => ({ ...prev, [itemKey]: 0 }));
      return;
    }
    const clamped = Math.max(0, Math.min(round3(parsed), Math.max(0, maxEligible)));
    setReturnQtys((prev) => ({ ...prev, [itemKey]: clamped }));
  };

  const handleReasonChange = (itemKey: string, reason: ReturnReason) => {
    setReturnReasons((prev) => ({ ...prev, [itemKey]: reason }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const itemsToReturn: ReturnItemRequest[] = [];
    for (const item of originalInvoice.items) {
      const key = item.itemId || item.id;
      const qty = round3(returnQtys[key] || 0);
      if (qty > 0) {
        itemsToReturn.push({
          itemId: key,
          name: item.name,
          returnQty: qty,
          unitPrice: item.unitPrice,
          gstRate: item.gstRate,
          reason: returnReasons[key] || 'defective_goods',
        });
      }
    }

    if (itemsToReturn.length === 0) {
      setError('Please specify a return quantity greater than 0 for at least one item.');
      return;
    }

    setProcessing(true);
    try {
      const context = {
        businessProfile,
        party,
        allInvoices,
        stockMovements,
      };
      const partyName = party?.name || (originalInvoice as any).partyName || (isSale ? 'Customer' : 'Supplier');
      const whId = originalInvoice.warehouseId || 'wh_default_01';

      if (isSale) {
        const cnNumber = await generateNextDocumentNumber('CN');
        const result = await processSalesReturn(
          originalInvoice,
          cnNumber,
          itemsToReturn,
          whId,
          partyName,
          context
        );
        onSuccess(result.returnDocNumber, result);
      } else {
        const dnNumber = await generateNextDocumentNumber('DN');
        const result = await processPurchaseReturn(
          originalInvoice,
          dnNumber,
          itemsToReturn,
          whId,
          partyName,
          context
        );
        onSuccess(result.returnDocNumber, result);
      }
      onClose();
    } catch (err: any) {
      setError(err.message || 'Failed to process return.');
    } finally {
      setProcessing(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
      <div className="w-full max-w-3xl bg-white rounded-xl shadow-2xl border border-[#E8DFCF] overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#E8DFCF] bg-[#FFFBF3]">
          <div className="flex items-center gap-2">
            <RotateCcw size={18} className="text-[#14689F]" />
            <h2 className="font-bold text-sm text-[#12263A]">{docTypeLabel}</h2>
          </div>
          <button
            onClick={onClose}
            className="text-[#3E5368] hover:text-[#12263A] cursor-pointer"
            aria-label="Close return modal"
          >
            <X size={18} />
          </button>
        </div>

        {/* Content */}
        <form onSubmit={handleSubmit} className="p-6 overflow-y-auto space-y-4">
          <div className="p-3 bg-[#EAF5FD] border border-[#1F86CC]/30 rounded-lg text-xs text-[#12263A] space-y-1">
            <div>
              Original Document: <span className="font-bold">{originalInvoice.invoiceNumber}</span> | Date:{' '}
              {originalInvoice.date} | Grand Total: ₹{Number(originalInvoice.grandTotal || 0).toFixed(2)}
            </div>
            <div className="text-[#3E5368]">
              Inventory Mode:{' '}
              <span className="font-semibold">
                {originalInvoice.invoiceMode === 'inventory_linked'
                  ? `Inventory-Linked (${originalInvoice.warehouseName || 'Godown'}) — stock will adjust on return`
                  : 'Non-Inventory — stock will NOT be changed'}
              </span>
            </div>
          </div>

          {error && (
            <div className="p-3 bg-[#FDECEC] border border-[#C23B3B]/40 rounded-lg text-xs text-[#C23B3B] flex items-center gap-2">
              <AlertTriangle size={16} className="shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="border border-[#E8DFCF] rounded-lg overflow-hidden">
            <table className="w-full text-xs text-left">
              <thead className="bg-[#FFFBF3] text-[#3E5368] font-semibold border-b border-[#E8DFCF]">
                <tr>
                  <th className="p-2.5">Item Name</th>
                  <th className="p-2.5 text-right">Invoiced</th>
                  <th className="p-2.5 text-right">Returned</th>
                  <th className="p-2.5 text-right">Eligible</th>
                  <th className="p-2.5 text-right">Return Qty</th>
                  <th className="p-2.5">Return Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E8DFCF]/60">
                {originalInvoice.items.map((item) => {
                  const itemKey = item.itemId || item.id;
                  const lookupKey = item.itemId || item.name;
                  const prevRet = round3(prevReturnedMap[lookupKey] ?? prevReturnedMap[item.name] ?? 0);
                  const eligible = Math.max(0, round3(Number(item.qty || 0) - prevRet));

                  return (
                    <tr key={itemKey} className="hover:bg-[#FFFBF3]">
                      <td className="p-2.5 font-medium text-[#12263A]">
                        {item.name}
                        <div className="text-[10px] text-[#3E5368]">
                          Rate: ₹{item.unitPrice} | GST: {item.gstRate}%
                        </div>
                      </td>
                      <td className="p-2.5 text-right font-mono">
                        {item.qty} {item.unit}
                      </td>
                      <td className="p-2.5 text-right font-mono text-[#3E5368]">
                        {prevRet} {item.unit}
                      </td>
                      <td className="p-2.5 text-right font-mono font-semibold text-[#14689F]">
                        {eligible} {item.unit}
                      </td>
                      <td className="p-2.5 text-right">
                        <input
                          type="number"
                          min="0"
                          max={eligible}
                          step="any"
                          disabled={eligible <= 0}
                          value={returnQtys[itemKey] ?? 0}
                          onChange={(e) => handleQtyChange(itemKey, eligible, e.target.value)}
                          className="w-20 px-2 py-1 text-right text-xs border border-[#E8DFCF] rounded focus:border-[#1F86CC] focus:outline-hidden disabled:bg-slate-100 disabled:text-slate-400"
                        />
                      </td>
                      <td className="p-2.5">
                        <select
                          disabled={eligible <= 0}
                          value={returnReasons[itemKey] || 'defective_goods'}
                          onChange={(e) => handleReasonChange(itemKey, e.target.value as ReturnReason)}
                          className="w-full px-2 py-1 text-xs border border-[#E8DFCF] rounded focus:border-[#1F86CC] focus:outline-hidden bg-white disabled:bg-slate-100"
                        >
                          {RETURN_REASONS.map((r) => (
                            <option key={r.value} value={r.value}>
                              {r.label}
                            </option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="flex justify-end gap-2.5 pt-3 border-t border-[#E8DFCF]">
            <button
              type="button"
              onClick={onClose}
              disabled={processing}
              className="px-4 py-2 border border-[#E8DFCF] text-[#3E5368] text-xs font-semibold rounded-lg hover:bg-[#FFFBF3] transition cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={processing}
              className="px-5 py-2 bg-[#E0771A] hover:bg-[#B85D0F] text-white text-xs font-semibold rounded-lg disabled:opacity-50 transition cursor-pointer shadow-2xs"
            >
              {processing
                ? 'Processing Return...'
                : `Generate ${isSale ? 'Credit Note' : 'Debit Note'}`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
