import { describe, it } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import {
  hasConfiguredBankDetails,
  buildUpiPaymentUri,
  generateUpiQrDataUrl,
  resolveEffectiveBusinessProfile,
  InvoiceTheme,
} from '../src/utils/upiQr';
import { generateInvoicePDF } from '../src/utils/pdfGenerator';
import type { BusinessProfile, Invoice, Party } from '../src/types';

const baseBusiness: BusinessProfile = {
  name: 'D K INDIA RUBBER WORKS',
  gstin: '27GAXPS1531K1ZX',
  address: 'GALA NO 5 VASAI EAST PALGHAR',
  state: 'Maharashtra',
  phone: '918652329682',
  email: 'shrikant.sm14@gmail.com',
  bankName: '',
  bankAccount: '',
  bankIFSC: '',
  bankBranch: '',
  upiId: '',
};

const baseParty: Party = {
  id: 'party-1',
  name: 'ACROSIL PRODUCTS PVT LTD',
  phone: '9876543210',
  gstin: '27AALCA6238Q1ZY',
  billingAddress: 'MEGHDOOT BLDG MALAD EAST',
  shippingAddress: 'GODOWN 4 MALAD EAST',
  state: 'Maharashtra',
  outstandingBalance: 0,
  type: 'customer',
};

const baseInvoice: Invoice = {
  id: 'inv-1',
  invoiceNumber: '33',
  type: 'Tax Invoice',
  date: '2022-04-01',
  dueDate: '2022-04-01',
  partyId: 'party-1',
  partyType: 'customer',
  items: [
    {
      id: 'line-1',
      name: 'Rubber Products',
      hsnCode: '4016',
      qty: 1195,
      unit: 'NOS',
      unitPrice: 67.44,
      discount: 0,
      discountType: 'fixed',
      taxableValue: 80590.8,
      gstRate: 18,
      cgst: 7253.17,
      sgst: 7253.17,
      igst: 0,
      total: 95097.14,
    },
  ],
  subtotal: 80590.8,
  discount: 0,
  taxableAmount: 80590.8,
  cgst: 7253.17,
  sgst: 7253.17,
  igst: 0,
  cess: 0,
  roundOff: 0,
  grandTotal: 95097.14,
  amountInWords: 'Rupees Ninety Five Thousand Ninety Seven and Fourteen Paise Only',
  paymentMode: 'Bank Transfer',
  amountReceived: 0,
  balanceDue: 95097.14,
  paymentStatus: 'Unpaid',
  status: 'Active',
  auditTrail: [],
  createdAt: '2022-04-01T00:00:00Z',
  updatedAt: '2022-04-01T00:00:00Z',
};

describe('UPI QR & Invoice PDF Generation', () => {
  it('detects empty vs configured bank details cleanly', () => {
    assert.strictEqual(hasConfiguredBankDetails(baseBusiness), false);
    assert.strictEqual(
      hasConfiguredBankDetails({ ...baseBusiness, bankName: '   ', bankAccount: '  ' }),
      false
    );
    assert.strictEqual(
      hasConfiguredBankDetails({ ...baseBusiness, bankName: 'State Bank of India' }),
      true
    );
    assert.strictEqual(
      hasConfiguredBankDetails({ ...baseBusiness, bankIFSC: 'SBIN0001234' }),
      true
    );
  });

  it('builds UPI URI and offline PNG QR data URL when upiId is configured', async () => {
    assert.strictEqual(buildUpiPaymentUri(baseBusiness, baseInvoice), null);
    assert.strictEqual(await generateUpiQrDataUrl(null), null);

    const bizWithUpi: BusinessProfile = { ...baseBusiness, upiId: 'dkrubber@okaxis' };
    const uri = buildUpiPaymentUri(bizWithUpi, baseInvoice);
    assert.ok(uri && uri.startsWith('upi://pay?'));
    assert.ok(uri.includes('pa=dkrubber%40okaxis'));
    assert.ok(uri.includes('am=95097.14'));

    const qrDataUrl = await generateUpiQrDataUrl(uri);
    assert.ok(qrDataUrl && qrDataUrl.startsWith('data:image/png;base64,'));
  });

  it('generates PDF cleanly across all 6 themes with and without bank/UPI details', async () => {
    const bizWithUpiAndBank: BusinessProfile = {
      ...baseBusiness,
      bankName: 'State Bank of India',
      bankAccount: '12345678901',
      bankIFSC: 'SBIN0000123',
      bankBranch: 'Vasai East',
      upiId: 'dkrubber@okaxis',
    };
    const uri = buildUpiPaymentUri(bizWithUpiAndBank, baseInvoice);
    const qrDataUrl = await generateUpiQrDataUrl(uri);

    const themes: InvoiceTheme[] = ['classic', 'modern', 'bold', 'elegant', 'monochrome', 'compact'];
    for (const theme of themes) {
      await generateInvoicePDF(baseInvoice, baseBusiness, baseParty, theme, null);
      await generateInvoicePDF(baseInvoice, bizWithUpiAndBank, baseParty, theme, qrDataUrl);
    }

    // Fallback test: precomputedQrDataUrl = null must still generate QR when upiId is set on profile or bank account
    const resolved = resolveEffectiveBusinessProfile(baseBusiness, [
      {
        id: 'bank-1',
        businessId: 'biz-1',
        accountName: 'Primary Current',
        bankName: 'HDFC Bank',
        accountNumber: '9876543210',
        ifscCode: 'HDFC0000123',
        branchName: 'Andheri West',
        accountType: 'current',
        openingBalance: 0,
        openingBalanceDate: '2026-01-01',
        currentBalance: 0,
        upiId: 'dkrubber@okhdfcbank',
        isDefault: true,
        isActive: true,
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      },
    ]);
    assert.strictEqual(resolved.upiId, 'dkrubber@okhdfcbank');
    assert.strictEqual(resolved.bankName, 'HDFC Bank');
    await generateInvoicePDF(baseInvoice, resolved, baseParty, 'classic', null);

    // Clean up PDF artifacts written by jsPDF in Node cwd or public/ during test
    for (const dir of [process.cwd(), path.resolve(process.cwd(), 'public')]) {
      for (const fileName of ['TaxInvoice_33.pdf', 'Receipt_33.pdf']) {
        const candidate = path.resolve(dir, fileName);
        if (fs.existsSync(candidate)) {
          fs.unlinkSync(candidate);
        }
      }
    }
  });
});
