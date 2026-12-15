import React, { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  BadgeIndianRupee,
  Building2,
  ChevronDown,
  ScanBarcode,
  ShoppingCart,
  Wallet,
} from 'lucide-react-native';
import { formatINRCurrency } from '@business-rules';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { useWorkspaceData } from '../../hooks/useWorkspaceData';
import { useAppStore } from '../../store/useAppStore';
import { BG_COLORS } from '../../theme/tokens';
import {
  Badge,
  BgCard,
  BgInput,
  BusinessSelectorModal,
  ConnectionBanner,
  PrimaryButton,
  SectionHeader,
} from '../../components/ui';
import { BarcodeScannerModal } from '../../components/BarcodeScannerModal';
import { mobileApi } from '../../lib/api';

export default function DashboardTab() {
  const router = useRouter();
  const {
    businesses,
    activeBusinessId,
    activeBusinessName,
    activeBusinessRole,
    businessError,
    isOnline,
    selectBusiness,
    createBusiness,
    can,
  } = useAuthBusiness();
  const lastSyncedAt = useAppStore((s) => s.lastSyncedAt);
  const { data, isLoading, refetch, isRefetching } = useWorkspaceData();

  const [bizPickerOpen, setBizPickerOpen] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [newBizName, setNewBizName] = useState('');
  const [creatingBiz, setCreatingBiz] = useState(false);

  const kpi = data?.dashboard;

  const handleBarcodeLookup = async (code: string) => {
    setScannerOpen(false);
    try {
      const res = await mobileApi.lookupItemByBarcode(code);
      Alert.alert(
        res.item.name,
        `Rate: ${formatINRCurrency(res.item.unitPrice)} • Stock: ${res.item.stockQty} ${res.item.unit}\nHSN/SAC: ${res.item.hsnCode || res.item.sacCode || '—'}`,
        [
          {
            text: 'Add to Invoice',
            onPress: () =>
              router.push({
                pathname: '/screens/create-invoice',
                params: { scannedItemId: res.item.id },
              }),
          },
          { text: 'Close', style: 'cancel' },
        ]
      );
    } catch (err: any) {
      Alert.alert('Barcode Not Found', err?.message || `No product found for barcode ${code}.`);
    }
  };

  const handleCreateFirstBiz = async () => {
    if (!newBizName.trim()) {
      Alert.alert('Business Name Required', 'Enter your company or shop name.');
      return;
    }
    setCreatingBiz(true);
    try {
      await createBusiness(newBizName.trim());
      setNewBizName('');
    } catch (err: any) {
      Alert.alert('Unable to Create Business', err?.message || 'Try again shortly.');
    } finally {
      setCreatingBiz(false);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: BG_COLORS.background }}>
      <ConnectionBanner isOnline={isOnline} lastSyncedAt={lastSyncedAt} />
      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 14 }}
        refreshControl={
          <RefreshControl refreshing={isRefetching} onRefresh={() => { void refetch(); }} tintColor={BG_COLORS.orange} />
        }
      >
        {/* Business Switcher Header Card */}
        <TouchableOpacity
          onPress={() => setBizPickerOpen(true)}
          style={styles.bizSwitcher}
          activeOpacity={0.85}
        >
          <View style={styles.bizIcon}>
            <Building2 size={18} color={BG_COLORS.blue} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.bizTitle}>{activeBusinessName || 'Select Business'}</Text>
            <Text style={styles.bizSub}>
              Role: {activeBusinessRole || '—'} • Tap to switch workspace
            </Text>
          </View>
          <ChevronDown size={18} color={BG_COLORS.muted} />
        </TouchableOpacity>

        {businessError ? (
          <BgCard style={{ borderColor: BG_COLORS.red, backgroundColor: BG_COLORS.redSoft }}>
            <Text style={{ fontSize: 12, color: BG_COLORS.red, fontWeight: '700' }}>
              {businessError}
            </Text>
          </BgCard>
        ) : null}

        {!activeBusinessId && businesses.length === 0 ? (
          <BgCard style={{ gap: 10 }}>
            <Text style={{ fontSize: 15, fontWeight: '800', color: BG_COLORS.navy }}>
              Create Your First Business Workspace
            </Text>
            <BgInput
              label="Business / Shop Name"
              value={newBizName}
              onChangeText={setNewBizName}
              placeholder="e.g. D K India Rubber Works"
            />
            <PrimaryButton
              title="Create Business Workspace"
              loading={creatingBiz}
              onPress={handleCreateFirstBiz}
            />
          </BgCard>
        ) : isLoading && !data ? (
          <View style={{ padding: 36, alignItems: 'center' }}>
            <ActivityIndicator size="large" color={BG_COLORS.orange} />
          </View>
        ) : (
          <>
            {/* Quick Actions */}
            <View style={styles.actionsGrid}>
              {can('create', 'sales') ? (
                <TouchableOpacity
                  style={[styles.quickBtn, { backgroundColor: BG_COLORS.orange }]}
                  onPress={() =>
                    router.push({ pathname: '/screens/create-invoice', params: { type: 'Tax Invoice' } })
                  }
                >
                  <BadgeIndianRupee size={16} color="#FFFFFF" />
                  <Text style={styles.quickBtnLight}>Sales Invoice</Text>
                </TouchableOpacity>
              ) : null}

              {can('create', 'purchases') ? (
                <TouchableOpacity
                  style={[styles.quickBtn, { backgroundColor: BG_COLORS.blue }]}
                  onPress={() =>
                    router.push({ pathname: '/screens/create-invoice', params: { type: 'Purchase Invoice' } })
                  }
                >
                  <ShoppingCart size={16} color="#FFFFFF" />
                  <Text style={styles.quickBtnLight}>Purchase Bill</Text>
                </TouchableOpacity>
              ) : null}

              <TouchableOpacity
                style={[styles.quickBtn, styles.quickBtnOutline]}
                onPress={() => setScannerOpen(true)}
              >
                <ScanBarcode size={16} color={BG_COLORS.navy} />
                <Text style={styles.quickBtnDark}>Scan Barcode</Text>
              </TouchableOpacity>

              {can('create', 'banking') ? (
                <TouchableOpacity
                  style={[styles.quickBtn, styles.quickBtnOutline]}
                  onPress={() => router.push('/screens/payments-expenses')}
                >
                  <Wallet size={16} color={BG_COLORS.green} />
                  <Text style={styles.quickBtnDark}>Record Payment</Text>
                </TouchableOpacity>
              ) : null}
            </View>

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
                  <TouchableOpacity onPress={() => router.push('/(tabs)/invoices')}>
                    <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.blue }}>
                      View All
                    </Text>
                  </TouchableOpacity>
                }
              />
              {(kpi?.recentInvoices || []).length === 0 ? (
                <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>
                  No invoices recorded yet. Tap + Sales Invoice to create your first bill.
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
                  <TouchableOpacity onPress={() => router.push('/screens/payments-expenses')}>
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

      <BusinessSelectorModal
        visible={bizPickerOpen}
        businesses={businesses}
        activeBusinessId={activeBusinessId}
        onSelect={async (id) => {
          setBizPickerOpen(false);
          await selectBusiness(id);
        }}
        onClose={() => setBizPickerOpen(false)}
      />

      <BarcodeScannerModal
        visible={scannerOpen}
        onScanned={handleBarcodeLookup}
        onClose={() => setScannerOpen(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  bizSwitcher: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: BG_COLORS.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    padding: 12,
  },
  bizIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: BG_COLORS.blueSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bizTitle: { fontSize: 15, fontWeight: '800', color: BG_COLORS.navy },
  bizSub: { fontSize: 11, color: BG_COLORS.muted, marginTop: 1, textTransform: 'capitalize' },
  actionsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  quickBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 10,
  },
  quickBtnOutline: {
    backgroundColor: BG_COLORS.card,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
  },
  quickBtnLight: { color: '#FFFFFF', fontWeight: '700', fontSize: 12 },
  quickBtnDark: { color: BG_COLORS.navy, fontWeight: '700', fontSize: 12 },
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
