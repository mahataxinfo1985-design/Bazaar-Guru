import QRCode from 'qrcode';
import { BusinessProfile, Invoice } from '../types';
import type { BankAccount } from '../types/banking';

export type InvoiceTheme = 'classic' | 'modern' | 'compact' | 'elegant' | 'bold' | 'monochrome';

/**
 * Resolves effective BusinessProfile bank/UPI fields by falling back to the
 * default (or first active) BankAccount whenever primary profile fields are blank.
 */
export function resolveEffectiveBusinessProfile(
  business: BusinessProfile,
  bankAccounts: BankAccount[] = []
): BusinessProfile {
  const activeAccounts = (bankAccounts || []).filter((b) => b && b.isActive !== false);
  const upiAccount =
    activeAccounts.find((b) => b.isDefault && b.upiId?.trim()) ||
    activeAccounts.find((b) => b.upiId?.trim());
  const defaultAccount =
    activeAccounts.find((b) => b.isDefault) ||
    upiAccount ||
    activeAccounts[0];

  const resolvedUpi = business.upiId?.trim() || upiAccount?.upiId?.trim() || '';
  if (!defaultAccount && !resolvedUpi) {
    return business;
  }

  return {
    ...business,
    bankName: business.bankName?.trim() ? business.bankName : defaultAccount?.bankName || '',
    bankAccount: business.bankAccount?.trim() ? business.bankAccount : defaultAccount?.accountNumber || '',
    bankIFSC: business.bankIFSC?.trim() ? business.bankIFSC : defaultAccount?.ifscCode || '',
    bankBranch: business.bankBranch?.trim() ? business.bankBranch : defaultAccount?.branchName || '',
    upiId: resolvedUpi || business.upiId,
  };
}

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
  const qrModule: any = QRCode as any;
  const toDataURL = qrModule?.toDataURL || qrModule?.default?.toDataURL;
  const toCanvas = qrModule?.toCanvas || qrModule?.default?.toCanvas;

  const opts = {
    width: 240,
    margin: 1,
    errorCorrectionLevel: 'M' as const,
    color: {
      dark: '#0f172a',
      light: '#ffffff',
    },
  };

  try {
    if (typeof toDataURL === 'function') {
      const url = await toDataURL(upiUri, opts);
      if (url && typeof url === 'string' && url.startsWith('data:image/')) {
        return url;
      }
    }
  } catch (err) {
    console.warn('UPI QR toDataURL failed, trying canvas fallback:', err);
  }

  try {
    if (typeof document !== 'undefined' && typeof toCanvas === 'function') {
      const canvas = document.createElement('canvas');
      await toCanvas(canvas, upiUri, opts);
      return canvas.toDataURL('image/png');
    }
  } catch (err) {
    console.warn('UPI QR canvas generation failed:', err);
  }

  return null;
}
