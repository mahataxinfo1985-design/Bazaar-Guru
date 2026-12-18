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
import { useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Download, Pencil, Plus, ScanBarcode, Trash2 } from 'lucide-react-native';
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
import { BarcodeScannerModal } from '../../components/BarcodeScannerModal';
import type { Item } from '@shared-types';

export default function InventoryTab() {
  const router = useRouter();
  const params = useLocalSearchParams<{ add?: string; scan?: string; ts?: string }>();
  const queryClient = useQueryClient();
  const { activeBusinessId, isOnline, can } = useAuthBusiness();
  const lastSyncedAt = useAppStore((s) => s.lastSyncedAt);
  const { data, isRefetching, refetch } = useWorkspaceData();

  const [invTab, setInvTab] = useState<'all' | 'low' | 'movements'>('all');
  const [query, setQuery] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannerMode, setScannerMode] = useState<'lookup' | 'form'>('lookup');
  const [addOpen, setAddOpen] = useState(false);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editingVersion, setEditingVersion] = useState<number | undefined>(undefined);

  useEffect(() => {
    if (params.add === '1') {
      setEditingItemId(null);
      setEditingVersion(undefined);
      setName('');
      setHsnOrSac('');
      setUnitPrice('0');
      setPurchasePrice('0');
      setUnit('PCS');
      setGstRate('18');
      setCessRate('0');
      setStockQty('0');
      setReorderLevel('5');
      setBarcode('');
      setSku('');
      setAddOpen(true);
    }
    if (params.scan === '1') {
      setScannerMode('lookup');
      setScannerOpen(true);
    }
  }, [params.add, params.scan, params.ts]);
  const [adjustItem, setAdjustItem] = useState<Item | null>(null);
  const [adjustQty, setAdjustQty] = useState('1');
  const [adjustType, setAdjustType] = useState<'adjustment_in' | 'adjustment_out'>('adjustment_in');

  // New Product / Service state
  const [itemType, setItemType] = useState<'goods' | 'service'>('goods');
  const [name, setName] = useState('');
  const [hsnOrSac, setHsnOrSac] = useState('');
  const [hsnSuggestions, setHsnSuggestions] = useState<Array<{ code: string; description: string | null }>>([]);
  const [unitPrice, setUnitPrice] = useState('0');
  const [purchasePrice, setPurchasePrice] = useState('0');
  const [unit, setUnit] = useState('PCS');
  const [gstRate, setGstRate] = useState('18');
  const [cessRate, setCessRate] = useState('0');
  const [stockQty, setStockQty] = useState('0');
  const [reorderLevel, setReorderLevel] = useState('5');
  const [barcode, setBarcode] = useState('');
  const [sku, setSku] = useState('');
  const [saving, setSaving] = useState(false);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data?.items || []).filter((i) => {
      if (!q) return true;
      return (
        i.name.toLowerCase().includes(q) ||
        (i.hsnCode || '').includes(q) ||
        (i.sacCode || '').includes(q) ||
        (i.barcode || '').toLowerCase().includes(q) ||
        (i.sku || '').toLowerCase().includes(q)
      );
    });
  }, [data, query]);

  const handleSearchCode = async (val: string) => {
    setHsnOrSac(val);
    if (val.trim().length < 2) {
      setHsnSuggestions([]);
      return;
    }
    try {
      const res =
        itemType === 'service'
          ? await mobileApi.searchSac(val.trim())
          : await mobileApi.searchHsn(val.trim());
      setHsnSuggestions((res.results || []).slice(0, 5));
    } catch {
      setHsnSuggestions([]);
    }
  };

  const handleSaveItem = async () => {
    if (!name.trim() || !hsnOrSac.trim()) {
      Alert.alert('Validation', `Product name and exact ${itemType === 'service' ? 'SAC' : 'HSN'} code are required.`);
      return;
    }
    setSaving(true);
    try {
      await mobileApi.saveItem({
        ...(editingItemId ? { id: editingItemId, version: editingVersion } : {}),
        name: name.trim(),
        itemType,
        hsnCode: itemType === 'goods' ? hsnOrSac.trim() : '',
        sacCode: itemType === 'service' ? hsnOrSac.trim() : undefined,
        unitPrice: Number(unitPrice || 0),
        purchasePrice: Number(purchasePrice || 0),
        unit: unit.trim() || 'PCS',
        gstRate: Number(gstRate || 18),
        cess: Number(cessRate || 0),
        stockQty: itemType === 'service' ? 0 : Number(stockQty || 0),
        reorderLevel: itemType === 'service' ? 0 : Number(reorderLevel || 5),
        barcode: barcode.trim() || undefined,
        sku: sku.trim() || undefined,
      });
      setEditingItemId(null);
      setEditingVersion(undefined);
      setName('');
      setHsnOrSac('');
      setBarcode('');
      setAddOpen(false);
      await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
    } catch (err: any) {
      Alert.alert('HSN/SAC or Save Error', err?.message || 'Unable to save item.');
    } finally {
      setSaving(false);
    }
  };

  const handleBarcodeScan = async (code: string) => {
    setScannerOpen(false);
    if (scannerMode === 'form') {
      setBarcode(code);
      setScannerMode('lookup');
      return;
    }
    setQuery(code);
    try {
      const res = await mobileApi.lookupItemByBarcode(code);
      Alert.alert('Catalog Match', `${res.item.name}\nStock: ${res.item.stockQty} ${res.item.unit}`);
    } catch {
      if (can('create', 'inventory')) {
        Alert.alert('Not Found in Catalog', `Create a new product with barcode "${code}"?`, [
          {
            text: 'Create Product',
            onPress: () => {
              setBarcode(code);
              setAddOpen(true);
            },
          },
          { text: 'Cancel', style: 'cancel' },
        ]);
      }
    }
  };

  const handleAdjustStock = async () => {
    if (!adjustItem) return;
    setSaving(true);
    try {
      await mobileApi.adjustStock({
        itemId: adjustItem.id,
        type: adjustType,
        qty: Number(adjustQty || 0),
        notes: 'Adjusted from mobile Inventory screen',
      });
      setAdjustItem(null);
      await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
    } catch (err: any) {
      Alert.alert('Adjustment Failed', err?.message || 'Could not adjust stock.');
    } finally {
      setSaving(false);
    }
  };

  const visibleCatalogItems = useMemo(
    () =>
      items.filter((item) =>
        invTab === 'low'
          ? item.itemType !== 'service' && Number(item.stockQty || 0) <= Number(item.reorderLevel ?? 5)
          : true
      ),
    [items, invTab]
  );

  const listHeader = (
    <View style={{ gap: 12 }}>
      <SectionHeader
        title="Products & Inventory"
        subtitle="HSN/SAC validated catalog & real-time stock"
        right={
          <OutlineButton
            title="Scan"
            icon={<ScanBarcode size={14} color={BG_COLORS.navy} />}
            onPress={() => setScannerOpen(true)}
          />
        }
      />

      {/* Per-page Add Product + Export Actions */}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {can('create', 'inventory') ? (
          <View style={{ flex: 1.5 }}>
            <PrimaryButton
              title="Add Item"
              icon={<Plus size={15} color="#FFF" />}
              onPress={() => {
                setEditingItemId(null);
                setEditingVersion(undefined);
                setName('');
                setHsnOrSac('');
                setUnitPrice('0');
                setGstRate('18');
                setStockQty('0');
                setBarcode('');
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
              if (items.length === 0) {
                Alert.alert('Nothing to Export', 'No products match your filter.');
                return;
              }
              void exportMobileTable({
                filenameBase: 'BazaarGuru_Inventory_Catalog',
                sheetName: 'Inventory',
                format: 'csv',
                rows: items.map((it) => ({
                  Name: it.name,
                  Type: it.itemType || 'goods',
                  HSN_SAC: it.itemType === 'service' ? it.sacCode || '' : it.hsnCode || '',
                  Unit: it.unit || 'PCS',
                  SellingPrice: it.unitPrice,
                  PurchasePrice: it.purchasePrice || 0,
                  GSTRate: it.gstRate,
                  StockQty: it.stockQty,
                  Barcode: it.barcode || '',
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
              if (items.length === 0) {
                Alert.alert('Nothing to Export', 'No products match your filter.');
                return;
              }
              void exportMobileTable({
                filenameBase: 'BazaarGuru_Inventory_Catalog',
                sheetName: 'Inventory',
                format: 'xlsx',
                rows: items.map((it) => ({
                  Name: it.name,
                  Type: it.itemType || 'goods',
                  HSN_SAC: it.itemType === 'service' ? it.sacCode || '' : it.hsnCode || '',
                  Unit: it.unit || 'PCS',
                  SellingPrice: it.unitPrice,
                  PurchasePrice: it.purchasePrice || 0,
                  GSTRate: it.gstRate,
                  StockQty: it.stockQty,
                  Barcode: it.barcode || '',
                })),
              }).catch((err: any) => Alert.alert('Export Failed', err?.message || 'Unable to export Excel.'));
            }}
          />
        </View>
      </View>

      <BgInput
        value={query}
        onChangeText={setQuery}
        placeholder="Search name, HSN/SAC, SKU, or scanned barcode..."
        accessibilityLabel="Search catalog items"
      />

      <View style={{ flexDirection: 'row', gap: 6 }}>
        {(
          [
            { id: 'all', label: `Catalog (${items.length})` },
            { id: 'low', label: 'Low Stock' },
            { id: 'movements', label: `Stock Ledger (${data?.stockMovements.length || 0})` },
          ] as const
        ).map((t) => (
          <TouchableOpacity
            key={t.id}
            onPress={() => setInvTab(t.id)}
            accessibilityRole="button"
            accessibilityState={{ selected: invTab === t.id }}
            accessibilityLabel={t.label}
            style={[
              styles.chip,
              { flex: 1, alignItems: 'center' },
              invTab === t.id && styles.chipActive,
            ]}
          >
            <Text style={{ fontSize: 11, fontWeight: '700', color: invTab === t.id ? '#FFFFFF' : BG_COLORS.muted }} numberOfLines={1}>
              {t.label}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      <View style={{ flexDirection: 'row', gap: 6 }}>
        <View style={{ flex: 1 }}>
          <OutlineButton title="Godowns & Transfers" onPress={() => router.push({ pathname: '/screens/inventory-ops', params: { tab: 'godowns' } })} />
        </View>
        <View style={{ flex: 1 }}>
          <OutlineButton title="Batches & Expiry" onPress={() => router.push({ pathname: '/screens/inventory-ops', params: { tab: 'batches' } })} />
        </View>
      </View>
    </View>
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: BG_COLORS.background }} edges={['left', 'right']}>
      <ConnectionBanner isOnline={isOnline} lastSyncedAt={lastSyncedAt} />
      {invTab === 'movements' ? (
        <FlatList
          data={(data?.stockMovements || []).slice(0, 60)}
          keyExtractor={(mv: any) => mv.id}
          ListHeaderComponent={listHeader}
          ListEmptyComponent={
            <BgCard>
              <Text style={{ fontSize: 12, color: BG_COLORS.muted, textAlign: 'center', paddingVertical: 12 }}>
                No stock movements recorded yet.
              </Text>
            </BgCard>
          }
          contentContainerStyle={{ padding: 16, paddingBottom: 28, gap: 10 }}
          keyboardShouldPersistTaps="handled"
          initialNumToRender={15}
          maxToRenderPerBatch={15}
          refreshControl={
            <RefreshControl refreshing={isRefetching} onRefresh={() => { void refetch(); }} tintColor={BG_COLORS.orange} />
          }
          renderItem={({ item: mv }: { item: any }) => (
            <BgCard style={{ gap: 4 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <Text style={{ fontSize: 13, fontWeight: '700', color: BG_COLORS.navy }}>
                  {mv.productName}
                </Text>
                <Text
                  style={{
                    fontSize: 13,
                    fontWeight: '800',
                    color: Number(mv.quantityChange) >= 0 ? BG_COLORS.green : BG_COLORS.red,
                  }}
                >
                  {Number(mv.quantityChange) >= 0 ? '+' : ''}
                  {mv.quantityChange}
                </Text>
              </View>
              <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>
                {mv.date} • {mv.movementType} {mv.referenceNumber ? `(#${mv.referenceNumber})` : ''}
              </Text>
            </BgCard>
          )}
        />
      ) : (
        <FlatList
          data={visibleCatalogItems}
          keyExtractor={(item) => item.id}
          ListHeaderComponent={listHeader}
          ListEmptyComponent={
            <BgCard>
              <Text style={{ fontSize: 13, color: BG_COLORS.muted, textAlign: 'center', paddingVertical: 16 }}>
                {invTab === 'low' ? 'No low stock items.' : 'No matching items in catalog.'}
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
          renderItem={({ item }) => {
            const isLow = item.itemType !== 'service' && Number(item.stockQty || 0) <= Number(item.reorderLevel ?? 5);
            return (
              <BgCard style={{ gap: 6 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
                      {item.name}
                    </Text>
                    <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>
                      {item.itemType === 'service' ? `SAC: ${item.sacCode || item.hsnCode}` : `HSN: ${item.hsnCode}`} • GST {item.gstRate}%
                    </Text>
                    {item.barcode ? (
                      <Text style={{ fontSize: 10, color: BG_COLORS.muted }}>Barcode: {item.barcode}</Text>
                    ) : null}
                  </View>
                  <View style={{ alignItems: 'flex-end', gap: 4 }}>
                    <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
                      {formatINRCurrency(item.unitPrice)}
                    </Text>
                    {item.itemType !== 'service' ? (
                      <Badge
                        label={`Stock: ${item.stockQty} ${item.unit}`}
                        tone={isLow ? 'red' : 'green'}
                      />
                    ) : (
                      <Badge label="Service" tone="blue" />
                    )}
                  </View>
                </View>

                <View style={{ flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 6, paddingTop: 2 }}>
                  {item.itemType !== 'service' && can('edit', 'inventory') ? (
                    <TouchableOpacity
                      onPress={() => setAdjustItem(item)}
                      style={styles.inlineActionBtn}
                      accessibilityRole="button"
                      accessibilityLabel={`Adjust stock for ${item.name}`}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.blue }}>
                        Adjust Stock
                      </Text>
                    </TouchableOpacity>
                  ) : null}
                  {can('edit', 'inventory') ? (
                    <TouchableOpacity
                      onPress={() => {
                        setEditingItemId(item.id);
                        setEditingVersion((item as any).version);
                        setItemType(item.itemType === 'service' ? 'service' : 'goods');
                        setName(item.name || '');
                        setHsnOrSac(item.itemType === 'service' ? item.sacCode || item.hsnCode || '' : item.hsnCode || '');
                        setUnitPrice(String(item.unitPrice || 0));
                        setPurchasePrice(String(item.purchasePrice || 0));
                        setUnit(item.unit || 'PCS');
                        setGstRate(String(item.gstRate ?? 18));
                        setCessRate(String(item.cess ?? 0));
                        setStockQty(String(item.stockQty || 0));
                        setReorderLevel(String(item.reorderLevel ?? 5));
                        setBarcode(item.barcode || '');
                        setSku(item.sku || '');
                        setHsnSuggestions([]);
                        setAddOpen(true);
                      }}
                      style={styles.inlineActionBtn}
                      accessibilityRole="button"
                      accessibilityLabel={`Edit ${item.name}`}
                    >
                      <Pencil size={13} color={BG_COLORS.navy} />
                      <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy }}>Edit</Text>
                    </TouchableOpacity>
                  ) : null}
                  {can('delete_draft', 'inventory') ? (
                    <TouchableOpacity
                      onPress={() =>
                        confirmAction({
                          title: 'Delete Item?',
                          message: `Remove ${item.name} from catalog?`,
                          confirmText: 'Delete',
                          destructive: true,
                          onConfirm: async () => {
                            try {
                              await mobileApi.deleteItem(item.id);
                              await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
                            } catch (err: any) {
                              Alert.alert('Delete Failed', err?.message || 'Unable to delete item.');
                            }
                          },
                        })
                      }
                      style={styles.inlineActionBtn}
                      accessibilityRole="button"
                      accessibilityLabel={`Delete ${item.name}`}
                    >
                      <Trash2 size={13} color={BG_COLORS.red} />
                      <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.red }}>Delete</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              </BgCard>
            );
          }}
        />
      )}

      <BarcodeScannerModal
        visible={scannerOpen}
        onScanned={handleBarcodeScan}
        onClose={() => setScannerOpen(false)}
      />

      {/* Add / Edit Item Modal */}
      <ModalSheet
        visible={addOpen}
        title={editingItemId ? 'Edit Product / Service' : 'Add Product / Service'}
        onClose={() => setAddOpen(false)}
        footer={<PrimaryButton title="Save Catalog Item" loading={saving} onPress={handleSaveItem} />}
      >
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {(['goods', 'service'] as const).map((t) => (
            <TouchableOpacity
              key={t}
              onPress={() => {
                setItemType(t);
                setHsnSuggestions([]);
              }}
              accessibilityRole="button"
              accessibilityState={{ selected: itemType === t }}
              style={[styles.typeBtn, itemType === t && { backgroundColor: BG_COLORS.blue, borderColor: BG_COLORS.blue }]}
            >
              <Text style={{ fontSize: 12, fontWeight: '700', color: itemType === t ? '#FFFFFF' : BG_COLORS.muted }}>
                {t === 'goods' ? 'Goods (HSN)' : 'Service (SAC)'}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        <BgInput label="Item Name *" value={name} onChangeText={setName} placeholder="e.g. Moulded Rubber Seal" />
        <BgInput
          label={itemType === 'service' ? 'Exact SAC Code *' : 'Exact HSN Code *'}
          value={hsnOrSac}
          onChangeText={handleSearchCode}
          placeholder={itemType === 'service' ? '998313' : '40169990'}
        />
        {hsnSuggestions.map((s) => (
          <TouchableOpacity
            key={s.code}
            style={styles.suggestion}
            accessibilityRole="button"
            accessibilityLabel={`Select ${s.code} ${s.description || ''}`}
            onPress={() => {
              setHsnOrSac(s.code);
              setHsnSuggestions([]);
            }}
          >
            <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.blue }}>{s.code}</Text>
            <Text numberOfLines={1} style={{ fontSize: 11, color: BG_COLORS.muted }}>{s.description || 'Official entry'}</Text>
          </TouchableOpacity>
        ))}

        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <BgInput label="Selling Rate (₹)" keyboardType="numeric" value={unitPrice} onChangeText={setUnitPrice} />
          </View>
          <View style={{ flex: 1 }}>
            <BgInput label="Purchase Rate (₹)" keyboardType="numeric" value={purchasePrice} onChangeText={setPurchasePrice} />
          </View>
        </View>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <BgInput label="GST %" keyboardType="numeric" value={gstRate} onChangeText={setGstRate} />
          </View>
          <View style={{ flex: 1 }}>
            <BgInput label="Cess %" keyboardType="numeric" value={cessRate} onChangeText={setCessRate} />
          </View>
          <View style={{ flex: 1 }}>
            <BgInput label="Unit" value={unit} onChangeText={setUnit} placeholder="PCS" />
          </View>
        </View>
        {itemType === 'goods' ? (
          <>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <View style={{ flex: 1 }}>
                <BgInput label="Opening Stock Qty" keyboardType="numeric" value={stockQty} onChangeText={setStockQty} />
              </View>
              <View style={{ flex: 1 }}>
                <BgInput label="Low Stock Alert" keyboardType="numeric" value={reorderLevel} onChangeText={setReorderLevel} />
              </View>
            </View>
            <BgInput label="SKU Code" value={sku} onChangeText={setSku} placeholder="Optional SKU" />
            <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8 }}>
              <View style={{ flex: 1 }}>
                <BgInput label="Barcode" value={barcode} onChangeText={setBarcode} placeholder="Optional barcode" />
              </View>
              <OutlineButton
                title="Scan"
                icon={<ScanBarcode size={14} color={BG_COLORS.navy} />}
                onPress={() => {
                  setScannerMode('form');
                  setScannerOpen(true);
                }}
              />
            </View>
          </>
        ) : null}
      </ModalSheet>

      {/* Stock Adjustment Modal */}
      <ModalSheet
        visible={Boolean(adjustItem)}
        title={`Stock Adjustment: ${adjustItem?.name || ''}`}
        onClose={() => setAdjustItem(null)}
        footer={
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1 }}>
              <OutlineButton title="Cancel" onPress={() => setAdjustItem(null)} />
            </View>
            <View style={{ flex: 1 }}>
              <PrimaryButton title="Apply" loading={saving} onPress={handleAdjustStock} />
            </View>
          </View>
        }
      >
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <TouchableOpacity
            onPress={() => setAdjustType('adjustment_in')}
            accessibilityRole="button"
            accessibilityState={{ selected: adjustType === 'adjustment_in' }}
            style={[styles.typeBtn, adjustType === 'adjustment_in' && { backgroundColor: BG_COLORS.green, borderColor: BG_COLORS.green }]}
          >
            <Text style={{ fontSize: 12, fontWeight: '700', color: adjustType === 'adjustment_in' ? '#FFFFFF' : BG_COLORS.muted }}>
              Add Stock (+)
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => setAdjustType('adjustment_out')}
            accessibilityRole="button"
            accessibilityState={{ selected: adjustType === 'adjustment_out' }}
            style={[styles.typeBtn, adjustType === 'adjustment_out' && { backgroundColor: BG_COLORS.red, borderColor: BG_COLORS.red }]}
          >
            <Text style={{ fontSize: 12, fontWeight: '700', color: adjustType === 'adjustment_out' ? '#FFFFFF' : BG_COLORS.muted }}>
              Reduce Stock (-)
            </Text>
          </TouchableOpacity>
        </View>
        <BgInput label="Quantity" keyboardType="numeric" value={adjustQty} onChangeText={setAdjustQty} />
      </ModalSheet>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  typeBtn: {
    flex: 1,
    minHeight: 44,
    justifyContent: 'center',
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    alignItems: 'center',
  },
  suggestion: {
    minHeight: 44,
    justifyContent: 'center',
    padding: 10,
    borderRadius: 8,
    backgroundColor: BG_COLORS.blueSoft,
    borderWidth: 1,
    borderColor: '#C9E4F7',
  },
  chip: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    backgroundColor: BG_COLORS.card,
  },
  chipActive: {
    backgroundColor: BG_COLORS.blue,
    borderColor: BG_COLORS.blue,
  },
  inlineActionBtn: {
    minHeight: 44,
    paddingHorizontal: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
});
