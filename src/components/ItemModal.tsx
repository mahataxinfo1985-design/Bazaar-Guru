import React, { useState } from 'react';
import { X, Plus, Package } from 'lucide-react';
import { Item } from '../types';
import HsnSelector from './shared/HsnSelector';
import { validateHsnViaBackend, validateSacViaBackend } from '../services/hsn/hsnClientService';

interface ItemModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (item: Item) => void;
}

export default function ItemModal({ isOpen, onClose, onSave }: ItemModalProps) {
  const [name, setName] = useState('');
  const [itemType, setItemType] = useState<'goods' | 'service'>('goods');
  const [hsnCode, setHsnCode] = useState('');
  const [sacCode, setSacCode] = useState('');
  const [classificationDescription, setClassificationDescription] = useState<string | null>(null);
  const [unit, setUnit] = useState('PCS');
  const [unitPrice, setUnitPrice] = useState<number>(0);
  const [mrp, setMrp] = useState<number>(0);
  const [gstRate, setGstRate] = useState<number>(18);
  const [stockQty, setStockQty] = useState<number>(0);
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  if (!isOpen) return null;

  const isService = itemType === 'service';
  const activeCode = isService ? sacCode : hsnCode;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setError('Product or Service Name is required');
    if (!activeCode.trim()) {
      return setError(isService ? 'SAC code is required for services' : 'HSN code is required for goods');
    }
    if (unitPrice < 0) return setError('Unit Price cannot be negative');
    if (mrp < unitPrice && mrp > 0) return setError('MRP should generally be greater than or equal to unit price');

    try {
      setIsSubmitting(true);
      setError('');
      const classCheck = isService
        ? await validateSacViaBackend(sacCode.trim())
        : await validateHsnViaBackend(hsnCode.trim());
      if (!classCheck.valid) {
        setError(
          classCheck.error ||
            (isService
              ? 'This SAC code does not exist in the SAC master. Please enter a valid SAC code.'
              : 'This HSN code does not exist in the HSN master. Please enter a valid HSN code.')
        );
        return;
      }

      const validatedCode = classCheck.code || activeCode.trim();
      const newItem: Item = {
        id: `item_${Date.now()}`,
        name: name.trim(),
        itemType,
        hsnCode: isService ? '' : validatedCode,
        sacCode: isService ? validatedCode : undefined,
        classificationDescription: classCheck.description ?? classificationDescription ?? null,
        unit,
        unitPrice: Number(unitPrice),
        mrp: mrp > 0 ? Number(mrp) : Number(unitPrice),
        gstRate: Number(gstRate),
        stockQty: isService ? 0 : Number(stockQty),
      };

      await onSave(newItem);
      setName('');
      setItemType('goods');
      setHsnCode('');
      setSacCode('');
      setClassificationDescription(null);
      setUnit('PCS');
      setUnitPrice(0);
      setMrp(0);
      setGstRate(18);
      setStockQty(0);
      setError('');
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to validate/save item.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const gstRates = [0, 5, 12, 18, 28];
  const unitOptions = ['PCS', 'BOX', 'LTR', 'KGS', 'NOS', 'MTR', 'BAG', 'HRS', 'SET'];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs">
      <div className="w-full max-w-md rounded-xl bg-white shadow-xl overflow-hidden animate-in fade-in zoom-in-95 duration-150 border border-[#E8DFCF]">
        
        {/* Header */}
        <div className="flex items-center justify-between bg-[#FFFBF3] px-6 py-4 border-b border-[#E8DFCF]">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-[#EAF5FD] text-[#1F86CC] border border-[#3BA0E6]/30">
              <Package size={18} />
            </div>
            <h2 className="text-base font-bold text-[#12263A]">Add New Product / Service</h2>
          </div>
          <button 
            type="button"
            onClick={onClose} 
            className="rounded-lg p-1.5 text-[#3E5368] hover:bg-[#EAF5FD] hover:text-[#12263A] transition-colors cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div className="rounded-lg bg-red-50 p-3 text-xs font-semibold text-red-600 border border-red-100">
              {error}
            </div>
          )}

          <div className="space-y-3.5">
            {/* Item Name */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                Item Description / Name <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Steel Bolts, Consulting Services"
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-hidden"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                Classification Type <span className="text-red-500">*</span>
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setItemType('goods')}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                    !isService
                      ? 'border-[#1F86CC] bg-[#EAF5FD] text-[#14689F]'
                      : 'border-slate-200 bg-white text-slate-600'
                  }`}
                >
                  Goods (HSN)
                </button>
                <button
                  type="button"
                  onClick={() => setItemType('service')}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                    isService
                      ? 'border-[#1F86CC] bg-[#EAF5FD] text-[#14689F]'
                      : 'border-slate-200 bg-white text-slate-600'
                  }`}
                >
                  Service (SAC)
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3.5">
              {/* HSN / SAC CODE */}
              <div className="col-span-2">
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  {isService ? 'SAC Code (Services)' : 'HSN Code (Goods)'} <span className="text-red-500">*</span>
                </label>
                <HsnSelector
                  codeType={isService ? 'SAC' : 'HSN'}
                  value={activeCode}
                  onChange={(code, validation) => {
                    if (isService) {
                      setSacCode(code);
                      setHsnCode('');
                    } else {
                      setHsnCode(code);
                      setSacCode('');
                    }
                    if (validation?.valid) {
                      setClassificationDescription(validation.description ?? null);
                    }
                  }}
                  compact
                  required
                  placeholder={isService ? 'Search SAC service code or description...' : 'Search HSN goods code or description...'}
                />
              </div>

              {/* Unit */}
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Selling Unit
                </label>
                <select
                  value={unit}
                  onChange={(e) => setUnit(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-hidden bg-white"
                >
                  {unitOptions.map((u) => (
                    <option key={u} value={u}>{u}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3.5">
              {/* Unit Price */}
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Unit Sales Price (₹) <span className="text-red-500">*</span>
                </label>
                <input
                  type="number"
                  step="0.01"
                  required
                  value={unitPrice || ''}
                  onChange={(e) => setUnitPrice(Number(e.target.value))}
                  placeholder="Before GST"
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-hidden"
                />
              </div>

              {/* MRP */}
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  MRP Tag (₹)
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={mrp || ''}
                  onChange={(e) => setMrp(Number(e.target.value))}
                  placeholder="Ref Retail tag"
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-hidden"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3.5">
              {/* GST rate */}
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  GST Rate (%)
                </label>
                <select
                  value={gstRate}
                  onChange={(e) => setGstRate(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-hidden bg-white"
                >
                  {gstRates.map((rate) => (
                    <option key={rate} value={rate}>{rate}%</option>
                  ))}
                </select>
              </div>

              {/* Stock Quantity */}
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Initial Stock Qty
                </label>
                <input
                  type="number"
                  value={stockQty || ''}
                  onChange={(e) => setStockQty(Number(e.target.value))}
                  placeholder="Available qty"
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-hidden"
                />
              </div>
            </div>
          </div>

          {/* Buttons */}
          <div className="flex items-center justify-end gap-2.5 border-t border-[#E8DFCF] pt-3.5 mt-5">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[#E8DFCF] px-4 py-2 text-xs font-semibold text-[#3E5368] hover:bg-[#FFFBF3] transition cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="flex items-center gap-1.5 rounded-lg bg-[#E0771A] hover:bg-[#B85D0F] px-5 py-2 text-xs font-semibold text-white shadow-2xs transition cursor-pointer disabled:opacity-50"
            >
              <Plus size={15} />
              <span>{isSubmitting ? 'Validating...' : 'Save Product'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
