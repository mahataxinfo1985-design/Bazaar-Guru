import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Text, TouchableOpacity, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { formatINRCurrency } from '@business-rules';
import { mobileApi } from '../../lib/api';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { BG_COLORS } from '../../theme/tokens';
import { Badge, BgCard, ScreenShell } from '../../components/ui';

export default function PartyDetailScreen() {
  const { partyId } = useLocalSearchParams<{ partyId: string }>();
  const { isOnline } = useAuthBusiness();

  const [mode, setMode] = useState<'entity' | 'parent_consolidated' | 'branch'>('entity');
  const [branchId, setBranchId] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const [ledger, setLedger] = useState<any>(null);

  const loadPartyLedger = () => {
    if (!partyId) return;
    setLoading(true);
    setError(null);
    Promise.all([
      mobileApi.getCustomerDetail(partyId),
      mobileApi.getPartyHierarchicalLedger(partyId, mode, mode === 'branch' ? branchId : undefined),
    ])
      .then(([d, l]) => {
        setDetail(d);
        setLedger(l);
        if (!branchId && d?.branches?.length > 0) {
          setBranchId(d.branches[0].id);
        }
      })
      .catch((err: any) => {
        setError(err?.message || 'Unable to load party hierarchy & ledger.');
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadPartyLedger();
  }, [partyId, mode, branchId]);

  return (
    <ScreenShell isOnline={isOnline}>
      {loading ? (
        <View style={{ padding: 30, alignItems: 'center' }}>
          <ActivityIndicator size="large" color={BG_COLORS.blue} />
        </View>
      ) : error ? (
        <BgCard style={{ gap: 8 }}>
          <Text style={{ fontSize: 15, fontWeight: '800', color: BG_COLORS.red }}>
            Failed to Load Party Ledger
          </Text>
          <Text style={{ fontSize: 12.5, color: BG_COLORS.muted }}>{error}</Text>
          <TouchableOpacity
            onPress={loadPartyLedger}
            style={{ alignSelf: 'flex-start', paddingVertical: 6, paddingHorizontal: 12, borderRadius: 8, backgroundColor: BG_COLORS.blue }}
          >
            <Text style={{ fontSize: 12, fontWeight: '700', color: '#FFFFFF' }}>Retry</Text>
          </TouchableOpacity>
        </BgCard>
      ) : (
        <>
          <BgCard style={{ gap: 6 }}>
            <Text style={{ fontSize: 18, fontWeight: '800', color: BG_COLORS.navy }}>
              {detail?.party?.name || ledger?.ledger?.party?.name || 'Party Account'}
            </Text>
            <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>
              {detail?.party?.gstin ? `GSTIN: ${detail.party.gstin}` : 'Unregistered'} • {detail?.party?.state || 'Maharashtra'}
            </Text>
            {detail?.branches?.length > 0 ? (
              <View style={{ marginTop: 8, gap: 4 }}>
                <Text style={{ fontSize: 12, fontWeight: '800', color: BG_COLORS.navy }}>
                  Branches ({detail.branches.length})
                </Text>
                {detail.branches.map((b: any) => (
                  <TouchableOpacity key={b.id} onPress={() => { setBranchId(b.id); setMode('branch'); }}>
                    <Text style={{ fontSize: 11.5, fontWeight: branchId === b.id && mode === 'branch' ? '800' : '500', color: branchId === b.id && mode === 'branch' ? BG_COLORS.blue : BG_COLORS.muted }}>
                      • {b.branchName} ({b.state})
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            ) : null}
            {detail?.gstRegistrations?.length > 0 ? (
              <View style={{ marginTop: 6, gap: 4 }}>
                <Text style={{ fontSize: 12, fontWeight: '800', color: BG_COLORS.navy }}>
                  GST Registrations ({detail.gstRegistrations.length})
                </Text>
                {detail.gstRegistrations.map((g: any) => (
                  <Text key={g.id} style={{ fontSize: 11, color: BG_COLORS.muted }}>
                    • {g.gstin} ({g.status})
                  </Text>
                ))}
              </View>
            ) : null}
          </BgCard>

          <View style={{ flexDirection: 'row', gap: 6 }}>
            {(
              [
                { id: 'entity', label: 'Entity Ledger' },
                { id: 'parent_consolidated', label: 'Consolidated' },
                { id: 'branch', label: 'Branch View' },
              ] as const
            ).map((m) => (
              <TouchableOpacity
                key={m.id}
                onPress={() => setMode(m.id)}
                style={{
                  flex: 1,
                  paddingVertical: 8,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: mode === m.id ? BG_COLORS.blue : BG_COLORS.border,
                  backgroundColor: mode === m.id ? BG_COLORS.blue : BG_COLORS.card,
                  alignItems: 'center',
                }}
              >
                <Text style={{ fontSize: 11, fontWeight: '700', color: mode === m.id ? '#FFFFFF' : BG_COLORS.muted }}>
                  {m.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <BgCard style={{ gap: 8 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
                Ledger Summary
              </Text>
              <Badge label={mode.replace('_', ' ')} tone="blue" />
            </View>
            <Text style={{ fontSize: 16, fontWeight: '800', color: BG_COLORS.orange }}>
              Closing Balance: {formatINRCurrency(ledger?.closingBalance ?? 0)} ({ledger?.closingBalanceType || 'Dr'})
            </Text>
            {(ledger?.entries || []).length === 0 ? (
              <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>
                No ledger entries posted yet for this view.
              </Text>
            ) : (
              (ledger?.entries || []).slice(0, 25).map((e: any, idx: number) => (
                <View
                  key={e.id || idx}
                  style={{
                    borderTopWidth: 1,
                    borderTopColor: BG_COLORS.border,
                    paddingTop: 6,
                    flexDirection: 'row',
                    justifyContent: 'space-between',
                  }}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy }}>
                      {e.particulars || e.docType}
                    </Text>
                    <Text style={{ fontSize: 10, color: BG_COLORS.muted }}>{e.date}</Text>
                  </View>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: e.debit > 0 ? BG_COLORS.navy : BG_COLORS.green }}>
                    {e.debit > 0 ? `Dr ${formatINRCurrency(e.debit)}` : `Cr ${formatINRCurrency(e.credit)}`}
                  </Text>
                </View>
              ))
            )}
          </BgCard>
        </>
      )}
    </ScreenShell>
  );
}
