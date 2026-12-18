import React from 'react';
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
} from 'lucide-react-native';
import { formatINRCurrency } from '@business-rules';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { useWorkspaceData } from '../../hooks/useWorkspaceData';
import { useAppStore } from '../../store/useAppStore';
import { BG_COLORS } from '../../theme/tokens';
import {
  Badge,
  BgCard,
  ConnectionBanner,
  PrimaryButton,
  SectionHeader,
} from '../../components/ui';

export default function DashboardTab() {
  const router = useRouter();
  const {
    activeBusinessId,
    businessError,
    isOnline,
  } = useAuthBusiness();
  const lastSyncedAt = useAppStore((s) => s.lastSyncedAt);
  const { data, isLoading, refetch, isRefetching } = useWorkspaceData();

  const kpi = data?.dashboard;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: BG_COLORS.background }} edges={['left', 'right']}>
      <ConnectionBanner isOnline={isOnline} lastSyncedAt={lastSyncedAt} />
      <ScrollView
        contentContainerStyle={{ padding: 16, paddingBottom: 28, gap: 14 }}
        refreshControl={
          <RefreshControl refreshing={isRefetching} onRefresh={() => { void refetch(); }} tintColor={BG_COLORS.orange} />
        }
      >
        {businessError ? (
          <BgCard style={{ borderColor: BG_COLORS.red, backgroundColor: BG_COLORS.redSoft }}>
            <Text style={{ fontSize: 12, color: BG_COLORS.red, fontWeight: '700' }}>
              {businessError}
            </Text>
          </BgCard>
        ) : null}

        {!activeBusinessId ? (
          <BgCard style={{ gap: 10 }}>
            <Text style={{ fontSize: 15, fontWeight: '800', color: BG_COLORS.navy }}>
              No Active Workspace Selected
            </Text>
            <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>
              Choose or create a business workspace to view your dashboard.
            </Text>
            <PrimaryButton
              title="Open Workspace Selector"
              onPress={() => router.push('/workspace-select')}
            />
          </BgCard>
        ) : isLoading && !data ? (
          <View style={{ padding: 36, alignItems: 'center' }}>
            <ActivityIndicator size="large" color={BG_COLORS.orange} />
          </View>
        ) : (
          <>

            {/* KPI Cards */}
            <View style={styles.kpiGrid}>
              <BgCard style={styles.kpiCard}>
                <Text style={styles.kpiLabel}>Today's Sales</Text>
                <Text style={[styles.kpiValue, { color: BG_COLORS.blue }]}>
                  {formatINRCurrency(kpi?.todaySales ?? 0)}
                </Text>
              </BgCard>

              <BgCard style={styles.kpiCard}>
                <Text style={styles.kpiLabel}>Total Sales</Text>
                <Text style={[styles.kpiValue, { color: BG_COLORS.navy }]}>
                  {formatINRCurrency(kpi?.totalSales ?? 0)}
                </Text>
              </BgCard>

              <BgCard style={styles.kpiCard}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                  <ArrowDownLeft size={13} color={BG_COLORS.green} />
                  <Text style={styles.kpiLabel}>Receivables</Text>
                </View>
                <Text style={[styles.kpiValue, { color: BG_COLORS.green }]}>
                  {formatINRCurrency(kpi?.outstandingReceivables ?? 0)}
                </Text>
              </BgCard>

              <BgCard style={styles.kpiCard}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                  <ArrowUpRight size={13} color={BG_COLORS.red} />
                  <Text style={styles.kpiLabel}>Payables</Text>
                </View>
                <Text style={[styles.kpiValue, { color: BG_COLORS.red }]}>
                  {formatINRCurrency(kpi?.outstandingPayables ?? 0)}
                </Text>
              </BgCard>

              <BgCard style={styles.kpiCard}>
                <Text style={styles.kpiLabel}>Cash & Bank</Text>
                <Text style={[styles.kpiValue, { color: BG_COLORS.navy }]}>
                  {formatINRCurrency(kpi?.cashAndBankBalance ?? 0)}
                </Text>
              </BgCard>

              <BgCard style={styles.kpiCard}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                  <AlertTriangle size={13} color={BG_COLORS.orange} />
                  <Text style={styles.kpiLabel}>Low Stock Alerts</Text>
                </View>
                <Text style={[styles.kpiValue, { color: BG_COLORS.orange }]}>
                  {kpi?.lowStockCount ?? 0} Items
                </Text>
              </BgCard>
            </View>

            {/* Recent Invoices */}
            <BgCard style={{ gap: 10 }}>
              <SectionHeader
                title="Recent Documents"
                subtitle={`${(kpi?.recentInvoices || []).length} recent sales & purchase bills`}
                right={
                  <TouchableOpacity
                    onPress={() => router.push('/(tabs)/invoices')}
                    style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 6 }}
                    accessibilityRole="button"
                    accessibilityLabel="View all invoices"
                  >
                    <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.blue }}>
                      View All
                    </Text>
                  </TouchableOpacity>
                }
              />
              {(kpi?.recentInvoices || []).length === 0 ? (
                <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>
                  No invoices recorded yet. Tap + New below to create your first bill.
                </Text>
              ) : (
                (kpi?.recentInvoices || []).slice(0, 5).map((inv) => {
                  const party = data?.parties.find((p) => p.id === inv.partyId);
                  return (
                    <TouchableOpacity
                      key={inv.id}
                      style={styles.listRow}
                      onPress={() =>
                        router.push({
                          pathname: '/screens/invoice-detail',
                          params: { invoiceId: inv.id },
                        })
                      }
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={styles.rowTitle}>
                          #{inv.invoiceNumber} • {party?.name || 'Customer'}
                        </Text>
                        <Text style={styles.rowSub}>
                          {inv.type} • {inv.date}
                        </Text>
                      </View>
                      <View style={{ alignItems: 'flex-end', gap: 4 }}>
                        <Text style={styles.rowAmt}>{formatINRCurrency(inv.grandTotal)}</Text>
                        <Badge
                          label={inv.paymentStatus}
                          tone={
                            inv.paymentStatus === 'Paid'
                              ? 'green'
                              : inv.paymentStatus === 'Partial'
                              ? 'orange'
                              : 'red'
                          }
                        />
                      </View>
                    </TouchableOpacity>
                  );
                })
              )}
            </BgCard>

            {/* Recent Payments */}
            <BgCard style={{ gap: 10 }}>
              <SectionHeader
                title="Recent Payments"
                right={
                  <TouchableOpacity
                    onPress={() => router.push('/screens/payments-expenses')}
                    style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 6 }}
                    accessibilityRole="button"
                    accessibilityLabel="Open Banking"
                  >
                    <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.blue }}>
                      Open Banking
                    </Text>
                  </TouchableOpacity>
                }
              />
              {(kpi?.recentPayments || []).length === 0 ? (
                <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>No payment vouchers recorded yet.</Text>
              ) : (
                (kpi?.recentPayments || []).slice(0, 4).map((pv) => (
                  <View key={pv.id} style={styles.listRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.rowTitle}>
                        {pv.voucherNumber} • {pv.partyName}
                      </Text>
                      <Text style={styles.rowSub}>
                        {pv.type === 'payment_in' ? 'Receipt In' : 'Payment Out'} • {pv.paymentMode} • {pv.date}
                      </Text>
                    </View>
                    <Text
                      style={[
                        styles.rowAmt,
                        { color: pv.type === 'payment_in' ? BG_COLORS.green : BG_COLORS.red },
                      ]}
                    >
                      {pv.type === 'payment_in' ? '+' : '-'}
                      {formatINRCurrency(pv.amount)}
                    </Text>
                  </View>
                ))
              )}
            </BgCard>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  kpiGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  kpiCard: { width: '48%', gap: 4 },
  kpiLabel: { fontSize: 11, fontWeight: '700', color: BG_COLORS.muted },
  kpiValue: { fontSize: 16, fontWeight: '800' },
  listRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: BG_COLORS.border,
    gap: 10,
  },
  rowTitle: { fontSize: 13, fontWeight: '700', color: BG_COLORS.navy },
  rowSub: { fontSize: 11, color: BG_COLORS.muted, marginTop: 2 },
  rowAmt: { fontSize: 13, fontWeight: '800', color: BG_COLORS.navy },
});
