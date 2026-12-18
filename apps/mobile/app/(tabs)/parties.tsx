import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ChevronRight, Download, Pencil, Plus, Trash2 } from 'lucide-react-native';
import { useQueryClient } from '@tanstack/react-query';
import { formatINRCurrency } from '@business-rules';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { useWorkspaceData } from '../../hooks/useWorkspaceData';
import { useAppStore } from '../../store/useAppStore';
import { mobileApi } from '../../lib/api';
import { confirmAction } from '../../lib/confirm';
import { exportMobileTable } from '../../lib/tableExport';
import { ModalSheet } from '../../components/ModalSheet';
import { BG_COLORS } from '../../theme/tokens';
import {
  Badge,
  BgCard,
  BgInput,
  ConnectionBanner,
  OutlineButton,
  PrimaryButton,
  SectionHeader,
} from '../../components/ui';

export default function PartiesTab() {
  const router = useRouter();
  const params = useLocalSearchParams<{ add?: string; ts?: string }>();
  const queryClient = useQueryClient();
  const { activeBusinessId, isOnline, can } = useAuthBusiness();
  const lastSyncedAt = useAppStore((s) => s.lastSyncedAt);
  const { data, error: syncError, isRefetching, refetch } = useWorkspaceData();

  const [tab, setTab] = useState<'customer' | 'supplier'>('customer');
  const [query, setQuery] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const [editingPartyId, setEditingPartyId] = useState<string | null>(null);
  const [editingVersion, setEditingVersion] = useState<number | undefined>(undefined);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (params.add === '1') {
      setEditingPartyId(null);
      setEditingVersion(undefined);
      setName('');
      setPhone('');
      setEmail('');
      setGstin('');
      setPan('');
      setAddress('');
      setShippingAddress('');
      setOpeningBalance('');
      setOpeningBalanceType(tab === 'supplier' ? 'credit' : 'debit');
      setCreditLimit('');
      setCreditPeriodDays('');
      setDualRole(false);
      setAddOpen(true);
    }
  }, [params.add, params.ts, tab]);

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [gstin, setGstin] = useState('');
  const [pan, setPan] = useState('');
  const [address, setAddress] = useState('');
  const [shippingAddress, setShippingAddress] = useState('');
  const [stateName, setStateName] = useState('Maharashtra');
  const [openingBalance, setOpeningBalance] = useState('');
  const [openingBalanceType, setOpeningBalanceType] = useState<'debit' | 'credit'>('debit');
  const [creditLimit, setCreditLimit] = useState('');
  const [creditPeriodDays, setCreditPeriodDays] = useState('');
  const [dualRole, setDualRole] = useState(false);

  const parties = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data?.parties || []).filter((p: any) => {
      if (p.type !== tab && !(p.dualRole === true)) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.phone || '').toLowerCase().includes(q) ||
        (p.gstin || '').toLowerCase().includes(q)
      );
    });
  }, [data, tab, query]);

  const handleSaveParty = async () => {
    if (!name.trim()) {
      Alert.alert('Name Required', 'Enter the customer or supplier name.');
      return;
    }
    if (!isOnline) {
      Alert.alert('Offline', 'Connect to the internet to save new customers/suppliers to cloud storage.');
      return;
    }
    if (!activeBusinessId) {
      Alert.alert('No Active Business', 'Wait for workspace initialization or select a business first.');
      return;
    }
    setSaving(true);
    try {
      const opening = Number(openingBalance || 0);
      const cLimit = Number(creditLimit || 0);
      const cDays = Number(creditPeriodDays || 0);
      const res = await mobileApi.saveParty({
        ...(editingPartyId ? { id: editingPartyId, version: editingVersion } : {}),
        name: name.trim(),
        type: tab,
        dualRole,
        phone: phone.trim(),
        email: email.trim(),
        gstin: gstin.trim().toUpperCase(),
        pan: pan.trim().toUpperCase() || undefined,
        billingAddress: address.trim(),
        shippingAddress: shippingAddress.trim() || undefined,
        state: stateName.trim() || 'Maharashtra',
        openingBalance: Number.isFinite(opening) ? opening : 0,
        openingBalanceType,
        creditLimit: Number.isFinite(cLimit) && cLimit > 0 ? cLimit : undefined,
        creditPeriodDays: Number.isFinite(cDays) && cDays > 0 ? cDays : undefined,
      } as any);
      if (res?.party) {
        queryClient.setQueryData(['bootstrap', activeBusinessId], (prev: any) => {
          if (!prev) return prev;
          const rest = (prev.parties || []).filter((p: any) => p.id !== res.party.id);
          return { ...prev, parties: [res.party, ...rest] };
        });
      }
      setEditingPartyId(null);
      setEditingVersion(undefined);
      setName('');
      setPhone('');
      setEmail('');
      setGstin('');
      setAddress('');
      setOpeningBalance('');
      setAddOpen(false);
      await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
      const refreshed = await refetch();
      if (refreshed.isError) {
        Alert.alert(
          'Saved to Cloud (Sync Issue)',
          `${res.party.name} was saved to the database, but reloading the list failed: ${(refreshed.error as any)?.message || 'Please pull to refresh.'}`
        );
      } else {
        Alert.alert('Saved', `${res.party.name} saved to your ${tab === 'customer' ? 'Customers' : 'Suppliers'} list.`);
      }
    } catch (err: any) {
      Alert.alert('Save Failed', err?.message || 'Unable to save party.');
    } finally {
      setSaving(false);
    }
  };

  const listHeader = (
    <View style={{ gap: 12 }}>
      <SectionHeader
        title="Customers & Suppliers"
        subtitle="Tap any party for branches, multi-GST & ledger"
      />

      {/* Per-page Add Party + Export Actions */}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {can('create', 'parties') ? (
          <View style={{ flex: 1.5 }}>
            <PrimaryButton
              title={tab === 'customer' ? 'Add Customer' : 'Add Supplier'}
              icon={<Plus size={15} color="#FFF" />}
              onPress={() => {
                setEditingPartyId(null);
                setEditingVersion(undefined);
                setName('');
                setPhone('');
                setEmail('');
                setGstin('');
                setPan('');
                setAddress('');
                setShippingAddress('');
                setStateName('Maharashtra');
                setOpeningBalance('');
                setOpeningBalanceType(tab === 'supplier' ? 'credit' : 'debit');
                setCreditLimit('');
                setCreditPeriodDays('');
                setDualRole(false);
                setAddOpen(true);
              }}
            />
          </View>
        ) : null}
        <View style={{ flex: 0.85 }}>
          <OutlineButton
            title="CSV"
            icon={<Download size={13} color={BG_COLORS.navy} />}
            onPress={() => {
              if (parties.length === 0) {
                Alert.alert('Nothing to Export', `No ${tab}s found.`);
                return;
              }
              void exportMobileTable({
                filenameBase: `BazaarGuru_${tab === 'customer' ? 'Customers' : 'Suppliers'}`,
                sheetName: tab === 'customer' ? 'Customers' : 'Suppliers',
                format: 'csv',
                rows: parties.map((p) => ({
                  Name: p.name,
                  Type: p.type,
                  Phone: p.phone || '',
                  Email: p.email || '',
                  GSTIN: p.gstin || '',
                  State: p.state || '',
                  OpeningBalance: p.openingBalance || 0,
                  OutstandingBalance: p.outstandingBalance || 0,
                })),
              }).catch((err: any) => Alert.alert('Export Failed', err?.message || 'Unable to export CSV.'));
            }}
          />
        </View>
        <View style={{ flex: 0.85 }}>
          <OutlineButton
            title="Excel"
            color={BG_COLORS.green}
            icon={<Download size={13} color={BG_COLORS.green} />}
            onPress={() => {
              if (parties.length === 0) {
                Alert.alert('Nothing to Export', `No ${tab}s found.`);
                return;
              }
              void exportMobileTable({
                filenameBase: `BazaarGuru_${tab === 'customer' ? 'Customers' : 'Suppliers'}`,
                sheetName: tab === 'customer' ? 'Customers' : 'Suppliers',
                format: 'xlsx',
                rows: parties.map((p) => ({
                  Name: p.name,
                  Type: p.type,
                  Phone: p.phone || '',
                  Email: p.email || '',
                  GSTIN: p.gstin || '',
                  State: p.state || '',
                  OpeningBalance: p.openingBalance || 0,
                  OutstandingBalance: p.outstandingBalance || 0,
                })),
              }).catch((err: any) => Alert.alert('Export Failed', err?.message || 'Unable to export Excel.'));
            }}
          />
        </View>
      </View>

      <View style={{ flexDirection: 'row', gap: 8 }}>
        {(['customer', 'supplier'] as const).map((t) => {
          const active = tab === t;
          return (
            <TouchableOpacity
              key={t}
              onPress={() => setTab(t)}
              style={[styles.tabBtn, active && styles.tabBtnActive]}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={t === 'customer' ? 'Customers' : 'Suppliers'}
            >
              <Text style={[styles.tabText, active && { color: '#FFFFFF' }]}>
                {t === 'customer' ? 'Customers' : 'Suppliers'}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      <BgInput
        value={query}
        onChangeText={setQuery}
        placeholder="Search by name, phone, or GSTIN..."
        accessibilityLabel="Search parties by name, phone, or GSTIN"
      />

      {syncError ? (
        <BgCard style={{ backgroundColor: BG_COLORS.redSoft, borderColor: BG_COLORS.red }}>
          <Text style={{ fontSize: 12.5, fontWeight: '700', color: BG_COLORS.red }}>
            Sync Error: {(syncError as any)?.message || 'Unable to load customers from cloud.'}
          </Text>
        </BgCard>
      ) : null}
    </View>
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: BG_COLORS.background }} edges={['left', 'right']}>
      <ConnectionBanner isOnline={isOnline} lastSyncedAt={lastSyncedAt} />
      <FlatList
        data={parties}
        keyExtractor={(p) => p.id}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={
          <BgCard>
            <Text style={{ fontSize: 13, color: BG_COLORS.muted, textAlign: 'center', paddingVertical: 16 }}>
              No {tab}s match your filter.
            </Text>
          </BgCard>
        }
        contentContainerStyle={{ padding: 16, paddingBottom: 28, gap: 12 }}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={15}
        maxToRenderPerBatch={15}
        windowSize={7}
        refreshControl={
          <RefreshControl refreshing={isRefetching} onRefresh={() => { void refetch(); }} tintColor={BG_COLORS.orange} />
        }
        renderItem={({ item: p }) => (
          <TouchableOpacity
            activeOpacity={0.8}
            accessibilityRole="button"
            accessibilityLabel={`Open ${p.name} details`}
            onPress={() =>
              router.push({ pathname: '/screens/party-detail', params: { partyId: p.id } })
            }
          >
            <BgCard style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
                  {p.name}
                </Text>
                <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>
                  {p.gstin ? `GSTIN: ${p.gstin}` : 'Unregistered'} • {p.state}
                </Text>
                {p.phone ? (
                  <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>{p.phone}</Text>
                ) : null}
              </View>
              <View style={{ alignItems: 'flex-end', gap: 4 }}>
                <Text style={{ fontSize: 13, fontWeight: '800', color: BG_COLORS.navy }}>
                  {formatINRCurrency(p.outstandingBalance || 0)}
                </Text>
                <Badge label={(p as { parentPartyId?: string | null }).parentPartyId ? 'Child Entity' : 'Account'} tone="blue" />
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2, marginLeft: 4 }}>
                {can('edit', 'parties') ? (
                  <TouchableOpacity
                    style={styles.iconActionBtn}
                    accessibilityRole="button"
                    accessibilityLabel={`Edit ${p.name}`}
                    onPress={(e) => {
                      e.stopPropagation();
                      setEditingPartyId(p.id);
                      setEditingVersion((p as any).version);
                      setName(p.name || '');
                      setPhone(p.phone || '');
                      setEmail(p.email || '');
                      setGstin(p.gstin || '');
                      setPan((p as any).pan || '');
                      setAddress(p.billingAddress || '');
                      setShippingAddress(p.shippingAddress || '');
                      setStateName(p.state || 'Maharashtra');
                      setOpeningBalance(String(p.openingBalance || 0));
                      setOpeningBalanceType(p.openingBalanceType === 'credit' ? 'credit' : 'debit');
                      setCreditLimit((p as any).creditLimit ? String((p as any).creditLimit) : '');
                      setCreditPeriodDays((p as any).creditPeriodDays ? String((p as any).creditPeriodDays) : '');
                      setDualRole(Boolean((p as any).dualRole));
                      setAddOpen(true);
                    }}
                  >
                    <Pencil size={16} color={BG_COLORS.blue} />
                  </TouchableOpacity>
                ) : null}
                {can('delete_draft', 'parties') ? (
                  <TouchableOpacity
                    style={styles.iconActionBtn}
                    accessibilityRole="button"
                    accessibilityLabel={`Delete ${p.name}`}
                    onPress={(e) => {
                      e.stopPropagation();
                      confirmAction({
                        title: 'Delete Party?',
                        message: `Remove ${p.name}?`,
                        confirmText: 'Delete',
                        destructive: true,
                        onConfirm: async () => {
                          try {
                            await mobileApi.deleteParty(p.id);
                            await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
                          } catch (err: any) {
                            Alert.alert('Delete Failed', err?.message || 'Unable to delete party.');
                          }
                        },
                      });
                    }}
                  >
                    <Trash2 size={16} color={BG_COLORS.red} />
                  </TouchableOpacity>
                ) : null}
                <ChevronRight size={16} color={BG_COLORS.muted} />
              </View>
            </BgCard>
          </TouchableOpacity>
        )}
      />

      <ModalSheet
        visible={addOpen}
        title={`${editingPartyId ? 'Edit' : 'Add'} ${tab === 'customer' ? 'Customer' : 'Supplier'}`}
        onClose={() => setAddOpen(false)}
        footer={
          <PrimaryButton
            title={`Save ${tab === 'customer' ? 'Customer' : 'Supplier'}`}
            loading={saving}
            onPress={handleSaveParty}
          />
        }
      >
        <BgInput label="Party Name *" value={name} onChangeText={setName} placeholder="e.g. Acrosil Products Pvt Ltd" />
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <BgInput label="Phone" keyboardType="phone-pad" value={phone} onChangeText={setPhone} placeholder="+91 98..." />
          </View>
          <View style={{ flex: 1 }}>
            <BgInput label="PAN (Optional)" autoCapitalize="characters" maxLength={10} value={pan} onChangeText={setPan} placeholder="AAACR1234F" />
          </View>
        </View>
        <BgInput label="Email (Optional)" autoCapitalize="none" keyboardType="email-address" value={email} onChangeText={setEmail} placeholder="accounts@party.in" />
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1.3 }}>
            <BgInput label="GSTIN (Optional)" autoCapitalize="characters" maxLength={15} value={gstin} onChangeText={setGstin} placeholder="27..." />
          </View>
          <View style={{ flex: 1 }}>
            <BgInput label="State" value={stateName} onChangeText={setStateName} placeholder="Maharashtra" />
          </View>
        </View>
        <BgInput label="Billing Address" value={address} onChangeText={setAddress} placeholder="Street, City, PIN" />
        <BgInput label="Shipping Address (Optional)" value={shippingAddress} onChangeText={setShippingAddress} placeholder="If different from billing" />
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <BgInput label="Opening Balance (₹)" keyboardType="numeric" value={openingBalance} onChangeText={setOpeningBalance} placeholder="0" />
          </View>
          <View style={{ flex: 1, justifyContent: 'flex-end' }}>
            <Text style={{ fontSize: 11, fontWeight: '700', color: BG_COLORS.muted, marginBottom: 4 }}>Balance Type</Text>
            <View style={{ flexDirection: 'row', gap: 6 }}>
              {(['debit', 'credit'] as const).map((bt) => (
                <TouchableOpacity
                  key={bt}
                  onPress={() => setOpeningBalanceType(bt)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: openingBalanceType === bt }}
                  accessibilityLabel={bt === 'debit' ? 'Debit balance' : 'Credit balance'}
                  style={[
                    styles.tabBtn,
                    openingBalanceType === bt && styles.tabBtnActive,
                  ]}
                >
                  <Text style={{ fontSize: 11.5, fontWeight: '800', color: openingBalanceType === bt ? '#FFF' : BG_COLORS.muted }}>
                    {bt === 'debit' ? 'Dr' : 'Cr'}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          </View>
        </View>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <BgInput label="Credit Limit (₹)" keyboardType="numeric" value={creditLimit} onChangeText={setCreditLimit} placeholder="Optional" />
          </View>
          <View style={{ flex: 1 }}>
            <BgInput label="Credit Period (Days)" keyboardType="numeric" value={creditPeriodDays} onChangeText={setCreditPeriodDays} placeholder="e.g. 30" />
          </View>
        </View>
        <TouchableOpacity
          onPress={() => setDualRole((prev) => !prev)}
          accessibilityRole="switch"
          accessibilityState={{ checked: dualRole }}
          accessibilityLabel="Dual Role Both Customer and Supplier"
          style={{
            minHeight: 46,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: 10,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: dualRole ? BG_COLORS.blue : BG_COLORS.border,
            backgroundColor: dualRole ? BG_COLORS.blueSoft : BG_COLORS.surface,
          }}
        >
          <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy }}>
            Dual Role (Both Customer & Supplier)
          </Text>
          <Badge label={dualRole ? 'YES' : 'NO'} tone={dualRole ? 'blue' : 'neutral'} />
        </TouchableOpacity>
      </ModalSheet>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  tabBtn: {
    flex: 1,
    minHeight: 44,
    justifyContent: 'center',
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    backgroundColor: BG_COLORS.card,
    alignItems: 'center',
  },
  tabBtnActive: { backgroundColor: BG_COLORS.blue, borderColor: BG_COLORS.blue },
  tabText: { fontSize: 13, fontWeight: '700', color: BG_COLORS.muted },
  iconActionBtn: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
