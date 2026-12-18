import React, { useEffect, useRef, useState } from 'react';
import {
  Animated,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { usePathname, useRouter } from 'expo-router';
import {
  BadgeIndianRupee,
  BarChart3,
  BookOpen,
  Boxes,
  ChevronDown,
  ChevronRight,
  DatabaseBackup,
  FolderKanban,
  Landmark,
  LayoutDashboard,
  LogOut,
  Settings,
  ShoppingCart,
  UserPlus,
  Users,
  Wallet,
  X,
} from 'lucide-react-native';
import { useAuthBusiness } from '../providers/AuthBusinessProvider';
import { confirmAction } from '../lib/confirm';
import { useAppStore } from '../store/useAppStore';
import { BG_COLORS } from '../theme/tokens';

interface NavChildItem {
  key: string;
  label: string;
  route: string;
  params?: Record<string, string>;
}

interface NavGroupItem {
  key: string;
  label: string;
  icon: React.ComponentType<{ size?: number; color?: string }>;
  route?: string;
  params?: Record<string, string>;
  visible: boolean;
  children?: NavChildItem[];
}

export function LeftNavigationDrawer() {
  const { width } = useWindowDimensions();
  const drawerWidth = Math.min(Math.round(width * 0.78), 300);
  const router = useRouter();
  const pathname = usePathname();
  const drawerOpen = useAppStore((s) => s.drawerOpen);
  const setDrawerOpen = useAppStore((s) => s.setDrawerOpen);

  const { user, can, signOut } = useAuthBusiness();
  const translateX = useRef(new Animated.Value(-drawerWidth)).current;
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});

  useEffect(() => {
    Animated.timing(translateX, {
      toValue: drawerOpen ? 0 : -drawerWidth,
      duration: 210,
      useNativeDriver: true,
    }).start();
  }, [drawerOpen, drawerWidth, translateX]);

  const navigateTo = (route: string, params?: Record<string, string>) => {
    setDrawerOpen(false);
    if (params) {
      router.push({ pathname: route as any, params });
    } else {
      router.push(route as any);
    }
  };

  const toggleGroup = (key: string) => {
    setExpandedGroups((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const navItems: NavGroupItem[] = [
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
      key: 'banking_group',
      label: 'Payments & Banking',
      icon: Landmark,
      visible: can('view', 'banking'),
      children: [
        {
          key: 'payments_in_out',
          label: 'Payments & Receipts',
          route: '/screens/payments-expenses',
          params: { section: 'payment' },
        },
        {
          key: 'bank_accounts',
          label: 'Bank Accounts',
          route: '/screens/payments-expenses',
          params: { section: 'bank' },
        },
        {
          key: 'cheques_transfers',
          label: 'Cheques, Transfers & Recon',
          route: '/screens/banking-hub',
        },
      ],
    },
    {
      key: 'parties',
      label: 'Customers & Suppliers',
      icon: Users,
      route: '/(tabs)/parties',
      visible: can('view', 'parties'),
    },
    {
      key: 'inventory_group',
      label: 'Product Inventory',
      icon: Boxes,
      visible: can('view', 'inventory'),
      children: [
        {
          key: 'inventory_catalog',
          label: 'Catalog & Stock Ledger',
          route: '/(tabs)/inventory',
        },
        {
          key: 'inventory_ops',
          label: 'Godowns, Transfers & Batches',
          route: '/screens/inventory-ops',
        },
      ],
    },
    {
      key: 'accounting_group',
      label: 'Accounting & Ledgers',
      icon: BookOpen,
      visible: can('view', 'accounting'),
      children: [
        {
          key: 'accounting_ledgers',
          label: 'General Ledger & P&L',
          route: '/screens/accounting-reports',
          params: { tab: 'general_ledger' },
        },
        {
          key: 'accounting_ops',
          label: 'Manual JVs & Financial Periods',
          route: '/screens/accounting-ops',
        },
      ],
    },
    {
      key: 'reports_group',
      label: 'GST & Financial Reports',
      icon: BarChart3,
      visible: can('view', 'reports'),
      children: [
        {
          key: 'reports_overview',
          label: 'P&L, Balance Sheet & Tax',
          route: '/screens/accounting-reports',
          params: { tab: 'tax' },
        },
        {
          key: 'gst_workbench',
          label: 'GST Compliance Center (GSTR / EWB)',
          route: '/screens/gst-workbench',
        },
      ],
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
      visible: can('view', 'team') || can('manage_settings', 'settings') || can('view', 'accounting'),
    },
    {
      key: 'expenses',
      label: 'Expenses',
      icon: Wallet,
      route: '/screens/expenses',
      visible: can('view', 'expenses'),
    },
    {
      key: 'backup',
      label: 'Backup & Restore',
      icon: DatabaseBackup,
      route: '/screens/backup-manager',
      visible: can('view', 'settings'),
    },
    {
      key: 'settings',
      label: 'Settings Centre',
      icon: Settings,
      route: '/screens/settings',
      visible: can('view', 'settings') || can('manage_settings', 'settings'),
    },
  ];

  const isRouteActive = (key: string) =>
    (key === 'dashboard' && pathname.includes('dashboard')) ||
    (key === 'sales' && pathname.includes('invoices')) ||
    (key === 'parties' && pathname.includes('parties')) ||
    (key === 'inventory_catalog' && pathname.includes('inventory') && !pathname.includes('ops')) ||
    (key === 'inventory_ops' && pathname.includes('inventory-ops')) ||
    (key === 'cheques_transfers' && pathname.includes('banking-hub')) ||
    ((key === 'payments_in_out' || key === 'bank_accounts') && pathname.includes('payments-expenses')) ||
    (key === 'accounting_ops' && pathname.includes('accounting-ops')) ||
    (key === 'accounting_ledgers' && pathname.includes('accounting-reports')) ||
    (key === 'expenses' && pathname.includes('expenses')) ||
    (key === 'backup' && pathname.includes('backup-manager')) ||
    pathname.includes(key);

  return (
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
            { width: drawerWidth, transform: [{ translateX }] },
          ]}
        >
          <SafeAreaView style={styles.drawerSafe} edges={['top', 'left', 'bottom']}>
            {/* Centered Logo Header */}
            <View style={styles.header}>
              <View style={{ width: 44 }} />
              <Image source={require('../assets/logo.png')} style={styles.logo} accessibilityLabel="Bazaar-Guru Logo" />
              <TouchableOpacity
                onPress={() => setDrawerOpen(false)}
                style={styles.closeBtn}
                accessibilityRole="button"
                accessibilityLabel="Close navigation menu"
              >
                <X size={20} color={BG_COLORS.muted} />
              </TouchableOpacity>
            </View>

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
                  if (item.children?.length) {
                    const groupOpen = Boolean(expandedGroups[item.key]);
                    const anyChildActive = item.children.some((c) => isRouteActive(c.key));
                    return (
                      <View key={item.key}>
                        <TouchableOpacity
                          onPress={() => toggleGroup(item.key)}
                          style={[styles.navRow, anyChildActive && styles.navRowActive]}
                          activeOpacity={0.75}
                          accessibilityRole="button"
                          accessibilityState={{ expanded: groupOpen, selected: anyChildActive }}
                          accessibilityLabel={item.label}
                        >
                          <Icon
                            size={19}
                            color={anyChildActive ? BG_COLORS.blue : BG_COLORS.muted}
                          />
                          <Text style={[styles.navLabel, anyChildActive && styles.navLabelActive]}>
                            {item.label}
                          </Text>
                          {groupOpen ? (
                            <ChevronDown size={16} color={BG_COLORS.muted} />
                          ) : (
                            <ChevronRight size={16} color={BG_COLORS.muted} />
                          )}
                        </TouchableOpacity>
                        {groupOpen ? (
                          <View style={styles.subGroup}>
                            {item.children.map((child) => {
                              const childActive = isRouteActive(child.key);
                              return (
                                <TouchableOpacity
                                  key={child.key}
                                  onPress={() => navigateTo(child.route, child.params)}
                                  style={[styles.subNavRow, childActive && styles.subNavRowActive]}
                                  activeOpacity={0.75}
                                  accessibilityRole="button"
                                  accessibilityState={{ selected: childActive }}
                                  accessibilityLabel={child.label}
                                >
                                  <View
                                    style={[
                                      styles.subDot,
                                      childActive && { backgroundColor: BG_COLORS.blue },
                                    ]}
                                  />
                                  <Text
                                    style={[
                                      styles.subNavLabel,
                                      childActive && styles.navLabelActive,
                                    ]}
                                  >
                                    {child.label}
                                  </Text>
                                </TouchableOpacity>
                              );
                            })}
                          </View>
                        ) : null}
                      </View>
                    );
                  }

                  const active = isRouteActive(item.key);
                  return (
                    <TouchableOpacity
                      key={item.key}
                      onPress={() => navigateTo(item.route!, item.params)}
                      style={[styles.navRow, active && styles.navRowActive]}
                      activeOpacity={0.75}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      accessibilityLabel={item.label}
                    >
                      <Icon size={19} color={active ? BG_COLORS.blue : BG_COLORS.muted} />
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
                onPress={() =>
                  confirmAction({
                    title: 'Sign Out?',
                    message: 'Clear your session from this device?',
                    confirmText: 'Sign Out',
                    destructive: true,
                    onConfirm: () => {
                      setDrawerOpen(false);
                      void signOut();
                    },
                  })
                }
                style={styles.signOutBtn}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityLabel="Sign Out"
              >
                <LogOut size={16} color={BG_COLORS.red} />
                <Text style={styles.signOutText}>Sign Out</Text>
              </TouchableOpacity>
            </View>
          </SafeAreaView>
        </Animated.View>
      </View>
    </Modal>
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
    width: 132,
    height: 40,
    resizeMode: 'contain',
  },
  closeBtn: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    backgroundColor: BG_COLORS.surface,
  },
  navList: {
    padding: 10,
    gap: 3,
  },
  navRow: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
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
  subGroup: {
    paddingLeft: 26,
    paddingRight: 6,
    paddingVertical: 2,
    gap: 2,
  },
  subNavRow: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: 8,
  },
  subNavRowActive: {
    backgroundColor: BG_COLORS.blueSoft,
  },
  subDot: {
    width: 6,
    height: 6,
    borderRadius: 99,
    backgroundColor: BG_COLORS.border,
  },
  subNavLabel: {
    fontSize: 12.5,
    fontWeight: '600',
    color: BG_COLORS.muted,
    flex: 1,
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
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 10,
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
