import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  RefreshControl,
  ScrollView,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowRightLeft, CalendarClock, History, Layers, Plus, Warehouse as WarehouseIcon, X } from 'lucide-react-native';
import { formatINRCurrency } from '@business-rules';
import { generateIdempotencyKey } from '@api-client';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { useWorkspaceData } from '../../hooks/useWorkspaceData';
import { mobileApi } from '../../lib/api';
import { BG_COLORS } from '../../theme/tokens';
import { Badge, BgCard, BgInput, OutlineButton, PrimaryButton, ScreenShell, SectionHeader } from '../../components/ui';

type InvOpsTab = 'godowns' | 'transfers' | 'batches' | 'expiry';

export default function InventoryOpsScreen() {
  const params = useLocalSearchParams<{ tab?: string }>();
  const queryClient = useQueryClient();
  const { activeBusinessId, isOnline, can } = useAuthBusiness();
  const { data: workspace } = useWorkspaceData();

  const [tab, setTab] = useState<InvOpsTab>('godowns');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [godowns, setGodowns] = useState<any[]>([]);
  const [transfers, setTransfers] = useState<any[]>([]);
  const [batches, setBatches] = useState<any[]>([]);
  const [batchSummary, setBatchSummary] = useState<any>({ total: 0, expiredCount: 0, expiringSoonCount: 0, validCount: 0 });
  const [warningDays, setWarningDays] = useState(30);

  // Godown Modal
  const [godownModal, setGodownModal] = useState(false);
  const [editGodownId, setEditGodownId] = useState<string | undefined>();
  const [whName, setWhName] = useState('');
  const [whCode, setWhCode] = useState('');
  const [whAddress, setWhAddress] = useState('');
  const [whContact, setWhContact] = useState('');
  const [whActive, setWhActive] = useState(true);

  // Transfer Modal (multi-line + preview)
  const [transferModal, setTransferModal] = useState(false);
  const [srcWhId, setSrcWhId] = useState('');
  const [destWhId, setDestWhId] = useState('');
  const [trfNotes, setTrfNotes] = useState('');
  const [trfLines, setTrfLines] = useState<Array<{ productId: string; quantity: string }>>([]);
  const [trfPreview, setTrfPreview] = useState(false);

  // Batch Modal
  const [batchModal, setBatchModal] = useState(false);
  const [editBatchId, setEditBatchId] = useState<string | undefined>();
  const [batchProductId, setBatchProductId] = useState('');
  const [batchWhId, setBatchWhId] = useState('');
  const [batchNo, setBatchNo] = useState('');
  const [batchExpiry, setBatchExpiry] = useState('');
  const [batchMfg, setBatchMfg] = useState('');
  const [batchQty, setBatchQty] = useState('');
  const [batchCost, setBatchCost] = useState('');

  // History Modal
  const [historyModal, setHistoryModal] = useState<{ title: string; rows: any[] } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (params.tab === 'godowns' || params.tab === 'transfers' || params.tab === 'batches' || params.tab === 'expiry') {
      setTab(params.tab);
    }
  }, [params.tab]);

  const loadAll = useCallback(async (days = warningDays) => {
    try {
      const [gRes, tRes, bRes] = await Promise.all([
        mobileApi.getGodowns(),
        mobileApi.getStockTransfers(),
        mobileApi.getBatches({ warningDays: days }),
      ]);
      setGodowns(gRes.warehouses || []);
      setTransfers(tRes.transfers || []);
      setBatches(bRes.batches || []);
      setBatchSummary(bRes.summary || { total: 0, expiredCount: 0, expiringSoonCount: 0, validCount: 0 });
    } catch (err: any) {
      Alert.alert('Load Error', err?.message || 'Unable to fetch inventory operations.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [warningDays]);

  useEffect(() => {
    void loadAll();
  }, [loadAll, activeBusinessId]);

  const onRefresh = () => {
    setRefreshing(true);
    void loadAll();
  };

  const openGodownModal = (wh?: any) => {
    setEditGodownId(wh?.id);
    setWhName(wh?.name || '');
    setWhCode(wh?.code || '');
    setWhAddress(wh?.address || '');
    setWhContact(wh?.contactNumber || '');
    setWhActive(wh ? wh.isActive !== false : true);
    setGodownModal(true);
  };

  const saveGodown = async () => {
    if (!whName.trim() || !whCode.trim()) {
      Alert.alert('Required', 'Enter both godown name and code.');
      return;
    }
    setBusy(true);
    try {
      await mobileApi.saveGodown({
        id: editGodownId,
        name: whName.trim(),
        code: whCode.trim().toUpperCase(),
        address: whAddress.trim() || undefined,
        contactNumber: whContact.trim() || undefined,
        isActive: whActive,
      });
      setGodownModal(false);
      await loadAll();
      await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
    } catch (err: any) {
      Alert.alert('Error', err?.message || 'Unable to save godown.');
    } finally {
      setBusy(false);
    }
  };

  const openTransferModal = () => {
    const activeWh = godowns.filter((g) => g.isActive !== false);
    if (activeWh.length < 2) {
      Alert.alert('Need 2 Active Godowns', 'Create at least two active godowns before transferring stock.');
      return;
    }
    setSrcWhId(activeWh[0].id);
    setDestWhId(activeWh[1].id);
    const goods = (workspace?.items || []).filter((i) => i.itemType !== 'service');
    setTrfLines(goods[0] ? [{ productId: goods[0].id, quantity: '1' }] : []);
    setTrfNotes('');
    setTrfPreview(false);
    setTransferModal(true);
  };

  const submitTransfer = async () => {
    const validLines = trfLines
      .map((l) => ({ productId: l.productId, quantity: Number(l.quantity) }))
      .filter((l) => l.productId && l.quantity > 0);
    if (validLines.length === 0) {
      Alert.alert('No Items', 'Add at least one item with quantity > 0.');
      return;
    }
    if (srcWhId === destWhId) {
      Alert.alert('Invalid Godowns', 'Source and destination godowns must be different.');
      return;
    }
    setBusy(true);
    try {
      const res = await mobileApi.createStockTransfer(
        {
          sourceWarehouseId: srcWhId,
          destinationWarehouseId: destWhId,
          notes: trfNotes.trim() || undefined,
          lines: validLines,
        },
        generateIdempotencyKey('mob_trf')
      );
      setTransferModal(false);
      await loadAll();
      await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
      Alert.alert('Transfer Completed', `Reference: ${res.transfer?.transferNumber}`);
    } catch (err: any) {
      Alert.alert('Transfer Blocked', err?.message || 'Unable to execute stock transfer.');
    } finally {
      setBusy(false);
    }
  };

  const cancelTransfer = (trf: any) => {
    Alert.alert(
      'Reverse Stock Transfer',
      `Reverse ${trf.transferNumber} (${trf.sourceWarehouseName} → ${trf.destinationWarehouseName})?`,
      [
        { text: 'Keep', style: 'cancel' },
        {
          text: 'Reverse Now',
          style: 'destructive',
          onPress: async () => {
            setBusy(true);
            try {
              await mobileApi.cancelStockTransfer(trf.id, 'Reversed from mobile app');
              await loadAll();
              await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
            } catch (err: any) {
              Alert.alert('Error', err?.message || 'Failed to reverse transfer.');
            } finally {
              setBusy(false);
            }
          },
        },
      ]
    );
  };

  const openBatchModal = (batch?: any) => {
    const goods = (workspace?.items || []).filter((i) => i.itemType !== 'service');
    setEditBatchId(batch?.id);
    setBatchProductId(batch?.productId || goods[0]?.id || '');
    setBatchWhId(batch?.warehouseId || godowns[0]?.id || 'wh_default');
    setBatchNo(batch?.batchNumber || '');
    setBatchExpiry(batch?.expiryDate || new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10));
    setBatchMfg(batch?.manufacturingDate || new Date().toISOString().slice(0, 10));
    setBatchQty(batch ? String(batch.remainingQuantity) : '10');
    setBatchCost(batch ? String(batch.unitCost) : String(goods[0]?.purchasePrice || 0));
    setBatchModal(true);
  };

  const saveBatch = async () => {
    if (!batchProductId || !batchNo.trim() || !batchExpiry.trim()) {
      Alert.alert('Required', 'Select a product and enter batch number and expiry date (YYYY-MM-DD).');
      return;
    }
    setBusy(true);
    try {
      await mobileApi.saveBatch({
        id: editBatchId,
        productId: batchProductId,
        warehouseId: batchWhId || 'wh_default',
        batchNumber: batchNo.trim(),
        manufacturingDate: batchMfg.trim() || undefined,
        expiryDate: batchExpiry.trim(),
        quantityReceived: Number(batchQty || 0),
        remainingQuantity: Number(batchQty || 0),
        unitCost: Number(batchCost || 0),
      });
      setBatchModal(false);
      await loadAll();
    } catch (err: any) {
      Alert.alert('Batch Error', err?.message || 'Unable to save batch.');
    } finally {
      setBusy(false);
    }
  };

  const openGodownHistory = async (wh: any) => {
    try {
      const res = await mobileApi.getGodownHistory(wh.id);
      setHistoryModal({ title: `${wh.name} (${wh.code}) History`, rows: res.movements || [] });
    } catch (err: any) {
      Alert.alert('History Error', err?.message || 'Could not load movements.');
    }
  };

  const openBatchHistory = async (batch: any) => {
    try {
      const res = await mobileApi.getBatchHistory(batch.id);
      setHistoryModal({ title: `Batch ${batch.batchNumber} History`, rows: res.movements || [] });
    } catch (err: any) {
      Alert.alert('History Error', err?.message || 'Could not load batch movements.');
    }
  };

  const srcWhObj = godowns.find((g) => g.id === srcWhId);
  const goodsCatalog = (workspace?.items || []).filter((i) => i.itemType !== 'service');

  return (
    <ScreenShell isOnline={isOnline} scroll={false}>
      <SectionHeader
        title="Advanced Inventory Operations"
        subtitle="Multi-godown stock, transfers, batches & expiry control"
      />

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ maxHeight: 42 }} contentContainerStyle={{ gap: 6, alignItems: 'center' }}>
        {(
          [
            { id: 'godowns', label: `Godowns (${godowns.length})`, icon: WarehouseIcon },
            { id: 'transfers', label: `Transfers (${transfers.length})`, icon: ArrowRightLeft },
            { id: 'batches', label: `Batches (${batches.length})`, icon: Layers },
            { id: 'expiry', label: `Expiry (${batchSummary.expiredCount + batchSummary.expiringSoonCount})`, icon: CalendarClock },
          ] as const
        ).map((t) => {
          const active = tab === t.id;
          return (
            <TouchableOpacity
              key={t.id}
              onPress={() => setTab(t.id)}
              style={{
                paddingHorizontal: 13,
                paddingVertical: 8,
                borderRadius: 9,
                borderWidth: 1,
                borderColor: active ? BG_COLORS.blue : BG_COLORS.border,
                backgroundColor: active ? BG_COLORS.blue : BG_COLORS.white,
              }}
            >
              <Text style={{ fontSize: 12, fontWeight: '700', color: active ? '#FFF' : BG_COLORS.muted }}>{t.label}</Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>

      {loading ? (
        <View style={{ padding: 40, alignItems: 'center' }}>
          <ActivityIndicator size="large" color={BG_COLORS.orange} />
        </View>
      ) : (
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ gap: 12, paddingBottom: 32 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        >
          {tab === 'godowns' ? (
            <>
              {can('create', 'inventory') ? (
                <PrimaryButton title="+ Add New Godown" onPress={() => openGodownModal()} icon={<Plus size={16} color="#FFF" />} />
              ) : null}
              {godowns.map((wh) => (
                <BgCard key={wh.id} style={{ gap: 8 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 15, fontWeight: '800', color: BG_COLORS.navy }}>
                        {wh.name} ({wh.code})
                      </Text>
                      {wh.address ? <Text style={{ fontSize: 11.5, color: BG_COLORS.muted }}>{wh.address}</Text> : null}
                    </View>
                    <View style={{ flexDirection: 'row', gap: 6 }}>
                      {wh.isDefault ? <Badge label="DEFAULT" tone="blue" /> : null}
                      <Badge label={wh.isActive !== false ? 'ACTIVE' : 'INACTIVE'} tone={wh.isActive !== false ? 'green' : 'neutral'} />
                    </View>
                  </View>

                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', backgroundColor: BG_COLORS.surface, padding: 10, borderRadius: 8 }}>
                    <Metric col="Units" val={String(wh.totalUnits || 0)} />
                    <Metric col="Damaged" val={String(wh.damagedQty || 0)} />
                    <Metric col="Valuation" val={formatINRCurrency(wh.totalValuation || 0)} />
                  </View>

                  {(wh.items || []).slice(0, 4).map((it: any) => (
                    <View key={it.itemId} style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                      <Text style={{ fontSize: 12, color: BG_COLORS.navy }}>{it.name}</Text>
                      <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy }}>
                        {it.qty} units ({formatINRCurrency(it.value)})
                      </Text>
                    </View>
                  ))}

                  <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
                    <View style={{ flex: 1 }}>
                      <OutlineButton title="History" onPress={() => openGodownHistory(wh)} icon={<History size={14} color={BG_COLORS.navy} />} />
                    </View>
                    {can('edit', 'inventory') ? (
                      <View style={{ flex: 1 }}>
                        <OutlineButton title="Edit" onPress={() => openGodownModal(wh)} />
                      </View>
                    ) : null}
                  </View>
                </BgCard>
              ))}
            </>
          ) : null}

          {tab === 'transfers' ? (
            <>
              {can('edit', 'inventory') ? (
                <PrimaryButton title="+ New Stock Transfer" onPress={openTransferModal} icon={<ArrowRightLeft size={16} color="#FFF" />} />
              ) : null}
              {transfers.length === 0 ? (
                <BgCard>
                  <Text style={{ fontSize: 13, color: BG_COLORS.muted, textAlign: 'center' }}>No stock transfers recorded yet.</Text>
                </BgCard>
              ) : (
                transfers.map((trf) => (
                  <BgCard key={trf.id} style={{ gap: 6 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                      <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>{trf.transferNumber}</Text>
                      <Badge label={trf.status.toUpperCase()} tone={trf.status === 'cancelled' ? 'red' : 'green'} />
                    </View>
                    <Text style={{ fontSize: 12.5, fontWeight: '700', color: BG_COLORS.blue }}>
                      {trf.sourceWarehouseName || trf.sourceWarehouseId} → {trf.destinationWarehouseName || trf.destinationWarehouseId}
                    </Text>
                    <Text style={{ fontSize: 11.5, color: BG_COLORS.muted }}>{trf.date} • {(trf.lines || []).length} item line(s)</Text>
                    {(trf.lines || []).map((l: any) => (
                      <Text key={l.id} style={{ fontSize: 12, color: BG_COLORS.navy }}>
                        • {l.productName}: {l.quantity} units ({formatINRCurrency(l.totalValue || 0)})
                      </Text>
                    ))}
                    {trf.notes ? <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>{trf.notes}</Text> : null}
                    {trf.status === 'completed' && can('edit', 'inventory') ? (
                      <OutlineButton title="Reverse Transfer" onPress={() => cancelTransfer(trf)} color={BG_COLORS.red} />
                    ) : null}
                  </BgCard>
                ))
              )}
            </>
          ) : null}

          {tab === 'batches' ? (
            <>
              {can('create', 'inventory') ? (
                <PrimaryButton title="+ Create Product Batch" onPress={() => openBatchModal()} icon={<Plus size={16} color="#FFF" />} />
              ) : null}
              {batches.length === 0 ? (
                <BgCard>
                  <Text style={{ fontSize: 13, color: BG_COLORS.muted, textAlign: 'center' }}>No batches tracked yet.</Text>
                </BgCard>
              ) : (
                batches.map((b) => (
                  <BgCard key={b.id} style={{ gap: 6 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                      <View style={{ flex: 1 }}>
                        <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
                          {b.productName} • #{b.batchNumber}
                        </Text>
                        <Text style={{ fontSize: 11.5, color: BG_COLORS.muted }}>
                          Exp: {b.expiryDate} ({b.daysToExpiry >= 0 ? `${b.daysToExpiry}d left` : `${Math.abs(b.daysToExpiry)}d expired`})
                        </Text>
                      </View>
                      <Badge
                        label={b.expiryStatus === 'expired' ? 'EXPIRED' : b.expiryStatus === 'expiring_soon' ? 'EXPIRING SOON' : 'VALID'}
                        tone={b.expiryStatus === 'expired' ? 'red' : b.expiryStatus === 'expiring_soon' ? 'orange' : 'green'}
                      />
                    </View>
                    <Text style={{ fontSize: 12, color: BG_COLORS.navy }}>
                      Remaining: {b.remainingQuantity} / {b.quantityReceived} • Cost: {formatINRCurrency(b.unitCost || 0)}
                    </Text>
                    <View style={{ flexDirection: 'row', gap: 8 }}>
                      <View style={{ flex: 1 }}>
                        <OutlineButton title="Ledger History" onPress={() => openBatchHistory(b)} />
                      </View>
                      {can('edit', 'inventory') ? (
                        <View style={{ flex: 1 }}>
                          <OutlineButton title="Edit Batch" onPress={() => openBatchModal(b)} />
                        </View>
                      ) : null}
                    </View>
                  </BgCard>
                ))
              )}
            </>
          ) : null}

          {tab === 'expiry' ? (
            <>
              <BgCard style={{ gap: 8 }}>
                <Text style={{ fontSize: 13, fontWeight: '800', color: BG_COLORS.navy }}>Warning Threshold Window</Text>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  {[15, 30, 60, 90].map((d) => (
                    <TouchableOpacity
                      key={d}
                      onPress={() => {
                        setWarningDays(d);
                        void loadAll(d);
                      }}
                      style={{
                        flex: 1,
                        paddingVertical: 8,
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: warningDays === d ? BG_COLORS.orange : BG_COLORS.border,
                        backgroundColor: warningDays === d ? BG_COLORS.orangeSoft : BG_COLORS.white,
                        alignItems: 'center',
                      }}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '700', color: warningDays === d ? BG_COLORS.orangeDark : BG_COLORS.muted }}>{d} Days</Text>
                    </TouchableOpacity>
                  ))}
                </View>
                <View style={{ flexDirection: 'row', justifyContent: 'space-around', paddingTop: 6 }}>
                  <Metric col="Expired" val={String(batchSummary.expiredCount)} color={BG_COLORS.red} />
                  <Metric col="Expiring Soon" val={String(batchSummary.expiringSoonCount)} color={BG_COLORS.orange} />
                  <Metric col="Valid" val={String(batchSummary.validCount)} color={BG_COLORS.green} />
                </View>
                <Text style={{ fontSize: 11, color: BG_COLORS.red }}>
                  Policy: Expired batches are strictly blocked from sales invoicing on the server.
                </Text>
              </BgCard>

              {batches
                .filter((b) => b.expiryStatus !== 'valid')
                .map((b) => (
                  <BgCard key={b.id} style={{ gap: 4 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                      <Text style={{ fontSize: 13.5, fontWeight: '800', color: BG_COLORS.navy }}>
                        {b.productName} (#{b.batchNumber})
                      </Text>
                      <Badge label={b.expiryStatus.toUpperCase()} tone={b.expiryStatus === 'expired' ? 'red' : 'orange'} />
                    </View>
                    <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>
                      Expiry: {b.expiryDate} • Remaining Stock: {b.remainingQuantity} • Value: {formatINRCurrency(b.valuation || 0)}
                    </Text>
                  </BgCard>
                ))}
            </>
          ) : null}
        </ScrollView>
      )}

      {/* Godown Create/Edit Modal */}
      <Modal visible={godownModal} transparent animationType="slide">
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' }}>
          <View style={{ backgroundColor: BG_COLORS.white, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 18, gap: 10 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ fontSize: 16, fontWeight: '800', color: BG_COLORS.navy }}>
                {editGodownId ? 'Edit Godown' : 'Create Godown'}
              </Text>
              <TouchableOpacity onPress={() => setGodownModal(false)}><X size={20} color={BG_COLORS.navy} /></TouchableOpacity>
            </View>
            <BgInput label="Godown Name *" value={whName} onChangeText={setWhName} placeholder="e.g. Pune Main Godown" />
            <BgInput label="Code *" value={whCode} onChangeText={setWhCode} autoCapitalize="characters" placeholder="e.g. PUNE01" />
            <BgInput label="Address" value={whAddress} onChangeText={setWhAddress} placeholder="Street, City" />
            <BgInput label="Contact Phone" value={whContact} onChangeText={setWhContact} keyboardType="phone-pad" placeholder="Optional" />
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ fontSize: 13, fontWeight: '700', color: BG_COLORS.navy }}>Godown Active</Text>
              <Switch value={whActive} onValueChange={setWhActive} />
            </View>
            <PrimaryButton title="Save Godown" loading={busy} onPress={saveGodown} />
          </View>
        </View>
      </Modal>

      {/* Stock Transfer Modal with Preview */}
      <Modal visible={transferModal} transparent animationType="slide">
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' }}>
          <ScrollView style={{ maxHeight: '85%', backgroundColor: BG_COLORS.white, borderTopLeftRadius: 20, borderTopRightRadius: 20 }} contentContainerStyle={{ padding: 18, gap: 10 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ fontSize: 16, fontWeight: '800', color: BG_COLORS.navy }}>Inter-Godown Stock Transfer</Text>
              <TouchableOpacity onPress={() => setTransferModal(false)}><X size={20} color={BG_COLORS.navy} /></TouchableOpacity>
            </View>

            <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy }}>Source Godown</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
              {godowns.filter((g) => g.isActive !== false).map((g) => (
                <TouchableOpacity
                  key={g.id}
                  onPress={() => setSrcWhId(g.id)}
                  style={{ paddingHorizontal: 12, paddingVertical: 7, borderRadius: 8, borderWidth: 1, borderColor: srcWhId === g.id ? BG_COLORS.blue : BG_COLORS.border, backgroundColor: srcWhId === g.id ? BG_COLORS.blueSoft : BG_COLORS.white }}
                >
                  <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy }}>{g.name}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>

            <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy }}>Destination Godown</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
              {godowns.filter((g) => g.isActive !== false && g.id !== srcWhId).map((g) => (
                <TouchableOpacity
                  key={g.id}
                  onPress={() => setDestWhId(g.id)}
                  style={{ paddingHorizontal: 12, paddingVertical: 7, borderRadius: 8, borderWidth: 1, borderColor: destWhId === g.id ? BG_COLORS.orange : BG_COLORS.border, backgroundColor: destWhId === g.id ? BG_COLORS.orangeSoft : BG_COLORS.white }}
                >
                  <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy }}>{g.name}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>

            {trfLines.map((line, idx) => {
              const avail = srcWhObj?.items?.find((x: any) => x.itemId === line.productId)?.qty ?? 0;
              return (
                <BgCard key={idx} style={{ gap: 6, backgroundColor: BG_COLORS.surface }}>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                    {goodsCatalog.map((item) => (
                      <TouchableOpacity
                        key={item.id}
                        onPress={() => setTrfLines((prev) => prev.map((l, i) => (i === idx ? { ...l, productId: item.id } : l)))}
                        style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, borderWidth: 1, borderColor: line.productId === item.id ? BG_COLORS.blue : BG_COLORS.border, backgroundColor: line.productId === item.id ? BG_COLORS.blueSoft : BG_COLORS.white }}
                      >
                        <Text style={{ fontSize: 11.5, fontWeight: '700', color: BG_COLORS.navy }}>{item.name}</Text>
                      </TouchableOpacity>
                    ))}
                  </ScrollView>
                  <Text style={{ fontSize: 11, color: avail > 0 ? BG_COLORS.green : BG_COLORS.red, fontWeight: '700' }}>
                    Available at {srcWhObj?.name || 'Source'}: {avail} units
                  </Text>
                  <BgInput
                    label="Quantity to Transfer"
                    value={line.quantity}
                    onChangeText={(q) => setTrfLines((prev) => prev.map((l, i) => (i === idx ? { ...l, quantity: q } : l)))}
                    keyboardType="numeric"
                  />
                </BgCard>
              );
            })}

            <OutlineButton
              title="+ Add Another Product Line"
              onPress={() => goodsCatalog[0] && setTrfLines((p) => [...p, { productId: goodsCatalog[0].id, quantity: '1' }])}
            />
            <BgInput label="Notes / Reference" value={trfNotes} onChangeText={setTrfNotes} placeholder="Optional dispatch note" />

            {trfPreview ? (
              <BgCard style={{ backgroundColor: BG_COLORS.blueSoft, borderColor: BG_COLORS.blue, gap: 4 }}>
                <Text style={{ fontSize: 13, fontWeight: '800', color: BG_COLORS.blue }}>Transfer Preview Ready</Text>
                <Text style={{ fontSize: 12, color: BG_COLORS.navy }}>
                  From: {srcWhObj?.name} → To: {godowns.find((g) => g.id === destWhId)?.name}
                </Text>
                <Text style={{ fontSize: 12, color: BG_COLORS.navy }}>{trfLines.length} line item(s) ready for atomic movement.</Text>
                <PrimaryButton title="Confirm & Execute Transfer" loading={busy} onPress={submitTransfer} />
              </BgCard>
            ) : (
              <PrimaryButton title="Preview Transfer" onPress={() => setTrfPreview(true)} />
            )}
          </ScrollView>
        </View>
      </Modal>

      {/* Batch Modal */}
      <Modal visible={batchModal} transparent animationType="slide">
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' }}>
          <ScrollView style={{ maxHeight: '85%', backgroundColor: BG_COLORS.white, borderTopLeftRadius: 20, borderTopRightRadius: 20 }} contentContainerStyle={{ padding: 18, gap: 10 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ fontSize: 16, fontWeight: '800', color: BG_COLORS.navy }}>
                {editBatchId ? 'Edit Batch' : 'New Product Batch'}
              </Text>
              <TouchableOpacity onPress={() => setBatchModal(false)}><X size={20} color={BG_COLORS.navy} /></TouchableOpacity>
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
              {goodsCatalog.map((item) => (
                <TouchableOpacity
                  key={item.id}
                  onPress={() => setBatchProductId(item.id)}
                  style={{ paddingHorizontal: 10, paddingVertical: 7, borderRadius: 8, borderWidth: 1, borderColor: batchProductId === item.id ? BG_COLORS.blue : BG_COLORS.border, backgroundColor: batchProductId === item.id ? BG_COLORS.blueSoft : BG_COLORS.white }}
                >
                  <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy }}>{item.name}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
            <BgInput label="Batch Number *" value={batchNo} onChangeText={setBatchNo} placeholder="e.g. B-2026-01" />
            <BgInput label="Manufacturing Date (YYYY-MM-DD)" value={batchMfg} onChangeText={setBatchMfg} placeholder="2026-01-01" />
            <BgInput label="Expiry Date * (YYYY-MM-DD)" value={batchExpiry} onChangeText={setBatchExpiry} placeholder="2027-06-30" />
            <BgInput label="Remaining Quantity" value={batchQty} onChangeText={setBatchQty} keyboardType="numeric" />
            <BgInput label="Unit Cost (INR)" value={batchCost} onChangeText={setBatchCost} keyboardType="numeric" />
            <PrimaryButton title="Save Batch" loading={busy} onPress={saveBatch} />
          </ScrollView>
        </View>
      </Modal>

      {/* Movement History Modal */}
      <Modal visible={Boolean(historyModal)} transparent animationType="slide">
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' }}>
          <View style={{ maxHeight: '75%', backgroundColor: BG_COLORS.white, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 18, gap: 10 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ fontSize: 15, fontWeight: '800', color: BG_COLORS.navy }}>{historyModal?.title}</Text>
              <TouchableOpacity onPress={() => setHistoryModal(null)}><X size={20} color={BG_COLORS.navy} /></TouchableOpacity>
            </View>
            <ScrollView contentContainerStyle={{ gap: 8 }}>
              {(historyModal?.rows || []).length === 0 ? (
                <Text style={{ color: BG_COLORS.muted, fontSize: 13 }}>No stock movements recorded.</Text>
              ) : (
                historyModal?.rows.map((m: any) => (
                  <View key={m.id} style={{ borderBottomWidth: 1, borderBottomColor: BG_COLORS.border, paddingBottom: 6 }}>
                    <Text style={{ fontSize: 13, fontWeight: '700', color: BG_COLORS.navy }}>{m.productName} ({m.movementType})</Text>
                    <Text style={{ fontSize: 11.5, color: BG_COLORS.muted }}>
                      {m.date} • Ref: {m.referenceNumber || m.referenceType} • {m.quantityIn > 0 ? `+${m.quantityIn}` : `-${m.quantityOut}`}
                    </Text>
                  </View>
                ))
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </ScreenShell>
  );
}

function Metric({ col, val, color = BG_COLORS.navy }: { col: string; val: string; color?: string }) {
  return (
    <View style={{ alignItems: 'center' }}>
      <Text style={{ fontSize: 10.5, color: BG_COLORS.muted, fontWeight: '600' }}>{col}</Text>
      <Text style={{ fontSize: 13.5, fontWeight: '800', color }}>{val}</Text>
    </View>
  );
}
