import React, { useEffect, useState } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { formatINRCurrency, round2, safeAdd } from '@business-rules';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { useWorkspaceData } from '../../hooks/useWorkspaceData';
import { mobileApi } from '../../lib/api';
import { BG_COLORS } from '../../theme/tokens';
import { Badge, BgCard, ScreenShell, SectionHeader } from '../../components/ui';

export default function AccountingReportsScreen() {
  const { isOnline } = useAuthBusiness();
  const { data } = useWorkspaceData();

  const [tab, setTab] = useState<'summary' | 'tax' | 'ageing'>('summary');
  const [hierarchyOverview, setHierarchyOverview] = useState<any>(null);

  useEffect(() => {
    mobileApi.getAccountingOverview().then(setHierarchyOverview).catch(() => {});
  }, [data?.syncedAt]);

  const activeInvoices = (data?.invoices || []).filter((i) => !i.deleted && i.status === 'Active');
  const sales = activeInvoices.filter((i) => i.type !== 'Purchase Invoice' && i.type !== 'Debit Note');
  const purchases = activeInvoices.filter((i) => i.type === 'Purchase Invoice');

  const outputTax = round2(sales.reduce((s, i) => safeAdd(s, i.cgst, i.sgst, i.igst), 0));
  const inputItc = round2(purchases.reduce((s, i) => safeAdd(s, i.cgst, i.sgst, i.igst), 0));
  const totalIncome = round2(sales.reduce((s, i) => safeAdd(s, i.taxableAmount), 0));
  const totalExpenses = round2(
    (data?.expenses || []).reduce((s, e) => safeAdd(s, e.amount, e.gstAmount || 0), 0) +
      purchases.reduce((s, i) => safeAdd(s, i.taxableAmount), 0)
  );
  const netProfit = round2(totalIncome - totalExpenses);

  const totalDebit = round2((data?.journalEntries || []).reduce((s, j) => safeAdd(s, j.totalDebit || 0), 0));
  const totalCredit = round2((data?.journalEntries || []).reduce((s, j) => safeAdd(s, j.totalCredit || 0), 0));

  return (
    <ScreenShell isOnline={isOnline}>
      <SectionHeader title="Accounting & GST Reports" subtitle="Consistent with web double-entry rules" />

      <View style={{ flexDirection: 'row', gap: 6 }}>
        {(
          [
            { id: 'summary', label: 'P&L & Trial Bal' },
            { id: 'tax', label: 'GST Summary' },
            { id: 'ageing', label: 'Ageing' },
          ] as const
        ).map((t) => (
          <TouchableOpacity
            key={t.id}
            onPress={() => setTab(t.id)}
            style={{
              flex: 1,
              paddingVertical: 8,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: tab === t.id ? BG_COLORS.blue : BG_COLORS.border,
              backgroundColor: tab === t.id ? BG_COLORS.blue : BG_COLORS.card,
              alignItems: 'center',
            }}
          >
            <Text style={{ fontSize: 11, fontWeight: '700', color: tab === t.id ? '#FFFFFF' : BG_COLORS.muted }}>
              {t.label}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {tab === 'summary' ? (
        <>
          <BgCard style={{ gap: 8 }}>
            <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>Profit & Loss</Text>
            <Row label="Taxable Sales Revenue" value={formatINRCurrency(totalIncome)} />
            <Row label="Purchases & Operating Expenses" value={formatINRCurrency(totalExpenses)} />
            <Row
              label="Net Profit / (Loss)"
              value={formatINRCurrency(netProfit)}
              valueColor={netProfit >= 0 ? BG_COLORS.green : BG_COLORS.red}
              bold
            />
          </BgCard>

          <BgCard style={{ gap: 8 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>Trial Balance Invariant</Text>
              <Badge
                label={Math.abs(totalDebit - totalCredit) < 0.05 ? 'Balanced' : 'Check Journals'}
                tone={Math.abs(totalDebit - totalCredit) < 0.05 ? 'green' : 'red'}
              />
            </View>
            <Row label="Total Posted Debits" value={formatINRCurrency(totalDebit)} />
            <Row label="Total Posted Credits" value={formatINRCurrency(totalCredit)} />
            <Row label="Accounts Count" value={String(data?.accounts.length || 0)} />
          </BgCard>
        </>
      ) : tab === 'tax' ? (
        <BgCard style={{ gap: 8 }}>
          <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>GSTR-1 / 3B Tax Position</Text>
          <Row label="Output GST (Sales)" value={formatINRCurrency(outputTax)} />
          <Row label="Input Tax Credit (Purchases)" value={formatINRCurrency(inputItc)} />
          <Row
            label="Net GST Liability"
            value={formatINRCurrency(round2(outputTax - inputItc))}
            valueColor={outputTax - inputItc > 0 ? BG_COLORS.orange : BG_COLORS.green}
            bold
          />
        </BgCard>
      ) : (
        <BgCard style={{ gap: 8 }}>
          <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>Receivables Ageing Summary</Text>
          <Row
            label="Total Consolidated Receivables"
            value={formatINRCurrency(hierarchyOverview?.totalReceivables ?? data?.dashboard.outstandingReceivables ?? 0)}
            bold
          />
          <Row label="0 – 30 Days" value={formatINRCurrency(hierarchyOverview?.ageingTotals?.bucket0to30 ?? 0)} />
          <Row label="31 – 60 Days" value={formatINRCurrency(hierarchyOverview?.ageingTotals?.bucket31to60 ?? 0)} />
          <Row label="61 – 90 Days" value={formatINRCurrency(hierarchyOverview?.ageingTotals?.bucket61to90 ?? 0)} />
          <Row label="90+ Days Overdue" value={formatINRCurrency(hierarchyOverview?.ageingTotals?.bucket90Plus ?? 0)} valueColor={BG_COLORS.red} />
        </BgCard>
      )}
    </ScreenShell>
  );
}

function Row({
  label,
  value,
  valueColor = BG_COLORS.navy,
  bold = false,
}: {
  label: string;
  value: string;
  valueColor?: string;
  bold?: boolean;
}) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 7 }}>
      <Text style={{ fontSize: 12, color: BG_COLORS.muted, fontWeight: bold ? '800' : '500' }}>{label}</Text>
      <Text style={{ fontSize: 13, color: valueColor, fontWeight: bold ? '800' : '700' }}>{value}</Text>
    </View>
  );
}
