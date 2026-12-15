import React, { useEffect, useState } from 'react';
import { ScrollView, Text, TouchableOpacity, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { formatINRCurrency, round2, safeAdd } from '@business-rules';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { useWorkspaceData } from '../../hooks/useWorkspaceData';
import { mobileApi } from '../../lib/api';
import { BG_COLORS } from '../../theme/tokens';
import { Badge, BgCard, ScreenShell, SectionHeader } from '../../components/ui';

type ReportTab = 'summary' | 'journals' | 'tax' | 'ageing';

export default function AccountingReportsScreen() {
  const params = useLocalSearchParams<{ tab?: string }>();
  const { isOnline } = useAuthBusiness();
  const { data } = useWorkspaceData();

  const [tab, setTab] = useState<ReportTab>('summary');
  const [hierarchyOverview, setHierarchyOverview] = useState<any>(null);

  useEffect(() => {
    if (params.tab === 'summary' || params.tab === 'journals' || params.tab === 'tax' || params.tab === 'ageing') {
      setTab(params.tab);
    }
  }, [params.tab]);

  useEffect(() => {
    mobileApi.getAccountingOverview().then(setHierarchyOverview).catch(() => {});
  }, [data?.syncedAt]);

  const activeInvoices = (data?.invoices || []).filter((i) => !i.deleted && i.status === 'Active');
  const sales = activeInvoices.filter((i) => i.type !== 'Purchase Invoice' && i.type !== 'Debit Note' && i.type !== 'Purchase Order');
  const purchases = activeInvoices.filter((i) => i.type === 'Purchase Invoice');

  const outputCgst = round2(sales.reduce((s, i) => safeAdd(s, i.cgst), 0));
  const outputSgst = round2(sales.reduce((s, i) => safeAdd(s, i.sgst), 0));
  const outputIgst = round2(sales.reduce((s, i) => safeAdd(s, i.igst), 0));
  const outputTax = round2(safeAdd(outputCgst, outputSgst, outputIgst));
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
      <SectionHeader
        title="Accounting & Financial Reports"
        subtitle="Double-entry ledgers, Daybook, GST & Ageing"
      />

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
        {(
          [
            { id: 'summary', label: 'P&L & Accounts' },
            { id: 'journals', label: 'Daybook & Journals' },
            { id: 'tax', label: 'GST / ITC Summary' },
            { id: 'ageing', label: 'Ageing' },
          ] as const
        ).map((t) => (
          <TouchableOpacity
            key={t.id}
            onPress={() => setTab(t.id)}
            style={{
              paddingHorizontal: 14,
              paddingVertical: 8,
              borderRadius: 9,
              borderWidth: 1,
              borderColor: tab === t.id ? BG_COLORS.blue : BG_COLORS.border,
              backgroundColor: tab === t.id ? BG_COLORS.blue : BG_COLORS.card,
              alignItems: 'center',
            }}
          >
            <Text style={{ fontSize: 11.5, fontWeight: '700', color: tab === t.id ? '#FFFFFF' : BG_COLORS.muted }}>
              {t.label}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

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
            <Row label="Active Ledger Accounts" value={String(data?.accounts.length || 0)} />
          </BgCard>

          {(data?.accounts || []).length > 0 ? (
            <BgCard style={{ gap: 8 }}>
              <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>Chart of Accounts</Text>
              {(data?.accounts || []).slice(0, 25).map((acc: any) => (
                <Row
                  key={acc.id}
                  label={`${acc.code} • ${acc.name}`}
                  value={formatINRCurrency(Number(acc.currentBalance || acc.openingBalance || 0))}
                />
              ))}
            </BgCard>
          ) : null}
        </>
      ) : tab === 'journals' ? (
        <BgCard style={{ gap: 8 }}>
          <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
            Daybook & Journal Entries ({data?.journalEntries.length || 0})
          </Text>
          {(data?.journalEntries || []).length === 0 ? (
            <Text style={{ fontSize: 12, color: BG_COLORS.muted, paddingVertical: 12 }}>
              No posted journal entries found in this period.
            </Text>
          ) : (
            (data?.journalEntries || []).slice(0, 40).map((je: any) => (
              <View
                key={je.id}
                style={{ borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 8, gap: 2 }}
              >
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  <Text style={{ fontSize: 12.5, fontWeight: '800', color: BG_COLORS.navy }}>
                    {je.entryNumber || je.voucherNumber || 'JV'}
                  </Text>
                  <Text style={{ fontSize: 12.5, fontWeight: '800', color: BG_COLORS.blue }}>
                    {formatINRCurrency(je.totalDebit || 0)}
                  </Text>
                </View>
                <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>
                  {je.date} • {je.sourceType || 'journal'} • {je.narration || 'Posted voucher'}
                </Text>
              </View>
            ))
          )}
        </BgCard>
      ) : tab === 'tax' ? (
        <>
          <BgCard style={{ gap: 8 }}>
            <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>GSTR-1 / 3B Tax Position</Text>
            <Row label="Output CGST" value={formatINRCurrency(outputCgst)} />
            <Row label="Output SGST" value={formatINRCurrency(outputSgst)} />
            <Row label="Output IGST" value={formatINRCurrency(outputIgst)} />
            <Row label="Total Output GST" value={formatINRCurrency(outputTax)} bold />
            <Row label="Input Tax Credit (Purchases)" value={formatINRCurrency(inputItc)} valueColor={BG_COLORS.green} />
            <Row
              label="Net GST Liability"
              value={formatINRCurrency(round2(outputTax - inputItc))}
              valueColor={outputTax - inputItc > 0 ? BG_COLORS.orange : BG_COLORS.green}
              bold
            />
          </BgCard>
        </>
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
      <Text style={{ fontSize: 12, color: BG_COLORS.muted, fontWeight: bold ? '800' : '500', flex: 1, paddingRight: 8 }}>{label}</Text>
      <Text style={{ fontSize: 13, color: valueColor, fontWeight: bold ? '800' : '700' }}>{value}</Text>
    </View>
  );
}
