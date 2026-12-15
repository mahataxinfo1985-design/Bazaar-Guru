import React, { useEffect, useState } from 'react';
import { Alert, ScrollView, Switch, Text, TouchableOpacity, View } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { Building2, Download, LogOut, Shield } from 'lucide-react-native';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { useWorkspaceData } from '../../hooks/useWorkspaceData';
import { useAppStore } from '../../store/useAppStore';
import { mobileApi } from '../../lib/api';
import { isBiometricSupported } from '../../services/biometrics';
import { loadUnconfirmedDrafts } from '../../storage/draftStorage';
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

type SettingsSection = 'profile' | 'bank' | 'backup' | 'security';

export default function SettingsScreen() {
  const router = useRouter();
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

  const [section, setSection] = useState<SettingsSection>('profile');
  const [bizName, setBizName] = useState('');
  const [gstin, setGstin] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [stateName, setStateName] = useState('Maharashtra');
  const [address, setAddress] = useState('');
  const [termsTemplate, setTermsTemplate] = useState('');

  const [upiId, setUpiId] = useState('');
  const [bankName, setBankName] = useState('');
  const [bankAcc, setBankAcc] = useState('');
  const [bankIfsc, setBankIfsc] = useState('');
  const [bankBranch, setBankBranch] = useState('');

  const [bioAvailable, setBioAvailable] = useState(false);
  const [draftCount, setDraftCount] = useState(0);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    isBiometricSupported().then(setBioAvailable);
  }, []);

  useEffect(() => {
    if (activeBusinessId) {
      loadUnconfirmedDrafts(activeBusinessId).then((d) => setDraftCount(d.length));
    }
  }, [activeBusinessId]);

  useEffect(() => {
    if (!data?.profile) return;
    setBizName(data.profile.name || '');
    setGstin(data.profile.gstin || '');
    setPhone(data.profile.phone || '');
    setEmail(data.profile.email || '');
    setStateName(data.profile.state || 'Maharashtra');
    setAddress(data.profile.address || '');
    setTermsTemplate(data.profile.termsTemplate || '');
    setUpiId(data.profile.upiId || '');
    setBankName(data.profile.bankName || '');
    setBankAcc(data.profile.bankAccount || '');
    setBankIfsc(data.profile.bankIFSC || '');
    setBankBranch(data.profile.bankBranch || '');
  }, [data?.profile]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await mobileApi.updateSettings({
        name: bizName.trim(),
        gstin: gstin.trim().toUpperCase(),
        phone: phone.trim(),
        email: email.trim(),
        state: stateName.trim() || 'Maharashtra',
        address: address.trim(),
        termsTemplate: termsTemplate.trim(),
        upiId: upiId.trim(),
        bankName: bankName.trim(),
        bankAccount: bankAcc.trim(),
        bankIFSC: bankIfsc.trim().toUpperCase(),
        bankBranch: bankBranch.trim(),
      });
      await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
      Alert.alert('Settings Saved', 'Updated across desktop & mobile.');
    } catch (err: any) {
      Alert.alert('Save Failed', err?.message || 'Unable to save settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleExportJsonBackup = async () => {
    if (!data) {
      Alert.alert('Not Ready', 'Wait for workspace data to finish loading.');
      return;
    }
    try {
      const snapshot = {
        format: 'bazaar-guru-mobile-export-v1',
        exportedAt: new Date().toISOString(),
        businessId: activeBusinessId,
        profile: data.profile,
        parties: data.parties,
        items: data.items,
        invoices: data.invoices,
        expenses: data.expenses,
        paymentVouchers: data.paymentVouchers,
      };
      const fileUri = `${FileSystem.cacheDirectory}bazaarguru_backup_${Date.now()}.json`;
      await FileSystem.writeAsStringAsync(fileUri, JSON.stringify(snapshot, null, 2));
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(fileUri, {
          mimeType: 'application/json',
          dialogTitle: 'Export Business Backup (.json)',
        });
      } else {
        Alert.alert('Exported', `Backup file written to cache: ${fileUri}`);
      }
    } catch (err: any) {
      Alert.alert('Backup Error', err?.message || 'Unable to export backup JSON.');
    }
  };

  return (
    <ScreenShell isOnline={isOnline} lastSyncedAt={lastSyncedAt}>
      <SectionHeader
        title="Settings Centre"
        subtitle={`${user?.email || 'Account'} • Role: ${activeBusinessRole || 'member'}`}
      />

      {/* Active Workspace & Quick Switcher Card */}
      <BgCard style={{ gap: 10 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <View style={{ width: 34, height: 34, borderRadius: 9, backgroundColor: BG_COLORS.blueSoft, alignItems: 'center', justifyContent: 'center' }}>
            <Building2 size={17} color={BG_COLORS.blue} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 13.5, fontWeight: '800', color: BG_COLORS.navy }}>
              {activeBusinessName || 'My Business'}
            </Text>
            <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>
              Role: {activeBusinessRole || 'member'} • {businesses.length} workspace(s)
            </Text>
          </View>
        </View>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <OutlineButton
              title="Switch Workspace"
              color={BG_COLORS.blue}
              onPress={() => setSwitcherOpen(true)}
            />
          </View>
          <View style={{ flex: 1 }}>
            <OutlineButton
              title="Manage All"
              onPress={() => router.push('/workspace-select')}
            />
          </View>
        </View>
      </BgCard>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
        {(
          [
            { id: 'profile', label: 'Business Profile' },
            { id: 'bank', label: 'Bank & UPI QR' },
            { id: 'backup', label: 'Backup & Drafts' },
            { id: 'security', label: 'Security & Account' },
          ] as const
        ).map((t) => (
          <TouchableOpacity
            key={t.id}
            onPress={() => setSection(t.id)}
            style={{
              paddingHorizontal: 13,
              paddingVertical: 8,
              borderRadius: 9,
              borderWidth: 1,
              borderColor: section === t.id ? BG_COLORS.blue : BG_COLORS.border,
              backgroundColor: section === t.id ? BG_COLORS.blue : BG_COLORS.white,
            }}
          >
            <Text style={{ fontSize: 12, fontWeight: '700', color: section === t.id ? '#FFFFFF' : BG_COLORS.muted }}>
              {t.label}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      {section === 'profile' ? (
        <BgCard style={{ gap: 10 }}>
          <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
            Business Identity & Address
          </Text>
          <BgInput label="Trade / Legal Name" value={bizName} onChangeText={setBizName} />
          <BgInput label="Corporate GSTIN" autoCapitalize="characters" value={gstin} onChangeText={setGstin} />
          <BgInput label="Primary State" value={stateName} onChangeText={setStateName} />
          <BgInput label="Business Email" autoCapitalize="none" value={email} onChangeText={setEmail} />
          <BgInput label="Phone Number" keyboardType="phone-pad" value={phone} onChangeText={setPhone} />
          <BgInput label="Billing Address" value={address} onChangeText={setAddress} />
          <BgInput label="Invoice Terms & Footer Notes" value={termsTemplate} onChangeText={setTermsTemplate} />

          {can('manage_settings', 'settings') ? (
            <PrimaryButton title="Save Business Profile" loading={saving} onPress={handleSave} />
          ) : (
            <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>
              Only Owners or Admins can modify business settings.
            </Text>
          )}
        </BgCard>
      ) : null}

      {section === 'bank' ? (
        <BgCard style={{ gap: 10 }}>
          <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
            Bank Details & Live UPI QR
          </Text>
          <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>
            When a UPI ID is saved, Bazaar-Guru automatically embeds a live payment QR code into every invoice PDF. Leaving bank fields empty omits bank transfer blocks cleanly.
          </Text>
          <BgInput label="Merchant UPI ID" autoCapitalize="none" value={upiId} onChangeText={setUpiId} placeholder="merchant@upi" />
          <BgInput label="Bank Name" value={bankName} onChangeText={setBankName} />
          <BgInput label="Bank Account Number" value={bankAcc} onChangeText={setBankAcc} />
          <BgInput label="IFSC Code" autoCapitalize="characters" value={bankIfsc} onChangeText={setBankIfsc} />
          <BgInput label="Branch Name" value={bankBranch} onChangeText={setBankBranch} />

          {can('manage_settings', 'settings') ? (
            <PrimaryButton title="Save Bank & UPI Details" loading={saving} onPress={handleSave} />
          ) : null}
        </BgCard>
      ) : null}

      {section === 'backup' ? (
        <BgCard style={{ gap: 10 }}>
          <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
            Data Export & Local Drafts
          </Text>
          <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>
            Export a full JSON snapshot of your business records (profile, parties, items, invoices, expenses, vouchers) or manage unconfirmed device drafts.
          </Text>
          <OutlineButton
            title="Export Business Backup (.json)"
            color={BG_COLORS.blue}
            icon={<Download size={15} color={BG_COLORS.blue} />}
            onPress={handleExportJsonBackup}
          />
          <PrimaryButton
            title="Open Complete Backup & Restore (.invbak / .vyb)"
            onPress={() => router.push('/screens/backup-manager')}
          />
          <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>
            Unconfirmed local drafts on this device: {draftCount}
          </Text>
        </BgCard>
      ) : null}

      {section === 'security' ? (
        <>
          <BgCard style={{ gap: 8 }}>
            <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
              Account Session & Cloud Sync
            </Text>
            <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>
              Last cloud sync: {lastSyncedAt ? new Date(lastSyncedAt).toLocaleString() : 'Live'}
            </Text>
          </BgCard>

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
        </>
      ) : null}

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
