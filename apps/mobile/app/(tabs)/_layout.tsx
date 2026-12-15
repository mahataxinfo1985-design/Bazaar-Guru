import React from 'react';
import { TouchableOpacity, View } from 'react-native';
import { Tabs, useRouter } from 'expo-router';
import {
  BadgeIndianRupee,
  Boxes,
  Landmark,
  LayoutDashboard,
  Menu,
  Plus,
  Users,
} from 'lucide-react-native';
import { useAppStore } from '../../store/useAppStore';
import { BG_COLORS } from '../../theme/tokens';

export default function TabsLayout() {
  const router = useRouter();
  const setDrawerOpen = useAppStore((s) => s.setDrawerOpen);

  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: BG_COLORS.white },
        headerTintColor: BG_COLORS.navy,
        headerTitleStyle: { fontWeight: '800', fontSize: 16 },
        headerLeft: () => (
          <TouchableOpacity
            onPress={() => setDrawerOpen(true)}
            style={{
              marginLeft: 12,
              padding: 7,
              borderRadius: 9,
              backgroundColor: BG_COLORS.surface,
              borderWidth: 1,
              borderColor: BG_COLORS.border,
            }}
            accessibilityLabel="Open left navigation menu"
          >
            <Menu size={20} color={BG_COLORS.navy} />
          </TouchableOpacity>
        ),
        headerRight: () => (
          <TouchableOpacity
            onPress={() => router.push({ pathname: '/screens/create-invoice', params: { type: 'Tax Invoice' } })}
            style={{
              marginRight: 12,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 4,
              backgroundColor: BG_COLORS.orange,
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: 8,
            }}
            accessibilityLabel="Quick create invoice"
          >
            <Plus size={15} color={BG_COLORS.white} />
          </TouchableOpacity>
        ),
        tabBarActiveTintColor: BG_COLORS.blue,
        tabBarInactiveTintColor: BG_COLORS.muted,
        tabBarStyle: {
          backgroundColor: BG_COLORS.white,
          borderTopColor: BG_COLORS.border,
          height: 62,
          paddingBottom: 8,
          paddingTop: 6,
        },
        tabBarLabelStyle: { fontSize: 11, fontWeight: '700' },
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
      <Tabs.Screen
        name="more"
        options={{
          title: 'All Modules',
          tabBarLabel: 'Menu',
          tabBarIcon: ({ color, size }) => <Landmark size={size} color={color} />,
        }}
        listeners={{
          tabPress: (e) => {
            e.preventDefault();
            setDrawerOpen(true);
          },
        }}
      />
    </Tabs>
  );
}
