import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  generateBalanceSheet,
  generateProfitAndLoss,
  generateTrialBalance,
  generateGeneralLedger,
} from '../src/services/accounting/financialReports';
import { generateDefaultAccounts } from '../src/services/accounting/chartOfAccounts';
import { Account, JournalEntry } from '../src/types/accounting';

function makeJe(
  id: string,
  entryNumber: string,
  date: string,
  sourceType: JournalEntry['sourceType'],
  lines: Array<{ acc: Account; dr?: number; cr?: number; desc?: string }>
): JournalEntry {
  const mapped = lines.map((l, idx) => ({
    id: `${id}_${idx}`,
    entryId: id,
    accountId: l.acc.id,
    accountCode: l.acc.code,
    accountName: l.acc.name,
    description: l.desc || entryNumber,
    debit: l.dr || 0,
    credit: l.cr || 0,
  }));
  const totalDebit = mapped.reduce((s, l) => s + l.debit, 0);
  const totalCredit = mapped.reduce((s, l) => s + l.credit, 0);
  return {
    id,
    entryNumber,
    date,
    sourceType,
    sourceId: id,
    narration: entryNumber,
    totalDebit,
    totalCredit,
    status: 'posted',
    createdAt: `${date}T00:00:00Z`,
    lines: mapped,
  };
}

describe('Phase 10 Gate: Financial Reports from Ledger Entries, Drill-Down & Unbalanced Source Diagnostics', () => {
  const baseAccounts = generateDefaultAccounts('biz_p10');
  const find = (code: string) => baseAccounts.find((a) => a.code === code)!;
  // Add a custom non-standard asset account to verify it is NEVER silently dropped from the Balance Sheet
  const customDepositAcc: Account = {
    id: 'acc_custom_dep',
    businessId: 'biz_p10',
    code: '1950',
    name: 'Security Deposit - Warehouse',
    type: 'asset',
    subtype: 'other_current_assets' as any,
    openingBalance: 0,
    openingBalanceType: 'debit',
    currentBalance: 0,
    isSystem: false,
    isActive: true,
    createdAt: '2026-04-01T00:00:00Z',
  };
  const accounts = [...baseAccounts, customDepositAcc];

  // Hand-checked dataset:
  // 2026-04-01: Owner capital ₹100,000 -> Dr Bank (1020) 100,000 / Cr Capital (3010) 100,000
  // 2026-04-02: Security deposit ₹15,000 -> Dr Deposit (1950) 15,000 / Cr Bank (1020) 15,000
  // 2026-04-05: Credit purchase ₹20,000 + ₹3,600 Input CGST/SGST -> Dr Purchases (5020) 20,000, Dr In CGST 1,800, Dr In SGST 1,800 / Cr AP 23,600
  // 2026-04-10: Credit sale ₹30,000 + ₹5,400 Output CGST/SGST -> Dr AR 35,400 / Cr Sales 30,000, Cr Out CGST 2,700, Cr Out SGST 2,700
  // 2026-04-12: Rent expense ₹5,000 paid by Bank -> Dr Rent (6010) 5,000 / Cr Bank 5,000
  // 2026-04-15: Owner drawings ₹10,000 -> Dr Drawings (3020) 10,000 / Cr Bank 10,000
  // 2026-04-18: Draft journal (MUST BE EXCLUDED from P&L and Balance Sheet!)
  const journals: JournalEntry[] = [
    makeJe('je1', 'JE-CAP', '2026-04-01', 'manual', [
      { acc: find('1020'), dr: 100000 },
      { acc: find('3010'), cr: 100000 },
    ]),
    makeJe('je2', 'JE-DEP', '2026-04-02', 'manual', [
      { acc: customDepositAcc, dr: 15000 },
      { acc: find('1020'), cr: 15000 },
    ]),
    makeJe('je3', 'JE-PUR', '2026-04-05', 'purchase_invoice', [
      { acc: find('5020'), dr: 20000 },
      { acc: find('1510'), dr: 1800 },
      { acc: find('1520'), dr: 1800 },
      { acc: find('2010'), cr: 23600 },
    ]),
    makeJe('je4', 'JE-SAL', '2026-04-10', 'sales_invoice', [
      { acc: find('1200'), dr: 35400 },
      { acc: find('4010'), cr: 30000 },
      { acc: find('2210'), cr: 2700 },
      { acc: find('2220'), cr: 2700 },
    ]),
    makeJe('je5', 'JE-RNT', '2026-04-12', 'expense', [
      { acc: find('6010'), dr: 5000 },
      { acc: find('1020'), cr: 5000 },
    ]),
    makeJe('je6', 'JE-DRW', '2026-04-15', 'manual', [
      { acc: find('3020'), dr: 10000 },
      { acc: find('1020'), cr: 10000 },
    ]),
    {
      ...makeJe('je_draft', 'JE-DRAFT', '2026-04-18', 'manual', [
        { acc: find('1020'), dr: 99999 },
        { acc: find('4010'), cr: 99999 },
      ]),
      status: 'draft',
    },
  ];

  it('1. Hand-checked P&L and Balance Sheet reconcile for EVERY as-of date (including custom asset & Drawings sign fix)', () => {
    // Full-period hand check (2026-04-30):
    // Revenue: 30,000 | COGS (Purchases): 20,000 | Gross Profit: 10,000 | OpEx (Rent): 5,000 | Net Profit: 5,000
    const pnl = generateProfitAndLoss(accounts, journals, '2026-04-01', '2026-04-30');
    assert.equal(pnl.totalRevenue, 30000);
    assert.equal(pnl.costOfGoodsSold, 20000);
    assert.equal(pnl.grossProfit, 10000);
    assert.equal(pnl.totalOperatingExpenses, 5000);
    assert.equal(pnl.netProfit, 5000);
    // Drill-down IDs populated
    assert.ok(pnl.revenueLines.every((l) => Boolean(l.accountId && l.accountCode)));
    assert.ok(pnl.expenseLines.every((l) => Boolean(l.accountId && l.accountCode)));

    // Balance Sheet as of 2026-04-30:
    // Assets: Bank 70,000 + AR 35,400 + Deposit 15,000 + In GST 3,600 = 124,000
    // Liabilities: AP 23,600 + Out GST 5,400 = 29,000
    // Equity: Capital 100,000 + Drawings (-10,000) + Net Profit 5,000 = 95,000
    // Liab + Equity = 29,000 + 95,000 = 124,000 == Assets!
    for (const asOf of ['2026-04-01', '2026-04-02', '2026-04-05', '2026-04-10', '2026-04-12', '2026-04-15', '2026-04-30']) {
      const bs = generateBalanceSheet(accounts, journals, asOf);
      assert.equal(bs.isBalanced, true, `Balance Sheet must balance on ${asOf} (diff ${bs.difference})`);
      assert.equal(bs.assets.totalAssets, bs.totalLiabilitiesAndEquity);
    }

    const bsFinal = generateBalanceSheet(accounts, journals, '2026-04-30');
    assert.equal(bsFinal.assets.totalAssets, 124000);
    assert.equal(bsFinal.liabilities.totalLiabilities, 29000);
    assert.equal(bsFinal.equity.drawings.total, -10000);
    assert.equal(bsFinal.equity.totalEquity, 95000);
    assert.ok(
      bsFinal.assets.otherCurrentAssets.lines.some((l) => l.accountId === 'acc_custom_dep' && l.amount === 15000),
      'Custom asset account 1950 must appear in Balance Sheet'
    );

    // Drill-down to General Ledger for Bank (1020) matches Balance Sheet cash & bank line exactly!
    const bankLine = bsFinal.assets.cashAndBank.lines.find((l) => l.accountCode === '1020')!;
    assert.ok(bankLine.accountId);
    const glBank = generateGeneralLedger(accounts.find((a) => a.id === bankLine.accountId)!, journals, '2026-04-01', '2026-04-30');
    assert.equal(glBank.closingBalance, bankLine.amount);
    assert.equal(glBank.transactions.length, 4);

    // Trial Balance agrees cleanly
    const tb = generateTrialBalance(accounts, journals, '2026-04-01', '2026-04-30');
    assert.equal(tb.isBalanced, true);
    assert.equal(tb.totalDebit, tb.totalCredit);
  });

  it('2. Never forces a balancing figure: reports exact unbalanced journal & orphan account sources', () => {
    const brokenJournal: JournalEntry = {
      id: 'je_bad_1',
      entryNumber: 'JE-BAD-99',
      date: '2026-04-20',
      sourceType: 'manual',
      sourceId: 'src_bad',
      narration: 'Imported corrupted journal',
      totalDebit: 5000,
      totalCredit: 4200,
      status: 'posted',
      createdAt: '2026-04-20T00:00:00Z',
      lines: [
        { id: 'bl1', entryId: 'je_bad_1', accountId: find('1020').id, accountCode: '1020', accountName: 'Bank', debit: 5000, credit: 0 },
        { id: 'bl2', entryId: 'je_bad_1', accountId: find('4010').id, accountCode: '4010', accountName: 'Sales', debit: 0, credit: 4200 },
      ],
    };
    const orphanJournal: JournalEntry = {
      id: 'je_orp_1',
      entryNumber: 'JE-ORPHAN-1',
      date: '2026-04-21',
      sourceType: 'manual',
      sourceId: 'src_orp',
      narration: 'Orphan account ref',
      totalDebit: 1000,
      totalCredit: 1000,
      status: 'posted',
      createdAt: '2026-04-21T00:00:00Z',
      lines: [
        { id: 'ol1', entryId: 'je_orp_1', accountId: 'acc_missing_xyz', accountCode: '9999', accountName: 'Missing', debit: 1000, credit: 0 },
        { id: 'ol2', entryId: 'je_orp_1', accountId: find('1020').id, accountCode: '1020', accountName: 'Bank', debit: 0, credit: 1000 },
      ],
    };

    const bs = generateBalanceSheet(accounts, [...journals, brokenJournal, orphanJournal], '2026-04-30');
    assert.equal(bs.isBalanced, false);
    // brokenJournal: Assets +5000 vs Equity +4200 (+800); orphanJournal: Assets -1000 vs dropped orphan (+0) (-1000) -> net |+800 - 1000| = 200
    assert.equal(bs.difference, 200);
    assert.ok(bs.unbalancedSources?.some((s) => s.reason === 'unbalanced_journal' && s.entryNumber === 'JE-BAD-99' && s.difference === 800));
    assert.ok(bs.unbalancedSources?.some((s) => s.reason === 'orphan_account' && s.entryNumber === 'JE-ORPHAN-1' && s.accountRef === 'acc_missing_xyz'));
    assert.ok((bs.diagnosticNotes || []).some((n) => n.includes('JE-BAD-99')));
    assert.ok((bs.diagnosticNotes || []).some((n) => n.includes('No balancing figure has been forced')));
  });
});
