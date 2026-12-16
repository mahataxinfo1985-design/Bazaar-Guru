import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  BadgeIndianRupee,
  Copy,
  Download,
  MoreVertical,
  Pencil,
  Plus,
  Share2,
  Trash2,
  X,
} from 'lucide-react-native';
import { formatINRCurrency } from '@business-rules';
import { getDocumentPermissionScope } from '@permissions';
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
import { generateAndShareInvoicePdf } from '../../services/invoicePdf';
import {
  LocalInvoiceDraft,
  loadUnconfirmedDrafts,
  removeUnconfirmedDraft,
} from '../../storage/draftStorage';

export default function InvoicesTab() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const params = useLocalSearchParams<{ filter?: string }>();
  const { activeBusinessId, isOnline, can } = useAuthBusiness();
  const lastSyncedAt = useAppStore((s) => s.lastSyncedAt);
  const { data, isRefetching, refetch } = useWorkspaceData();

  const [filterType, setFilterType] = useState<'ALL' | 'SALES' | 'PURCHASE' | 'QUOTATION' | 'CHALLAN' | 'NOTE'>('ALL');
  const [query, setQuery] = useState('');
  const [drafts, setDrafts] = useState<LocalInvoiceDraft[]>([]);
  const [menuInvoice, setMenuInvoice] = useState<any | null>(null);
  const [exporting, setExporting] = useState(false);

  const createDocTypeForFilter =
    filterType === 'PURCHASE'
      ? 'Purchase Invoice'
      : filterType === 'QUOTATION'
      ? 'Quotation'
      : filterType === 'CHALLAN'
      ? 'Delivery Challan'
      : filterType === 'NOTE'
      ? 'Credit Note'
      : 'Tax Invoice';

  const createLabelForFilter =
    filterType === 'PURCHASE'
      ? 'New Purchase Bill'
      : filterType === 'QUOTATION'
      ? 'New Quotation'
      : filterType === 'CHALLAN'
      ? 'New Challan'
      : filterType === 'NOTE'
      ? 'New Cr / Dr Note'
      : 'New Sales Invoice';

  const handleExportRegister = async (format: 'csv' | 'xlsx') => {
    if (filtered.length === 0) {
      Alert.alert('Nothing to Export', 'No documents match your filter.');
      return;
    }
    setExporting(true);
    try {
      const res = await exportMobileTable({
        filenameBase: filterType === 'PURCHASE' ? 'BazaarGuru_Purchase_Register' : 'BazaarGuru_Sales_Register',
        sheetName: filterType === 'PURCHASE' ? 'Purchases' : 'Invoices',
        format,
        rows: filtered.map((inv) => {
          const p = data?.parties.find((x) => x.id === inv.partyId);
          return {
            Number: inv.invoiceNumber,
            Type: inv.type,
            Date: inv.date,
            Party: p?.name || '',
            GSTIN: p?.gstin || '',
            Taxable: inv.taxableAmount,
            Tax: Number(inv.cgst || 0) + Number(inv.sgst || 0) + Number(inv.igst || 0),
            GrandTotal: inv.grandTotal,
            Paid: inv.amountReceived,
            BalanceDue: inv.balanceDue,
            Status: inv.status === 'Cancelled' ? 'Cancelled' : inv.paymentStatus,
          };
        }),
      });
      if (!res.shared) {
        Alert.alert('Export Ready', `Saved ${res.filename}`);
      }
    } catch (err: any) {
      Alert.alert('Export Error', err?.message || 'Unable to export register.');
    } finally {
      setExporting(false);
    }
  };

  useEffect(() => {
    if (params.filter === 'SALES' || params.filter === 'PURCHASE' || params.filter === 'QUOTATION' || params.filter === 'CHALLAN' || params.filter === 'NOTE' || params.filter === 'ALL') {
      setFilterType(params.filter);
    }
  }, [params.filter]);

  useEffect(() => {
    if (activeBusinessId) {
      loadUnconfirmedDrafts(activeBusinessId).then(setDrafts);
    }
  }, [activeBusinessId, isRefetching]);

  const filtered = useMemo(() => {
    const list = (data?.invoices || []).filter((inv) => !inv.deleted);
    return list.filter((inv) => {
      if (
        filterType === 'SALES' &&
        !['Tax Invoice', 'Non-GST Invoice', 'Bill of Supply', 'Export Invoice', 'SEZ Invoice'].includes(inv.type)
      ) {
        return false;
      }
      if (
        filterType === 'PURCHASE' &&
        !['Purchase Invoice', 'Purchase Order', 'Import Invoice', 'Reverse Charge'].includes(inv.type)
      ) {
        return false;
      }
      if (filterType === 'QUOTATION' && !['Quotation', 'Proforma Invoice'].includes(inv.type)) return false;
      if (filterType === 'CHALLAN' && inv.type !== 'Delivery Challan') return false;
      if (
        filterType === 'NOTE' &&
        !['Credit Note', 'Debit Note', 'Sales Debit Note', 'Purchase Credit Note', 'Purchase Return'].includes(inv.type)
      ) {
        return false;
      }
      const q = query.trim().toLowerCase();
      if (!q) return true;
      const party = data?.parties.find((p) => p.id === inv.partyId);
      return (
        inv.invoiceNumber.toLowerCase().includes(q) ||
        (party?.name || '').toLowerCase().includes(q) ||
        inv.type.toLowerCase().includes(q)
      );
    });
  }, [data, filterType, query]);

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
          title={filterType === 'PURCHASE' ? 'Purchase Bills & Orders' : 'Sales & Tax Documents'}
          subtitle="Sales Invoices, Quotations, Challans, Purchases & Notes"
        />

        {/* Per-page Creation + Export Actions */}
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {(filterType === 'PURCHASE' ? can('create', 'purchases') : can('create', 'sales')) ? (
            <View style={{ flex: 1.6 }}>
              <PrimaryButton
                title={createLabelForFilter}
                icon={<Plus size={15} color="#FFF" />}
                onPress={() =>
                  router.push({
                    pathname: '/screens/create-invoice',
                    params: { type: createDocTypeForFilter },
                  })
                }
              />
            </View>
          ) : null}
          <View style={{ flex: 0.9 }}>
            <OutlineButton
              title={exporting ? '...' : 'CSV'}
              onPress={() => void handleExportRegister('csv')}
              icon={<Download size={13} color={BG_COLORS.navy} />}
            />
          </View>
          <View style={{ flex: 0.9 }}>
            <OutlineButton
              title={exporting ? '...' : 'Excel'}
              color={BG_COLORS.green}
              onPress={() => void handleExportRegister('xlsx')}
              icon={<Download size={13} color={BG_COLORS.green} />}
            />
          </View>
        </View>

        <BgInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search invoice #, party name, or document type..."
        />

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
          {(
            [
              { id: 'ALL', label: 'All Docs' },
              { id: 'SALES', label: 'Sales Invoices' },
              { id: 'QUOTATION', label: 'Quotations' },
              { id: 'CHALLAN', label: 'Challans' },
              { id: 'PURCHASE', label: 'Purchases' },
              { id: 'NOTE', label: 'Cr / Dr Notes' },
            ] as const
          ).map((tab) => {
            const active = filterType === tab.id;
            return (
              <TouchableOpacity
                key={tab.id}
                onPress={() => setFilterType(tab.id)}
                style={[styles.chip, active && styles.chipActive]}
              >
                <Text style={[styles.chipText, active && { color: '#FFFFFF' }]}>
                  {tab.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        {/* Strictly Isolated Unconfirmed Local Drafts */}
        {drafts.length > 0 ? (
          <BgCard style={{ borderColor: BG_COLORS.orange, backgroundColor: BG_COLORS.orangeSoft, gap: 8 }}>
            <Text style={{ fontSize: 12, fontWeight: '800', color: BG_COLORS.orange }}>
              UNCONFIRMED LOCAL DRAFTS ({drafts.length})
            </Text>
            <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>
              Saved on this device only — tap to resume and submit to the server.
            </Text>
            {drafts.map((d) => (
              <View key={d.draftId} style={styles.draftRow}>
                <TouchableOpacity
                  style={{ flex: 1 }}
                  onPress={() =>
                    router.push({
                      pathname: '/screens/create-invoice',
                      params: { draftId: d.draftId },
                    })
                  }
                >
                  <Text style={{ fontSize: 13, fontWeight: '700', color: BG_COLORS.navy }}>
                    {d.type} • {d.partyName || 'No Party'} ({d.items.length} items)
                  </Text>
                  <Text style={{ fontSize: 10, color: BG_COLORS.muted }}>
                    Updated {new Date(d.updatedAt).toLocaleString()}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={async () => {
                    if (!activeBusinessId) return;
                    const next = await removeUnconfirmedDraft(activeBusinessId, d.draftId);
                    setDrafts(next);
                  }}
                >
                  <Text style={{ fontSize: 11, fontWeight: '700', color: BG_COLORS.red }}>Discard</Text>
                </TouchableOpacity>
              </View>
            ))}
          </BgCard>
        ) : null}

        {filtered.length === 0 ? (
          <BgCard>
            <Text style={{ fontSize: 13, color: BG_COLORS.muted, textAlign: 'center', paddingVertical: 16 }}>
              No matching invoices or bills found.
            </Text>
          </BgCard>
        ) : (
          filtered.map((inv) => {
            const party = data?.parties.find((p) => p.id === inv.partyId);
            return (
              <BgCard key={inv.id} style={{ gap: 8 }}>
                <TouchableOpacity
                  onPress={() =>
                    router.push({
                      pathname: '/screens/invoice-detail',
                      params: { invoiceId: inv.id },
                    })
                  }
                  style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}
                >
                  <View style={{ flex: 1, gap: 3 }}>
                    <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
                      #{inv.invoiceNumber} • {party?.name || 'Customer'}
                    </Text>
                    <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>
                      {inv.type} • {inv.date} • {inv.items.length} item(s)
                    </Text>
                  </View>
                  <View style={{ alignItems: 'flex-end', gap: 4 }}>
                    <Text style={{ fontSize: 15, fontWeight: '800', color: BG_COLORS.navy }}>
                      {formatINRCurrency(inv.grandTotal)}
                    </Text>
                    <Badge
                      label={inv.status === 'Cancelled' ? 'Cancelled' : inv.paymentStatus}
                      tone={
                        inv.status === 'Cancelled'
                          ? 'red'
                          : inv.paymentStatus === 'Paid'
                          ? 'green'
                          : inv.paymentStatus === 'Partial'
                          ? 'orange'
                          : 'red'
                      }
                    />
                  </View>
                </TouchableOpacity>

                <View style={{ flexDirection: 'row', justifyContent: 'space-between', borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 8 }}>
                  <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>
                    Balance Due: <Text style={{ fontWeight: '700', color: BG_COLORS.navy }}>{formatINRCurrency(inv.balanceDue)}</Text>
                  </Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
                    <TouchableOpacity
                      style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
                      onPress={() =>
                        router.push({
                          pathname: '/screens/invoice-detail',
                          params: { invoiceId: inv.id },
                        })
                      }
                    >
                      <BadgeIndianRupee size={13} color={BG_COLORS.blue} />
                      <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.blue }}>View</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
                      onPress={async () => {
                        if (!data?.profile) return;
                        try {
                          await generateAndShareInvoicePdf({
                            invoice: inv,
                            party,
                            business: data.profile,
                            bankAccounts: data.bankAccounts,
                          });
                        } catch (err: any) {
                          Alert.alert('PDF Share Error', err?.message || 'Unable to generate PDF.');
                        }
                      }}
                    >
                      <Share2 size={13} color={BG_COLORS.orange} />
                      <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.orange }}>Share PDF</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={() => setMenuInvoice(inv)}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      accessibilityLabel={`Actions for invoice ${inv.invoiceNumber}`}
                    >
                      <MoreVertical size={17} color={BG_COLORS.navy} />
                    </TouchableOpacity>
                  </View>
                </View>
              </BgCard>
            );
          })
        )}
      </ScrollView>

      {/* 3-Dot Document Action Popover (Edit / Duplicate / Cancel / Delete) */}
      <Modal
        visible={Boolean(menuInvoice)}
        transparent
        animationType="fade"
        onRequestClose={() => setMenuInvoice(null)}
      >
        <Pressable style={styles.menuBackdrop} onPress={() => setMenuInvoice(null)}>
          <Pressable style={styles.menuCard} onPress={() => {}}>
            <Text style={styles.menuTitle} numberOfLines={1}>
              #{menuInvoice?.invoiceNumber} • {menuInvoice?.type}
            </Text>

            {(() => {
              const menuScope = getDocumentPermissionScope(menuInvoice?.type);
              return (
                <>
                  {menuInvoice?.status === 'Active' && can('edit', menuScope) ? (
                    <TouchableOpacity
                      style={styles.menuItem}
                      onPress={() => {
                        const id = menuInvoice.id;
                        setMenuInvoice(null);
                        router.push({ pathname: '/screens/create-invoice', params: { editInvoiceId: id } });
                      }}
                    >
                      <Pencil size={16} color={BG_COLORS.blue} />
                      <Text style={styles.menuItemText}>Edit {menuScope === 'purchases' ? 'bill' : 'invoice'}</Text>
                    </TouchableOpacity>
                  ) : null}

                  {can('create', menuScope) ? (
                    <TouchableOpacity
                      style={styles.menuItem}
                      onPress={() => {
                        const id = menuInvoice!.id;
                        setMenuInvoice(null);
                        router.push({ pathname: '/screens/create-invoice', params: { duplicateInvoiceId: id } });
                      }}
                    >
                      <Copy size={16} color={BG_COLORS.green} />
                      <Text style={styles.menuItemText}>Duplicate</Text>
                    </TouchableOpacity>
                  ) : null}

                  {menuInvoice?.status === 'Active' && can('cancel', menuScope) ? (
                    <TouchableOpacity
                      style={styles.menuItem}
                      onPress={() => {
                        const target = menuInvoice!;
                        setMenuInvoice(null);
                        Alert.alert(
                          menuScope === 'purchases' ? 'Cancel Purchase Document?' : 'Cancel Invoice?',
                          `Cancel #${target.invoiceNumber} and reverse inventory stock?`,
                          [
                            { text: 'Keep Active', style: 'cancel' },
                            {
                              text: menuScope === 'purchases' ? 'Cancel Document' : 'Cancel Invoice',
                              style: 'destructive',
                              onPress: async () => {
                                try {
                                  await mobileApi.cancelDocument(
                                    target.id,
                                    'Cancelled from mobile',
                                    target.version
                                  );
                                  await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
                                } catch (err: any) {
                                  Alert.alert('Cancel Failed', err?.message || 'Unable to cancel document.');
                                }
                              },
                            },
                          ]
                        );
                      }}
                    >
                      <X size={16} color="#B45309" />
                      <Text style={[styles.menuItemText, { color: '#B45309' }]}>
                        Cancel {menuScope === 'purchases' ? 'document' : 'invoice'}
                      </Text>
                    </TouchableOpacity>
                  ) : null}

                  {can('delete_draft', menuScope) ? (
                    <TouchableOpacity
                      style={styles.menuItem}
                      onPress={() => {
                        const target = menuInvoice!;
                        setMenuInvoice(null);
                        Alert.alert(
                          menuScope === 'purchases' ? 'Delete Purchase Document?' : 'Delete Invoice?',
                          `Permanently remove #${target.invoiceNumber}? Stock and party balances will be reversed.`,
                          [
                            { text: 'Keep', style: 'cancel' },
                            {
                              text: 'Delete',
                              style: 'destructive',
                              onPress: async () => {
                                try {
                                  await mobileApi.deleteDocument(target.id);
                                  await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
                                } catch (err: any) {
                                  Alert.alert('Delete Failed', err?.message || 'Unable to delete document.');
                                }
                              },
                            },
                          ]
                        );
                      }}
                    >
                      <Trash2 size={16} color={BG_COLORS.red} />
                      <Text style={[styles.menuItemText, { color: BG_COLORS.red }]}>Delete</Text>
                    </TouchableOpacity>
                  ) : null}
                </>
              );
            })()}
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    paddingVertical: 7,
    paddingHorizontal: 12,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    backgroundColor: BG_COLORS.card,
  },
  chipActive: {
    backgroundColor: BG_COLORS.blue,
    borderColor: BG_COLORS.blue,
  },
  chipText: { fontSize: 12, fontWeight: '700', color: BG_COLORS.muted },
  draftRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: BG_COLORS.card,
    borderRadius: 8,
    padding: 10,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
  },
  menuBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(18, 38, 58, 0.35)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  menuCard: {
    width: '100%',
    maxWidth: 320,
    backgroundColor: BG_COLORS.white,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    paddingVertical: 10,
    paddingHorizontal: 14,
    gap: 4,
    elevation: 12,
  },
  menuTitle: {
    fontSize: 12.5,
    fontWeight: '800',
    color: BG_COLORS.muted,
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: BG_COLORS.border,
    marginBottom: 4,
  },
  menuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 11,
    paddingHorizontal: 6,
    borderRadius: 8,
  },
  menuItemText: {
    fontSize: 15,
    fontWeight: '600',
    color: BG_COLORS.navy,
  },
});
