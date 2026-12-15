import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Modal,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ChevronRight, Download, Pencil, Plus, Trash2, X } from 'lucide-react-native';
import { useQueryClient } from '@tanstack/react-query';
import { formatINRCurrency } from '@business-rules';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { useWorkspaceData } from '../../hooks/useWorkspaceData';
import { useAppStore } from '../../store/useAppStore';
import { mobileApi } from '../../lib/api';
import { exportMobileTable } from '../../lib/tableExport';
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
      setAddress('');
      setOpeningBalance('');
      setAddOpen(true);
    }
  }, [params.add, params.ts]);

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [gstin, setGstin] = useState('');
  const [address, setAddress] = useState('');
  const [stateName, setStateName] = useState('Maharashtra');
  const [openingBalance, setOpeningBalance] = useState('');

  const parties = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data?.parties || []).filter((p) => {
      if (p.type !== tab) return false;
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
      const res = await mobileApi.saveParty({
        ...(editingPartyId ? { id: editingPartyId, version: editingVersion } : {}),
        name: name.trim(),
        type: tab,
        phone: phone.trim(),
        email: email.trim(),
        gstin: gstin.trim().toUpperCase(),
        billingAddress: address.trim(),
        state: stateName.trim() || 'Maharashtra',
        openingBalance: Number.isFinite(opening) ? opening : 0,
        openingBalanceType: tab === 'supplier' ? 'credit' : 'debit',
      });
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

  return (
    <View style={{ flex: 1, backgroundColor: BG_COLORS.background }}>
      <ConnectionBanner isOnline={isOnline} lastSyncedAt={lastSyncedAt} />
      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 12 }}
        refreshControl={
          <RefreshControl refreshing={isRefetching} onRefresh={() => { void refetch(); }} tintColor={BG_COLORS.orange} />
        }
      >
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
                  setAddress('');
                  setStateName('Maharashtra');
                  setOpeningBalance('');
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
        />

        {syncError ? (
          <BgCard style={{ backgroundColor: BG_COLORS.redSoft, borderColor: BG_COLORS.red }}>
            <Text style={{ fontSize: 12.5, fontWeight: '700', color: BG_COLORS.red }}>
              Sync Error: {(syncError as any)?.message || 'Unable to load customers from cloud.'}
            </Text>
          </BgCard>
        ) : null}

        {parties.length === 0 ? (
          <BgCard>
            <Text style={{ fontSize: 13, color: BG_COLORS.muted, textAlign: 'center', paddingVertical: 16 }}>
              No {tab}s match your filter.
            </Text>
          </BgCard>
        ) : (
          parties.map((p) => (
            <TouchableOpacity
              key={p.id}
              activeOpacity={0.8}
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
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginLeft: 4 }}>
                  {can('edit', 'parties') ? (
                    <TouchableOpacity
                      onPress={(e) => {
                        e.stopPropagation();
                        setEditingPartyId(p.id);
                        setEditingVersion((p as any).version);
                        setName(p.name || '');
                        setPhone(p.phone || '');
                        setEmail(p.email || '');
                        setGstin(p.gstin || '');
                        setAddress(p.billingAddress || '');
                        setStateName(p.state || 'Maharashtra');
                        setOpeningBalance(String(p.openingBalance || 0));
                        setAddOpen(true);
                      }}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    >
                      <Pencil size={15} color={BG_COLORS.blue} />
                    </TouchableOpacity>
                  ) : null}
                  {can('delete_draft', 'parties') ? (
                    <TouchableOpacity
                      onPress={(e) => {
                        e.stopPropagation();
                        Alert.alert('Delete Party?', `Remove ${p.name}?`, [
                          { text: 'Cancel', style: 'cancel' },
                          {
                            text: 'Delete',
                            style: 'destructive',
                            onPress: async () => {
                              try {
                                await mobileApi.deleteParty(p.id);
                                await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
                              } catch (err: any) {
                                Alert.alert('Delete Failed', err?.message || 'Unable to delete party.');
                              }
                            },
                          },
                        ]);
                      }}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    >
                      <Trash2 size={15} color={BG_COLORS.red} />
                    </TouchableOpacity>
                  ) : null}
                  <ChevronRight size={16} color={BG_COLORS.muted} />
                </View>
              </BgCard>
            </TouchableOpacity>
          ))
        )}
      </ScrollView>

      <Modal visible={addOpen} transparent animationType="slide" onRequestClose={() => setAddOpen(false)}>
        <View style={styles.backdrop}>
          <ScrollView contentContainerStyle={styles.sheet} keyboardShouldPersistTaps="handled">
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ fontSize: 16, fontWeight: '800', color: BG_COLORS.navy }}>
                {editingPartyId ? 'Edit' : 'Add'} {tab === 'customer' ? 'Customer' : 'Supplier'}
              </Text>
              <TouchableOpacity onPress={() => setAddOpen(false)}>
                <X size={20} color={BG_COLORS.muted} />
              </TouchableOpacity>
            </View>
            <BgInput label="Party Name *" value={name} onChangeText={setName} placeholder="e.g. Acrosil Products Pvt Ltd" />
            <BgInput label="Phone" keyboardType="phone-pad" value={phone} onChangeText={setPhone} placeholder="+91 98..." />
            <BgInput label="Email (Optional)" autoCapitalize="none" keyboardType="email-address" value={email} onChangeText={setEmail} placeholder="accounts@party.in" />
            <BgInput label="GSTIN (Optional)" autoCapitalize="characters" value={gstin} onChangeText={setGstin} placeholder="27..." />
            <BgInput label="State" value={stateName} onChangeText={setStateName} placeholder="Maharashtra" />
            <BgInput label="Billing Address" value={address} onChangeText={setAddress} placeholder="Street, City, PIN" />
            <BgInput label="Opening Balance (₹)" keyboardType="numeric" value={openingBalance} onChangeText={setOpeningBalance} placeholder="0" />
            <PrimaryButton title={`Save ${tab === 'customer' ? 'Customer' : 'Supplier'}`} loading={saving} onPress={handleSaveParty} />
          </ScrollView>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  tabBtn: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    backgroundColor: BG_COLORS.card,
    alignItems: 'center',
  },
  tabBtnActive: { backgroundColor: BG_COLORS.blue, borderColor: BG_COLORS.blue },
  tabText: { fontSize: 13, fontWeight: '700', color: BG_COLORS.muted },
  backdrop: { flex: 1, backgroundColor: 'rgba(18,38,58,0.45)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: BG_COLORS.card,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 18,
    gap: 10,
  },
});
