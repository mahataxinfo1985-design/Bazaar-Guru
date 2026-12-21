import React, { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  KeyboardAvoidingView,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Building2, CheckCircle2, ChevronRight, LogOut, Plus } from 'lucide-react-native';
import { confirmAction } from '../lib/confirm';
import { useAuthBusiness } from '../providers/AuthBusinessProvider';
import { useAppStore } from '../store/useAppStore';
import { BG_COLORS } from '../theme/tokens';
import { Badge, BgCard, BgInput, OutlineButton, PrimaryButton } from '../components/ui';

export default function WorkspaceSelectScreen() {
  const router = useRouter();
  const {
    user,
    businesses,
    pendingInvitations,
    activeBusinessId,
    businessError,
    refreshBusinesses,
    selectBusiness,
    createBusiness,
    signOut,
  } = useAuthBusiness();
  const setWorkspaceConfirmed = useAppStore((s) => s.setWorkspaceConfirmed);

  const [newName, setNewName] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const handleEnterWorkspace = async (businessId: string) => {
    setBusyId(businessId);
    try {
      await selectBusiness(businessId);
      setWorkspaceConfirmed(true);
      router.replace('/(tabs)/dashboard');
    } catch (err: any) {
      Alert.alert('Unable to Open Workspace', err?.message || 'Try selecting again.');
    } finally {
      setBusyId(null);
    }
  };

  const handleCreate = async () => {
    if (!newName.trim()) {
      Alert.alert('Workspace Name Required', 'Enter a business or shop name.');
      return;
    }
    setCreating(true);
    try {
      await createBusiness(newName.trim());
      setNewName('');
      setWorkspaceConfirmed(true);
      router.replace('/(tabs)/dashboard');
    } catch (err: any) {
      Alert.alert('Creation Failed', err?.message || 'Unable to create workspace.');
    } finally {
      setCreating(false);
    }
  };

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await refreshBusinesses();
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['bottom', 'left', 'right']}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
      <ScrollView
        contentContainerStyle={styles.container}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={BG_COLORS.orange} />
        }
      >
        <View style={styles.hero}>
          <Image source={require('../assets/logo.png')} style={styles.logo} />
          <Text style={styles.title}>Select Business Workspace</Text>
          <Text style={styles.sub}>
            Signed in as {user?.email || 'Authenticated User'}
          </Text>
        </View>

        {pendingInvitations && pendingInvitations.length > 0 ? (
          <BgCard style={{ borderColor: BG_COLORS.blue, backgroundColor: BG_COLORS.blueSoft, gap: 6 }}>
            <Text style={{ fontSize: 13, color: BG_COLORS.navy, fontWeight: '800' }}>
              Pending Team Invitation
            </Text>
            <Text style={{ fontSize: 12, color: BG_COLORS.navy, lineHeight: 17 }}>
              You were invited to join{' '}
              {pendingInvitations.map((i) => `${i.businessName} (${i.assignedRole.replace('_', ' ')})`).join(', ')}.
              Open the invitation link sent to your email to join directly without creating a separate empty workspace.
            </Text>
          </BgCard>
        ) : null}

        {businessError ? (
          <BgCard style={{ borderColor: BG_COLORS.red, backgroundColor: BG_COLORS.redSoft }}>
            <Text style={{ fontSize: 12, color: BG_COLORS.red, fontWeight: '700' }}>
              {businessError}
            </Text>
          </BgCard>
        ) : null}

        <BgCard style={{ gap: 10 }}>
          <Text style={styles.sectionTitle}>
            Your Workspaces ({businesses.length})
          </Text>
          {businesses.length === 0 ? (
            <Text style={{ fontSize: 12.5, color: BG_COLORS.muted, paddingVertical: 6 }}>
              No business workspaces found for your account yet. Create your first workspace below.
            </Text>
          ) : (
            businesses.map((biz) => {
              const isSelected = biz.businessId === activeBusinessId;
              const isLoading = busyId === biz.businessId;
              return (
                <TouchableOpacity
                  key={biz.businessId}
                  onPress={() => void handleEnterWorkspace(biz.businessId)}
                  disabled={Boolean(busyId) || creating}
                  style={[styles.bizRow, isSelected && styles.bizRowActive]}
                  activeOpacity={0.8}
                  accessibilityRole="button"
                  accessibilityLabel={`Open ${biz.name} workspace, role ${biz.role}`}
                  accessibilityState={{ selected: isSelected, disabled: Boolean(busyId) || creating }}
                >
                  <View style={[styles.iconBox, isSelected && { backgroundColor: BG_COLORS.blue }]}>
                    <Building2 size={18} color={isSelected ? BG_COLORS.white : BG_COLORS.blue} />
                  </View>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={styles.bizName}>{biz.name}</Text>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <Badge label={biz.role.replace('_', ' ')} tone="blue" />
                      {biz.isOwner ? <Badge label="Owner" tone="orange" /> : null}
                    </View>
                  </View>
                  {isLoading ? (
                    <ActivityIndicator size="small" color={BG_COLORS.orange} />
                  ) : isSelected ? (
                    <CheckCircle2 size={18} color={BG_COLORS.blue} />
                  ) : (
                    <ChevronRight size={18} color={BG_COLORS.muted} />
                  )}
                </TouchableOpacity>
              );
            })
          )}
        </BgCard>

        <BgCard style={{ gap: 10 }}>
          <Text style={styles.sectionTitle}>Create New Workspace</Text>
          <BgInput
            label="Business / Company Name"
            value={newName}
            onChangeText={setNewName}
            placeholder="e.g. D K India Rubber Works"
          />
          <PrimaryButton
            title="Create & Enter Workspace"
            icon={<Plus size={15} color={BG_COLORS.white} />}
            loading={creating}
            onPress={handleCreate}
          />
        </BgCard>

        <OutlineButton
          title="Sign Out"
          color={BG_COLORS.red}
          icon={<LogOut size={15} color={BG_COLORS.red} />}
          onPress={() =>
            confirmAction({
              title: 'Sign Out?',
              message: 'Clear your session from this device?',
              confirmText: 'Sign Out',
              destructive: true,
              onConfirm: signOut,
            })
          }
        />
      </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: BG_COLORS.background },
  container: { padding: 18, gap: 14 },
  hero: { alignItems: 'center', gap: 4, paddingVertical: 8 },
  logo: { width: 150, height: 50, resizeMode: 'contain' },
  title: { fontSize: 19, fontWeight: '800', color: BG_COLORS.navy, marginTop: 4 },
  sub: { fontSize: 12, color: BG_COLORS.muted },
  sectionTitle: { fontSize: 14, fontWeight: '800', color: BG_COLORS.navy },
  bizRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    backgroundColor: BG_COLORS.surfaceSoft,
  },
  bizRowActive: {
    borderColor: BG_COLORS.blue,
    backgroundColor: BG_COLORS.blueSoft,
  },
  iconBox: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: BG_COLORS.blueSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bizName: { fontSize: 14.5, fontWeight: '800', color: BG_COLORS.navy },
});
