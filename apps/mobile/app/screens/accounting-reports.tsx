import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  RefreshControl,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { BookOpen, FileSpreadsheet, FileText } from 'lucide-react-native';
import { shareSavedFile, writeExportFile } from '../../lib/fileShare';
import { formatINRCurrency } from '@business-rules';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { mobileApi } from '../../lib/api';
import { BG_COLORS } from '../../theme/tokens';
import { Badge, BgCard, BgInput, OutlineButton, PrimaryButton, ScreenShell, SectionHeader } from '../../components/ui';
import { SearchableSelectField } from '../../components/SearchableSelectModal';

type ReportTab =
  | 'pnl'
  | 'balance_sheet'
  | 'cash_flow'
  | 'daybook'
  | 'trial'
  | 'general_ledger'
  | 'profitability'
  | 'tax'
  | 'hierarchy_ageing'
  | 'registers';

const REPORT_TABS: Array<{ id: ReportTab; label: string }> = [
  { id: 'pnl', label: 'Profit & Loss' },
  { id: 'balance_sheet', label: 'Balance Sheet' },
  { id: 'cash_flow', label: 'Cash Flow' },
  { id: 'daybook', label: 'Daybook' },
  { id: 'trial', label: 'Trial Balance' },
  { id: 'general_ledger', label: 'General Ledger' },
  { id: 'profitability', label: 'Item Profit' },
  { id: 'tax', label: 'GST & Tax' },
  { id: 'hierarchy_ageing', label: 'Customer Ageing' },
  { id: 'registers', label: 'Registers' },
];

const PRESETS = [
  { id: 'this_fy', label: 'This FY' },
  { id: 'this_month', label: 'This Month' },
  { id: 'this_quarter', label: 'Quarter' },
  { id: 'today', label: 'Today' },
  { id: 'last_fy', label: 'Last FY' },
  { id: 'all', label: 'All Time' },
] as const;

export default function AccountingReportsScreen() {
  const params = useLocalSearchParams<{ tab?: string }>();
  const router = useRouter();
  const { activeBusinessId, isOnline, can } = useAuthBusiness();

  const [tab, setTab] = useState<ReportTab>('pnl');
  const [preset, setPreset] = useState<string>('this_fy');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [accountId, setAccountId] = useState('');
  const [groupBy, setGroupBy] = useState<'root_customer' | 'branch'>('root_customer');
  const [registerType, setRegisterType] = useState<'sales' | 'purchase' | 'expenses'>('sales');

  const [report, setReport] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (params.tab === 'journals') {
      setTab('daybook');
    } else if (params.tab === 'ageing') {
      setTab('hierarchy_ageing');
    } else if (params.tab && REPORT_TABS.some((t) => t.id === params.tab)) {
      setTab(params.tab as ReportTab);
    }
  }, [params.tab]);

  const activeFilters = {
    preset: dateFrom || dateTo ? undefined : preset,
    dateFrom: dateFrom.trim() || undefined,
    dateTo: dateTo.trim() || undefined,
    accountId: accountId || undefined,
    groupBy,
    registerType,
  };

  const fetchReport = useCallback(async () => {
    try {
      const res = await mobileApi.getFinancialReport(tab, activeFilters);
      setReport(res);
      if (res.accounts?.length && !accountId) {
        setAccountId(res.accounts[0].id);
      }
    } catch (err: any) {
      Alert.alert('Report Error', err?.message || 'Unable to generate report.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [tab, preset, dateFrom, dateTo, accountId, groupBy, registerType]);

  useEffect(() => {
    setLoading(true);
    void fetchReport();
  }, [fetchReport, activeBusinessId]);

  const handleExport = async (format: 'xlsx' | 'csv') => {
    setExporting(true);
    try {
      const res = await mobileApi.exportFinancialReport(tab, format, activeFilters);
      const fileUri = await writeExportFile({
        filename: res.filename,
        base64: res.contentBase64,
      });
      const shared = await shareSavedFile(fileUri, {
        mimeType: res.mimeType,
        dialogTitle: `Share ${tab.toUpperCase()} (${format.toUpperCase()})`,
      });
      if (!shared) {
        Alert.alert('Export Ready', `Saved ${res.rowCount} row(s) to ${res.filename}`);
      }
    } catch (err: any) {
      Alert.alert('Export Error', err?.message || 'Failed to generate export.');
    } finally {
      setExporting(false);
    }
  };

  const d = report?.data;

  return (
    <ScreenShell isOnline={isOnline} scroll={false}>
      <SectionHeader
        title="Accounting & Financial Reports"
        subtitle="All 10 desktop accounting, GST, ageing & export modules"
        right={
          <TouchableOpacity
            onPress={() => router.push('/screens/accounting-ops')}
            accessibilityRole="button"
            accessibilityLabel="Open JVs and Periods"
            style={{ minHeight: 44, backgroundColor: BG_COLORS.blueSoft, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, flexDirection: 'row', gap: 5, alignItems: 'center' }}
          >
            <BookOpen size={14} color={BG_COLORS.blue} />
            <Text style={{ fontSize: 11.5, fontWeight: '800', color: BG_COLORS.blue }}>JVs & Periods</Text>
          </TouchableOpacity>
        }
      />

      {/* 10 Report Category Selector */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ maxHeight: 48 }} contentContainerStyle={{ gap: 6, alignItems: 'center' }}>
        {REPORT_TABS.map((t) => {
          const active = tab === t.id;
          return (
            <TouchableOpacity
              key={t.id}
              onPress={() => setTab(t.id)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              style={{
                minHeight: 42,
                justifyContent: 'center',
                paddingHorizontal: 13,
                paddingVertical: 9,
                borderRadius: 9,
                borderWidth: 1,
                borderColor: active ? BG_COLORS.blue : BG_COLORS.border,
                backgroundColor: active ? BG_COLORS.blue : BG_COLORS.white,
              }}
            >
              <Text style={{ fontSize: 11.5, fontWeight: '700', color: active ? '#FFF' : BG_COLORS.muted }}>{t.label}</Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>

      {/* Date Preset Selector */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ maxHeight: 44 }} contentContainerStyle={{ gap: 6, alignItems: 'center' }}>
        {PRESETS.map((p) => {
          const active = !dateFrom && !dateTo && preset === p.id;
          return (
            <TouchableOpacity
              key={p.id}
              onPress={() => {
                setDateFrom('');
                setDateTo('');
                setPreset(p.id);
              }}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              style={{
                minHeight: 38,
                justifyContent: 'center',
                paddingHorizontal: 11,
                paddingVertical: 7,
                borderRadius: 7,
                borderWidth: 1,
                borderColor: active ? BG_COLORS.orange : BG_COLORS.border,
                backgroundColor: active ? BG_COLORS.orangeSoft : BG_COLORS.white,
              }}
            >
              <Text style={{ fontSize: 11, fontWeight: '700', color: active ? BG_COLORS.orangeDark : BG_COLORS.muted }}>{p.label}</Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ gap: 12, paddingBottom: 32 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void fetchReport(); }} />}
      >
        {/* Custom Date Range + Export Actions */}
        <BgCard style={{ gap: 8 }}>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1 }}>
              <BgInput label="From (YYYY-MM-DD)" value={dateFrom} onChangeText={setDateFrom} placeholder={report?.dateRange?.dateFrom || 'Optional'} />
            </View>
            <View style={{ flex: 1 }}>
              <BgInput label="To (YYYY-MM-DD)" value={dateTo} onChangeText={setDateTo} placeholder={report?.dateRange?.dateTo || 'Optional'} />
            </View>
          </View>

          {can('export', 'reports') ? (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <View style={{ flex: 1 }}>
                <PrimaryButton
                  title="Excel (.xlsx)"
                  loading={exporting}
                  color={BG_COLORS.green}
                  onPress={() => handleExport('xlsx')}
                  icon={<FileSpreadsheet size={15} color="#FFF" />}
                />
              </View>
              <View style={{ flex: 1 }}>
                <OutlineButton
                  title="CSV (.csv)"
                  onPress={() => handleExport('csv')}
                  icon={<FileText size={15} color={BG_COLORS.navy} />}
                />
              </View>
            </View>
          ) : null}
        </BgCard>

        {loading ? (
          <View style={{ padding: 36, alignItems: 'center' }}><ActivityIndicator size="large" color={BG_COLORS.orange} /></View>
        ) : !d ? (
          <BgCard><Text style={{ color: BG_COLORS.muted, textAlign: 'center' }}>No report data returned.</Text></BgCard>
        ) : null}

        {!loading && d && tab === 'pnl' ? (
          <BgCard style={{ gap: 8 }}>
            <Text style={{ fontSize: 14.5, fontWeight: '800', color: BG_COLORS.navy }}>Profit & Loss Statement</Text>
            <Row label="Total Revenue" value={formatINRCurrency(d.totalRevenue || 0)} />
            <Row label="Cost of Goods Sold" value={formatINRCurrency(d.costOfGoodsSold || 0)} />
            <Row label="Gross Profit" value={formatINRCurrency(d.grossProfit || 0)} bold />
            <Row label="Operating Expenses" value={formatINRCurrency(d.totalOperatingExpenses || 0)} />
            <Row
              label="Net Profit / (Loss)"
              value={formatINRCurrency(d.netProfit || 0)}
              valueColor={(d.netProfit || 0) >= 0 ? BG_COLORS.green : BG_COLORS.red}
              bold
            />
          </BgCard>
        ) : null}

        {!loading && d && tab === 'balance_sheet' ? (
          <BgCard style={{ gap: 8 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ fontSize: 14.5, fontWeight: '800', color: BG_COLORS.navy }}>Balance Sheet</Text>
              <Badge label={d.isBalanced ? 'BALANCED' : 'OUT OF BALANCE'} tone={d.isBalanced ? 'green' : 'red'} />
            </View>
            <Row label="Total Assets" value={formatINRCurrency(d.assets?.totalAssets || 0)} bold />
            <Row
              label="Current Assets (Cash, AR, Inv, GST)"
              value={formatINRCurrency(
                Number(d.assets?.cashAndBank?.total || 0) +
                  Number(d.assets?.accountsReceivable?.total || 0) +
                  Number(d.assets?.inventory?.total || 0) +
                  Number(d.assets?.otherCurrentAssets?.total || 0)
              )}
            />
            <Row label="Fixed Assets" value={formatINRCurrency(d.assets?.fixedAssets?.total || 0)} />
            <Row label="Total Liabilities" value={formatINRCurrency(d.liabilities?.totalLiabilities || 0)} bold />
            <Row label="Total Equity + Profit" value={formatINRCurrency(d.equity?.totalEquity ?? d.equity?.total ?? 0)} />
            <Row label="Liabilities + Equity" value={formatINRCurrency(d.totalLiabilitiesAndEquity || 0)} bold />
          </BgCard>
        ) : null}

        {!loading && d && tab === 'cash_flow' ? (
          <BgCard style={{ gap: 8 }}>
            <Text style={{ fontSize: 14.5, fontWeight: '800', color: BG_COLORS.navy }}>Cash Flow (Indirect Method)</Text>
            <Row label="Opening Cash & Bank" value={formatINRCurrency(d.openingCashAndBank ?? d.openingCashBalance ?? 0)} />
            <Row label="Net Operating Activities" value={formatINRCurrency(d.operatingActivities?.netCashFlow ?? d.operatingActivities?.netOperatingCash ?? 0)} />
            <Row label="Net Investing Activities" value={formatINRCurrency(d.investingActivities?.netCashFlow ?? d.investingActivities?.netInvestingCash ?? 0)} />
            <Row label="Net Financing Activities" value={formatINRCurrency(d.financingActivities?.netCashFlow ?? d.financingActivities?.netFinancingCash ?? 0)} />
            <Row label="Closing Cash & Bank" value={formatINRCurrency(d.closingCashAndBank ?? d.closingCashBalance ?? 0)} valueColor={BG_COLORS.blue} bold />
          </BgCard>
        ) : null}

        {!loading && d && tab === 'daybook' ? (
          <BgCard style={{ gap: 8 }}>
            <Text style={{ fontSize: 14.5, fontWeight: '800', color: BG_COLORS.navy }}>Daybook ({d.length} Vouchers)</Text>
            {d.length === 0 ? (
              <Text style={{ color: BG_COLORS.muted, fontSize: 12.5 }}>No vouchers in this date range.</Text>
            ) : (
              d.slice(0, 40).map((row: any) => (
                <View key={row.id} style={{ borderBottomWidth: 1, borderBottomColor: BG_COLORS.border, paddingBottom: 6 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                    <Text style={{ fontSize: 13, fontWeight: '700', color: BG_COLORS.navy }}>{row.voucherNumber} • {row.voucherType}</Text>
                    <Text style={{ fontSize: 12.5, fontWeight: '800', color: BG_COLORS.navy }}>{formatINRCurrency(row.debit || 0)}</Text>
                  </View>
                  <Text style={{ fontSize: 11.5, color: BG_COLORS.muted }}>{row.date} • {row.narration}</Text>
                </View>
              ))
            )}
          </BgCard>
        ) : null}

        {!loading && d && tab === 'trial' ? (
          <BgCard style={{ gap: 8 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ fontSize: 14.5, fontWeight: '800', color: BG_COLORS.navy }}>Trial Balance</Text>
              <Badge label={d.isBalanced ? 'TALLIED' : 'VARIANCE'} tone={d.isBalanced ? 'green' : 'red'} />
            </View>
            <Row label="Total Debit" value={formatINRCurrency(d.totalDebit || 0)} bold />
            <Row label="Total Credit" value={formatINRCurrency(d.totalCredit || 0)} bold />
            {(d.rows || []).map((r: any) => {
              const dr = Number(r.debit ?? r.debitBalance ?? 0);
              const cr = Number(r.credit ?? r.creditBalance ?? 0);
              return (
                <View key={r.accountId} style={{ flexDirection: 'row', justifyContent: 'space-between', borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 5 }}>
                  <Text style={{ fontSize: 12, color: BG_COLORS.navy, flex: 1 }}>{r.accountCode} {r.accountName}</Text>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: dr > 0 ? BG_COLORS.green : BG_COLORS.blue }}>
                    {dr > 0 ? `Dr ${formatINRCurrency(dr)}` : `Cr ${formatINRCurrency(cr)}`}
                  </Text>
                </View>
              );
            })}
          </BgCard>
        ) : null}

        {!loading && tab === 'general_ledger' ? (
          <>
            <SearchableSelectField
              label="Ledger Account"
              valueId={accountId}
              placeholder="Tap to search ledger account..."
              modalTitle="Select Ledger Account"
              searchPlaceholder="Search by account code, name, or type..."
              options={(report?.accounts || []).map((acc: any) => ({
                id: acc.id,
                label: `${acc.code} ${acc.name}`,
                subtitle: acc.type ? `Type: ${acc.type}` : undefined,
              }))}
              onSelect={setAccountId}
            />
            {d ? (
              <BgCard style={{ gap: 6 }}>
                <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>{d.accountName}</Text>
                <Row label="Closing Balance" value={formatINRCurrency(d.closingBalance || 0)} bold />
                {(d.transactions || []).map((r: any) => (
                  <View key={r.id} style={{ borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 5 }}>
                    <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy }}>{r.voucherNumber} • {r.date}</Text>
                    <Text style={{ fontSize: 11.5, color: BG_COLORS.muted }}>{r.particulars}</Text>
                    <Text style={{ fontSize: 11.5, fontWeight: '700', color: BG_COLORS.blue }}>
                      Dr {formatINRCurrency(r.debit || 0)} • Cr {formatINRCurrency(r.credit || 0)} • Bal {formatINRCurrency(r.runningBalance || 0)}
                    </Text>
                  </View>
                ))}
              </BgCard>
            ) : null}
          </>
        ) : null}

        {!loading && d && tab === 'profitability' ? (
          <BgCard style={{ gap: 8 }}>
            <Text style={{ fontSize: 14.5, fontWeight: '800', color: BG_COLORS.navy }}>Item-Wise Profitability</Text>
            {d.length === 0 ? (
              <Text style={{ color: BG_COLORS.muted, fontSize: 12.5 }}>No sold item metrics in this range.</Text>
            ) : (
              d.map((r: any) => {
                const margin = Number(r.grossMarginPercentage ?? r.profitMarginPercentage ?? 0);
                return (
                  <View key={r.productId} style={{ borderBottomWidth: 1, borderBottomColor: BG_COLORS.border, paddingBottom: 6 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                      <Text style={{ fontSize: 13, fontWeight: '700', color: BG_COLORS.navy }}>{r.productName}</Text>
                      <Badge label={`${margin.toFixed(1)}%`} tone={r.grossProfit >= 0 ? 'green' : 'red'} />
                    </View>
                    <Text style={{ fontSize: 11.5, color: BG_COLORS.muted }}>
                      Qty: {r.quantitySold} • Rev: {formatINRCurrency(r.salesRevenue)} • Profit: {formatINRCurrency(r.grossProfit)}
                    </Text>
                  </View>
                );
              })
            )}
          </BgCard>
        ) : null}

        {!loading && d && tab === 'tax' ? (
          <BgCard style={{ gap: 8 }}>
            <Text style={{ fontSize: 14.5, fontWeight: '800', color: BG_COLORS.navy }}>GST & HSN Summary (GSTR-1 / GSTR-3B)</Text>
            <Row label="Output CGST" value={formatINRCurrency(d.outputTax?.cgst || 0)} />
            <Row label="Output SGST" value={formatINRCurrency(d.outputTax?.sgst || 0)} />
            <Row label="Output IGST" value={formatINRCurrency(d.outputTax?.igst || 0)} />
            <Row label="Purchase Input ITC" value={formatINRCurrency((d.inputTax?.cgst || 0) + (d.inputTax?.sgst || 0) + (d.inputTax?.igst || 0))} valueColor={BG_COLORS.blue} />
            <Row label="Net Tax Payable" value={formatINRCurrency(d.netPayable || 0)} valueColor={BG_COLORS.orange} bold />
            <PrimaryButton
              title="Open Full GST Compliance Center"
              onPress={() => router.push('/screens/gst-workbench' as any)}
            />
            {(d.hsnSummary || []).map((h: any) => (
              <Text key={h.hsn} style={{ fontSize: 11.5, color: BG_COLORS.navy }}>
                HSN {h.hsn}: Taxable {formatINRCurrency(h.taxable)} • Tax {formatINRCurrency(h.cgst + h.sgst + h.igst)}
              </Text>
            ))}
          </BgCard>
        ) : null}

        {!loading && d && tab === 'hierarchy_ageing' ? (
          <>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              {(['root_customer', 'branch'] as const).map((g) => (
                <TouchableOpacity
                  key={g}
                  onPress={() => setGroupBy(g)}
                  style={{ flex: 1, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: groupBy === g ? BG_COLORS.blue : BG_COLORS.border, backgroundColor: groupBy === g ? BG_COLORS.blueSoft : BG_COLORS.white, alignItems: 'center' }}
                >
                  <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy }}>
                    {g === 'root_customer' ? 'By Parent Customer' : 'By Branch'}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
            <BgCard style={{ gap: 8 }}>
              <Text style={{ fontSize: 14.5, fontWeight: '800', color: BG_COLORS.navy }}>Receivables Ageing Buckets</Text>
              {(d.consolidated || []).length === 0 ? (
                <Text style={{ color: BG_COLORS.muted, fontSize: 12.5 }}>No overdue customer balances.</Text>
              ) : (
                d.consolidated.map((row: any, i: number) => (
                  <View key={i} style={{ borderBottomWidth: 1, borderBottomColor: BG_COLORS.border, paddingBottom: 6 }}>
                    <Row label={row.label || 'Customer'} value={formatINRCurrency(row.totalOutstanding || 0)} bold />
                    <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>
                      0-30d: {formatINRCurrency(row.days1to30 || 0)} • 31-60d: {formatINRCurrency(row.days31to60 || 0)} • 90+: {formatINRCurrency(row.days90Plus || 0)}
                    </Text>
                  </View>
                ))
              )}
            </BgCard>
          </>
        ) : null}

        {!loading && d && tab === 'registers' ? (
          <>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              {(['sales', 'purchase', 'expenses'] as const).map((rt) => (
                <TouchableOpacity
                  key={rt}
                  onPress={() => setRegisterType(rt)}
                  style={{ flex: 1, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: registerType === rt ? BG_COLORS.blue : BG_COLORS.border, backgroundColor: registerType === rt ? BG_COLORS.blueSoft : BG_COLORS.white, alignItems: 'center' }}
                >
                  <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy }}>{rt.toUpperCase()}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <BgCard style={{ gap: 8 }}>
              <Text style={{ fontSize: 14.5, fontWeight: '800', color: BG_COLORS.navy }}>
                {registerType.toUpperCase()} Register ({(d.rows || []).length})
              </Text>
              {(d.rows || []).slice(0, 40).map((r: any) => (
                <View key={r.id} style={{ borderBottomWidth: 1, borderBottomColor: BG_COLORS.border, paddingBottom: 6 }}>
                  <Row label={`${r.invoiceNumber || r.expenseNumber} • ${r.partyName || r.category}`} value={formatINRCurrency(r.grandTotal ?? r.totalAmount ?? 0)} />
                  <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>{r.date} • Due: {formatINRCurrency(r.balanceDue ?? 0)}</Text>
                </View>
              ))}
            </BgCard>
          </>
        ) : null}
      </ScrollView>
    </ScreenShell>
  );
}

function Row({ label, value, valueColor = BG_COLORS.navy, bold = false }: { label: string; value: string; valueColor?: string; bold?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
      <Text style={{ fontSize: 12.5, color: bold ? BG_COLORS.navy : BG_COLORS.muted, fontWeight: bold ? '800' : '600', flex: 1 }}>{label}</Text>
      <Text style={{ fontSize: 13, fontWeight: '800', color: valueColor }}>{value}</Text>
    </View>
  );
}
