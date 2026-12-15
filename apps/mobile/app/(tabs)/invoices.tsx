import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { BadgeIndianRupee, Plus, Share2 } from 'lucide-react-native';
import { formatINRCurrency } from '@business-rules';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { useWorkspaceData } from '../../hooks/useWorkspaceData';
import { useAppStore } from '../../store/useAppStore';
import { BG_COLORS } from '../../theme/tokens';
import {
  Badge,
  BgCard,
  BgInput,
  ConnectionBanner,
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
  const params = useLocalSearchParams<{ filter?: string }>();
  const { activeBusinessId, isOnline, can } = useAuthBusiness();
  const lastSyncedAt = useAppStore((s) => s.lastSyncedAt);
  const { data, isRefetching, refetch } = useWorkspaceData();

  const [filterType, setFilterType] = useState<'ALL' | 'SALES' | 'PURCHASE' | 'QUOTATION' | 'CHALLAN' | 'NOTE'>('ALL');
  const [query, setQuery] = useState('');
  const [drafts, setDrafts] = useState<LocalInvoiceDraft[]>([]);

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
      if (filterType === 'SALES' && !['Tax Invoice', 'Non-GST Invoice', 'Bill of Supply'].includes(inv.type)) return false;
      if (filterType === 'PURCHASE' && !['Purchase Invoice', 'Purchase Order'].includes(inv.type)) return false;
      if (filterType === 'QUOTATION' && inv.type !== 'Proforma Invoice') return false;
      if (filterType === 'CHALLAN' && inv.type !== 'Delivery Challan') return false;
      if (filterType === 'NOTE' && !['Credit Note', 'Debit Note', 'Purchase Return'].includes(inv.type)) return false;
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
          right={
            can('create', 'sales') || can('create', 'purchases') ? (
              <PrimaryButton
                title="New"
                icon={<Plus size={14} color="#FFFFFF" />}
                onPress={() =>
                  router.push({
                    pathname: '/screens/create-invoice',
                    params: { type: filterType === 'PURCHASE' ? 'Purchase Invoice' : 'Tax Invoice' },
                  })
                }
              />
            ) : null
          }
        />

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
                  <View style={{ flexDirection: 'row', gap: 14 }}>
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
                  </View>
                </View>
              </BgCard>
            );
          })
        )}
      </ScrollView>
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
});
