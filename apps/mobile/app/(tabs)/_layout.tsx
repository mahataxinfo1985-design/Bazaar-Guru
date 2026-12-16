import React, { useState } from 'react';
import { Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Tabs, useGlobalSearchParams, usePathname, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  BadgeIndianRupee,
  Boxes,
  FileText,
  Landmark,
  LayoutDashboard,
  Menu,
  Plus,
  ScanBarcode,
  ShoppingCart,
  UserPlus,
  Users,
  Wallet,
  X,
} from 'lucide-react-native';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { useAppStore } from '../../store/useAppStore';
import { BG_COLORS } from '../../theme/tokens';

export default function TabsLayout() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useGlobalSearchParams<{ filter?: string }>();
  const insets = useSafeAreaInsets();
  const { can } = useAuthBusiness();
  const setDrawerOpen = useAppStore((s) => s.setDrawerOpen);
  const [quickOpen, setQuickOpen] = useState(false);

  const isInvoicesTab = pathname?.includes('/invoices');
  const isSalesActive = isInvoicesTab && (!searchParams.filter || searchParams.filter === 'SALES');
  const isPurchaseActive = isInvoicesTab && searchParams.filter === 'PURCHASE';

  const runQuickAction = (action: () => void) => {
    setQuickOpen(false);
    setTimeout(action, 60);
  };

  const quickActions = [
    {
      label: 'Sales Invoice',
      sub: 'GST Tax Invoice',
      icon: BadgeIndianRupee,
      color: BG_COLORS.orange,
      show: can('create', 'sales'),
      onPress: () => router.push({ pathname: '/screens/create-invoice', params: { type: 'Tax Invoice' } }),
    },
    {
      label: 'Purchase Bill',
      sub: 'Supplier Inward',
      icon: ShoppingCart,
      color: BG_COLORS.blue,
      show: can('create', 'purchases'),
      onPress: () => router.push({ pathname: '/screens/create-invoice', params: { type: 'Purchase Invoice' } }),
    },
    {
      label: 'Quotation',
      sub: 'Estimate / Proforma',
      icon: FileText,
      color: BG_COLORS.navy,
      show: can('create', 'sales'),
      onPress: () => router.push({ pathname: '/screens/create-invoice', params: { type: 'Quotation' } }),
    },
    {
      label: 'Payment In / Out',
      sub: 'Receipt or Payout',
      icon: Landmark,
      color: BG_COLORS.green,
      show: can('create', 'banking'),
      onPress: () => router.push({ pathname: '/screens/payments-expenses', params: { section: 'payment' } }),
    },
    {
      label: 'Record Expense',
      sub: 'Operating Cost',
      icon: Wallet,
      color: BG_COLORS.red,
      show: can('create', 'expenses'),
      onPress: () => router.push('/screens/expenses'),
    },
    {
      label: 'Add Party',
      sub: 'Customer or Supplier',
      icon: UserPlus,
      color: BG_COLORS.blue,
      show: can('create', 'parties'),
      onPress: () => router.push({ pathname: '/(tabs)/parties', params: { add: '1', ts: String(Date.now()) } }),
    },
    {
      label: 'Add Item',
      sub: 'Product or Service',
      icon: Boxes,
      color: BG_COLORS.navy,
      show: can('create', 'inventory'),
      onPress: () => router.push({ pathname: '/(tabs)/inventory', params: { add: '1', ts: String(Date.now()) } }),
    },
    {
      label: 'Scan Barcode',
      sub: 'Lookup or Quick Add',
      icon: ScanBarcode,
      color: BG_COLORS.orange,
      show: can('view', 'inventory'),
      onPress: () => router.push({ pathname: '/(tabs)/inventory', params: { scan: '1', ts: String(Date.now()) } }),
    },
  ].filter((item) => item.show);

  return (
    <>
      <Tabs
        tabBar={() => (
          <View
            style={[
              styles.bottomBar,
              { paddingBottom: Math.max(insets.bottom, 10) },
            ]}
          >
            <TouchableOpacity
              onPress={() => router.push({ pathname: '/(tabs)/invoices', params: { filter: 'SALES' } })}
              style={[styles.sideBtn, isSalesActive && styles.sideBtnActiveSales]}
              accessibilityRole="button"
              accessibilityState={{ selected: Boolean(isSalesActive) }}
              accessibilityLabel="Sales Invoices"
            >
              <BadgeIndianRupee
                size={18}
                color={isSalesActive ? BG_COLORS.white : BG_COLORS.orange}
              />
              <Text style={[styles.sideBtnText, isSalesActive && styles.sideBtnTextActive]}>
                Sales
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              onPress={() => setQuickOpen(true)}
              style={styles.centerPlusBtn}
              accessibilityRole="button"
              accessibilityLabel="Open Quick Actions New Menu"
            >
              <Plus size={20} color={BG_COLORS.white} strokeWidth={2.8} />
              <Text style={styles.centerPlusLabel}>New</Text>
            </TouchableOpacity>

            <TouchableOpacity
              onPress={() => router.push({ pathname: '/(tabs)/invoices', params: { filter: 'PURCHASE' } })}
              style={[styles.sideBtn, isPurchaseActive && styles.sideBtnActivePurchase]}
              accessibilityRole="button"
              accessibilityState={{ selected: Boolean(isPurchaseActive) }}
              accessibilityLabel="Purchase Bills"
            >
              <ShoppingCart
                size={18}
                color={isPurchaseActive ? BG_COLORS.white : BG_COLORS.blue}
              />
              <Text style={[styles.sideBtnText, isPurchaseActive && styles.sideBtnTextActive]}>
                Purchase
              </Text>
            </TouchableOpacity>
          </View>
        )}
        screenOptions={{
          headerStyle: { backgroundColor: BG_COLORS.white },
          headerTintColor: BG_COLORS.navy,
          headerTitleAlign: 'center',
          headerTitleStyle: { fontWeight: '800', fontSize: 16 },
          headerLeft: () => (
            <TouchableOpacity
              onPress={() => setDrawerOpen(true)}
              style={{
                marginLeft: 12,
                minWidth: 44,
                minHeight: 44,
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: 10,
                backgroundColor: BG_COLORS.surface,
                borderWidth: 1,
                borderColor: BG_COLORS.border,
              }}
              accessibilityRole="button"
              accessibilityLabel="Open left navigation menu"
            >
              <Menu size={20} color={BG_COLORS.navy} />
            </TouchableOpacity>
          ),
          tabBarActiveTintColor: BG_COLORS.blue,
          tabBarInactiveTintColor: BG_COLORS.muted,
        }}
      >
        <Tabs.Screen
          name="dashboard"
          options={{
            title: 'Dashboard',
            tabBarIcon: ({ color, size }) => <LayoutDashboard size={size} color={color} />,
          }}
        />
        <Tabs.Screen
          name="invoices"
          options={{
            title: 'Sales & Bills',
            tabBarLabel: 'Sales',
            tabBarIcon: ({ color, size }) => <BadgeIndianRupee size={size} color={color} />,
          }}
        />
        <Tabs.Screen
          name="parties"
          options={{
            title: 'Customers & Suppliers',
            tabBarLabel: 'Parties',
            tabBarIcon: ({ color, size }) => <Users size={size} color={color} />,
          }}
        />
        <Tabs.Screen
          name="inventory"
          options={{
            title: 'Inventory',
            tabBarIcon: ({ color, size }) => <Boxes size={size} color={color} />,
          }}
        />
      </Tabs>

      <Modal
        visible={quickOpen}
        animationType="slide"
        transparent
        onRequestClose={() => setQuickOpen(false)}
      >
        <TouchableOpacity
          activeOpacity={1}
          onPress={() => setQuickOpen(false)}
          style={styles.modalBackdrop}
        >
          <TouchableOpacity
            activeOpacity={1}
            onPress={() => {}}
            style={[styles.modalSheet, { paddingBottom: Math.max(insets.bottom, 16) }]}
          >
            <View style={styles.modalHeader}>
              <View>
                <Text style={styles.modalTitle}>Quick Actions</Text>
                <Text style={styles.modalSub}>Create invoices, purchases, payments or items</Text>
              </View>
              <TouchableOpacity
                onPress={() => setQuickOpen(false)}
                style={styles.closeBtn}
                accessibilityRole="button"
                accessibilityLabel="Close Quick Actions"
              >
                <X size={20} color={BG_COLORS.muted} />
              </TouchableOpacity>
            </View>

            <ScrollView contentContainerStyle={styles.grid}>
              {quickActions.map((qa) => {
                const Icon = qa.icon;
                return (
                  <TouchableOpacity
                    key={qa.label}
                    onPress={() => runQuickAction(qa.onPress)}
                    style={styles.qaCard}
                  >
                    <View style={[styles.qaIconWrap, { backgroundColor: `${qa.color}18` }]}>
                      <Icon size={20} color={qa.color} />
                    </View>
                    <Text style={styles.qaLabel}>{qa.label}</Text>
                    <Text style={styles.qaSub}>{qa.sub}</Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  bottomBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: BG_COLORS.white,
    borderTopWidth: 1,
    borderTopColor: BG_COLORS.border,
    paddingHorizontal: 16,
    paddingTop: 10,
    gap: 14,
  },
  sideBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingVertical: 11,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    backgroundColor: BG_COLORS.surface,
  },
  sideBtnActiveSales: {
    backgroundColor: BG_COLORS.orange,
    borderColor: BG_COLORS.orange,
  },
  sideBtnActivePurchase: {
    backgroundColor: BG_COLORS.blue,
    borderColor: BG_COLORS.blue,
  },
  sideBtnText: {
    fontSize: 13,
    fontWeight: '800',
    color: BG_COLORS.navy,
  },
  sideBtnTextActive: {
    color: BG_COLORS.white,
  },
  centerPlusBtn: {
    paddingHorizontal: 18,
    height: 50,
    borderRadius: 25,
    backgroundColor: BG_COLORS.orange,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    borderWidth: 3,
    borderColor: '#FFF7ED',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.18,
    shadowRadius: 8,
    elevation: 5,
    marginTop: -6,
  },
  centerPlusLabel: {
    fontSize: 13,
    fontWeight: '800',
    color: BG_COLORS.white,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(18, 38, 58, 0.45)',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    backgroundColor: BG_COLORS.white,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: 16,
    paddingTop: 16,
    maxHeight: '78%',
    borderTopWidth: 1,
    borderColor: BG_COLORS.border,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 14,
  },
  modalTitle: {
    fontSize: 17,
    fontWeight: '800',
    color: BG_COLORS.navy,
  },
  modalSub: {
    fontSize: 12,
    color: BG_COLORS.muted,
    marginTop: 2,
  },
  closeBtn: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    backgroundColor: BG_COLORS.surface,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    paddingBottom: 8,
  },
  qaCard: {
    width: '48%',
    backgroundColor: BG_COLORS.surfaceSoft,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    padding: 12,
    gap: 6,
  },
  qaIconWrap: {
    width: 38,
    height: 38,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qaLabel: {
    fontSize: 13,
    fontWeight: '800',
    color: BG_COLORS.navy,
  },
  qaSub: {
    fontSize: 11,
    color: BG_COLORS.muted,
  },
});
