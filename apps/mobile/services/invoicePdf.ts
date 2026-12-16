import * as Print from 'expo-print';
import {
  ensureReadableExportUri,
  shareSavedFile,
  writeExportFile,
} from '../lib/fileShare';
import {
  buildUpiPaymentUri,
  formatINRCurrency,
  hasConfiguredBankDetails,
  resolveEffectiveBusinessProfile,
  resolveGstState,
  type InvoiceTheme,
} from '@business-rules';
import type { BankAccount, BusinessProfile, Invoice, Party } from '@shared-types';
// Pure JS QR matrix builder from root node_modules (zero DOM/Canvas)
// eslint-disable-next-line @typescript-eslint/no-var-requires
const QRCodeCore = require('qrcode/lib/core/qrcode');

export function buildUpiQrSvg(upiUri: string | null, size = 104): string {
  if (!upiUri) return '';
  try {
    const qr = QRCodeCore.create(upiUri, { errorCorrectionLevel: 'M' });
    const count = qr.modules.size;
    const cell = size / count;
    let rects = '';
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qr.modules.get(r, c)) {
          rects += `<rect x="${(c * cell).toFixed(2)}" y="${(r * cell).toFixed(2)}" width="${cell.toFixed(2)}" height="${cell.toFixed(2)}" fill="#12263A" />`;
        }
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><rect x="0" y="0" width="${size}" height="${size}" fill="#FFFFFF"/>${rects}</svg>`;
  } catch {
    return '';
  }
}

function escapeHtml(val: unknown): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sanitizeImageSrc(src?: string | null): string {
  const s = String(src || '').trim();
  if (!s) return '';
  if (/^(https?:\/\/|data:image\/)/i.test(s)) return escapeHtml(s);
  return '';
}

const THEME_ACCENTS: Record<InvoiceTheme, { headerBg: string; headerFg: string; accent: string; softBg: string; border: string }> = {
  classic: { headerBg: '#FFFFFF', headerFg: '#12263A', accent: '#14689F', softBg: '#F8FAFC', border: '#CBD5E1' },
  modern: { headerBg: '#14689F', headerFg: '#FFFFFF', accent: '#1F86CC', softBg: '#F0F8FD', border: '#D4EBFA' },
  compact: { headerBg: '#FFFFFF', headerFg: '#12263A', accent: '#12263A', softBg: '#FFFBF3', border: '#94A3B8' },
  elegant: { headerBg: '#FFFFFF', headerFg: '#3B0764', accent: '#581C87', softBg: '#FAF5FF', border: '#E9D5FF' },
  bold: { headerBg: '#12263A', headerFg: '#FFFFFF', accent: '#E0771A', softBg: '#FFFBF3', border: '#E8DFCF' },
  monochrome: { headerBg: '#FFFFFF', headerFg: '#000000', accent: '#000000', softBg: '#FFFFFF', border: '#000000' },
};

export type InvoiceCopyMark =
  | 'ORIGINAL FOR RECIPIENT'
  | 'DUPLICATE FOR TRANSPORTER'
  | 'TRIPLICATE FOR SUPPLIER';

export function renderMobileInvoiceHtml(params: {
  invoice: Invoice;
  party?: Party | null;
  business: BusinessProfile;
  bankAccounts?: BankAccount[];
  theme?: InvoiceTheme;
  copyMark?: InvoiceCopyMark;
}): string {
  const themeKey: InvoiceTheme = params.theme || 'classic';
  const palette = THEME_ACCENTS[themeKey] || THEME_ACCENTS.classic;
  const effBiz = resolveEffectiveBusinessProfile(params.business, params.bankAccounts || []);
  const showBank = hasConfiguredBankDetails(effBiz);
  const upiUri = buildUpiPaymentUri(effBiz, params.invoice);
  const qrSvg = buildUpiQrSvg(upiUri, 92);
  const logoSrc = sanitizeImageSrc(effBiz.logoUrl);
  const sigSrc = sanitizeImageSrc(effBiz.signatureUrl);
  const inv = params.invoice;

  const isCompact = themeKey === 'compact';
  const isModern = themeKey === 'modern';
  const isBold = themeKey === 'bold';
  const headerDark = isModern || isBold;
  const refNo = inv.poNumber || inv.referenceNumber || 'N/A';
  const termsText = inv.terms || effBiz.termsTemplate || 'Thank you for doing business with us.';
  const subtotalVal = inv.subtotal ?? inv.taxableAmount;
  const discountVal = inv.discount ?? 0;
  const cessVal = inv.cess ?? 0;
  const utgstVal = Number(inv.utgst || 0);
  const posRes = resolveGstState(
    inv.placeOfSupplyCode || inv.placeOfSupplyState || inv.placeOfSupply || params.party?.state,
    inv.billedGstinSnapshot || params.party?.gstin
  );
  const posFormatted = posRes ? `${posRes.code} - ${posRes.name}` : (params.party?.state || effBiz.state || '-');
  const isRcm = Boolean(inv.isReverseCharge || inv.reverseChargeApplicable);
  const copyLabel = params.copyMark || 'ORIGINAL FOR RECIPIENT';
  const hasShipping = Boolean(params.party?.shippingAddress?.trim());

  const hsnSummaryMap = new Map<string, { code: string; rate: number; taxable: number; cgst: number; sgstUt: number; igst: number; cess: number }>();
  for (const it of inv.items || []) {
    const code = it.itemType === 'service' ? (it.sacCode || it.hsnCode || '-') : (it.hsnCode || '-');
    const key = `${code}::${it.gstRate}`;
    const prev = hsnSummaryMap.get(key) || { code, rate: it.gstRate, taxable: 0, cgst: 0, sgstUt: 0, igst: 0, cess: 0 };
    prev.taxable += Number(it.taxableValue || 0);
    prev.cgst += Number(it.cgst || 0);
    prev.sgstUt += Number(it.sgst || 0) + Number(it.utgst || 0);
    prev.igst += Number(it.igst || 0);
    prev.cess += Number(it.cessAmount || 0);
    hsnSummaryMap.set(key, prev);
  }
  const hsnSummaryRows = Array.from(hsnSummaryMap.values())
    .map(
      (hr) => `<tr>
        <td style="padding:4px 6px;border-bottom:1px solid #E2E8F0;font-family:monospace;">${escapeHtml(hr.code)}</td>
        <td style="padding:4px 6px;border-bottom:1px solid #E2E8F0;text-align:right;">${hr.rate}%</td>
        <td style="padding:4px 6px;border-bottom:1px solid #E2E8F0;text-align:right;">${formatINRCurrency(hr.taxable)}</td>
        <td style="padding:4px 6px;border-bottom:1px solid #E2E8F0;text-align:right;">${formatINRCurrency(hr.cgst)}</td>
        <td style="padding:4px 6px;border-bottom:1px solid #E2E8F0;text-align:right;">${formatINRCurrency(hr.sgstUt)}</td>
        <td style="padding:4px 6px;border-bottom:1px solid #E2E8F0;text-align:right;">${formatINRCurrency(hr.igst)}</td>
        <td style="padding:4px 6px;border-bottom:1px solid #E2E8F0;text-align:right;">${formatINRCurrency(hr.cess)}</td>
      </tr>`
    )
    .join('');

  const rowsHtml = (inv.items || [])
    .map((line, idx) => {
      const rate = Number((line as { rate?: number }).rate ?? line.unitPrice ?? 0);
      const discStr =
        (line.discount || 0) > 0
          ? line.discountType === 'percentage'
            ? `${line.discount}%`
            : formatINRCurrency(line.discount || 0)
          : '₹0.00';
      const codeLabel =
        line.itemType === 'service'
          ? line.sacCode || line.hsnCode || '-'
          : line.hsnCode || '-';
      return `
      <tr>
        <td style="padding:7px 6px;border-bottom:1px solid #E2E8F0;color:#64748B;">${idx + 1}</td>
        <td style="padding:7px 6px;border-bottom:1px solid #E2E8F0;">
          <div style="font-weight:700;color:#12263A;">${escapeHtml(line.name)}</div>
        </td>
        <td style="padding:7px 6px;border-bottom:1px solid #E2E8F0;font-family:monospace;color:#475569;">${escapeHtml(codeLabel)}</td>
        <td style="padding:7px 6px;border-bottom:1px solid #E2E8F0;text-align:right;">${line.qty} ${escapeHtml(line.unit || 'PCS')}</td>
        <td style="padding:7px 6px;border-bottom:1px solid #E2E8F0;text-align:right;">${formatINRCurrency(rate)}</td>
        <td style="padding:7px 6px;border-bottom:1px solid #E2E8F0;text-align:right;color:#475569;">${escapeHtml(discStr)}</td>
        <td style="padding:7px 6px;border-bottom:1px solid #E2E8F0;text-align:right;">${line.gstRate}%</td>
        <td style="padding:7px 6px;border-bottom:1px solid #E2E8F0;text-align:right;">${formatINRCurrency(line.taxableValue ?? 0)}</td>
        <td style="padding:7px 6px;border-bottom:1px solid #E2E8F0;text-align:right;font-weight:700;color:#12263A;">${formatINRCurrency(line.total)}</td>
      </tr>`;
    })
    .join('');

  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    * { box-sizing: border-box; }
    body {
      font-family: ${themeKey === 'elegant' ? 'Georgia, serif' : isCompact || themeKey === 'monochrome' ? 'monospace' : '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'};
      color: #12263A;
      margin: 0;
      padding: ${isCompact ? '14px' : '22px'};
      background: #FFFFFF;
      font-size: 11px;
    }
    .stripe { height: 7px; background: #14689F; border-radius: 6px 6px 0 0; margin-bottom: 12px; }
    .header {
      background: ${palette.headerBg};
      color: ${palette.headerFg};
      padding: ${headerDark ? '18px 20px' : '0 0 14px 0'};
      border-radius: ${headerDark ? '10px' : '0'};
      border-bottom: ${headerDark ? (isBold ? '4px solid #E0771A' : 'none') : `2px solid ${palette.accent}`};
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 14px;
    }
    .box { border: 1px solid ${palette.border}; border-radius: 8px; padding: 10px 12px; background: ${palette.softBg}; }
    .grid2 { display: flex; gap: 10px; margin-top: 12px; }
    table { width: 100%; border-collapse: collapse; margin-top: 14px; font-size: 10.5px; }
    th {
      background: ${isBold ? '#12263A' : palette.softBg};
      color: ${isBold ? '#FFFFFF' : palette.accent};
      font-size: 9.5px;
      text-transform: uppercase;
      padding: 7px 6px;
      text-align: left;
      border-top: 1px solid ${palette.border};
      border-bottom: 2px solid ${palette.accent};
    }
  </style>
</head>
<body>
  ${themeKey === 'classic' ? '<div class="stripe"></div>' : ''}
  <div class="header">
    <div style="display:flex;align-items:flex-start;gap:12px;max-width:60%;">
      ${logoSrc ? `<img src="${logoSrc}" style="width:56px;height:56px;object-fit:contain;background:#fff;border-radius:6px;padding:3px;border:1px solid #E2E8F0;" />` : ''}
      <div>
        <div style="font-size:17px;font-weight:800;">${escapeHtml(effBiz.name || 'Bazaar-Guru Business')}</div>
        ${effBiz.gstin ? `<div style="font-size:10.5px;font-family:monospace;font-weight:700;margin-top:2px;">GSTIN: ${escapeHtml(effBiz.gstin)}</div>` : ''}
        ${effBiz.phone || effBiz.email ? `<div style="font-size:10px;margin-top:2px;opacity:0.9;">${escapeHtml([effBiz.phone ? `Phone: ${effBiz.phone}` : '', effBiz.email ? `Email: ${effBiz.email}` : ''].filter(Boolean).join(' | '))}</div>` : ''}
        ${effBiz.address ? `<div style="font-size:10px;margin-top:2px;opacity:0.9;">${escapeHtml(effBiz.address)}</div>` : ''}
      </div>
    </div>
    <div style="text-align:right;">
      <div style="font-size:14px;font-weight:800;text-transform:uppercase;${isBold ? 'background:#E0771A;color:#fff;padding:4px 10px;border-radius:6px;display:inline-block;' : isModern ? 'background:rgba(255,255,255,0.2);padding:4px 10px;border-radius:6px;display:inline-block;' : `color:${palette.accent};`}">${escapeHtml(inv.type)}</div>
      ${inv.status === 'Cancelled' ? '<div style="margin-top:4px;display:inline-block;background:#DC2626;color:#fff;font-size:9px;font-weight:800;padding:2px 6px;border-radius:4px;">CANCELLED</div>' : ''}
      <div style="font-size:12px;font-family:monospace;font-weight:800;margin-top:5px;">Invoice No: ${escapeHtml(inv.invoiceNumber)}</div>
      <div style="font-size:10px;opacity:0.9;">Ref / PO No: ${escapeHtml(refNo)}</div>
      <div style="font-size:10px;opacity:0.9;">Date of Issue: ${escapeHtml(inv.date)}</div>
      <div style="font-size:10px;opacity:0.9;">Due Date: ${escapeHtml(inv.dueDate || inv.date)}</div>
      <div style="font-size:9.5px;opacity:0.9;margin-top:2px;">${escapeHtml(copyLabel)} | RCM: ${isRcm ? 'Yes' : 'No'}</div>
      ${inv.exportType || inv.lutNumber ? `<div style="font-size:9.5px;opacity:0.9;margin-top:2px;">${inv.exportType === 'without_payment' ? 'Export/SEZ without tax (LUT)' : 'Export/SEZ with payment'}${inv.lutNumber ? ` • LUT: ${escapeHtml(inv.lutNumber)}` : ''}</div>` : ''}
    </div>
  </div>

  <div class="grid2">
    <div class="box" style="flex:1;">
      <div style="font-size:9.5px;font-weight:800;color:${palette.accent};text-transform:uppercase;letter-spacing:0.5px;">Bill To (Recipient)</div>
      <div style="font-size:12.5px;font-weight:800;margin-top:3px;">${escapeHtml(params.party?.name || 'Walk-in Customer')}</div>
      <div style="font-size:10.5px;font-family:monospace;color:#334155;">${params.party?.gstin ? `GSTIN: ${escapeHtml(params.party.gstin)}` : 'Unregistered Consumer'}</div>
      ${params.party?.phone ? `<div style="font-size:10px;color:#475569;">Phone: ${escapeHtml(params.party.phone)}</div>` : ''}
      ${params.party?.state ? `<div style="font-size:10px;color:#475569;">State: ${escapeHtml(params.party.state)}</div>` : ''}
      ${params.party?.billingAddress ? `<div style="font-size:10px;color:#475569;margin-top:2px;">${escapeHtml(params.party.billingAddress)}</div>` : ''}
    </div>
    ${
      !isCompact
        ? `<div class="box" style="flex:1;">
            <div style="font-size:9.5px;font-weight:800;color:${palette.accent};text-transform:uppercase;letter-spacing:0.5px;">Ship To (Delivery)</div>
            <div style="font-size:12.5px;font-weight:800;margin-top:3px;">${escapeHtml(params.party?.name || 'Walk-in Customer')}</div>
            <div style="font-size:10px;color:#475569;margin-top:2px;">${escapeHtml(hasShipping ? params.party?.shippingAddress : params.party?.billingAddress || 'Same as billing address')}</div>
            <div style="font-size:10px;color:#475569;margin-top:2px;">Place of Supply: <strong>${escapeHtml(posFormatted)}</strong></div>
          </div>`
        : ''
    }
  </div>

  <table>
    <thead>
      <tr>
        <th style="width:24px;">Sr.</th>
        <th>Item Description</th>
        <th>HSN/SAC</th>
        <th style="text-align:right;">Qty</th>
        <th style="text-align:right;">Rate (₹)</th>
        <th style="text-align:right;">Disc</th>
        <th style="text-align:right;">GST %</th>
        <th style="text-align:right;">Taxable</th>
        <th style="text-align:right;">Total (₹)</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>

  <div class="grid2" style="align-items:flex-start;margin-top:14px;">
    <div style="flex:1.2;display:flex;gap:10px;align-items:flex-start;">
      ${
        showBank
          ? `<div class="box" style="flex:1;">
              <div style="font-size:9.5px;font-weight:800;color:${palette.accent};text-transform:uppercase;margin-bottom:4px;">Bank Transfer Details</div>
              ${effBiz.bankName ? `<div>Bank Name: <strong>${escapeHtml(effBiz.bankName)}</strong></div>` : ''}
              ${effBiz.bankAccount ? `<div style="font-family:monospace;">A/C Number: <strong>${escapeHtml(effBiz.bankAccount)}</strong></div>` : ''}
              ${effBiz.bankIFSC ? `<div style="font-family:monospace;">IFSC: <strong>${escapeHtml(effBiz.bankIFSC)}</strong></div>` : ''}
              ${effBiz.bankBranch ? `<div>Branch: <strong>${escapeHtml(effBiz.bankBranch)}</strong></div>` : ''}
              ${effBiz.upiId ? `<div style="font-family:monospace;">UPI ID: <strong>${escapeHtml(effBiz.upiId)}</strong></div>` : ''}
            </div>`
          : ''
      }
      ${
        qrSvg
          ? `<div class="box" style="text-align:center;min-width:118px;">
              ${qrSvg}
              <div style="font-size:9.5px;font-weight:800;color:${palette.accent};text-transform:uppercase;margin-top:4px;">Scan to Pay (UPI)</div>
              <div style="font-size:9px;font-family:monospace;color:#475569;">${escapeHtml(effBiz.upiId)}</div>
              <div style="font-size:10px;color:#12263A;font-weight:800;margin-top:2px;">${formatINRCurrency(inv.balanceDue > 0 ? inv.balanceDue : inv.grandTotal)}</div>
            </div>`
          : ''
      }
    </div>

    <div class="box" style="flex:0.9;">
      <div style="display:flex;justify-content:space-between;margin-bottom:4px;"><span>Subtotal (Pre-Tax):</span><strong>${formatINRCurrency(subtotalVal)}</strong></div>
      ${discountVal > 0 ? `<div style="display:flex;justify-content:space-between;margin-bottom:4px;"><span>Discount:</span><strong>-${formatINRCurrency(discountVal)}</strong></div>` : ''}
      <div style="display:flex;justify-content:space-between;margin-bottom:4px;"><span>Taxable Amount:</span><strong>${formatINRCurrency(inv.taxableAmount)}</strong></div>
      ${inv.cgst > 0 ? `<div style="display:flex;justify-content:space-between;margin-bottom:4px;"><span>CGST (Centre Tax):</span><strong>${formatINRCurrency(inv.cgst)}</strong></div>` : ''}
      ${inv.sgst > 0 ? `<div style="display:flex;justify-content:space-between;margin-bottom:4px;"><span>SGST (State Tax):</span><strong>${formatINRCurrency(inv.sgst)}</strong></div>` : ''}
      ${utgstVal > 0 ? `<div style="display:flex;justify-content:space-between;margin-bottom:4px;"><span>UTGST (Union Territory):</span><strong>${formatINRCurrency(utgstVal)}</strong></div>` : ''}
      ${inv.igst > 0 ? `<div style="display:flex;justify-content:space-between;margin-bottom:4px;"><span>IGST (Integrated Tax):</span><strong>${formatINRCurrency(inv.igst)}</strong></div>` : ''}
      ${cessVal > 0 ? `<div style="display:flex;justify-content:space-between;margin-bottom:4px;"><span>Cess:</span><strong>${formatINRCurrency(cessVal)}</strong></div>` : ''}
      ${inv.roundOff !== 0 ? `<div style="display:flex;justify-content:space-between;margin-bottom:4px;"><span>Round Off:</span><strong>${formatINRCurrency(inv.roundOff)}</strong></div>` : ''}
      <div style="display:flex;justify-content:space-between;border-top:2px solid ${palette.accent};padding-top:6px;margin-top:6px;font-size:13px;font-weight:800;color:${palette.accent};">
        <span>GRAND TOTAL:</span>
        <span>${formatINRCurrency(inv.grandTotal)}</span>
      </div>
      <div style="display:flex;justify-content:space-between;margin-top:4px;font-size:10px;color:#475569;">
        <span>Received: ${formatINRCurrency(inv.amountReceived)}</span>
        <span style="color:#DC2626;font-weight:700;">Balance: ${formatINRCurrency(inv.balanceDue)}</span>
      </div>
    </div>
  </div>

  <div style="border-top:1px solid #E2E8F0;border-bottom:1px solid #E2E8F0;padding:8px 0;margin-top:12px;">
    <span style="font-size:9.5px;font-weight:800;color:${palette.accent};text-transform:uppercase;">Amount in Words: </span>
    <span style="font-style:italic;color:#334155;">${escapeHtml(inv.amountInWords || '')}</span>
  </div>

  ${
    hsnSummaryRows
      ? `<div style="margin-top:10px;">
          <div style="font-size:9px;font-weight:800;color:${palette.accent};text-transform:uppercase;margin-bottom:4px;">HSN / SAC Tax Summary</div>
          <table style="margin-top:0;font-size:9.5px;">
            <thead>
              <tr>
                <th>HSN/SAC</th>
                <th style="text-align:right;">Rate</th>
                <th style="text-align:right;">Taxable</th>
                <th style="text-align:right;">CGST</th>
                <th style="text-align:right;">SGST/UT</th>
                <th style="text-align:right;">IGST</th>
                <th style="text-align:right;">Cess</th>
              </tr>
            </thead>
            <tbody>${hsnSummaryRows}</tbody>
          </table>
        </div>`
      : ''
  }

  <div style="display:flex;justify-content:space-between;align-items:flex-end;margin-top:14px;gap:16px;">
    <div style="max-width:58%;">
      <div style="font-size:9.5px;font-weight:800;color:${palette.accent};text-transform:uppercase;margin-bottom:3px;">Terms & Conditions</div>
      <div style="font-size:10px;color:#475569;white-space:pre-line;">${escapeHtml(termsText)}</div>
      ${inv.notes ? `<div style="font-size:9.5px;color:#64748B;margin-top:4px;">Note: ${escapeHtml(inv.notes)}</div>` : ''}
    </div>
    <div style="text-align:right;min-width:150px;">
      <div style="font-size:10.5px;font-weight:800;color:#12263A;">for ${escapeHtml(effBiz.name || 'Bazaar-Guru Business')}</div>
      ${sigSrc ? `<img src="${sigSrc}" style="max-height:46px;max-width:130px;object-fit:contain;margin:6px 0 4px auto;display:block;" />` : '<div style="height:36px;"></div>'}
      <div style="border-top:1px solid #94A3B8;padding-top:3px;font-size:9.5px;color:#475569;">Authorized Representative Sign/Seal</div>
    </div>
  </div>
</body>
</html>`.trim();
}

function buildSafePdfFilename(invoice: Invoice): string {
  const cleanType = String(invoice.type || 'Invoice').replace(/[^a-zA-Z0-9]+/g, '_');
  const cleanNum = String(invoice.invoiceNumber || invoice.id || 'doc').replace(/[^a-zA-Z0-9_-]+/g, '_');
  return `${cleanType}_${cleanNum}.pdf`;
}

/**
 * Generates a PDF and persists it inside Expo FileSystem.cacheDirectory so
 * Sharing.shareAsync never fails Android's "Not allowed to read file under given URL" check.
 */
export async function generateInvoicePdfFile(params: {
  invoice: Invoice;
  party?: Party | null;
  business: BusinessProfile;
  bankAccounts?: BankAccount[];
  theme?: InvoiceTheme;
  copyMark?: InvoiceCopyMark;
}): Promise<{ uri: string; fileName: string; numberOfPages: number }> {
  const html = renderMobileInvoiceHtml(params);
  const fileName = buildSafePdfFilename(params.invoice);
  const printed = await Print.printToFileAsync({ html, base64: true });

  if (printed.base64) {
    try {
      const uri = await writeExportFile({ filename: fileName, base64: printed.base64 });
      return { uri, fileName, numberOfPages: printed.numberOfPages || 1 };
    } catch {
      // fallback to printed.uri if writable cache failed
    }
  }

  const uri = await ensureReadableExportUri(printed.uri, fileName);
  return { uri, fileName, numberOfPages: printed.numberOfPages || 1 };
}

export async function shareInvoicePdfFile(uri: string, invoice: Invoice): Promise<void> {
  const safeUri = await ensureReadableExportUri(uri, buildSafePdfFilename(invoice));
  const shared = await shareSavedFile(safeUri, {
    mimeType: 'application/pdf',
    uti: 'com.adobe.pdf',
    dialogTitle: `Share ${invoice.type} #${invoice.invoiceNumber}`,
  });
  if (!shared) {
    throw new Error('Sharing is not available on this device.');
  }
}

export async function generateAndShareInvoicePdf(params: {
  invoice: Invoice;
  party?: Party | null;
  business: BusinessProfile;
  bankAccounts?: BankAccount[];
  theme?: InvoiceTheme;
  copyMark?: InvoiceCopyMark;
}): Promise<{ uri: string; fileName: string }> {
  const generated = await generateInvoicePdfFile(params);
  await shareInvoicePdfFile(generated.uri, params.invoice);
  return { uri: generated.uri, fileName: generated.fileName };
}

export async function printInvoiceDocument(params: {
  invoice: Invoice;
  party?: Party | null;
  business: BusinessProfile;
  bankAccounts?: BankAccount[];
  theme?: InvoiceTheme;
  copyMark?: InvoiceCopyMark;
}): Promise<void> {
  const html = renderMobileInvoiceHtml(params);
  await Print.printAsync({ html });
}
