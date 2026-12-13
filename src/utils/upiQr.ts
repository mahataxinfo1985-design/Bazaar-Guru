import QRCode from 'qrcode';
import { BusinessProfile, Invoice } from '../types';

export type InvoiceTheme = 'classic' | 'modern' | 'compact' | 'elegant' | 'bold' | 'monochrome';

/**
 * Returns true only when the user has entered at least one real bank account field.
 */
export function hasConfiguredBankDetails(business: BusinessProfile): boolean {
  return Boolean(
    business.bankName?.trim() ||
      business.bankAccount?.trim() ||
      business.bankIFSC?.trim() ||
      business.bankBranch?.trim()
  );
}

/**
 * Builds a standard NPCI UPI payment URI for the invoice when `business.upiId` is configured.
 */
export function buildUpiPaymentUri(business: BusinessProfile, invoice: Invoice): string | null {
  const pa = business.upiId?.trim();
  if (!pa) return null;

  const pn = (business.name || 'Merchant').trim();
  const rawAmt =
    invoice.balanceDue > 0 && invoice.balanceDue <= invoice.grandTotal
      ? invoice.balanceDue
      : invoice.grandTotal;
  const am = Number.isFinite(rawAmt) && rawAmt > 0 ? rawAmt.toFixed(2) : undefined;
  const tn = invoice.invoiceNumber ? `Invoice ${invoice.invoiceNumber}` : 'Invoice Payment';

  const params = new URLSearchParams({
    pa,
    pn,
    cu: 'INR',
    tn,
  });
  if (am) {
    params.set('am', am);
  }
  return `upi://pay?${params.toString()}`;
}

/**
 * Generates an embedded PNG Data URL for the UPI QR code (works offline & in jsPDF).
 */
export async function generateUpiQrDataUrl(upiUri: string | null): Promise<string | null> {
  if (!upiUri) return null;
  try {
    return await QRCode.toDataURL(upiUri, {
      width: 240,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#0f172a',
        light: '#ffffff',
      },
    });
  } catch {
    return null;
  }
}
