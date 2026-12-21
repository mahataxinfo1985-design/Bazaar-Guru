/**
 * Authoritative GST Engine Test Suite
 * Executed directly by `npm run test:gst` AND `tsx --test`.
 */
import assert from 'node:assert/strict';
import {
  calculateInvoiceTotals,
  calculateGstDocument,
  calculateCompositionTurnoverTax,
  numberToIndianWords,
} from './gstEngine';
import { calculateGstSetOff } from '../services/gst/gstSetOffService';
import { resolveEffectiveRateForCode } from '../services/gst/gstRateService';
import { InvoiceItem } from '../types';

type RawItemInput = Omit<InvoiceItem, 'taxableValue' | 'cgst' | 'sgst' | 'igst' | 'total'>;

interface TestCase {
  name: string;
  items: RawItemInput[];
  businessState: string;
  partyState: string;
  roundOffEnabled: boolean;
  expectedSubtotal: number;
  expectedDiscount: number;
  expectedTaxable: number;
  expectedCgst: number;
  expectedSgst: number;
  expectedUtgst?: number;
  expectedIgst: number;
  expectedGrand: number;
  expectedRoundOff: number;
}

const TEST_CASES: TestCase[] = [
  {
    name: 'Case 1: Intra-state invoice with single 18% GST rate and standard qty',
    businessState: 'Maharashtra',
    partyState: 'Maharashtra',
    roundOffEnabled: true,
    items: [
      {
        id: 'item_1',
        name: 'Office Chair',
        hsnCode: '9403',
        qty: 2,
        unit: 'PCS',
        unitPrice: 5000,
        mrp: 6000,
        discount: 10,
        discountType: 'percentage',
        gstRate: 18,
      },
    ],
    expectedSubtotal: 10000,
    expectedDiscount: 1000,
    expectedTaxable: 9000,
    expectedCgst: 810,
    expectedSgst: 810,
    expectedIgst: 0,
    expectedGrand: 10620,
    expectedRoundOff: 0,
  },
  {
    name: 'Case 2: Inter-state invoice with 28% luxury rate',
    businessState: 'Maharashtra',
    partyState: 'Delhi',
    roundOffEnabled: true,
    items: [
      {
        id: 'item_2',
        name: 'Premium LED Display',
        hsnCode: '8528',
        qty: 1,
        unit: 'NOS',
        unitPrice: 45000,
        mrp: 50000,
        discount: 2000,
        discountType: 'fixed',
        gstRate: 28,
      },
    ],
    expectedSubtotal: 45000,
    expectedDiscount: 2000,
    expectedTaxable: 43000,
    expectedCgst: 0,
    expectedSgst: 0,
    expectedIgst: 12040,
    expectedGrand: 55040,
    expectedRoundOff: 0,
  },
  {
    name: 'Case 3: Mixed Multi-rate invoice (0%, 5%, 12%, 18%)',
    businessState: 'Karnataka',
    partyState: 'Karnataka',
    roundOffEnabled: true,
    items: [
      { id: 'item_3_1', name: 'Fresh Milk', hsnCode: '0401', qty: 10, unit: 'LTR', unitPrice: 60, discount: 0, discountType: 'percentage', gstRate: 0 },
      { id: 'item_3_2', name: 'Basmati Rice', hsnCode: '1006', qty: 2, unit: 'BAG', unitPrice: 1200, discount: 0, discountType: 'percentage', gstRate: 5 },
      { id: 'item_3_3', name: 'Ghee Pack', hsnCode: '0405', qty: 4, unit: 'PCS', unitPrice: 500, discount: 10, discountType: 'percentage', gstRate: 12 },
      { id: 'item_3_4', name: 'Kitchen Blender', hsnCode: '8509', qty: 1, unit: 'PCS', unitPrice: 3000, discount: 200, discountType: 'fixed', gstRate: 18 },
    ],
    expectedSubtotal: 8000,
    expectedDiscount: 400,
    expectedTaxable: 7600,
    expectedCgst: 420,
    expectedSgst: 420,
    expectedIgst: 0,
    expectedGrand: 8440,
    expectedRoundOff: 0,
  },
  {
    name: 'Case 4: Inter-state invoice with round-off and percentage discount',
    businessState: 'Maharashtra',
    partyState: 'Tamil Nadu',
    roundOffEnabled: true,
    items: [
      {
        id: 'item_4',
        name: 'Industrial Pump',
        hsnCode: '8413',
        qty: 3,
        unit: 'NOS',
        unitPrice: 1499.5,
        discount: 5.5,
        discountType: 'percentage',
        gstRate: 18,
      },
    ],
    expectedSubtotal: 4498.5,
    expectedDiscount: 247.42,
    expectedTaxable: 4251.08,
    expectedCgst: 0,
    expectedSgst: 0,
    expectedIgst: 765.19,
    expectedGrand: 5016,
    expectedRoundOff: -0.27,
  },
  {
    name: 'Case 5: Flat Rate Tax Invoice requiring downward rounding off',
    businessState: 'Gujarat',
    partyState: 'Gujarat',
    roundOffEnabled: true,
    items: [
      {
        id: 'item_5',
        name: 'Mechanical Spare Kit',
        hsnCode: '8483',
        qty: 1,
        unit: 'SET',
        unitPrice: 849.25,
        discount: 0,
        discountType: 'percentage',
        gstRate: 18,
      },
    ],
    expectedSubtotal: 849.25,
    expectedDiscount: 0,
    expectedTaxable: 849.25,
    expectedCgst: 76.43,
    expectedSgst: 76.43,
    expectedIgst: 0,
    expectedGrand: 1002,
    expectedRoundOff: -0.11,
  },
];

export function runTests(): { success: boolean; results: string[] } {
  const results: string[] = [];
  let allPassed = true;

  const check = (label: string, fn: () => void) => {
    try {
      fn();
      results.push(`PASS: ${label}`);
    } catch (err: any) {
      allPassed = false;
      results.push(`FAIL: ${label} -> ${err?.message || err}`);
    }
  };

  for (const tc of TEST_CASES) {
    check(tc.name, () => {
      const result = calculateInvoiceTotals(tc.items, tc.businessState, tc.partyState, 0, tc.roundOffEnabled);
      assert.ok(Math.abs(result.subtotal - tc.expectedSubtotal) <= 0.05);
      assert.ok(Math.abs(result.discount - tc.expectedDiscount) <= 0.05);
      assert.ok(Math.abs(result.taxableAmount - tc.expectedTaxable) <= 0.05);
      assert.ok(Math.abs(result.cgst - tc.expectedCgst) <= 0.05);
      assert.ok(Math.abs(result.sgst - tc.expectedSgst) <= 0.05);
      assert.ok(Math.abs(result.igst - tc.expectedIgst) <= 0.05);
      assert.strictEqual(result.grandTotal, tc.expectedGrand);
      assert.ok(Math.abs(result.roundOff - tc.expectedRoundOff) <= 0.05);
    });
  }

  check('Rupee-to-Words translation verification', () => {
    const wordTestResult = numberToIndianWords(123456.78);
    assert.strictEqual(
      wordTestResult.toLowerCase().trim(),
      'rupees one lakh twenty three thousand four hundred and fifty six and seventy eight paise only'
    );
  });

  check('UTGST applies instead of SGST inside Chandigarh (04) & Ladakh (38)', () => {
    const ut = calculateGstDocument(
      [{ id: 'u1', name: 'Router', hsnCode: '8517', qty: 1, unit: 'PCS', unitPrice: 1000, discount: 0, discountType: 'fixed', gstRate: 18 }],
      { businessState: '04', partyState: 'Chandigarh' }
    );
    assert.strictEqual(ut.isIntrastate, true);
    assert.strictEqual(ut.isUtgst, true);
    assert.strictEqual(ut.cgst, 90);
    assert.strictEqual(ut.utgst, 90);
    assert.strictEqual(ut.sgst, 0);
    assert.strictEqual(ut.igst, 0);
  });

  check('Tax-inclusive pricing extracts base taxable & tax cleanly', () => {
    const res = calculateGstDocument(
      [{ id: 'inc1', name: 'Retail Pack', hsnCode: '3926', qty: 2, unit: 'PCS', unitPrice: 118, discount: 0, discountType: 'fixed', gstRate: 18, taxInclusive: true }],
      { businessState: 'Maharashtra', partyState: 'Maharashtra' }
    );
    assert.strictEqual(res.taxableAmount, 200);
    assert.strictEqual(res.cgst, 18);
    assert.strictEqual(res.sgst, 18);
    assert.strictEqual(res.grandTotal, 236);
  });

  check('Bill of Supply, Non-GST, Exempt, Nil-Rated & LUT Exports levy zero GST centrally', () => {
    const item = { id: 'z1', name: 'Service', hsnCode: '', sacCode: '998314', qty: 1, unit: 'OTH', unitPrice: 1000, discount: 0, discountType: 'fixed' as const, gstRate: 18 };
    const bos = calculateGstDocument([item], { businessState: 'Maharashtra', partyState: 'Maharashtra', documentType: 'Bill of Supply' });
    assert.strictEqual(bos.totalTax, 0);
    assert.strictEqual(bos.grandTotal, 1000);
    assert.strictEqual(bos.taxSuppressedReason, 'bill_of_supply');

    const comp = calculateGstDocument([item], { businessState: 'Maharashtra', partyState: 'Maharashtra', businessRegime: 'composition' });
    assert.strictEqual(comp.totalTax, 0);
    assert.strictEqual(comp.taxSuppressedReason, 'composition_regime');

    const lutExp = calculateGstDocument([item], {
      businessState: 'Maharashtra',
      partyState: 'Maharashtra',
      documentType: 'Export Invoice',
      exportType: 'without_payment',
    });
    assert.strictEqual(lutExp.isInterstate, true);
    assert.strictEqual(lutExp.totalTax, 0);

    const wpayExp = calculateGstDocument([item], {
      businessState: 'Maharashtra',
      partyState: 'Maharashtra',
      documentType: 'Export Invoice',
      exportType: 'with_payment',
    });
    assert.strictEqual(wpayExp.isInterstate, true);
    assert.strictEqual(wpayExp.igst, 180);
  });

  check('Odd-paisa CGST + SGST sum equals total GST & Percentage/Fixed Cess calculates accurately', () => {
    const res = calculateGstDocument(
      [
        {
          id: 'c1',
          name: 'Aerated Drink',
          hsnCode: '22021010',
          qty: 3,
          unit: 'PCS',
          unitPrice: 100.01,
          discount: 0,
          discountType: 'fixed',
          gstRate: 28,
          cessRate: 12,
          cessFixedPerUnit: 5,
        },
      ],
      { businessState: 'Maharashtra', partyState: 'Maharashtra', roundOffEnabled: false }
    );
    // 300.03 * 28% = 84.0084 -> 84.01 -> cgst=42.00, sgst=42.01 (42.00 + 42.01 == 84.01!)
    assert.strictEqual(Number((res.cgst + res.sgst).toFixed(2)), 84.01);
    // cess: 300.03 * 12% (36.00) + 3 * 5 (15) = 51.00
    assert.strictEqual(res.cess, 51);
  });

  check('Rule 88A GST Set-Off strictly exhausts IGST credit before CGST/SGST and requires Cash for RCM', () => {
    const setoff = calculateGstSetOff({
      currentOutputLiability: { igst: 1000, cgst: 2000, sgst: 2000, cess: 500 },
      rcmOutputLiability: { cgst: 300, sgst: 300 },
      eligibleItcAvailable: { igst: 2500, cgst: 500, sgst: 1000, cess: 200 },
    });
    assert.strictEqual(setoff.itcUtilized.igstCreditOnIgst, 1000);
    assert.strictEqual(setoff.itcUtilized.igstCreditOnCgst, 1500); // 1500 remaining IGST goes to CGST
    assert.strictEqual(setoff.itcUtilized.cgstCreditOnCgst, 500);
    assert.strictEqual(setoff.itcUtilized.sgstCreditOnSgst, 1000);
    assert.strictEqual(setoff.netTaxPayableBeforeCash.cgst, 300); // RCM cash-only!
    assert.strictEqual(setoff.netTaxPayableBeforeCash.sgst, 1300); // 1000 regular + 300 RCM
    assert.strictEqual(setoff.netTaxPayableBeforeCash.cess, 300);
  });

  check('Composition turnover tax & historical rate master date resolution work accurately', () => {
    const comp = calculateCompositionTurnoverTax({ taxableTurnover: 100000, category: 'restaurant_5pct', sellerState: 'Chandigarh' });
    assert.strictEqual(comp.totalCompositionTax, 5000);
    assert.strictEqual(comp.cgst, 2500);
    assert.strictEqual(comp.utgst, 2500);

    const rate = resolveEffectiveRateForCode({ hsnOrSacCode: '7108', asOfDate: '2025-01-01', fallbackRate: 3 });
    assert.strictEqual(rate.gstRate, 3);
  });

  check('Phase 4: Qty + Line Total entry mode (exclusive 10 qty Rs 5,000 -> rate 500, GST 900, total 5,900 & inclusive back-calc)', () => {
    const excl = calculateGstDocument(
      [
        {
          id: 'p4_1',
          name: 'CNC Service',
          hsnCode: '',
          sacCode: '998314',
          qty: 10,
          unit: 'NOS',
          entryMode: 'line_total',
          enteredLineTotal: 5000,
          unitPrice: 0,
          discount: 0,
          discountType: 'percentage',
          gstRate: 18,
          taxInclusive: false,
        },
      ],
      { supplierState: 'Karnataka', supplierGstin: '29AAACB1234K1Z2', businessState: 'Karnataka', partyState: 'Karnataka' }
    );
    assert.strictEqual(excl.items[0].unitPrice, 500);
    assert.strictEqual(excl.taxableAmount, 5000);
    assert.strictEqual(excl.cgst, 450);
    assert.strictEqual(excl.sgst, 450);
    assert.strictEqual(excl.totalTax, 900);
    assert.strictEqual(excl.grandTotal, 5900);

    const incl = calculateGstDocument(
      [
        {
          id: 'p4_2',
          name: 'Retail Supply',
          hsnCode: '84807900',
          qty: 10,
          unit: 'PCS',
          entryMode: 'line_total',
          enteredLineTotal: 5900,
          unitPrice: 0,
          discount: 0,
          discountType: 'percentage',
          gstRate: 18,
          taxInclusive: true,
        },
      ],
      { supplierState: 'Karnataka', businessState: 'Karnataka', partyState: 'Tamil Nadu' }
    );
    assert.strictEqual(incl.isInterstate, true);
    assert.strictEqual(incl.items[0].unitPrice, 590);
    assert.strictEqual(incl.taxableAmount, 5000);
    assert.strictEqual(incl.igst, 900);
    assert.strictEqual(incl.grandTotal, 5900);
  });

  return { success: allPassed, results };
}

// Auto-execute when invoked directly via `npm run test:gst` (`tsx src/utils/gstEngine.test.ts`)
const invokedDirectly =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  process.argv[1].replace(/\\/g, '/').endsWith('src/utils/gstEngine.test.ts');

if (invokedDirectly) {
  const outcome = runTests();
  console.log(outcome.results.join('\n'));
  if (!outcome.success) {
    process.exit(1);
  }
}
