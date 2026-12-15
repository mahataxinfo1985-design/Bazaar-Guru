import React, { useEffect, useRef, useState } from 'react';
import {
  Animated,
  Dimensions,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { usePathname, useRouter } from 'expo-router';
import {
  BadgeIndianRupee,
  BarChart3,
  BookOpen,
  Boxes,
  Building2,
  ChevronRight,
  DatabaseBackup,
  FolderKanban,
  Landmark,
  LayoutDashboard,
  LogOut,
  Plus,
  Settings,
  ShoppingCart,
  UserPlus,
  Users,
  Wallet,
  Warehouse,
  X,
} from 'lucide-react-native';
import { useAuthBusiness } from '../providers/AuthBusinessProvider';
import { useWorkspaceData } from '../hooks/useWorkspaceData';
import { useAppStore } from '../store/useAppStore';
import { BG_COLORS } from '../theme/tokens';
import { BusinessSelectorModal } from './ui';

const DRAWER_WIDTH = Math.min(Dimensions.get('window').width * 0.84, 320);

export function LeftNavigationDrawer() {
  const router = useRouter();
  const pathname = usePathname();
  const drawerOpen = useAppStore((s) => s.drawerOpen);
  const setDrawerOpen = useAppStore((s) => s.setDrawerOpen);

  const {
    user,
    businesses,
    activeBusinessId,
    activeBusinessName,
    activeBusinessRole,
    selectBusiness,
    can,
    signOut,
  } = useAuthBusiness();
  const { data } = useWorkspaceData();
  const [switcherOpen, setSwitcherOpen] = useState(false);

  const translateX = useRef(new Animated.Value(-DRAWER_WIDTH)).current;

  useEffect(() => {
    Animated.timing(translateX, {
      toValue: drawerOpen ? 0 : -DRAWER_WIDTH,
      duration: 210,
      useNativeDriver: true,
    }).start();
  }, [drawerOpen, translateX]);

  const navigateTo = (route: string, params?: Record<string, string>) => {
    setDrawerOpen(false);
    if (params) {
      router.push({ pathname: route as any, params });
    } else {
      router.push(route as any);
    }
  };

  const navItems: Array<{
    key: string;
    label: string;
    icon: any;
    route: string;
    params?: Record<string, string>;
    visible: boolean;
    badge?: string;
  }> = [
    {
      key: 'dashboard',
      label: 'Dashboard',
      icon: LayoutDashboard,
      route: '/(tabs)/dashboard',
      visible: true,
    },
    {
      key: 'sales',
      label: 'Sales & Invoices',
      icon: BadgeIndianRupee,
      route: '/(tabs)/invoices',
      params: { filter: 'SALES' },
      visible: can('view', 'sales'),
    },
    {
      key: 'purchases',
      label: 'Purchase Invoices & Orders',
      icon: ShoppingCart,
      route: '/(tabs)/invoices',
      params: { filter: 'PURCHASE' },
      visible: can('view', 'purchases'),
    },
    {
      key: 'parties',
      label: 'Customers & Suppliers',
      icon: Users,
      route: '/(tabs)/parties',
      visible: can('view', 'parties'),
    },
    {
      key: 'inventory',
      label: 'Product Inventory',
      icon: Boxes,
      route: '/(tabs)/inventory',
      visible: can('view', 'inventory'),
    },
    {
      key: 'inventory_ops',
      label: 'Godowns, Transfers & Batches',
      icon: Warehouse,
      route: '/screens/inventory-ops',
      visible: can('view', 'inventory'),
    },
    {
      key: 'banking',
      label: 'Payments & Banking',
      icon: Landmark,
      route: '/screens/payments-expenses',
      params: { section: 'payment' },
      visible: can('view', 'banking'),
    },
    {
      key: 'banking_hub',
      label: 'Cheques, Transfers & Recon',
      icon: Landmark,
      route: '/screens/banking-hub',
      visible: can('view', 'banking'),
    },
    {
      key: 'expenses',
      label: 'Expenses',
      icon: Wallet,
      route: '/screens/payments-expenses',
      params: { section: 'expense' },
      visible: can('view', 'expenses'),
    },
    {
      key: 'accounting',
      label: 'Accounting & Ledgers',
      icon: BookOpen,
      route: '/screens/accounting-reports',
      params: { tab: 'pnl' },
      visible: can('view', 'accounting'),
    },
    {
      key: 'accounting_ops',
      label: 'Manual JVs & Financial Periods',
      icon: BookOpen,
      route: '/screens/accounting-ops',
      visible: can('view', 'accounting'),
    },
    {
      key: 'reports',
      label: 'GST & Financial Reports',
      icon: BarChart3,
      route: '/screens/accounting-reports',
      params: { tab: 'tax' },
      visible: can('view', 'reports'),
    },
    {
      key: 'backup',
      label: 'Backup & Restore (.invbak / .vyb)',
      icon: DatabaseBackup,
      route: '/screens/backup-manager',
      visible: can('view', 'settings'),
    },
    {
      key: 'team',
      label: 'Team Members',
      icon: UserPlus,
      route: '/screens/team-members',
      visible: can('view', 'team'),
    },
    {
      key: 'portal',
      label: 'Client Collaboration',
      icon: FolderKanban,
      route: '/screens/client-collaboration',
      visible: true,
    },
    {
      key: 'settings',
      label: 'Settings Centre',
      icon: Settings,
      route: '/screens/settings',
      visible: true,
    },
  ];

  const gstin = data?.profile?.gstin?.trim();

  return (
    <>
      <Modal
        visible={drawerOpen}
        transparent
        animationType="none"
        statusBarTranslucent
        onRequestClose={() => setDrawerOpen(false)}
      >
        <View style={styles.overlayRoot}>
          <Pressable style={styles.backdrop} onPress={() => setDrawerOpen(false)} />

          <Animated.View
            style={[
              styles.drawerPanel,
              { width: DRAWER_WIDTH, transform: [{ translateX }] },
            ]}
          >
            <SafeAreaView style={styles.drawerSafe} edges={['top', 'left', 'bottom']}>
              {/* Header with Uncropped Bazaar-Guru Logo */}
              <View style={styles.header}>
                <Image
                  source={require('../assets/logo.png')}
                  style={styles.logo}
                />
                <TouchableOpacity
                  onPress={() => setDrawerOpen(false)}
                  style={styles.closeBtn}
                  accessibilityLabel="Close menu"
                >
                  <X size={20} color={BG_COLORS.muted} />
                </TouchableOpacity>
              </View>

              {/* Business Switcher Banner */}
              <TouchableOpacity
                onPress={() => setSwitcherOpen(true)}
                style={styles.bizBanner}
                activeOpacity={0.8}
              >
                <View style={styles.bizIcon}>
                  <Building2 size={16} color={BG_COLORS.blue} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.bizName} numberOfLines={1}>
                    {activeBusinessName || data?.profile?.name || 'My Business'}
                  </Text>
                  <Text style={styles.bizMeta} numberOfLines={1}>
                    GSTIN: {gstin || 'Unregistered'} • {activeBusinessRole || 'member'}
                  </Text>
                </View>
                <ChevronRight size={15} color={BG_COLORS.muted} />
              </TouchableOpacity>

              {/* Quick Create Shortcuts */}
              {can('create', 'sales') ? (
                <View style={styles.quickWrap}>
                  <TouchableOpacity
                    onPress={() => navigateTo('/screens/create-invoice', { type: 'Tax Invoice' })}
                    style={styles.quickBtn}
                    activeOpacity={0.85}
                  >
                    <Plus size={15} color={BG_COLORS.white} />
                    <Text style={styles.quickBtnText}>New Sales Invoice</Text>
                  </TouchableOpacity>
                </View>
              ) : null}

              {/* Scrollable Navigation List */}
              <ScrollView
                style={{ flex: 1 }}
                contentContainerStyle={styles.navList}
                showsVerticalScrollIndicator={false}
              >
                {navItems
                  .filter((i) => i.visible)
                  .map((item) => {
                    const Icon = item.icon;
                    const active =
                      (item.key === 'dashboard' && pathname.includes('dashboard')) ||
                      (item.key === 'sales' && pathname.includes('invoices')) ||
                      (item.key === 'parties' && pathname.includes('parties')) ||
                      (item.key === 'inventory' && pathname.includes('inventory')) ||
                      pathname.includes(item.key);
                    return (
                      <TouchableOpacity
                        key={item.key}
                        onPress={() => navigateTo(item.route, item.params)}
                        style={[styles.navRow, active && styles.navRowActive]}
                        activeOpacity={0.75}
                      >
                        <Icon
                          size={19}
                          color={active ? BG_COLORS.blue : BG_COLORS.muted}
                        />
                        <Text style={[styles.navLabel, active && styles.navLabelActive]}>
                          {item.label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
              </ScrollView>

              {/* User Account & Sign Out Footer */}
              <View style={styles.footer}>
                <Text style={styles.userEmail} numberOfLines={1}>
                  {user?.email || 'Authenticated User'}
                </Text>
                <TouchableOpacity
                  onPress={() => {
                    setDrawerOpen(false);
                    void signOut();
                  }}
                  style={styles.signOutBtn}
                  activeOpacity={0.8}
                >
                  <LogOut size={16} color={BG_COLORS.red} />
                  <Text style={styles.signOutText}>Sign Out</Text>
                </TouchableOpacity>
              </View>
            </SafeAreaView>
          </Animated.View>
        </View>
      </Modal>

      <BusinessSelectorModal
        visible={switcherOpen}
        businesses={businesses}
        activeBusinessId={activeBusinessId}
        onSelect={async (bizId) => {
          setSwitcherOpen(false);
          await selectBusiness(bizId);
        }}
        onClose={() => setSwitcherOpen(false)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  overlayRoot: {
    flex: 1,
    flexDirection: 'row',
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(18, 38, 58, 0.45)',
  },
  drawerPanel: {
    backgroundColor: BG_COLORS.white,
    height: '100%',
    borderRightWidth: 1,
    borderRightColor: BG_COLORS.border,
    elevation: 16,
  },
  drawerSafe: {
    flex: 1,
  },
  header: {
    height: 60,
    paddingHorizontal: 14,
    borderBottomWidth: 1,
    borderBottomColor: BG_COLORS.border,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  logo: {
    width: 146,
    height: 44,
    resizeMode: 'contain',
  },
  closeBtn: {
    padding: 6,
    borderRadius: 8,
    backgroundColor: BG_COLORS.surface,
  },
  bizBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
    backgroundColor: BG_COLORS.surface,
    borderBottomWidth: 1,
    borderBottomColor: BG_COLORS.border,
  },
  bizIcon: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: BG_COLORS.blueSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bizName: { fontSize: 13, fontWeight: '800', color: BG_COLORS.navy },
  bizMeta: { fontSize: 11, color: BG_COLORS.muted, marginTop: 1 },
  quickWrap: {
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 4,
  },
  quickBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: BG_COLORS.orange,
    borderRadius: 10,
    paddingVertical: 10,
  },
  quickBtnText: {
    color: BG_COLORS.white,
    fontSize: 13,
    fontWeight: '800',
  },
  navList: {
    padding: 10,
    gap: 3,
  },
  navRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderRadius: 10,
  },
  navRowActive: {
    backgroundColor: BG_COLORS.blueSoft,
    borderLeftWidth: 4,
    borderLeftColor: BG_COLORS.blue,
  },
  navLabel: {
    fontSize: 13.5,
    fontWeight: '600',
    color: BG_COLORS.muted,
    flex: 1,
  },
  navLabelActive: {
    color: BG_COLORS.blueDark,
    fontWeight: '800',
  },
  footer: {
    borderTopWidth: 1,
    borderTopColor: BG_COLORS.border,
    padding: 12,
    gap: 8,
    backgroundColor: BG_COLORS.surface,
  },
  userEmail: {
    fontSize: 11,
    color: BG_COLORS.muted,
    fontWeight: '600',
  },
  signOutBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 9,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: '#F3C7C1',
    backgroundColor: '#FEF2F0',
  },
  signOutText: {
    fontSize: 13,
    fontWeight: '800',
    color: BG_COLORS.red,
  },
});
