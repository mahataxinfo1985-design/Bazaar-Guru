import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import {
  buildUpiPaymentUri,
  formatINRCurrency,
  hasConfiguredBankDetails,
  resolveEffectiveBusinessProfile,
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
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" style="background:#FFFFFF;padding:4px;border:1px solid #E8DFCF;border-radius:6px;">${rects}</svg>`;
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

const THEME_ACCENTS: Record<InvoiceTheme, { headerBg: string; headerFg: string; accent: string }> = {
  classic: { headerBg: '#1E40AF', headerFg: '#FFFFFF', accent: '#1E40AF' },
  modern: { headerBg: '#0F766E', headerFg: '#FFFFFF', accent: '#0F766E' },
  compact: { headerBg: '#12263A', headerFg: '#FFFFFF', accent: '#E0771A' },
  elegant: { headerBg: '#312E81', headerFg: '#FFFFFF', accent: '#4338CA' },
  bold: { headerBg: '#C2410C', headerFg: '#FFFFFF', accent: '#E0771A' },
  monochrome: { headerBg: '#111827', headerFg: '#FFFFFF', accent: '#111827' },
};

export function renderMobileInvoiceHtml(params: {
  invoice: Invoice;
  party?: Party | null;
  business: BusinessProfile;
  bankAccounts?: BankAccount[];
  theme?: InvoiceTheme;
}): string {
  const themeKey: InvoiceTheme = params.theme || 'classic';
  const palette = THEME_ACCENTS[themeKey] || THEME_ACCENTS.classic;
  const effBiz = resolveEffectiveBusinessProfile(params.business, params.bankAccounts || []);
  const showBank = hasConfiguredBankDetails(effBiz);
  const upiUri = buildUpiPaymentUri(effBiz, params.invoice);
  const qrSvg = buildUpiQrSvg(upiUri, 96);

  const inv = params.invoice;
  const rowsHtml = (inv.items || [])
    .map(
      (line, idx) => `
      <tr>
        <td style="padding:7px 8px;border-bottom:1px solid #E8DFCF;">${idx + 1}</td>
        <td style="padding:7px 8px;border-bottom:1px solid #E8DFCF;">
          <div style="font-weight:600;color:#12263A;">${escapeHtml(line.name)}</div>
          <div style="font-size:10px;color:#3E5368;">${line.itemType === 'service' ? 'SAC' : 'HSN'}: ${escapeHtml(
            line.itemType === 'service' ? line.sacCode || line.hsnCode : line.hsnCode
          )}</div>
        </td>
        <td style="padding:7px 8px;border-bottom:1px solid #E8DFCF;text-align:right;">${line.qty} ${escapeHtml(line.unit)}</td>
        <td style="padding:7px 8px;border-bottom:1px solid #E8DFCF;text-align:right;">${formatINRCurrency((line as { rate?: number }).rate ?? line.unitPrice)}</td>
        <td style="padding:7px 8px;border-bottom:1px solid #E8DFCF;text-align:right;">${line.gstRate}%</td>
        <td style="padding:7px 8px;border-bottom:1px solid #E8DFCF;text-align:right;font-weight:600;">${formatINRCurrency(line.total)}</td>
      </tr>`
    )
    .join('');

  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #12263A; margin: 0; padding: 20px; background: #FFFFFF; font-size: 12px; }
    .header { background: ${palette.headerBg}; color: ${palette.headerFg}; padding: 18px 20px; border-radius: 10px; display: flex; justify-content: space-between; align-items: flex-start; }
    .box { border: 1px solid #E8DFCF; border-radius: 8px; padding: 12px; background: #FFFBF3; }
    .grid { display: flex; gap: 12px; margin-top: 14px; }
    table { width: 100%; border-collapse: collapse; margin-top: 14px; }
    th { background: #FFFBF3; color: #3E5368; font-size: 11px; text-transform: uppercase; padding: 8px; text-align: left; border-bottom: 2px solid ${palette.accent}; }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <div style="font-size:18px;font-weight:800;">${escapeHtml(effBiz.name || 'Bazaar-Guru Business')}</div>
      ${effBiz.gstin ? `<div style="font-size:11px;margin-top:2px;">GSTIN: ${escapeHtml(effBiz.gstin)}</div>` : ''}
      ${effBiz.address ? `<div style="font-size:11px;margin-top:2px;max-width:320px;">${escapeHtml(effBiz.address)}</div>` : ''}
      ${effBiz.phone || effBiz.email ? `<div style="font-size:11px;margin-top:2px;">${escapeHtml([effBiz.phone, effBiz.email].filter(Boolean).join(' • '))}</div>` : ''}
    </div>
    <div style="text-align:right;">
      <div style="font-size:16px;font-weight:800;">${escapeHtml(inv.type.toUpperCase())}</div>
      <div style="font-size:13px;font-weight:700;margin-top:4px;">#${escapeHtml(inv.invoiceNumber)}</div>
      <div style="font-size:11px;margin-top:2px;">Date: ${escapeHtml(inv.date)}</div>
      ${inv.dueDate ? `<div style="font-size:11px;">Due: ${escapeHtml(inv.dueDate)}</div>` : ''}
    </div>
  </div>

  <div class="grid">
    <div class="box" style="flex:1;">
      <div style="font-size:10px;font-weight:700;color:${palette.accent};text-transform:uppercase;">Bill To</div>
      <div style="font-size:13px;font-weight:700;margin-top:3px;">${escapeHtml(params.party?.name || 'Walk-in Customer')}</div>
      ${params.party?.gstin ? `<div style="font-size:11px;">GSTIN: ${escapeHtml(params.party.gstin)}</div>` : ''}
      ${params.party?.billingAddress ? `<div style="font-size:11px;color:#3E5368;">${escapeHtml(params.party.billingAddress)}</div>` : ''}
      ${params.party?.state ? `<div style="font-size:11px;color:#3E5368;">State: ${escapeHtml(params.party.state)}</div>` : ''}
    </div>
  </div>

  <table>
    <thead>
      <tr>
        <th style="width:28px;">#</th>
        <th>Item & HSN/SAC</th>
        <th style="text-align:right;">Qty</th>
        <th style="text-align:right;">Rate</th>
        <th style="text-align:right;">GST</th>
        <th style="text-align:right;">Total</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>

  <div class="grid" style="align-items:flex-start;">
    <div style="flex:1.2;">
      ${
        showBank
          ? `<div class="box" style="margin-bottom:10px;">
              <div style="font-size:10px;font-weight:700;color:${palette.accent};margin-bottom:4px;">BANK TRANSFER DETAILS</div>
              ${effBiz.bankName ? `<div>Bank: <strong>${escapeHtml(effBiz.bankName)}</strong></div>` : ''}
              ${effBiz.bankAccount ? `<div>A/C No: <strong>${escapeHtml(effBiz.bankAccount)}</strong></div>` : ''}
              ${effBiz.bankIFSC ? `<div>IFSC: <strong>${escapeHtml(effBiz.bankIFSC)}</strong></div>` : ''}
              ${effBiz.bankBranch ? `<div>Branch: <strong>${escapeHtml(effBiz.bankBranch)}</strong></div>` : ''}
            </div>`
          : ''
      }
      ${
        qrSvg
          ? `<div style="display:flex;align-items:center;gap:10px;border:1px solid #E8DFCF;border-radius:8px;padding:8px;background:#FFFFFF;">
              ${qrSvg}
              <div>
                <div style="font-size:11px;font-weight:700;color:#12263A;">Scan & Pay via UPI</div>
                <div style="font-size:10px;color:#3E5368;margin-top:2px;">${escapeHtml(effBiz.upiId)}</div>
                <div style="font-size:10px;color:${palette.accent};font-weight:700;margin-top:2px;">${formatINRCurrency(inv.balanceDue > 0 ? inv.balanceDue : inv.grandTotal)}</div>
              </div>
            </div>`
          : ''
      }
    </div>

    <div class="box" style="flex:1;">
      <div style="display:flex;justify-content:space-between;margin-bottom:4px;"><span>Taxable Value</span><span>${formatINRCurrency(inv.taxableAmount)}</span></div>
      ${inv.cgst > 0 ? `<div style="display:flex;justify-content:space-between;margin-bottom:4px;"><span>CGST</span><span>${formatINRCurrency(inv.cgst)}</span></div>` : ''}
      ${inv.sgst > 0 ? `<div style="display:flex;justify-content:space-between;margin-bottom:4px;"><span>SGST</span><span>${formatINRCurrency(inv.sgst)}</span></div>` : ''}
      ${inv.igst > 0 ? `<div style="display:flex;justify-content:space-between;margin-bottom:4px;"><span>IGST</span><span>${formatINRCurrency(inv.igst)}</span></div>` : ''}
      <div style="display:flex;justify-content:space-between;margin-bottom:4px;"><span>Round Off</span><span>${formatINRCurrency(inv.roundOff)}</span></div>
      <div style="display:flex;justify-content:space-between;border-top:2px solid ${palette.accent};padding-top:6px;margin-top:6px;font-size:14px;font-weight:800;color:${palette.accent};">
        <span>Grand Total</span>
        <span>${formatINRCurrency(inv.grandTotal)}</span>
      </div>
      <div style="font-size:10px;color:#3E5368;margin-top:6px;">${escapeHtml(inv.amountInWords)}</div>
    </div>
  </div>
</body>
</html>`.trim();
}

export async function generateAndShareInvoicePdf(params: {
  invoice: Invoice;
  party?: Party | null;
  business: BusinessProfile;
  bankAccounts?: BankAccount[];
  theme?: InvoiceTheme;
}): Promise<{ uri: string }> {
  const html = renderMobileInvoiceHtml(params);
  const { uri } = await Print.printToFileAsync({ html });
  const canShare = await Sharing.isAvailableAsync();
  if (canShare) {
    await Sharing.shareAsync(uri, {
      mimeType: 'application/pdf',
      dialogTitle: `Share ${params.invoice.type} #${params.invoice.invoiceNumber}`,
    });
  }
  return { uri };
}
