import React, { useEffect, useState } from 'react';
import { Alert, Image, ScrollView, Switch, Text, TouchableOpacity, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { Building2, ImagePlus, LogOut, Shield } from 'lucide-react-native';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { useWorkspaceData } from '../../hooks/useWorkspaceData';
import { useAppStore } from '../../store/useAppStore';
import { mobileApi } from '../../lib/api';
import { confirmAction } from '../../lib/confirm';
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

type SettingsSection = 'profile' | 'gst_numbering' | 'bank' | 'backup' | 'security';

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
  const [logoUrl, setLogoUrl] = useState('');
  const [signatureUrl, setSignatureUrl] = useState('');

  const [gstRegime, setGstRegime] = useState<'regular' | 'composition' | 'sez_unit' | 'sez_developer' | 'unregistered'>('regular');
  const [defaultGstRate, setDefaultGstRate] = useState('18');
  const [roundOffTaxMode, setRoundOffTaxMode] = useState<'item' | 'total'>('total');
  const [taxInclusiveDefault, setTaxInclusiveDefault] = useState(false);
  const [ewayBillThreshold, setEwayBillThreshold] = useState('50000');

  const [salesPrefix, setSalesPrefix] = useState('INV-');
  const [purchasePrefix, setPurchasePrefix] = useState('PUR-');
  const [quotationPrefix, setQuotationPrefix] = useState('QT-');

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
    setLogoUrl(data.profile.logoUrl || '');
    setSignatureUrl(data.profile.signatureUrl || '');
    setGstRegime((data.profile.gstRegime as any) || (data.profile.isComposition ? 'composition' : 'regular'));
    setDefaultGstRate(String(data.profile.defaultGstRate ?? 18));
    setRoundOffTaxMode((data.profile.roundOffTaxMode as any) || 'total');
    setTaxInclusiveDefault(Boolean(data.profile.taxInclusiveDefault));
    setEwayBillThreshold(String(data.profile.ewayBillThreshold ?? 50000));
    const sp = (data as any).settingsPayload || {};
    if (sp?.numbering?.salesPrefix) setSalesPrefix(sp.numbering.salesPrefix);
    if (sp?.numbering?.purchasePrefix) setPurchasePrefix(sp.numbering.purchasePrefix);
    if (sp?.numbering?.quotationPrefix) setQuotationPrefix(sp.numbering.quotationPrefix);
    setUpiId(data.profile.upiId || '');
    setBankName(data.profile.bankName || '');
    setBankAcc(data.profile.bankAccount || '');
    setBankIfsc(data.profile.bankIFSC || '');
    setBankBranch(data.profile.bankBranch || '');
  }, [data?.profile]);

  const pickBrandImage = async (kind: 'logo' | 'signature') => {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        Alert.alert('Permission Required', 'Allow photo library permission to select your logo or signature.');
        return;
      }
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        quality: 0.7,
        base64: true,
      });
      if (res.canceled || !res.assets?.[0]?.base64) return;
      const mime = res.assets[0].mimeType || 'image/png';
      const dataUrl = `data:${mime};base64,${res.assets[0].base64}`;
      if (kind === 'logo') setLogoUrl(dataUrl);
      else setSignatureUrl(dataUrl);
    } catch (err: any) {
      Alert.alert('Image Error', err?.message || 'Unable to load image.');
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const existingSettings = ((data as any)?.settingsPayload || {}) as Record<string, any>;
      await mobileApi.updateSettings(
        {
          name: bizName.trim(),
          gstin: gstin.trim().toUpperCase(),
          phone: phone.trim(),
          email: email.trim(),
          state: stateName.trim() || 'Maharashtra',
          address: address.trim(),
          termsTemplate: termsTemplate.trim(),
          logoUrl: logoUrl || undefined,
          signatureUrl: signatureUrl || undefined,
          gstRegime,
          registrationType: gstRegime,
          isComposition: gstRegime === 'composition',
          defaultGstRate: Number(defaultGstRate || 18),
          roundOffTaxMode,
          taxInclusiveDefault,
          ewayBillThreshold: Number(ewayBillThreshold || 50000),
          upiId: upiId.trim(),
          bankName: bankName.trim(),
          bankAccount: bankAcc.trim(),
          bankIFSC: bankIfsc.trim().toUpperCase(),
          bankBranch: bankBranch.trim(),
        },
        {
          ...existingSettings,
          taxGst: {
            ...(existingSettings.taxGst || {}),
            registrationType: gstRegime,
            isComposition: gstRegime === 'composition',
            defaultGstRate: Number(defaultGstRate || 18),
            roundOffTaxMode,
            taxInclusiveDefault,
            ewayBillThreshold: Number(ewayBillThreshold || 50000),
          },
          numbering: {
            ...(existingSettings.numbering || {}),
            salesPrefix: salesPrefix.trim() || 'INV-',
            purchasePrefix: purchasePrefix.trim() || 'PUR-',
            quotationPrefix: quotationPrefix.trim() || 'QT-',
          },
        }
      );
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
            { id: 'gst_numbering', label: 'GST & Prefixes' },
            { id: 'bank', label: 'Bank & UPI QR' },
            { id: 'backup', label: 'Backup & Drafts' },
            { id: 'security', label: 'Security & Account' },
          ] as const
        ).map((t) => (
          <TouchableOpacity
            key={t.id}
            onPress={() => setSection(t.id)}
            accessibilityRole="button"
            accessibilityState={{ selected: section === t.id }}
            style={{
              minHeight: 42,
              justifyContent: 'center',
              paddingHorizontal: 14,
              paddingVertical: 9,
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

          {/* Business Logo & Signature */}
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <View style={{ flex: 1, gap: 6 }}>
              <OutlineButton
                title={logoUrl ? 'Change Logo' : 'Upload Logo'}
                icon={<ImagePlus size={14} color={BG_COLORS.navy} />}
                onPress={() => void pickBrandImage('logo')}
              />
              {logoUrl ? <Image source={{ uri: logoUrl }} style={{ width: 60, height: 34 }} resizeMode="contain" /> : null}
            </View>
            <View style={{ flex: 1, gap: 6 }}>
              <OutlineButton
                title={signatureUrl ? 'Change Signature' : 'Upload Signature'}
                icon={<ImagePlus size={14} color={BG_COLORS.navy} />}
                onPress={() => void pickBrandImage('signature')}
              />
              {signatureUrl ? <Image source={{ uri: signatureUrl }} style={{ width: 80, height: 34 }} resizeMode="contain" /> : null}
            </View>
          </View>

          {can('manage_settings', 'settings') ? (
            <PrimaryButton title="Save Business Profile" loading={saving} onPress={handleSave} />
          ) : (
            <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>
              Only Owners or Admins can modify business settings.
            </Text>
          )}
        </BgCard>
      ) : null}

      {section === 'gst_numbering' ? (
        <BgCard style={{ gap: 10 }}>
          <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
            GST Configuration & Invoice Numbering
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {(['regular', 'composition', 'sez_unit', 'unregistered'] as const).map((reg) => (
              <TouchableOpacity
                key={reg}
                onPress={() => setGstRegime(reg)}
                accessibilityRole="button"
                accessibilityState={{ selected: gstRegime === reg }}
                style={{
                  minHeight: 40,
                  justifyContent: 'center',
                  paddingHorizontal: 12,
                  paddingVertical: 8,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: gstRegime === reg ? BG_COLORS.blue : BG_COLORS.border,
                  backgroundColor: gstRegime === reg ? BG_COLORS.blue : BG_COLORS.white,
                }}
              >
                <Text style={{ fontSize: 11, fontWeight: '700', color: gstRegime === reg ? '#FFF' : BG_COLORS.muted }}>
                  {reg.toUpperCase()}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1 }}>
              <BgInput label="Default GST %" keyboardType="numeric" value={defaultGstRate} onChangeText={setDefaultGstRate} />
            </View>
            <View style={{ flex: 1 }}>
              <BgInput label="E-Way Threshold (₹)" keyboardType="numeric" value={ewayBillThreshold} onChangeText={setEwayBillThreshold} />
            </View>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy }}>Tax-Inclusive Item Rates Default</Text>
            <Switch value={taxInclusiveDefault} onValueChange={setTaxInclusiveDefault} />
          </View>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1 }}>
              <BgInput label="Sales Prefix" value={salesPrefix} onChangeText={setSalesPrefix} />
            </View>
            <View style={{ flex: 1 }}>
              <BgInput label="Purchase Prefix" value={purchasePrefix} onChangeText={setPurchasePrefix} />
            </View>
            <View style={{ flex: 1 }}>
              <BgInput label="Quote Prefix" value={quotationPrefix} onChangeText={setQuotationPrefix} />
            </View>
          </View>
          {can('manage_settings', 'settings') ? (
            <PrimaryButton title="Save GST & Numbering Settings" loading={saving} onPress={handleSave} />
          ) : null}
          <OutlineButton
            title="Manage Multi-GSTIN, LUTs & GST Returns"
            color={BG_COLORS.blue}
            onPress={() => router.push('/screens/gst-workbench')}
          />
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
            Backup & Restore Centre
          </Text>
          <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>
            Export canonical encrypted (.invbak AES-256-GCM + .sha256), JSON, or CSV archives, or restore from .invbak / .json / .csv / .vyb archives using the unified server engine.
          </Text>
          <PrimaryButton
            title="Open Backup & Restore Centre"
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
              confirmAction({
                title: 'Sign Out?',
                message: 'Clear encrypted session from this device?',
                confirmText: 'Sign Out',
                destructive: true,
                onConfirm: signOut,
              })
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
