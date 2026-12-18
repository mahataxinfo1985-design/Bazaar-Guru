import React from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TextInputProps,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Building2, Check, Lock, WifiOff, X } from 'lucide-react-native';
import { confirmAction } from '../lib/confirm';
import { BG_COLORS, BG_RADIUS, BG_SPACING } from '../theme/tokens';
import type { UserBusinessEntry } from '../providers/AuthBusinessProvider';

export function ConnectionBanner({
  isOnline,
  lastSyncedAt,
}: {
  isOnline: boolean;
  lastSyncedAt: string | null;
}) {
  if (isOnline) return null;
  return (
    <View style={styles.offlineBanner}>
      <WifiOff size={15} color={BG_COLORS.red} />
      <Text style={styles.offlineText}>
        Offline mode — showing cached data
        {lastSyncedAt ? ` (last synced ${new Date(lastSyncedAt).toLocaleTimeString()})` : ''}.
        Financial submissions require an active connection.
      </Text>
    </View>
  );
}

export function ScreenShell({
  children,
  scroll = true,
  isOnline = true,
  lastSyncedAt = null,
  keyboardAvoiding = true,
}: {
  children: React.ReactNode;
  scroll?: boolean;
  isOnline?: boolean;
  lastSyncedAt?: string | null;
  keyboardAvoiding?: boolean;
}) {
  const inner = (
    <>
      <ConnectionBanner isOnline={isOnline} lastSyncedAt={lastSyncedAt} />
      {scroll ? (
        <ScrollView
          style={styles.flex}
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
        >
          {children}
        </ScrollView>
      ) : (
        <View style={[styles.flex, styles.scrollContent]}>{children}</View>
      )}
    </>
  );

  return (
    <SafeAreaView style={styles.safe} edges={['left', 'right', 'bottom']}>
      {keyboardAvoiding ? (
        <KeyboardAvoidingView
          style={styles.flex}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          {inner}
        </KeyboardAvoidingView>
      ) : (
        inner
      )}
    </SafeAreaView>
  );
}

export function BgCard({
  children,
  style,
}: {
  children: React.ReactNode;
  style?: any;
}) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function SectionHeader({
  title,
  subtitle,
  right,
}: {
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
}) {
  return (
    <View style={styles.sectionHeader}>
      <View style={{ flex: 1 }}>
        <Text style={styles.sectionTitle}>{title}</Text>
        {subtitle ? <Text style={styles.sectionSub}>{subtitle}</Text> : null}
      </View>
      {right}
    </View>
  );
}

export function PrimaryButton({
  title,
  onPress,
  disabled,
  loading,
  color = BG_COLORS.orange,
  icon,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  loading?: boolean;
  color?: string;
  icon?: React.ReactNode;
}) {
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: Boolean(disabled || loading), busy: Boolean(loading) }}
      activeOpacity={0.8}
      disabled={disabled || loading}
      onPress={onPress}
      style={[
        styles.primaryBtn,
        { backgroundColor: color, opacity: disabled || loading ? 0.55 : 1 },
      ]}
    >
      {loading ? (
        <ActivityIndicator size="small" color="#FFFFFF" />
      ) : (
        <View style={styles.btnInner}>
          {icon}
          <Text style={styles.primaryBtnText}>{title}</Text>
        </View>
      )}
    </TouchableOpacity>
  );
}

export function OutlineButton({
  title,
  onPress,
  disabled,
  color = BG_COLORS.navy,
  icon,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  color?: string;
  icon?: React.ReactNode;
}) {
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: Boolean(disabled) }}
      activeOpacity={0.8}
      disabled={disabled}
      onPress={onPress}
      style={[styles.outlineBtn, { opacity: disabled ? 0.5 : 1 }]}
    >
      <View style={styles.btnInner}>
        {icon}
        <Text style={[styles.outlineBtnText, { color }]}>{title}</Text>
      </View>
    </TouchableOpacity>
  );
}

export function BgInput({
  label,
  error,
  style,
  ...props
}: TextInputProps & { label?: string; error?: string }) {
  return (
    <View style={styles.inputGroup}>
      {label ? <Text style={styles.inputLabel}>{label}</Text> : null}
      <TextInput
        placeholderTextColor="#7C8EA1"
        style={[styles.input, error ? { borderColor: BG_COLORS.red } : null, style]}
        {...props}
      />
      {error ? <Text style={styles.inputError}>{error}</Text> : null}
    </View>
  );
}

export function Badge({
  label,
  tone = 'blue',
}: {
  label: string;
  tone?: 'blue' | 'orange' | 'green' | 'red' | 'neutral';
}) {
  const map = {
    blue: { bg: BG_COLORS.blueSoft, fg: BG_COLORS.blue },
    orange: { bg: BG_COLORS.orangeSoft, fg: BG_COLORS.orange },
    green: { bg: BG_COLORS.greenSoft, fg: BG_COLORS.green },
    red: { bg: BG_COLORS.redSoft, fg: BG_COLORS.red },
    neutral: { bg: '#F1ECE2', fg: BG_COLORS.muted },
  }[tone];

  return (
    <View style={[styles.badge, { backgroundColor: map.bg }]}>
      <Text style={[styles.badgeText, { color: map.fg }]}>{label}</Text>
    </View>
  );
}

export function BusinessSelectorModal({
  visible,
  businesses,
  activeBusinessId,
  onSelect,
  onClose,
}: {
  visible: boolean;
  businesses: UserBusinessEntry[];
  activeBusinessId: string | null;
  onSelect: (businessId: string) => void;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" statusBarTranslucent onRequestClose={onClose}>
      <Pressable style={styles.modalBackdrop} onPress={onClose}>
        <Pressable
          style={[styles.modalSheet, { paddingBottom: Math.max(insets.bottom, 18) }]}
          onPress={() => {}}
          accessibilityViewIsModal
        >
          <View style={styles.modalHeader}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Building2 size={18} color={BG_COLORS.blue} />
              <Text style={styles.modalTitle}>Switch Business Workspace</Text>
            </View>
            <TouchableOpacity
              onPress={onClose}
              style={styles.closeIconBtn}
              accessibilityRole="button"
              accessibilityLabel="Close business switcher"
            >
              <X size={20} color={BG_COLORS.muted} />
            </TouchableOpacity>
          </View>
          <ScrollView style={{ maxHeight: 360 }} keyboardShouldPersistTaps="handled">
            {businesses.map((b) => {
              const selected = b.businessId === activeBusinessId;
              return (
                <TouchableOpacity
                  key={b.businessId}
                  onPress={() => onSelect(b.businessId)}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  accessibilityLabel={`${b.name}, role ${b.role}`}
                  style={[
                    styles.bizRow,
                    selected && { backgroundColor: BG_COLORS.blueSoft, borderColor: BG_COLORS.blue },
                  ]}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={styles.bizName}>{b.name}</Text>
                    <Text style={styles.bizRole}>Role: {b.role}</Text>
                  </View>
                  {selected ? <Check size={18} color={BG_COLORS.blue} /> : null}
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

export function BiometricLockOverlay({
  visible,
  error,
  onUnlock,
  onSignOut,
}: {
  visible: boolean;
  error?: string | null;
  onUnlock: () => void;
  onSignOut: () => void;
}) {
  if (!visible) return null;
  return (
    <Modal visible={visible} animationType="fade" transparent={false} onRequestClose={() => {}}>
      <SafeAreaView style={[styles.safe, { justifyContent: 'center', alignItems: 'center', padding: 24 }]}>
        <View style={[styles.card, { width: '100%', maxWidth: 360, alignItems: 'center', gap: 14 }]}>
          <View
            style={{
              width: 56,
              height: 56,
              borderRadius: 28,
              backgroundColor: BG_COLORS.blueSoft,
              justifyContent: 'center',
              alignItems: 'center',
            }}
          >
            <Lock size={26} color={BG_COLORS.blue} />
          </View>
          <Text style={{ fontSize: 18, fontWeight: '800', color: BG_COLORS.navy }}>
            Bazaar-Guru Locked
          </Text>
          <Text style={{ fontSize: 13, color: BG_COLORS.muted, textAlign: 'center' }}>
            Verify Face ID, Fingerprint, or device passcode to continue accessing your business workspace.
          </Text>
          {error ? (
            <View style={{ width: '100%', backgroundColor: BG_COLORS.redSoft, borderRadius: 8, padding: 10 }}>
              <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.red, textAlign: 'center' }}>
                {error}
              </Text>
            </View>
          ) : null}
          <View style={{ width: '100%', gap: 10 }}>
            <PrimaryButton title="Unlock Workspace" onPress={onUnlock} />
            <OutlineButton
              title="Sign Out Instead"
              color={BG_COLORS.red}
              onPress={() =>
                confirmAction({
                  title: 'Sign Out?',
                  message: 'Clear your session from this device?',
                  confirmText: 'Sign Out',
                  destructive: true,
                  onConfirm: onSignOut,
                })
              }
            />
          </View>
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  safe: { flex: 1, backgroundColor: BG_COLORS.background },
  scrollContent: { padding: BG_SPACING.lg, gap: BG_SPACING.md },
  offlineBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: BG_COLORS.redSoft,
    borderBottomWidth: 1,
    borderBottomColor: '#F4C7C7',
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  offlineText: { flex: 1, fontSize: 11, color: BG_COLORS.red, fontWeight: '600' },
  card: {
    backgroundColor: BG_COLORS.card,
    borderRadius: BG_RADIUS.md,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    padding: 14,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
    gap: 8,
  },
  sectionTitle: { fontSize: 17, fontWeight: '800', color: BG_COLORS.navy },
  sectionSub: { fontSize: 12, color: BG_COLORS.muted, marginTop: 2 },
  primaryBtn: {
    minHeight: 44,
    borderRadius: BG_RADIUS.sm,
    paddingVertical: 11,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  outlineBtn: {
    minHeight: 44,
    borderRadius: BG_RADIUS.sm,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    backgroundColor: BG_COLORS.card,
    paddingVertical: 10,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  outlineBtnText: { fontSize: 13, fontWeight: '700' },
  btnInner: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  inputGroup: { gap: 4 },
  inputLabel: { fontSize: 12, fontWeight: '700', color: BG_COLORS.muted },
  input: {
    height: 44,
    borderRadius: BG_RADIUS.sm,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    backgroundColor: BG_COLORS.surfaceSoft,
    paddingHorizontal: 12,
    fontSize: 14,
    color: BG_COLORS.navy,
  },
  inputError: { fontSize: 11, color: BG_COLORS.red, fontWeight: '600' },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: BG_RADIUS.full,
    alignSelf: 'flex-start',
  },
  badgeText: { fontSize: 10, fontWeight: '800', textTransform: 'uppercase' },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(18, 38, 58, 0.45)',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    backgroundColor: BG_COLORS.card,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 18,
    gap: 12,
    borderTopWidth: 1,
    borderColor: BG_COLORS.border,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  modalTitle: { fontSize: 16, fontWeight: '800', color: BG_COLORS.navy },
  closeIconBtn: {
    minWidth: 44,
    minHeight: 44,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bizRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    borderRadius: BG_RADIUS.sm,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    backgroundColor: BG_COLORS.surfaceSoft,
    marginBottom: 8,
  },
  bizName: { fontSize: 14, fontWeight: '700', color: BG_COLORS.navy },
  bizRole: { fontSize: 11, color: BG_COLORS.muted, textTransform: 'capitalize', marginTop: 2 },
});
