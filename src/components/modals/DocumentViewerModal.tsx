import React, { useState, useRef, useEffect, useMemo } from 'react';
import { X, Printer, Download, Share2 } from 'lucide-react';
import { Invoice, BusinessProfile, Party } from '../../types';
import type { BankAccount } from '../../types/banking';
import { generateInvoicePDF } from '../../utils/pdfGenerator';
import { exportInvoiceJSON } from '../../utils/exportHelpers';
import {
  InvoiceTheme,
  hasConfiguredBankDetails,
  buildUpiPaymentUri,
  generateUpiQrDataUrl,
  resolveEffectiveBusinessProfile,
} from '../../utils/upiQr';
import { resolveGstState } from '../../services/gst/gstConstants';

export type InvoiceCopyMark =
  | 'ORIGINAL FOR RECIPIENT'
  | 'DUPLICATE FOR TRANSPORTER'
  | 'TRIPLICATE FOR SUPPLIER';

interface DocumentViewerModalProps {
  invoice: Invoice | null;
  businessProfile: BusinessProfile;
  bankAccounts?: BankAccount[];
  parties: Party[];
  onClose: () => void;
}

export default function DocumentViewerModal({
  invoice,
  businessProfile,
  bankAccounts = [],
  parties,
  onClose,
}: DocumentViewerModalProps) {
  const [theme, setTheme] = useState<InvoiceTheme>('classic');
  const [copyMark, setCopyMark] = useState<InvoiceCopyMark>('ORIGINAL FOR RECIPIENT');
  const [scale, setScale] = useState(1);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const effectiveBusinessProfile = useMemo(
    () => resolveEffectiveBusinessProfile(businessProfile, bankAccounts),
    [businessProfile, bankAccounts]
  );

  useEffect(() => {
    let cancelled = false;
    if (!invoice || !effectiveBusinessProfile.upiId?.trim()) {
      setQrDataUrl(null);
      return;
    }
    const uri = buildUpiPaymentUri(effectiveBusinessProfile, invoice);
    generateUpiQrDataUrl(uri).then((url) => {
      if (!cancelled) setQrDataUrl(url);
    });
    return () => {
      cancelled = true;
    };
  }, [invoice, effectiveBusinessProfile]);

  useEffect(() => {
    if (invoice) {
      const updateScale = () => {
        const vpW = window.innerWidth;
        const vpH = window.innerHeight;
        const availW = Math.min(vpW - 48, 896) - 48;
        const availH = vpH * 0.95 - 56 - 72 - 48;

        const targetW = theme === 'compact' ? 302 : 794;
        const targetH = theme === 'compact' ? 600 : 1123;

        const scaleW = availW / targetW;
        const scaleH = availH / targetH;
        const s = theme === 'compact' ? Math.min(scaleW, 1) : Math.min(scaleW, scaleH, 1);
        setScale(Math.max(s, 0.2));
      };

      updateScale();
      window.addEventListener('resize', updateScale);
      return () => window.removeEventListener('resize', updateScale);
    }
  }, [invoice, theme]);

  if (!invoice) return null;

  const partyObj = parties.find((p) => p.id === invoice.partyId) || {
    name: 'Party',
    phone: '',
    billingAddress: '',
    state: '',
    gstin: undefined as string | undefined,
  };

  const handleWhatsApp = () => {
    const text = `*Tax Invoice Details from ${businessProfile.name}*\n\n` +
      `*Invoice No:* ${invoice.invoiceNumber}\n` +
      `*Date:* ${invoice.date}\n` +
      `*Recipient:* ${partyObj.name}\n` +
      `*Grand Total:* ₹${invoice.grandTotal.toLocaleString('en-IN')}\n` +
      `*Payment Status:* *${invoice.paymentStatus}*\n\n` +
      `_GST-compliant digital invoice generated via Bazaar-Guru._`;

    const encoded = encodeURIComponent(text);
    const phone = partyObj.phone?.replace(/[+\s-]/g, '') || '';
    window.open(`https://wa.me/${phone}?text=${encoded}`, '_blank');
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center p-4 md:p-6 bg-black/60 backdrop-blur-xs overflow-y-auto print-modal-backdrop">
      <div className="w-full max-w-4xl rounded-xl bg-white shadow-2xl overflow-hidden flex flex-col max-h-[calc(100vh-2rem)] h-[95vh] my-auto border border-slate-100 print-modal-card">
        {/* Header Toolbar */}
        <div className="flex h-14 items-center justify-between border-b border-slate-100 bg-slate-950 px-6 text-white no-print">
          <div className="flex items-center gap-3">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-400">Theme:</span>
            <select
              value={theme}
              onChange={(e) => setTheme(e.target.value as any)}
              className="rounded border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-900 focus:outline-hidden"
            >
              <option value="classic">Classic Corporate</option>
              <option value="modern">Modern Blue</option>
              <option value="compact">80mm Thermal Slip</option>
              <option value="elegant">Elegant Serif</option>
              <option value="bold">Bold Impact</option>
              <option value="monochrome">Monochrome Clean</option>
            </select>
            <select
              value={copyMark}
              onChange={(e) => setCopyMark(e.target.value as InvoiceCopyMark)}
              className="rounded border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-900 focus:outline-hidden"
              title="GST Invoice Copy Mark"
            >
              <option value="ORIGINAL FOR RECIPIENT">Original for Recipient</option>
              <option value="DUPLICATE FOR TRANSPORTER">Duplicate for Transporter</option>
              <option value="TRIPLICATE FOR SUPPLIER">Triplicate for Supplier</option>
            </select>
          </div>

          <button onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white">
            <X size={18} />
          </button>
        </div>

        {/* Scrollable Preview Canvas */}
        <div ref={containerRef} className="flex-1 overflow-y-auto bg-slate-100 p-6 flex items-start justify-center print-preview-container">
          <div
            className="preview-scale-wrapper"
            style={{
              width: `${(theme === 'compact' ? 302 : 794) * scale}px`,
              height: theme === 'compact' ? 'auto' : `${1123 * scale}px`,
              overflow: 'hidden',
            }}
          >
            {(() => {
              const isCompact = theme === 'compact';
              const isModern = theme === 'modern';
              const isElegant = theme === 'elegant';
              const isBold = theme === 'bold';
              const isMonochrome = theme === 'monochrome';
              const isClassic = theme === 'classic';

              const fontClass = isCompact || isMonochrome ? 'font-mono' : isElegant ? 'font-serif' : 'font-sans';
              const showBankDetails = hasConfiguredBankDetails(effectiveBusinessProfile);
              const showUpiQr = Boolean(effectiveBusinessProfile.upiId?.trim() && qrDataUrl);
              const refNo = invoice.poNumber || invoice.referenceNumber || 'N/A';
              const termsText =
                invoice.terms || businessProfile.termsTemplate || 'Thank you for doing business with us.';
              const subtotalVal = invoice.subtotal ?? invoice.taxableAmount;
              const discountVal = invoice.discount ?? 0;
              const cessVal = invoice.cess ?? 0;
              const utgstVal = invoice.utgst ?? 0;
              const posResolved = resolveGstState(
                invoice.placeOfSupplyCode || invoice.placeOfSupplyState || invoice.placeOfSupply || partyObj.state,
                invoice.billedGstinSnapshot || partyObj.gstin
              );
              const posFormatted = posResolved ? `${posResolved.code} - ${posResolved.name}` : (partyObj.state || businessProfile.state || '-');
              const isRcm = Boolean(invoice.isReverseCharge || invoice.reverseChargeApplicable);
              const hsnSummaryMap = new Map<string, { code: string; rate: number; taxable: number; cgst: number; sgst: number; utgst: number; igst: number }>();
              for (const it of invoice.items || []) {
                const c = it.itemType === 'service' ? (it.sacCode || it.hsnCode || '-') : (it.hsnCode || it.sacCode || '-');
                const k = `${c}__${it.gstRate}`;
                const prev = hsnSummaryMap.get(k) || { code: c, rate: it.gstRate, taxable: 0, cgst: 0, sgst: 0, utgst: 0, igst: 0 };
                prev.taxable += Number(it.taxableValue || 0);
                prev.cgst += Number(it.cgst || 0);
                prev.sgst += Number(it.sgst || 0);
                prev.utgst += Number(it.utgst || 0);
                prev.igst += Number(it.igst || 0);
                hsnSummaryMap.set(k, prev);
              }
              const hsnRows = Array.from(hsnSummaryMap.values());
              const hasShipping = Boolean((partyObj as Party).shippingAddress?.trim());

              return (
                <div
                  id="invoice-preview-content"
                  className={`print-area bg-white mx-auto shadow-sm p-8 rounded-lg flex flex-col justify-between ${fontClass} ${
                    isCompact
                      ? 'w-[80mm] max-w-none text-[10px] space-y-3'
                      : 'w-[210mm] max-w-none min-h-[297mm] text-xs'
                  }`}
                  style={{
                    transform: `scale(${scale})`,
                    transformOrigin: 'top left',
                    width: isCompact ? '302px' : '794px',
                    minHeight: isCompact ? '600px' : '1123px',
                  }}
                >
                  <div>
                    {isClassic && <div className="h-2 bg-[#14689F] -mx-8 -mt-8 mb-5 rounded-t-lg" />}

                    {/* Business Header */}
                    <div className={`pb-4 mb-4 ${
                      isModern
                        ? 'bg-gradient-to-r from-[#14689F] to-[#1F86CC] text-white p-6 -mx-8 -mt-8 mb-6 rounded-t-lg'
                        : isBold
                        ? 'bg-[#12263A] text-white p-6 -mx-8 -mt-8 mb-6 rounded-t-lg border-b-4 border-[#E0771A]'
                        : isElegant
                        ? 'border-b-4 border-double border-purple-900'
                        : isMonochrome
                        ? 'border-b-2 border-black'
                        : isCompact
                        ? 'border-b border-dashed border-slate-400 text-center pb-3'
                        : 'border-b border-slate-300'
                    }`}>
                      <div className={isCompact ? 'space-y-1.5' : 'flex justify-between items-start gap-4'}>
                        <div className={isCompact ? 'flex flex-col items-center gap-1.5' : 'flex items-start gap-3.5 max-w-[62%]'}>
                          {businessProfile.logoUrl && (
                            <img
                              src={businessProfile.logoUrl}
                              alt={`${businessProfile.name} logo`}
                              className={`object-contain shrink-0 rounded ${
                                isCompact
                                  ? 'h-12 w-20 bg-white p-0.5'
                                  : isModern || isBold
                                  ? 'h-16 w-20 bg-white p-1 shadow-xs'
                                  : 'h-16 w-20 border border-slate-200 bg-white p-1'
                              }`}
                            />
                          )}
                          <div className="min-w-0">
                            <h1 className={`font-bold ${isCompact ? 'text-sm' : 'text-xl leading-tight'} ${
                              isModern || isBold ? 'text-white' : isElegant ? 'text-purple-950' : isMonochrome ? 'text-black' : 'text-[#12263A]'
                            }`}>
                              {businessProfile.name}
                            </h1>
                            {businessProfile.gstin && (
                              <p className={`text-xs font-mono font-semibold mt-0.5 ${
                                isModern || isBold ? 'text-white/95' : isElegant ? 'text-purple-900' : isMonochrome ? 'text-black' : 'text-[#12263A]'
                              }`}>
                                GSTIN: {businessProfile.gstin}
                              </p>
                            )}
                            {(businessProfile.phone || businessProfile.email) && (
                              <p className={`text-[11px] ${
                                isModern || isBold ? 'text-blue-100' : isElegant ? 'text-purple-800' : isMonochrome ? 'text-gray-700' : 'text-[#3E5368]'
                              }`}>
                                {[
                                  businessProfile.phone ? `Phone: ${businessProfile.phone}` : '',
                                  businessProfile.email ? `Email: ${businessProfile.email}` : '',
                                ]
                                  .filter(Boolean)
                                  .join(' | ')}
                              </p>
                            )}
                            {businessProfile.address && (
                              <p className={`text-[11px] leading-snug mt-0.5 ${
                                isModern || isBold ? 'text-blue-100' : isElegant ? 'text-purple-800' : isMonochrome ? 'text-gray-700' : 'text-[#3E5368]'
                              }`}>
                                {businessProfile.address}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className={isCompact ? 'mt-2 pt-2 border-t border-dashed border-slate-300 text-center' : 'text-right shrink-0'}>
                          <div className={isCompact ? 'flex flex-col items-center gap-1' : 'flex flex-col items-end gap-1'}>
                            <h2 className={`font-bold uppercase tracking-wider ${isCompact ? 'text-xs' : 'text-base'} ${
                              isModern
                                ? 'bg-white/20 px-3 py-1 rounded text-white inline-block'
                                : isBold
                                ? 'bg-[#E0771A] text-white px-3 py-1 rounded inline-block'
                                : isElegant
                                ? 'text-purple-900 border border-purple-900 px-2.5 py-0.5 inline-block'
                                : isMonochrome
                                ? 'text-black border border-black px-2.5 py-0.5 inline-block'
                                : 'text-[#14689F]'
                            }`}>
                              {invoice.type}
                            </h2>
                            {invoice.status === 'Cancelled' && (
                              <span className="inline-block rounded bg-red-600 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white">
                                CANCELLED
                              </span>
                            )}
                          </div>
                          <p className={`font-mono font-bold mt-1 ${isCompact ? 'text-xs' : 'text-sm'} ${
                            isModern || isBold ? 'text-white' : isElegant ? 'text-purple-950' : isMonochrome ? 'text-black' : 'text-[#12263A]'
                          }`}>
                            Invoice No: {invoice.invoiceNumber}
                          </p>
                          <p className={`text-[11px] ${isModern || isBold ? 'text-blue-100' : isElegant ? 'text-purple-800' : isMonochrome ? 'text-gray-700' : 'text-[#3E5368]'}`}>
                            Ref / PO No: {refNo}
                          </p>
                          <p className={`text-[11px] ${isModern || isBold ? 'text-blue-100' : isElegant ? 'text-purple-800' : isMonochrome ? 'text-gray-700' : 'text-[#3E5368]'}`}>
                            Date of Issue: {invoice.date}
                          </p>
                          <p className={`text-[11px] ${isModern || isBold ? 'text-blue-100' : isElegant ? 'text-purple-800' : isMonochrome ? 'text-gray-700' : 'text-[#3E5368]'}`}>
                            Due Date: {invoice.dueDate}
                          </p>
                          <p className={`text-[10px] font-semibold mt-0.5 ${isModern || isBold ? 'text-white/90' : 'text-slate-600'}`}>
                            {copyMark} | Reverse Charge: {isRcm ? 'Yes' : 'No'}
                          </p>
                          {(invoice.lutNumber || invoice.shippingBillNo || invoice.shippingBillNumber) && (
                            <p className={`text-[10px] ${isModern || isBold ? 'text-blue-100' : 'text-[#14689F]'}`}>
                              {invoice.lutNumber ? `LUT: ${invoice.lutNumber}` : ''} {invoice.shippingBillNo || invoice.shippingBillNumber ? `| SB: ${invoice.shippingBillNo || invoice.shippingBillNumber}` : ''}
                            </p>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Bill To & Ship To */}
                    <div className={`mb-5 ${isCompact ? 'space-y-2' : 'grid grid-cols-2 gap-3'}`}>
                      <div className={`p-3 rounded-lg ${
                        isModern
                          ? 'bg-[#F0F8FD] border border-[#D4EBFA]'
                          : isBold
                          ? 'bg-[#FFFBF3] border-l-4 border-l-[#E0771A] border border-[#E8DFCF]'
                          : isElegant
                          ? 'bg-purple-50/60 border border-purple-200'
                          : isMonochrome
                          ? 'border border-black rounded-none'
                          : isCompact
                          ? 'border-b border-dashed border-slate-300 pb-2 px-0 rounded-none'
                          : 'bg-slate-50 border border-slate-200'
                      }`}>
                        <span className={`text-[10px] uppercase font-bold tracking-wider ${
                          isModern ? 'text-[#1F86CC]' : isBold ? 'text-[#E0771A]' : isElegant ? 'text-purple-900' : isMonochrome ? 'text-black' : 'text-[#14689F]'
                        }`}>
                          Bill To (Recipient)
                        </span>
                        <p className={`font-bold text-sm mt-0.5 ${isMonochrome ? 'text-black' : 'text-[#12263A]'}`}>{partyObj.name}</p>
                        <p className={`text-[11px] font-mono font-semibold ${isMonochrome ? 'text-black' : 'text-[#3E5368]'}`}>
                          {partyObj.gstin ? `GSTIN: ${partyObj.gstin}` : 'Unregistered Consumer'}
                        </p>
                        {partyObj.phone && (
                          <p className={`text-[11px] ${isMonochrome ? 'text-gray-800' : 'text-[#3E5368]'}`}>Phone: {partyObj.phone}</p>
                        )}
                        {partyObj.state && (
                          <p className={`text-[11px] ${isMonochrome ? 'text-gray-800' : 'text-[#3E5368]'}`}>State: {partyObj.state}</p>
                        )}
                        {partyObj.billingAddress && (
                          <p className={`text-[11px] mt-0.5 leading-snug ${isMonochrome ? 'text-gray-800' : 'text-[#3E5368]'}`}>
                            {partyObj.billingAddress}
                          </p>
                        )}
                      </div>

                      {!isCompact && (
                        <div className={`p-3 rounded-lg ${
                          isModern
                            ? 'bg-[#F0F8FD] border border-[#D4EBFA]'
                            : isBold
                            ? 'bg-[#FFFBF3] border border-[#E8DFCF]'
                            : isElegant
                            ? 'bg-purple-50/60 border border-purple-200'
                            : isMonochrome
                            ? 'border border-black rounded-none'
                            : 'bg-slate-50 border border-slate-200'
                        }`}>
                          <span className={`text-[10px] uppercase font-bold tracking-wider ${
                            isModern ? 'text-[#1F86CC]' : isBold ? 'text-[#E0771A]' : isElegant ? 'text-purple-900' : isMonochrome ? 'text-black' : 'text-[#14689F]'
                          }`}>
                            Ship To (Delivery)
                          </span>
                          <p className={`font-bold text-sm mt-0.5 ${isMonochrome ? 'text-black' : 'text-[#12263A]'}`}>{partyObj.name}</p>
                          <p className={`text-[11px] mt-1 leading-snug ${isMonochrome ? 'text-gray-800' : 'text-[#3E5368]'}`}>
                            {hasShipping
                              ? (partyObj as Party).shippingAddress
                              : partyObj.billingAddress || 'Same as billing address'}
                          </p>
                          {(partyObj.state || posFormatted) && (
                            <p className={`text-[11px] mt-0.5 ${isMonochrome ? 'text-gray-800' : 'text-[#3E5368]'}`}>
                              Place of Supply: <span className="font-semibold">{posFormatted}</span>
                            </p>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Items Table */}
                    {isCompact ? (
                      <table className="w-full text-left border-collapse text-[10px] mb-4">
                        <thead>
                          <tr className="uppercase font-bold border-y border-dashed border-slate-400 text-slate-800">
                            <th className="py-1.5">Item</th>
                            <th className="py-1.5 text-right">Qty</th>
                            <th className="py-1.5 text-right">Rate</th>
                            <th className="py-1.5 text-right">Total</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-dashed divide-slate-200">
                          {invoice.items.map((it, idx) => (
                            <tr key={idx}>
                              <td className="py-1.5 pr-1 font-semibold text-slate-800">
                                <div>{it.name}</div>
                                {it.hsnCode && <div className="text-[9px] font-normal text-slate-500">HSN: {it.hsnCode} | GST {it.gstRate}%</div>}
                              </td>
                              <td className="py-1.5 text-right font-mono">{it.qty}</td>
                              <td className="py-1.5 text-right font-mono">₹{it.unitPrice.toFixed(2)}</td>
                              <td className="py-1.5 text-right font-mono font-bold">₹{it.total.toFixed(2)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    ) : (
                      <table className="w-full text-left border-collapse text-[11px] mb-5">
                        <thead>
                          <tr className={`uppercase text-[10px] font-bold ${
                            isModern
                              ? 'bg-[#EAF5FD] text-[#14689F] border-b-2 border-[#1F86CC]'
                              : isBold
                              ? 'bg-[#12263A] text-white'
                              : isElegant
                              ? 'bg-purple-50 text-purple-950 border-y border-purple-300'
                              : isMonochrome
                              ? 'border-y-2 border-black text-black'
                              : 'bg-slate-100 text-[#12263A] border-y border-slate-300'
                          }`}>
                            <th className="py-2 px-1.5 w-8">Sr.</th>
                            <th className="py-2 px-1.5">Item Description</th>
                            <th className="py-2 px-1.5">HSN</th>
                            <th className="py-2 px-1.5 text-right">Qty</th>
                            <th className="py-2 px-1.5 text-right">Rate (₹)</th>
                            <th className="py-2 px-1.5 text-right">Disc</th>
                            <th className="py-2 px-1.5 text-right">GST %</th>
                            <th className="py-2 px-1.5 text-right">Taxable</th>
                            <th className="py-2 px-1.5 text-right">Total (₹)</th>
                          </tr>
                        </thead>
                        <tbody className={isMonochrome ? 'divide-y divide-gray-300' : isElegant ? 'divide-y divide-purple-100' : 'divide-y divide-slate-200'}>
                          {invoice.items.map((it, idx) => {
                            const discStr =
                              it.discount > 0
                                ? it.discountType === 'percentage'
                                  ? `${it.discount}%`
                                  : `₹${it.discount.toFixed(2)}`
                                : '₹0.00';
                            return (
                              <tr key={idx} className={idx % 2 === 1 && !isMonochrome ? 'bg-slate-50/60' : ''}>
                                <td className="py-2 px-1.5 font-mono text-slate-500">{idx + 1}</td>
                                <td className="py-2 px-1.5 font-semibold text-slate-800">{it.name}</td>
                                <td className="py-2 px-1.5 font-mono text-slate-600">{(it.itemType === 'service' ? (it.sacCode || it.hsnCode) : (it.hsnCode || it.sacCode)) || '-'}</td>
                                <td className="py-2 px-1.5 text-right font-mono">{it.qty} {it.unit}</td>
                                <td className="py-2 px-1.5 text-right font-mono">₹{it.unitPrice.toFixed(2)}</td>
                                <td className="py-2 px-1.5 text-right font-mono text-slate-600">{discStr}</td>
                                <td className="py-2 px-1.5 text-right font-mono">{it.gstRate}%</td>
                                <td className="py-2 px-1.5 text-right font-mono">₹{(it.taxableValue ?? 0).toFixed(2)}</td>
                                <td className="py-2 px-1.5 text-right font-mono font-bold">₹{it.total.toFixed(2)}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    )}

                    {/* Bank Details + UPI QR (Left) & Totals Breakdown (Right) */}
                    <div className={`mb-5 ${isCompact ? 'space-y-4' : 'grid grid-cols-12 gap-5 items-start'}`}>
                      <div className={isCompact ? 'space-y-3' : 'col-span-7 flex items-start gap-3'}>
                        {showBankDetails && (
                          <div className={`flex-1 p-3 rounded-lg text-[11px] space-y-0.5 ${
                            isModern
                              ? 'bg-[#EAF5FD] border border-[#D4EBFA]'
                              : isBold
                              ? 'bg-[#FFFBF3] border border-[#E8DFCF]'
                              : isElegant
                              ? 'bg-purple-50/60 border border-purple-200'
                              : isMonochrome
                              ? 'border border-black rounded-none'
                              : isCompact
                              ? 'border-t border-dashed border-slate-300 pt-2 px-0 rounded-none'
                              : 'bg-slate-50 border border-slate-200'
                          }`}>
                            <div className={`font-bold uppercase text-[10px] tracking-wider mb-1 ${
                              isModern ? 'text-[#14689F]' : isBold ? 'text-[#E0771A]' : isElegant ? 'text-purple-900' : isMonochrome ? 'text-black' : 'text-[#12263A]'
                            }`}>
                              Bank Transfer Details
                            </div>
                            {effectiveBusinessProfile.bankName?.trim() && (
                              <p className="text-slate-700"><span className="font-semibold">Bank Name:</span> {effectiveBusinessProfile.bankName}</p>
                            )}
                            {effectiveBusinessProfile.bankAccount?.trim() && (
                              <p className="text-slate-700 font-mono"><span className="font-sans font-semibold">A/C Number:</span> {effectiveBusinessProfile.bankAccount}</p>
                            )}
                            {effectiveBusinessProfile.bankIFSC?.trim() && (
                              <p className="text-slate-700 font-mono"><span className="font-sans font-semibold">IFSC:</span> {effectiveBusinessProfile.bankIFSC}</p>
                            )}
                            {effectiveBusinessProfile.bankBranch?.trim() && (
                              <p className="text-slate-700"><span className="font-semibold">Branch:</span> {effectiveBusinessProfile.bankBranch}</p>
                            )}
                            {effectiveBusinessProfile.upiId?.trim() && (
                              <p className="text-slate-700 font-mono"><span className="font-sans font-semibold">UPI ID:</span> {effectiveBusinessProfile.upiId}</p>
                            )}
                          </div>
                        )}

                        {showUpiQr && qrDataUrl && (
                          <div className={`flex flex-col items-center p-2.5 rounded-lg text-center shrink-0 ${
                            isModern
                              ? 'bg-[#EAF5FD] border border-[#D4EBFA]'
                              : isBold
                              ? 'bg-[#FFFBF3] border border-[#E8DFCF]'
                              : isElegant
                              ? 'bg-purple-50/60 border border-purple-200'
                              : isMonochrome
                              ? 'border border-black rounded-none'
                              : isCompact
                              ? 'border border-dashed border-slate-300'
                              : 'bg-slate-50 border border-slate-200'
                          }`}>
                            <img
                              src={qrDataUrl}
                              alt="UPI Payment QR Code"
                              className="w-24 h-24 rounded bg-white p-1 border border-slate-200"
                            />
                            <span className={`mt-1 text-[10px] font-bold uppercase tracking-wide ${
                              isModern ? 'text-[#14689F]' : isBold ? 'text-[#E0771A]' : isElegant ? 'text-purple-900' : isMonochrome ? 'text-black' : 'text-[#12263A]'
                            }`}>
                              Scan to Pay (UPI)
                            </span>
                            <span className="text-[9px] font-mono text-slate-600 max-w-[110px] truncate">
                              {effectiveBusinessProfile.upiId}
                            </span>
                          </div>
                        )}
                      </div>

                      <div className={isCompact ? 'space-y-1 text-[10px]' : 'col-span-5 space-y-1.5 text-xs'}>
                        <div className="flex justify-between text-slate-600">
                          <span>Subtotal (Pre-Tax):</span>
                          <span className="font-mono font-semibold">₹{subtotalVal.toFixed(2)}</span>
                        </div>
                        {discountVal > 0 && (
                          <div className="flex justify-between text-slate-600">
                            <span>Discount:</span>
                            <span className="font-mono font-semibold">-₹{discountVal.toFixed(2)}</span>
                          </div>
                        )}
                        <div className="flex justify-between text-slate-600">
                          <span>Taxable Amount:</span>
                          <span className="font-mono font-semibold">₹{invoice.taxableAmount.toFixed(2)}</span>
                        </div>
                        {invoice.cgst > 0 && (
                          <div className="flex justify-between text-slate-600">
                            <span>CGST (Centre Tax):</span>
                            <span className="font-mono font-semibold">₹{invoice.cgst.toFixed(2)}</span>
                          </div>
                        )}
                        {invoice.sgst > 0 && (
                          <div className="flex justify-between text-slate-600">
                            <span>SGST (State Tax):</span>
                            <span className="font-mono font-semibold">₹{invoice.sgst.toFixed(2)}</span>
                          </div>
                        )}
                        {utgstVal > 0 && (
                          <div className="flex justify-between text-slate-600">
                            <span>UTGST (Union Territory):</span>
                            <span className="font-mono font-semibold">₹{utgstVal.toFixed(2)}</span>
                          </div>
                        )}
                        {invoice.igst > 0 && (
                          <div className="flex justify-between text-slate-600">
                            <span>IGST (Integrated Tax):</span>
                            <span className="font-mono font-semibold">₹{invoice.igst.toFixed(2)}</span>
                          </div>
                        )}
                        {cessVal > 0 && (
                          <div className="flex justify-between text-slate-600">
                            <span>Cess:</span>
                            <span className="font-mono font-semibold">₹{cessVal.toFixed(2)}</span>
                          </div>
                        )}
                        {invoice.roundOff !== 0 && (
                          <div className="flex justify-between text-slate-600">
                            <span>Round Off:</span>
                            <span className="font-mono">₹{invoice.roundOff.toFixed(2)}</span>
                          </div>
                        )}
                        <div className={`flex justify-between font-bold text-sm pt-2 mt-1 ${
                          isModern
                            ? 'bg-[#EAF5FD] border-t-2 border-[#1F86CC] text-[#14689F] px-2.5 py-2 rounded'
                            : isBold
                            ? 'bg-[#FFF3DC] border border-[#F28C28]/40 px-2.5 py-2 rounded text-[#B85D0F]'
                            : isElegant
                            ? 'border-t-2 border-purple-900 text-purple-950'
                            : isMonochrome
                            ? 'border-t-2 border-black text-black'
                            : isCompact
                            ? 'border-y border-dashed border-slate-800 py-1.5'
                            : 'border-t-2 border-[#14689F] text-[#12263A]'
                        }`}>
                          <span>GRAND TOTAL:</span>
                          <span className="font-mono">₹{invoice.grandTotal.toFixed(2)}</span>
                        </div>
                      </div>
                    </div>

                    {/* Amount in Words */}
                    <div className={`py-2.5 mb-5 text-xs ${
                      isMonochrome
                        ? 'border-y border-black'
                        : isElegant
                        ? 'border-y border-purple-200'
                        : isCompact
                        ? 'border-t border-dashed border-slate-300'
                        : 'border-y border-slate-200'
                    }`}>
                      <span className={`font-bold uppercase text-[10px] mr-2 ${
                        isModern ? 'text-[#14689F]' : isBold ? 'text-[#E0771A]' : isElegant ? 'text-purple-900' : isMonochrome ? 'text-black' : 'text-[#12263A]'
                      }`}>
                        Amount in Words:
                      </span>
                      <span className="font-serif italic text-slate-700">{invoice.amountInWords}</span>
                    </div>

                    {!isCompact && hsnRows.length > 0 && (
                      <div className="mb-4">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">HSN / SAC Tax Summary</div>
                        <table className="w-full text-[10px] border-collapse border border-slate-200">
                          <thead className="bg-slate-50 text-slate-600">
                            <tr>
                              <th className="border border-slate-200 px-2 py-1 text-left">HSN/SAC</th>
                              <th className="border border-slate-200 px-2 py-1 text-right">Rate</th>
                              <th className="border border-slate-200 px-2 py-1 text-right">Taxable</th>
                              <th className="border border-slate-200 px-2 py-1 text-right">CGST</th>
                              <th className="border border-slate-200 px-2 py-1 text-right">SGST/UT</th>
                              <th className="border border-slate-200 px-2 py-1 text-right">IGST</th>
                            </tr>
                          </thead>
                          <tbody>
                            {hsnRows.map((h, i) => (
                              <tr key={i}>
                                <td className="border border-slate-200 px-2 py-1 font-mono">{h.code}</td>
                                <td className="border border-slate-200 px-2 py-1 text-right">{h.rate}%</td>
                                <td className="border border-slate-200 px-2 py-1 text-right font-mono">₹{h.taxable.toFixed(2)}</td>
                                <td className="border border-slate-200 px-2 py-1 text-right font-mono">₹{h.cgst.toFixed(2)}</td>
                                <td className="border border-slate-200 px-2 py-1 text-right font-mono">₹{(h.sgst + h.utgst).toFixed(2)}</td>
                                <td className="border border-slate-200 px-2 py-1 text-right font-mono">₹{h.igst.toFixed(2)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  {/* Terms & Conditions + Signature Footer */}
                  <div className={`pt-4 ${
                    isCompact
                      ? 'space-y-3 text-center border-t border-dashed border-slate-300'
                      : 'flex justify-between items-end gap-6 border-t border-slate-200'
                  }`}>
                    <div className={isCompact ? 'text-[10px]' : 'max-w-[58%] text-[11px]'}>
                      <div className={`font-bold uppercase text-[10px] tracking-wider mb-1 ${
                        isModern ? 'text-[#14689F]' : isBold ? 'text-[#E0771A]' : isElegant ? 'text-purple-900' : isMonochrome ? 'text-black' : 'text-[#12263A]'
                      }`}>
                        Terms & Conditions
                      </div>
                      <p className="text-slate-600 whitespace-pre-line leading-relaxed">{termsText}</p>
                      {invoice.notes && (
                        <p className="text-slate-500 mt-1 text-[10px]">Note: {invoice.notes}</p>
                      )}
                    </div>

                    <div className={isCompact ? 'flex flex-col items-center pt-1' : 'text-right flex flex-col items-end shrink-0'}>
                      <p className={`text-[11px] font-bold mb-1.5 ${
                        isModern ? 'text-[#14689F]' : isBold ? 'text-[#12263A]' : isElegant ? 'text-purple-950' : isMonochrome ? 'text-black' : 'text-[#12263A]'
                      }`}>
                        for {businessProfile.name}
                      </p>
                      {businessProfile.signatureUrl ? (
                        <img
                          src={businessProfile.signatureUrl}
                          alt="Authorized Signature"
                          className="h-12 max-w-[140px] object-contain mb-1 bg-white"
                        />
                      ) : (
                        <div className="h-10" />
                      )}
                      <div className="border-t border-slate-400 pt-1 px-3 text-[10px] text-slate-600">
                        Authorized Representative Sign/Seal
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex h-16 items-center justify-between border-t border-slate-100 bg-white px-6 no-print">
          <div className="flex gap-2">
            <button
              disabled={isDownloadingPdf}
              onClick={async () => {
                setIsDownloadingPdf(true);
                try {
                  await generateInvoicePDF(invoice, effectiveBusinessProfile, partyObj as any, theme, qrDataUrl, { copyMark });
                } finally {
                  setIsDownloadingPdf(false);
                }
              }}
              className="flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50 transition"
            >
              <Download size={14} />
              <span>{isDownloadingPdf ? 'Generating PDF...' : 'Download PDF'}</span>
            </button>
            <button
              onClick={() => exportInvoiceJSON(invoice, partyObj as any)}
              className="flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 transition"
            >
              <Download size={14} />
              <span>Export JSON</span>
            </button>
          </div>

          <div className="flex gap-2">
            <button
              onClick={handleWhatsApp}
              className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 transition"
            >
              <Share2 size={14} />
              <span>Share WhatsApp</span>
            </button>
            <button
              onClick={() => window.print()}
              className="flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-bold text-white hover:bg-blue-700 transition"
            >
              <Printer size={14} />
              <span>Print</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
