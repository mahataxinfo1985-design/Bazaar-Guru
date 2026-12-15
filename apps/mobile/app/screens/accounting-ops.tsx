import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  RefreshControl,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { BookOpen, Lock, LockOpen, Plus, RotateCcw, X } from 'lucide-react-native';
import { formatINRCurrency } from '@business-rules';
import { generateIdempotencyKey } from '@api-client';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { mobileApi } from '../../lib/api';
import { BG_COLORS } from '../../theme/tokens';
import { Badge, BgCard, BgInput, OutlineButton, PrimaryButton, ScreenShell, SectionHeader } from '../../components/ui';

type AccOpsTab = 'journals' | 'periods';

export default function AccountingOpsScreen() {
  const params = useLocalSearchParams<{ tab?: string }>();
  const queryClient = useQueryClient();
  const { activeBusinessId, activeBusinessRole, isOnline, can } = useAuthBusiness();

  const [tab, setTab] = useState<AccOpsTab>('journals');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);

  const [accounts, setAccounts] = useState<any[]>([]);
  const [journals, setJournals] = useState<any[]>([]);
  const [periods, setPeriods] = useState<any[]>([]);

  // Manual Journal Voucher Modal
  const [jvModal, setJvModal] = useState(false);
  const [editJvId, setEditJvId] = useState<string | undefined>();
  const [jvDate, setJvDate] = useState(new Date().toISOString().slice(0, 10));
  const [jvNarration, setJvNarration] = useState('');
  const [jvLines, setJvLines] = useState<Array<{ accountId: string; debit: string; credit: string; description: string }>>([]);

  // Period Unlock Reason Modal
  const [unlockTarget, setUnlockTarget] = useState<any>(null);
  const [unlockReason, setUnlockReason] = useState('');

  // Reversal Reason Modal
  const [reverseTarget, setReverseTarget] = useState<any>(null);
  const [reverseReason, setReverseReason] = useState('');

  useEffect(() => {
    if (params.tab === 'journals' || params.tab === 'periods') {
      setTab(params.tab);
    }
  }, [params.tab]);

  const loadAll = useCallback(async () => {
    try {
      const [accRes, jRes, pRes] = await Promise.all([
        mobileApi.getAccounts(),
        mobileApi.getJournalEntries(),
        mobileApi.getFinancialPeriods(),
      ]);
      setAccounts(accRes.accounts || []);
      setJournals(jRes.journals || []);
      setPeriods(pRes.periods || []);
    } catch (err: any) {
      Alert.alert('Load Error', err?.message || 'Unable to load accounting operations.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll, activeBusinessId]);

  const openNewJv = (draft?: any) => {
    setEditJvId(draft?.id);
    setJvDate(draft?.date || new Date().toISOString().slice(0, 10));
    setJvNarration(draft?.narration || '');
    if (draft?.lines?.length) {
      setJvLines(draft.lines.map((l: any) => ({ accountId: l.accountId, debit: String(l.debit || 0), credit: String(l.credit || 0), description: l.description || '' })));
    } else {
      const a0 = accounts[0]?.id || '';
      const a1 = accounts[1]?.id || a0;
      setJvLines([
        { accountId: a0, debit: '0', credit: '0', description: '' },
        { accountId: a1, debit: '0', credit: '0', description: '' },
      ]);
    }
    setJvModal(true);
  };

  const totalDr = jvLines.reduce((s, l) => s + Number(l.debit || 0), 0);
  const totalCr = jvLines.reduce((s, l) => s + Number(l.credit || 0), 0);
  const isBalanced = totalDr > 0 && Math.abs(totalDr - totalCr) <= 0.01;

  const saveJv = async (status: 'draft' | 'posted') => {
    if (!jvNarration.trim()) {
      Alert.alert('Required', 'Enter a voucher narration.');
      return;
    }
    if (!isBalanced) {
      Alert.alert('Unbalanced', `Total Debit (${totalDr.toFixed(2)}) must equal Total Credit (${totalCr.toFixed(2)}).`);
      return;
    }
    setBusy(true);
    try {
      const payload = {
        date: jvDate,
        narration: jvNarration.trim(),
        status,
        lines: jvLines.map((l) => ({
          accountId: l.accountId,
          debit: Number(l.debit || 0),
          credit: Number(l.credit || 0),
          description: l.description.trim() || undefined,
        })),
      };
      if (editJvId) {
        await mobileApi.updateDraftJournal(editJvId, payload);
        if (status === 'posted') {
          await mobileApi.postDraftJournal(editJvId);
        }
      } else {
        await mobileApi.createManualJournal(payload, generateIdempotencyKey('mob_jv'));
      }
      setJvModal(false);
      await loadAll();
      await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
      Alert.alert(status === 'draft' ? 'Draft Saved' : 'Voucher Posted', 'Journal entry persisted to authoritative ledger.');
    } catch (err: any) {
      Alert.alert('Journal Error', err?.message || 'Unable to save journal entry.');
    } finally {
      setBusy(false);
    }
  };

  const postDraft = async (jv: any) => {
    setBusy(true);
    try {
      await mobileApi.postDraftJournal(jv.id);
      await loadAll();
      await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
    } catch (err: any) {
      Alert.alert('Post Error', err?.message || 'Unable to post draft journal.');
    } finally {
      setBusy(false);
    }
  };

  const confirmReverse = async () => {
    if (!reverseTarget || reverseReason.trim().length < 3) {
      Alert.alert('Reason Required', 'Provide an audit reason for reversing this posted journal.');
      return;
    }
    setBusy(true);
    try {
      await mobileApi.reverseJournal(reverseTarget.id, reverseReason.trim());
      setReverseTarget(null);
      setReverseReason('');
      await loadAll();
      await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
      Alert.alert('Journal Reversed', 'Compensating reversal voucher created safely.');
    } catch (err: any) {
      Alert.alert('Reversal Error', err?.message || 'Unable to reverse voucher.');
    } finally {
      setBusy(false);
    }
  };

  const handleLock = async (p: any) => {
    setBusy(true);
    try {
      await mobileApi.lockFinancialPeriod(p.id, 'Locked via mobile accounting hub');
      await loadAll();
    } catch (err: any) {
      Alert.alert('Lock Failed', err?.message || 'Unable to lock period.');
    } finally {
      setBusy(false);
    }
  };

  const confirmUnlock = async () => {
    if (!unlockTarget || unlockReason.trim().length < 5) {
      Alert.alert('Reason Required', 'Enter at least 5 characters explaining why this closed period is being reopened.');
      return;
    }
    setBusy(true);
    try {
      await mobileApi.unlockFinancialPeriod(unlockTarget.id, unlockReason.trim());
      setUnlockTarget(null);
      setUnlockReason('');
      await loadAll();
    } catch (err: any) {
      Alert.alert('Unlock Failed', err?.message || 'Only owners/admins can unlock periods.');
    } finally {
      setBusy(false);
    }
  };

  const canUnlock = ['owner', 'admin'].includes(String(activeBusinessRole || '').toLowerCase());

  return (
    <ScreenShell isOnline={isOnline} scroll={false}>
      <SectionHeader
        title="Accounting Operations"
        subtitle="Manual journal vouchers, reversals & financial period locks"
      />

      <View style={{ flexDirection: 'row', gap: 8 }}>
        {(
          [
            { id: 'journals', label: `Journal Vouchers (${journals.length})` },
            { id: 'periods', label: `Financial Periods (${periods.length})` },
          ] as const
        ).map((t) => {
          const active = tab === t.id;
          return (
            <TouchableOpacity
              key={t.id}
              onPress={() => setTab(t.id)}
              style={{
                flex: 1,
                paddingVertical: 9,
                borderRadius: 9,
                borderWidth: 1,
                borderColor: active ? BG_COLORS.blue : BG_COLORS.border,
                backgroundColor: active ? BG_COLORS.blue : BG_COLORS.white,
                alignItems: 'center',
              }}
            >
              <Text style={{ fontSize: 12.5, fontWeight: '700', color: active ? '#FFF' : BG_COLORS.muted }}>{t.label}</Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {loading ? (
        <View style={{ padding: 40, alignItems: 'center' }}><ActivityIndicator size="large" color={BG_COLORS.orange} /></View>
      ) : (
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ gap: 12, paddingBottom: 32 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void loadAll(); }} />}
        >
          {tab === 'journals' ? (
            <>
              {can('create', 'accounting') ? (
                <PrimaryButton title="+ New Manual Journal Voucher" onPress={() => openNewJv()} icon={<Plus size={16} color="#FFF" />} />
              ) : null}

              {journals.length === 0 ? (
                <BgCard><Text style={{ color: BG_COLORS.muted, textAlign: 'center' }}>No journal entries yet.</Text></BgCard>
              ) : (
                journals.map((j) => (
                  <BgCard key={j.id} style={{ gap: 6 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                      <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>{j.entryNumber}</Text>
                      <Badge
                        label={(j.status || 'posted').toUpperCase()}
                        tone={j.status === 'posted' ? 'green' : j.status === 'draft' ? 'orange' : 'red'}
                      />
                    </View>
                    <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>{j.date} • {j.sourceType}</Text>
                    {j.narration ? <Text style={{ fontSize: 12.5, color: BG_COLORS.navy }}>{j.narration}</Text> : null}
                    {(j.lines || []).map((l: any) => (
                      <View key={l.id} style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                        <Text style={{ fontSize: 11.5, color: BG_COLORS.muted, flex: 1 }}>{l.accountCode ? `${l.accountCode} ` : ''}{l.accountName || l.accountId}</Text>
                        <Text style={{ fontSize: 11.5, fontWeight: '700', color: l.debit > 0 ? BG_COLORS.green : BG_COLORS.blue }}>
                          {l.debit > 0 ? `Dr ${formatINRCurrency(l.debit)}` : `Cr ${formatINRCurrency(l.credit)}`}
                        </Text>
                      </View>
                    ))}
                    <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
                      {j.status === 'draft' && can('edit', 'accounting') ? (
                        <>
                          <View style={{ flex: 1 }}><OutlineButton title="Edit Draft" onPress={() => openNewJv(j)} /></View>
                          <View style={{ flex: 1 }}><PrimaryButton title="Post JV" onPress={() => postDraft(j)} /></View>
                        </>
                      ) : null}
                      {j.status === 'posted' && !j.reversalEntryId && !j.reversalOf && can('edit', 'accounting') ? (
                        <View style={{ flex: 1 }}>
                          <OutlineButton title="Reverse Entry" color={BG_COLORS.red} onPress={() => setReverseTarget(j)} icon={<RotateCcw size={14} color={BG_COLORS.red} />} />
                        </View>
                      ) : null}
                    </View>
                  </BgCard>
                ))
              )}
            </>
          ) : (
            <>
              <BgCard style={{ gap: 4, backgroundColor: BG_COLORS.blueSoft, borderColor: BG_COLORS.blue }}>
                <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
                  <BookOpen size={15} color={BG_COLORS.blue} />
                  <Text style={{ fontSize: 12.5, fontWeight: '800', color: BG_COLORS.blue }}>Period Lock Protection Active</Text>
                </View>
                <Text style={{ fontSize: 11.5, color: BG_COLORS.navy }}>
                  Locked financial periods block backdated invoices, payments, fund transfers, and manual journals on the server.
                </Text>
              </BgCard>

              {periods.map((p) => {
                const isLocked = p.status === 'locked' || p.status === 'closed';
                return (
                  <BgCard key={p.id} style={{ gap: 6 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                      <View>
                        <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>{p.name}</Text>
                        <Text style={{ fontSize: 11.5, color: BG_COLORS.muted }}>{p.startDate} to {p.endDate}</Text>
                      </View>
                      <Badge label={p.status.toUpperCase()} tone={isLocked ? 'red' : 'green'} />
                    </View>
                    {p.closedAt ? <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>Locked on {p.closedAt.slice(0, 10)}</Text> : null}
                    {p.reopenReason ? <Text style={{ fontSize: 11, color: BG_COLORS.orangeDark }}>Last Reopen Reason: {p.reopenReason}</Text> : null}
                    {!isLocked && can('edit', 'accounting') ? (
                      <OutlineButton title="Lock Period" color={BG_COLORS.red} onPress={() => handleLock(p)} icon={<Lock size={14} color={BG_COLORS.red} />} />
                    ) : null}
                    {isLocked && canUnlock ? (
                      <OutlineButton title="Unlock Period (Audit Reason Required)" onPress={() => setUnlockTarget(p)} icon={<LockOpen size={14} color={BG_COLORS.navy} />} />
                    ) : null}
                  </BgCard>
                );
              })}
            </>
          )}
        </ScrollView>
      )}

      {/* Manual JV Builder Modal */}
      <Modal visible={jvModal} transparent animationType="slide">
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' }}>
          <ScrollView style={{ maxHeight: '88%', backgroundColor: BG_COLORS.white, borderTopLeftRadius: 20, borderTopRightRadius: 20 }} contentContainerStyle={{ padding: 18, gap: 10 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Text style={{ fontSize: 16, fontWeight: '800', color: BG_COLORS.navy }}>
                {editJvId ? 'Edit Draft Journal' : 'Manual Journal Voucher'}
              </Text>
              <TouchableOpacity onPress={() => setJvModal(false)}><X size={20} color={BG_COLORS.navy} /></TouchableOpacity>
            </View>
            <BgInput label="Voucher Date (YYYY-MM-DD)" value={jvDate} onChangeText={setJvDate} />
            <BgInput label="Narration *" value={jvNarration} onChangeText={setJvNarration} placeholder="e.g. Monthly office rent accrual" />

            {jvLines.map((line, idx) => (
              <BgCard key={idx} style={{ gap: 6, backgroundColor: BG_COLORS.surface }}>
                <Text style={{ fontSize: 11.5, fontWeight: '700', color: BG_COLORS.navy }}>Line {idx + 1} Account</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                  {accounts.filter((a) => a.isActive !== false).map((acc) => (
                    <TouchableOpacity
                      key={acc.id}
                      onPress={() => setJvLines((prev) => prev.map((l, i) => (i === idx ? { ...l, accountId: acc.id } : l)))}
                      style={{ paddingHorizontal: 9, paddingVertical: 6, borderRadius: 7, borderWidth: 1, borderColor: line.accountId === acc.id ? BG_COLORS.blue : BG_COLORS.border, backgroundColor: line.accountId === acc.id ? BG_COLORS.blueSoft : BG_COLORS.white }}
                    >
                      <Text style={{ fontSize: 11, fontWeight: '700', color: BG_COLORS.navy }}>{acc.code} {acc.name}</Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <View style={{ flex: 1 }}>
                    <BgInput label="Debit" value={line.debit} onChangeText={(v) => setJvLines((p) => p.map((l, i) => (i === idx ? { ...l, debit: v, credit: Number(v) > 0 ? '0' : l.credit } : l)))} keyboardType="numeric" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <BgInput label="Credit" value={line.credit} onChangeText={(v) => setJvLines((p) => p.map((l, i) => (i === idx ? { ...l, credit: v, debit: Number(v) > 0 ? '0' : l.debit } : l)))} keyboardType="numeric" />
                  </View>
                </View>
              </BgCard>
            ))}

            <OutlineButton
              title="+ Add Line"
              onPress={() => accounts[0] && setJvLines((p) => [...p, { accountId: accounts[0].id, debit: '0', credit: '0', description: '' }])}
            />

            <BgCard style={{ backgroundColor: isBalanced ? BG_COLORS.greenSoft : BG_COLORS.redSoft }}>
              <Text style={{ fontSize: 12.5, fontWeight: '800', color: isBalanced ? BG_COLORS.green : BG_COLORS.red }}>
                Dr: {formatINRCurrency(totalDr)} • Cr: {formatINRCurrency(totalCr)} • {isBalanced ? 'Balanced' : 'Unbalanced'}
              </Text>
            </BgCard>

            <View style={{ flexDirection: 'row', gap: 8 }}>
              <View style={{ flex: 1 }}><OutlineButton title="Save Draft" onPress={() => saveJv('draft')} /></View>
              <View style={{ flex: 1 }}><PrimaryButton title="Post Voucher" loading={busy} onPress={() => saveJv('posted')} /></View>
            </View>
          </ScrollView>
        </View>
      </Modal>

      {/* Reverse Modal */}
      <Modal visible={Boolean(reverseTarget)} transparent animationType="slide">
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' }}>
          <View style={{ backgroundColor: BG_COLORS.white, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 18, gap: 10 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Text style={{ fontSize: 16, fontWeight: '800', color: BG_COLORS.red }}>Reverse {reverseTarget?.entryNumber}</Text>
              <TouchableOpacity onPress={() => setReverseTarget(null)}><X size={20} color={BG_COLORS.navy} /></TouchableOpacity>
            </View>
            <BgInput label="Audit Reason *" value={reverseReason} onChangeText={setReverseReason} placeholder="e.g. Incorrect account allocation" />
            <PrimaryButton title="Create Reversal Entry" color={BG_COLORS.red} loading={busy} onPress={confirmReverse} />
          </View>
        </View>
      </Modal>

      {/* Unlock Period Modal */}
      <Modal visible={Boolean(unlockTarget)} transparent animationType="slide">
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' }}>
          <View style={{ backgroundColor: BG_COLORS.white, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 18, gap: 10 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Text style={{ fontSize: 16, fontWeight: '800', color: BG_COLORS.navy }}>Unlock {unlockTarget?.name}</Text>
              <TouchableOpacity onPress={() => setUnlockTarget(null)}><X size={20} color={BG_COLORS.navy} /></TouchableOpacity>
            </View>
            <BgInput label="Audit Reason (min 5 chars) *" value={unlockReason} onChangeText={setUnlockReason} placeholder="e.g. Audit adjustment approved by owner" />
            <PrimaryButton title="Confirm Unlock" loading={busy} onPress={confirmUnlock} />
          </View>
        </View>
      </Modal>
    </ScreenShell>
  );
}
