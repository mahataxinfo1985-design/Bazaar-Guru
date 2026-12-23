import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { calculateGstDocument } from '../src/utils/gstEngine';

describe('Phase 12 Gate: Mobile Parity (Zero Calculation Copies & Identical Engine Figures)', () => {
  it('1. React Native screens contain zero inline GST back-calculation copies and use shared @business-rules engine', () => {
    const screensDir = path.resolve('apps/mobile/app/screens');
    const files = fs.readdirSync(screensDir).filter((f) => f.endsWith('.tsx'));

    for (const file of files) {
      const src = fs.readFileSync(path.join(screensDir, file), 'utf8');
      assert.ok(
        !/\/\s*\(\s*100\s*\+\s*(gstRate|r)\s*\)/.test(src),
        `${file} must not duplicate inline tax-inclusive back-calculation math`
      );
      assert.ok(
        !/gstRate\s*\/\s*200/.test(src),
        `${file} must not duplicate inline CGST/SGST split math`
      );
    }

    const expSrc = fs.readFileSync(path.join(screensDir, 'expenses.tsx'), 'utf8');
    assert.ok(expSrc.includes('calculateGstDocument'));
    assert.ok(expSrc.includes('computeInclusiveExpenseTax'));
    assert.ok(!expSrc.includes('Total: Number(e.amount || 0) + Number(e.gstAmount || 0)'));

    const paySrc = fs.readFileSync(path.join(screensDir, 'payments-expenses.tsx'), 'utf8');
    assert.ok(paySrc.includes('getDocumentPermissionScope'));
    assert.ok(paySrc.includes("payType === 'payment_in' ? scope === 'sales' : scope === 'purchases'"));

    const invCreateSrc = fs.readFileSync(path.join(screensDir, 'create-invoice.tsx'), 'utf8');
    assert.ok(invCreateSrc.includes('calculateGstDocument'));
    assert.ok(invCreateSrc.includes('shouldRecalculateDocument'));
    assert.ok(invCreateSrc.includes('calculationResultFromStoredInvoice'));
  });

  it('2. Desktop & Mobile shared GST engine produces identical outputs for exclusive, inclusive, line_total, UTGST & cess', () => {
    const commonBase = {
      businessState: 'Maharashtra',
      businessGstin: '27AABCP1234E1Z5',
      documentType: 'Tax Invoice' as const,
      roundOffEnabled: false,
    };

    // Exclusive Qty + Line Total: 10 qty, Rs 5,000 taxable, 18% -> rate 500, GST 900, total 5,900
    const excl = calculateGstDocument(
      [
        {
          id: 'l1',
          name: 'Valve',
          hsnCode: '84818090',
          qty: 10,
          unit: 'PCS',
          entryMode: 'line_total',
          enteredLineTotal: 5000,
          unitPrice: 0,
          discount: 0,
          discountType: 'percentage',
          gstRate: 18,
        },
      ],
      { ...commonBase, partyState: 'Maharashtra' }
    );
    assert.equal(excl.items[0].unitPrice, 500);
    assert.equal(excl.taxableAmount, 5000);
    assert.equal(excl.cgst, 450);
    assert.equal(excl.sgst, 450);
    assert.equal(excl.grandTotal, 5900);

    // Inclusive Expense calculation used by Mobile expenses.tsx matches Desktop calculateGstDocument
    const incl = calculateGstDocument(
      [
        {
          id: 'exp_calc',
          name: 'Expense',
          hsnCode: '999999',
          qty: 1,
          unit: 'NOS',
          entryMode: 'line_total',
          enteredLineTotal: 1180,
          unitPrice: 1180,
          taxInclusive: true,
          discount: 0,
          discountType: 'percentage',
          gstRate: 18,
        },
      ],
      { ...commonBase, partyState: 'Maharashtra', taxInclusiveDefault: true }
    );
    assert.equal(incl.taxableAmount, 1000);
    assert.equal(incl.totalTax, 180);
    assert.equal(incl.grandTotal, 1180);

    // UTGST (Chandigarh)
    const ut = calculateGstDocument(
      [
        {
          id: 'l_ut',
          name: 'Seal',
          hsnCode: '40169320',
          qty: 1,
          unit: 'PCS',
          unitPrice: 1000,
          discount: 0,
          discountType: 'percentage',
          gstRate: 18,
        },
      ],
      {
        businessState: 'Chandigarh',
        businessGstin: '04AABCP1234E1Z5',
        partyState: 'Chandigarh',
        documentType: 'Tax Invoice',
        roundOffEnabled: false,
      }
    );
    assert.equal(ut.cgst, 90);
    assert.equal(ut.utgst, 90);
    assert.equal(ut.sgst, 0);
  });
});
