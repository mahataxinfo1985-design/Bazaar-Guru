import React, { useEffect, useState } from 'react';
import { Alert, Switch, Text, View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { Building2, LogOut, Shield } from 'lucide-react-native';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { useWorkspaceData } from '../../hooks/useWorkspaceData';
import { useAppStore } from '../../store/useAppStore';
import { mobileApi } from '../../lib/api';
import { isBiometricSupported } from '../../services/biometrics';
import { BG_COLORS } from '../../theme/tokens';
import {
  BgCard,
  BgInput,
  BusinessSelectorModal,
  OutlineButton,
  PrimaryButton,
  ScreenShell,
  SectionHeader,
} from '../../components/ui';

export default function SettingsScreen() {
  const queryClient = useQueryClient();
  const {
    user,
    businesses,
    activeBusinessId,
    activeBusinessName,
    activeBusinessRole,
    isOnline,
    biometricEnabled,
    toggleBiometrics,
    selectBusiness,
    can,
    signOut,
  } = useAuthBusiness();
  const lastSyncedAt = useAppStore((s) => s.lastSyncedAt);
  const { data } = useWorkspaceData();

  const [bizName, setBizName] = useState('');
  const [gstin, setGstin] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [upiId, setUpiId] = useState('');
  const [bankName, setBankName] = useState('');
  const [bankAcc, setBankAcc] = useState('');
  const [bankIfsc, setBankIfsc] = useState('');
  const [bioAvailable, setBioAvailable] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    isBiometricSupported().then(setBioAvailable);
  }, []);

  useEffect(() => {
    if (!data?.profile) return;
    setBizName(data.profile.name || '');
    setGstin(data.profile.gstin || '');
    setPhone(data.profile.phone || '');
    setAddress(data.profile.address || '');
    setUpiId(data.profile.upiId || '');
    setBankName(data.profile.bankName || '');
    setBankAcc(data.profile.bankAccount || '');
    setBankIfsc(data.profile.bankIFSC || '');
  }, [data?.profile]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await mobileApi.updateSettings({
        name: bizName.trim(),
        gstin: gstin.trim().toUpperCase(),
        phone: phone.trim(),
        address: address.trim(),
        upiId: upiId.trim(),
        bankName: bankName.trim(),
        bankAccount: bankAcc.trim(),
        bankIFSC: bankIfsc.trim().toUpperCase(),
      });
      await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
      Alert.alert('Settings Saved', 'Updated across desktop & mobile.');
    } catch (err: any) {
      Alert.alert('Save Failed', err?.message || 'Unable to save settings.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <ScreenShell isOnline={isOnline} lastSyncedAt={lastSyncedAt}>
      <SectionHeader
        title="Settings"
        subtitle={`${user?.email || 'Account'} • Role: ${activeBusinessRole || 'member'}`}
      />

      {/* Business Context & Switcher */}
      <BgCard style={{ gap: 8 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Building2 size={16} color={BG_COLORS.blue} />
          <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
            Active Workspace: {activeBusinessName || 'My Business'}
          </Text>
        </View>
        <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>
          Last cloud sync: {lastSyncedAt ? new Date(lastSyncedAt).toLocaleString() : 'Live'}
        </Text>
        <OutlineButton title="Switch Business Workspace" onPress={() => setSwitcherOpen(true)} />
      </BgCard>

      {/* Biometric Lock */}
      <BgCard style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <View style={{ flex: 1, gap: 2 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Shield size={15} color={BG_COLORS.green} />
            <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
              Biometric App Lock
            </Text>
          </View>
          <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>
            {bioAvailable
              ? 'Require Face ID / Fingerprint when opening Bazaar-Guru.'
              : 'Device biometrics not enrolled on this phone/emulator.'}
          </Text>
        </View>
        <Switch
          value={biometricEnabled}
          disabled={!bioAvailable}
          onValueChange={toggleBiometrics}
          trackColor={{ false: BG_COLORS.border, true: BG_COLORS.green }}
        />
      </BgCard>

      {/* Business Identity & Bank/UPI */}
      <BgCard style={{ gap: 10 }}>
        <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
          Business Profile & UPI QR
        </Text>
        <BgInput label="Trade / Legal Name" value={bizName} onChangeText={setBizName} />
        <BgInput label="GSTIN" autoCapitalize="characters" value={gstin} onChangeText={setGstin} />
        <BgInput label="Phone" keyboardType="phone-pad" value={phone} onChangeText={setPhone} />
        <BgInput label="Billing Address" value={address} onChangeText={setAddress} />
        <BgInput label="UPI ID (Embeds live QR on Invoice PDF)" autoCapitalize="none" value={upiId} onChangeText={setUpiId} placeholder="merchant@upi" />
        <BgInput label="Bank Name" value={bankName} onChangeText={setBankName} />
        <BgInput label="Bank Account Number" value={bankAcc} onChangeText={setBankAcc} />
        <BgInput label="IFSC Code" autoCapitalize="characters" value={bankIfsc} onChangeText={setBankIfsc} />

        {can('manage_settings', 'settings') ? (
          <PrimaryButton title="Save Settings" loading={saving} onPress={handleSave} />
        ) : (
          <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>
            Only Owners or Admins can modify business settings.
          </Text>
        )}
      </BgCard>

      <OutlineButton
        title="Sign Out"
        color={BG_COLORS.red}
        icon={<LogOut size={15} color={BG_COLORS.red} />}
        onPress={() =>
          Alert.alert('Sign Out?', 'Clear encrypted session from this device?', [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Sign Out', style: 'destructive', onPress: signOut },
          ])
        }
      />

      <BusinessSelectorModal
        visible={switcherOpen}
        businesses={businesses}
        activeBusinessId={activeBusinessId}
        onSelect={async (id) => {
          setSwitcherOpen(false);
          await selectBusiness(id);
        }}
        onClose={() => setSwitcherOpen(false)}
      />
    </ScreenShell>
  );
}
