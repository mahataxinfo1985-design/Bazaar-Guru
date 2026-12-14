import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useRouter } from 'expo-router';
import {
  BarChart3,
  ChevronRight,
  FolderKanban,
  Landmark,
  Settings,
  UserPlus,
} from 'lucide-react-native';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { BG_COLORS } from '../../theme/tokens';
import { BgCard, ScreenShell, SectionHeader } from '../../components/ui';

export default function MoreTab() {
  const router = useRouter();
  const { activeBusinessName, activeBusinessRole, isOnline, can } = useAuthBusiness();

  const items = [
    {
      title: 'Payments, Banking & Expenses',
      sub: 'Record Payment In/Out, Operating Expenses & Camera Receipts',
      icon: Landmark,
      route: '/screens/payments-expenses',
      visible: can('view', 'banking') || can('view', 'expenses'),
    },
    {
      title: 'Accounting & Financial Reports',
      sub: 'Trial Balance, P&L, Balance Sheet, Ageing & GST Summaries',
      icon: BarChart3,
      route: '/screens/accounting-reports',
      visible: can('view', 'accounting') || can('view', 'reports'),
    },
    {
      title: 'Team Members',
      sub: 'Invite staff via Brevo email, change roles, revoke access',
      icon: UserPlus,
      route: '/screens/team-members',
      visible: can('view', 'team'),
    },
    {
      title: 'Client Collaboration & Portal',
      sub: 'Document requests, camera/PDF uploads & isolated client access',
      icon: FolderKanban,
      route: '/screens/client-collaboration',
      visible: true,
    },
    {
      title: 'Business Profile & Settings',
      sub: 'Company GSTIN, Bank/UPI QR, Biometric Lock & Workspace Switch',
      icon: Settings,
      route: '/screens/settings',
      visible: true,
    },
  ].filter((item) => item.visible);

  return (
    <ScreenShell isOnline={isOnline}>
      <SectionHeader
        title="Business Workspace"
        subtitle={`${activeBusinessName || 'My Business'} • Role: ${activeBusinessRole || 'member'}`}
      />

      {items.map((item) => {
        const Icon = item.icon;
        return (
          <TouchableOpacity
            key={item.route}
            activeOpacity={0.8}
            onPress={() => router.push(item.route as any)}
          >
            <BgCard style={styles.row}>
              <View style={styles.iconWrap}>
                <Icon size={18} color={BG_COLORS.blue} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.title}>{item.title}</Text>
                <Text style={styles.sub}>{item.sub}</Text>
              </View>
              <ChevronRight size={18} color={BG_COLORS.muted} />
            </BgCard>
          </TouchableOpacity>
        );
      })}
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  iconWrap: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: BG_COLORS.blueSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { fontSize: 14, fontWeight: '800', color: BG_COLORS.navy },
  sub: { fontSize: 11, color: BG_COLORS.muted, marginTop: 2 },
});
