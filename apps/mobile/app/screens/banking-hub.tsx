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
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeftRight, CheckCircle2, FileSpreadsheet, Landmark, Plus, X } from 'lucide-react-native';
import { formatINRCurrency } from '@business-rules';
import { generateIdempotencyKey } from '@api-client';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { mobileApi } from '../../lib/api';
import { BG_COLORS } from '../../theme/tokens';
import { Badge, BgCard, BgInput, OutlineButton, PrimaryButton, ScreenShell, SectionHeader } from '../../components/ui';

type BankTab = 'cheques' | 'transfers' | 'statements' | 'reconcile';

export default function BankingHubScreen() {
  const params = useLocalSearchParams<{ tab?: string }>();
  const queryClient = useQueryClient();
  const { activeBusinessId, isOnline, can } = useAuthBusiness();

  const [tab, setTab] = useState<BankTab>('cheques');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);

  const [overview, setOverview] = useState<any>({
    bankAccounts: [],
    cashAccounts: [],
    cheques: [],
    fundTransfers: [],
    statements: [],
    reconciliations: [],
  });
  const [selectedBankId, setSelectedBankId] = useState('');
  const [reconWs, setReconWs] = useState<any>(null);
  const [stmtClosingInput, setStmtClosingInput] = useState('');

  // Create Bank Account Modal
  const [bankModal, setBankModal] = useState(false);
  const [bName, setBName] = useState('');
  const [bBank, setBBank] = useState('');
  const [bNum, setBNum] = useState('');
  const [bIfsc, setBIfsc] = useState('');
  const [bOpen, setBOpen] = useState('0');

  // Create Cash Account Modal
  const [cashModal, setCashModal] = useState(false);
  const [cName, setCName] = useState('');
  const [cOpen, setCOpen] = useState('0');

  // Cheque Create & Bounce Modals
  const [chequeModal, setChequeModal] = useState(false);
  const [chqNo, setChqNo] = useState('');
  const [chqDate, setChqDate] = useState(new Date().toISOString().slice(0, 10));
  const [chqAmt, setChqAmt] = useState('');
  const [chqParty, setChqParty] = useState('');
  const [chqType, setChqType] = useState<'received' | 'issued'>('received');
  const [chqBank, setChqBank] = useState('');

  const [bounceTarget, setBounceTarget] = useState<any>(null);
  const [bounceReason, setBounceReason] = useState('Insufficient funds');
  const [bounceCharges, setBounceCharges] = useState('250');

  // Fund Transfer Modal
  const [trfModal, setTrfModal] = useState(false);
  const [srcKey, setSrcKey] = useState('');
  const [destKey, setDestKey] = useState('');
  const [trfAmt, setTrfAmt] = useState('');
  const [trfNarration, setTrfNarration] = useState('');

  // Manual Match picker modal
  const [matchLineTarget, setMatchLineTarget] = useState<any>(null);

  useEffect(() => {
    if (params.tab === 'cheques' || params.tab === 'transfers' || params.tab === 'statements' || params.tab === 'reconcile') {
      setTab(params.tab);
    }
  }, [params.tab]);

  const loadOverview = useCallback(async () => {
    try {
      const res = await mobileApi.getBankingOverview();
      setOverview(res);
      if (!selectedBankId && res.bankAccounts?.length) {
        setSelectedBankId(res.bankAccounts[0].id);
      }
    } catch (err: any) {
      Alert.alert('Banking Error', err?.message || 'Unable to load banking hub.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [selectedBankId]);

  const loadRecon = useCallback(async (bankId: string) => {
    if (!bankId) return;
    try {
      const ws = await mobileApi.getReconciliationWorkspace(bankId);
      setReconWs(ws);
    } catch {
      setReconWs(null);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview, activeBusinessId]);

  useEffect(() => {
    if (selectedBankId) void loadRecon(selectedBankId);
  }, [selectedBankId, loadRecon]);

  const saveBankAcc = async () => {
    if (!bName.trim() || !bBank.trim() || !bNum.trim()) {
      Alert.alert('Required', 'Enter account nickname, bank name, and account number.');
      return;
    }
    setBusy(true);
    try {
      await mobileApi.saveBankAccount({
        accountName: bName.trim(),
        bankName: bBank.trim(),
        accountNumber: bNum.trim(),
        ifscCode: bIfsc.trim().toUpperCase(),
        openingBalance: Number(bOpen || 0),
        currentBalance: Number(bOpen || 0),
      });
      setBankModal(false);
      setBName(''); setBBank(''); setBNum(''); setBIfsc(''); setBOpen('0');
      await loadOverview();
      await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
    } catch (err: any) {
      Alert.alert('Error', err?.message || 'Unable to save bank account.');
    } finally {
      setBusy(false);
    }
  };

  const saveCashAcc = async () => {
    if (!cName.trim()) {
      Alert.alert('Required', 'Enter cash account name.');
      return;
    }
    setBusy(true);
    try {
      await mobileApi.saveCashAccount({
        accountName: cName.trim(),
        openingBalance: Number(cOpen || 0),
        currentBalance: Number(cOpen || 0),
      });
      setCashModal(false);
      setCName(''); setCOpen('0');
      await loadOverview();
    } catch (err: any) {
      Alert.alert('Error', err?.message || 'Unable to save cash account.');
    } finally {
      setBusy(false);
    }
  };

  const saveCheque = async () => {
    if (!chqNo.trim() || !chqParty.trim() || Number(chqAmt) <= 0) {
      Alert.alert('Invalid Cheque', 'Enter cheque number, party name, and positive amount.');
      return;
    }
    setBusy(true);
    try {
      await mobileApi.createCheque({
        chequeNumber: chqNo.trim(),
        chequeDate: chqDate,
        amount: Number(chqAmt),
        partyName: chqParty.trim(),
        type: chqType,
        bankName: chqBank.trim() || overview.bankAccounts[0]?.bankName || 'Bank',
        bankAccountId: overview.bankAccounts[0]?.id,
      });
      setChequeModal(false);
      setChqNo(''); setChqParty(''); setChqAmt('');
      await loadOverview();
    } catch (err: any) {
      Alert.alert('Cheque Error', err?.message || 'Unable to create cheque.');
    } finally {
      setBusy(false);
    }
  };

  const handleTransitionCheque = async (chq: any, nextStatus: string) => {
    setBusy(true);
    try {
      await mobileApi.transitionCheque(chq.id, nextStatus, {
        bankAccountId: chq.bankAccountId || overview.bankAccounts[0]?.id,
      });
      await loadOverview();
      await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
    } catch (err: any) {
      Alert.alert('Transition Error', err?.message || 'Cannot update cheque status.');
    } finally {
      setBusy(false);
    }
  };

  const confirmBounce = async () => {
    if (!bounceTarget) return;
    setBusy(true);
    try {
      await mobileApi.bounceCheque(
        bounceTarget.id,
        { reason: bounceReason.trim() || 'Dishonoured', bankCharges: Number(bounceCharges || 0) },
        generateIdempotencyKey('mob_bnc')
      );
      setBounceTarget(null);
      await loadOverview();
      await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
      Alert.alert('Cheque Bounced', 'Reversal journal, bank charges, and invoice reopening recorded.');
    } catch (err: any) {
      Alert.alert('Bounce Failed', err?.message || 'Unable to process cheque bounce.');
    } finally {
      setBusy(false);
    }
  };

  const allFundAccounts = [
    ...(overview.bankAccounts || []).map((b: any) => ({ key: `bank:${b.id}`, id: b.id, type: 'bank' as const, label: `${b.accountName} (Bank)`, balance: b.currentBalance })),
    ...(overview.cashAccounts || []).map((c: any) => ({ key: `cash:${c.id}`, id: c.id, type: 'cash' as const, label: `${c.accountName} (Cash)`, balance: c.currentBalance })),
  ];

  const openFundTransferModal = () => {
    if (allFundAccounts.length < 2) {
      Alert.alert('Need 2 Accounts', 'Add at least two bank or cash accounts to perform a fund transfer.');
      return;
    }
    setSrcKey(allFundAccounts[0].key);
    setDestKey(allFundAccounts[1].key);
    setTrfAmt('');
    setTrfNarration('');
    setTrfModal(true);
  };

  const submitFundTransfer = async () => {
    const src = allFundAccounts.find((a) => a.key === srcKey);
    const dst = allFundAccounts.find((a) => a.key === destKey);
    if (!src || !dst || Number(trfAmt) <= 0) {
      Alert.alert('Invalid Transfer', 'Select distinct source and destination accounts and enter amount > 0.');
      return;
    }
    setBusy(true);
    try {
      const res = await mobileApi.createFundTransfer(
        {
          sourceAccountId: src.id,
          sourceAccountType: src.type,
          destinationAccountId: dst.id,
          destinationAccountType: dst.type,
          amount: Number(trfAmt),
          narration: trfNarration.trim() || undefined,
        },
        generateIdempotencyKey('mob_ft')
      );
      setTrfModal(false);
      await loadOverview();
      await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
      Alert.alert('Transfer Posted', `Contra voucher ${res.transfer?.transferNumber} created.`);
    } catch (err: any) {
      Alert.alert('Transfer Rejected', err?.message || 'Fund transfer failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleImportCsv = async () => {
    if (!selectedBankId) {
      Alert.alert('Select Bank Account', 'Add or choose a bank account first.');
      return;
    }
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ['text/csv', 'text/comma-separated-values', 'text/plain', '*/*'],
        copyToCacheDirectory: true,
      });
      if (picked.canceled || !picked.assets?.[0]) return;
      const file = picked.assets[0];
      setBusy(true);
      const csvContent = await FileSystem.readAsStringAsync(file.uri, { encoding: FileSystem.EncodingType.UTF8 });
      const res = await mobileApi.importBankStatement({
        bankAccountId: selectedBankId,
        fileName: file.name || 'statement.csv',
        csvContent,
      });
      await loadOverview();
      await loadRecon(selectedBankId);
      Alert.alert(
        'Statement Imported',
        `Imported ${res.importedLines.length} line(s), skipped ${res.duplicateRowsSkipped} duplicate(s). Review matches in Reconcile tab.`
      );
    } catch (err: any) {
      Alert.alert('Import Error', err?.message || 'Unable to parse bank statement CSV.');
    } finally {
      setBusy(false);
    }
  };

  const handleMatchAction = async (lineId: string, action: 'match' | 'unmatch' | 'ignore', bookTransactionId?: string, matchedType?: string) => {
    setBusy(true);
    try {
      await mobileApi.matchStatementLine(lineId, { action, bookTransactionId, matchedType });
      setMatchLineTarget(null);
      await loadRecon(selectedBankId);
    } catch (err: any) {
      Alert.alert('Match Error', err?.message || 'Unable to update statement match.');
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteRecon = async () => {
    if (!selectedBankId) return;
    setBusy(true);
    try {
      const res = await mobileApi.completeReconciliation({
        bankAccountId: selectedBankId,
        statementClosingBalance: Number(stmtClosingInput || reconWs?.bankAccount?.currentBalance || 0),
      });
      await loadOverview();
      await loadRecon(selectedBankId);
      Alert.alert(
        res.reconciliation?.isBalanced ? 'Reconciled & Balanced' : 'Reconciliation Saved',
        `Difference: ${formatINRCurrency(res.reconciliation?.difference || 0)}`
      );
    } catch (err: any) {
      Alert.alert('Reconciliation Error', err?.message || 'Failed to save reconciliation.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScreenShell isOnline={isOnline} scroll={false}>
      <SectionHeader
        title="Advanced Banking Hub"
        subtitle="Cheques, bounce reversals, fund transfers, statements & recon"
      />

      {/* Quick Account Bar */}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <View style={{ flex: 1 }}>
          <OutlineButton title="+ Bank Account" onPress={() => setBankModal(true)} icon={<Landmark size={14} color={BG_COLORS.navy} />} />
        </View>
        <View style={{ flex: 1 }}>
          <OutlineButton title="+ Cash Account" onPress={() => setCashModal(true)} icon={<Plus size={14} color={BG_COLORS.navy} />} />
        </View>
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ maxHeight: 42 }} contentContainerStyle={{ gap: 6, alignItems: 'center' }}>
        {(
          [
            { id: 'cheques', label: `Cheques (${overview.cheques.length})` },
            { id: 'transfers', label: `Fund Transfers (${overview.fundTransfers.length})` },
            { id: 'statements', label: `Statements (${overview.statements.length})` },
            { id: 'reconcile', label: 'Reconcile' },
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
        <View style={{ padding: 40, alignItems: 'center' }}><ActivityIndicator size="large" color={BG_COLORS.orange} /></View>
      ) : (
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ gap: 12, paddingBottom: 32 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void loadOverview(); }} />}
        >
          {/* Accounts Summary Strip */}
          {allFundAccounts.length > 0 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
              {allFundAccounts.map((acc) => (
                <BgCard key={acc.key} style={{ minWidth: 165, padding: 12, gap: 3 }}>
                  <Text style={{ fontSize: 11.5, color: BG_COLORS.muted, fontWeight: '700' }}>{acc.label}</Text>
                  <Text style={{ fontSize: 16, fontWeight: '800', color: BG_COLORS.navy }}>{formatINRCurrency(acc.balance || 0)}</Text>
                </BgCard>
              ))}
            </ScrollView>
          ) : null}

          {tab === 'cheques' ? (
            <>
              {can('create', 'banking') ? (
                <PrimaryButton title="+ Record Cheque" onPress={() => setChequeModal(true)} icon={<Plus size={16} color="#FFF" />} />
              ) : null}
              {overview.cheques.length === 0 ? (
                <BgCard><Text style={{ color: BG_COLORS.muted, textAlign: 'center' }}>No cheques registered yet.</Text></BgCard>
              ) : (
                overview.cheques.map((c: any) => (
                  <BgCard key={c.id} style={{ gap: 6 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                      <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
                        #{c.chequeNumber} • {c.partyName}
                      </Text>
                      <Badge
                        label={c.status.replace('_', ' ').toUpperCase()}
                        tone={c.status === 'cleared' ? 'green' : c.status === 'bounced' || c.status === 'cancelled' ? 'red' : 'orange'}
                      />
                    </View>
                    <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>
                      {c.type === 'issued' ? 'Issued' : 'Received'} • {c.chequeDate} • {c.bankName}
                    </Text>
                    <Text style={{ fontSize: 15, fontWeight: '800', color: BG_COLORS.navy }}>{formatINRCurrency(c.amount)}</Text>
                    {c.bounceReason ? (
                      <Text style={{ fontSize: 11.5, color: BG_COLORS.red }}>
                        Bounced: {c.bounceReason} (Charges: {formatINRCurrency(c.bounceCharges || 0)})
                      </Text>
                    ) : null}
                    {c.status !== 'bounced' && c.status !== 'cancelled' ? (
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                        {(c.status === 'received' || c.status === 'issued') ? (
                          <MiniBtn label="Deposit" onPress={() => handleTransitionCheque(c, 'deposited')} />
                        ) : null}
                        {(c.status === 'deposited' || c.status === 'pending_clearance') ? (
                          <MiniBtn label="Mark Cleared" tone="green" onPress={() => handleTransitionCheque(c, 'cleared')} />
                        ) : null}
                        <MiniBtn label="Bounce Cheque" tone="red" onPress={() => setBounceTarget(c)} />
                      </View>
                    ) : null}
                  </BgCard>
                ))
              )}
            </>
          ) : null}

          {tab === 'transfers' ? (
            <>
              <PrimaryButton title="+ New Fund Transfer" onPress={openFundTransferModal} icon={<ArrowLeftRight size={16} color="#FFF" />} />
              {overview.fundTransfers.length === 0 ? (
                <BgCard><Text style={{ color: BG_COLORS.muted, textAlign: 'center' }}>No contra / fund transfers yet.</Text></BgCard>
              ) : (
                overview.fundTransfers.map((ft: any) => (
                  <BgCard key={ft.id} style={{ gap: 4 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                      <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>{ft.transferNumber}</Text>
                      <Text style={{ fontSize: 15, fontWeight: '800', color: BG_COLORS.blue }}>{formatINRCurrency(ft.amount)}</Text>
                    </View>
                    <Text style={{ fontSize: 12.5, fontWeight: '700', color: BG_COLORS.navy }}>
                      {ft.sourceAccountName || ft.sourceAccountId} → {ft.destinationAccountName || ft.destinationAccountId}
                    </Text>
                    <Text style={{ fontSize: 11.5, color: BG_COLORS.muted }}>{ft.date} • {ft.narration || ft.transferMode}</Text>
                  </BgCard>
                ))
              )}
            </>
          ) : null}

          {tab === 'statements' ? (
            <>
              <BgCard style={{ gap: 8 }}>
                <Text style={{ fontSize: 13, fontWeight: '800', color: BG_COLORS.navy }}>Select Bank Account for Statement</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                  {overview.bankAccounts.map((b: any) => (
                    <TouchableOpacity
                      key={b.id}
                      onPress={() => setSelectedBankId(b.id)}
                      style={{ paddingHorizontal: 12, paddingVertical: 7, borderRadius: 8, borderWidth: 1, borderColor: selectedBankId === b.id ? BG_COLORS.blue : BG_COLORS.border, backgroundColor: selectedBankId === b.id ? BG_COLORS.blueSoft : BG_COLORS.white }}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy }}>{b.accountName}</Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
                <PrimaryButton title="Import Bank Statement CSV" loading={busy} onPress={handleImportCsv} icon={<FileSpreadsheet size={16} color="#FFF" />} />
                <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>
                  Safe staging: duplicate lines are skipped automatically and statements are never auto-posted without review.
                </Text>
              </BgCard>

              {overview.statements.map((st: any) => (
                <BgCard key={st.id} style={{ gap: 4 }}>
                  <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>{st.fileName}</Text>
                  <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>
                    {st.bankAccountName || st.bankAccountId} • Imported: {st.importedRowsCount}/{st.totalRows} • Duplicates Skipped: {st.duplicateRowsCount}
                  </Text>
                </BgCard>
              ))}
            </>
          ) : null}

          {tab === 'reconcile' ? (
            <>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                {overview.bankAccounts.map((b: any) => (
                  <TouchableOpacity
                    key={b.id}
                    onPress={() => setSelectedBankId(b.id)}
                    style={{ paddingHorizontal: 12, paddingVertical: 7, borderRadius: 8, borderWidth: 1, borderColor: selectedBankId === b.id ? BG_COLORS.blue : BG_COLORS.border, backgroundColor: selectedBankId === b.id ? BG_COLORS.blueSoft : BG_COLORS.white }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy }}>{b.accountName}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>

              {reconWs ? (
                <>
                  <BgCard style={{ gap: 8 }}>
                    <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>Reconciliation Summary</Text>
                    <Text style={{ fontSize: 12.5, color: BG_COLORS.navy }}>
                      Book Balance: {formatINRCurrency(reconWs.bankAccount?.currentBalance || 0)}
                    </Text>
                    <BgInput label="Statement Closing Balance" value={stmtClosingInput} onChangeText={setStmtClosingInput} keyboardType="numeric" placeholder="Enter closing balance from bank PDF/CSV" />
                    <PrimaryButton title="Save / Complete Reconciliation" loading={busy} onPress={handleCompleteRecon} icon={<CheckCircle2 size={16} color="#FFF" />} />
                  </BgCard>

                  {(reconWs.suggestedMatches || []).length > 0 ? (
                    <BgCard style={{ gap: 8 }}>
                      <Text style={{ fontSize: 13.5, fontWeight: '800', color: BG_COLORS.blue }}>Suggested Auto-Matches ({reconWs.suggestedMatches.length})</Text>
                      {reconWs.suggestedMatches.map((m: any) => (
                        <View key={m.statementLine.id} style={{ borderBottomWidth: 1, borderBottomColor: BG_COLORS.border, paddingBottom: 8, gap: 4 }}>
                          <Text style={{ fontSize: 12.5, fontWeight: '700', color: BG_COLORS.navy }}>
                            Stmt: {m.statementLine.description} ({m.statementLine.date})
                          </Text>
                          <Text style={{ fontSize: 12, color: BG_COLORS.green }}>
                            Book Match ({m.confidence}): {m.bookItem.referenceNumber} • {m.bookItem.particulars}
                          </Text>
                          <MiniBtn
                            label="Confirm Match"
                            tone="green"
                            onPress={() => handleMatchAction(m.statementLine.id, 'match', m.bookItem.id, m.bookItem.type)}
                          />
                        </View>
                      ))}
                    </BgCard>
                  ) : null}

                  <BgCard style={{ gap: 8 }}>
                    <Text style={{ fontSize: 13.5, fontWeight: '800', color: BG_COLORS.navy }}>
                      Statement Lines ({(reconWs.statementLines || []).length})
                    </Text>
                    {(reconWs.statementLines || []).map((line: any) => (
                      <View key={line.id} style={{ borderBottomWidth: 1, borderBottomColor: BG_COLORS.border, paddingBottom: 8, gap: 4 }}>
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                          <Text style={{ fontSize: 12.5, fontWeight: '700', color: BG_COLORS.navy, flex: 1 }}>{line.description}</Text>
                          <Badge label={(line.matchedStatus || 'unmatched').toUpperCase()} tone={line.matchedStatus === 'matched' ? 'green' : 'neutral'} />
                        </View>
                        <Text style={{ fontSize: 11.5, color: BG_COLORS.muted }}>
                          {line.date} • Dr {formatINRCurrency(line.debit || 0)} • Cr {formatINRCurrency(line.credit || 0)}
                        </Text>
                        <View style={{ flexDirection: 'row', gap: 6 }}>
                          {line.matchedStatus === 'matched' ? (
                            <MiniBtn label="Unmatch" tone="red" onPress={() => handleMatchAction(line.id, 'unmatch')} />
                          ) : (
                            <>
                              <MiniBtn label="Manual Match" onPress={() => setMatchLineTarget(line)} />
                              <MiniBtn label="Ignore" onPress={() => handleMatchAction(line.id, 'ignore')} />
                            </>
                          )}
                        </View>
                      </View>
                    ))}
                  </BgCard>
                </>
              ) : (
                <BgCard><Text style={{ color: BG_COLORS.muted }}>Select a bank account with imported statement lines.</Text></BgCard>
              )}
            </>
          ) : null}
        </ScrollView>
      )}

      {/* Bank Account Modal */}
      <Modal visible={bankModal} transparent animationType="slide">
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' }}>
          <View style={{ backgroundColor: BG_COLORS.white, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 18, gap: 10 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Text style={{ fontSize: 16, fontWeight: '800', color: BG_COLORS.navy }}>Add Bank Account</Text>
              <TouchableOpacity onPress={() => setBankModal(false)}><X size={20} color={BG_COLORS.navy} /></TouchableOpacity>
            </View>
            <BgInput label="Account Title *" value={bName} onChangeText={setBName} placeholder="e.g. HDFC Current" />
            <BgInput label="Bank Name *" value={bBank} onChangeText={setBBank} placeholder="e.g. HDFC Bank" />
            <BgInput label="Account Number *" value={bNum} onChangeText={setBNum} />
            <BgInput label="IFSC Code" value={bIfsc} onChangeText={setBIfsc} autoCapitalize="characters" />
            <BgInput label="Opening Balance" value={bOpen} onChangeText={setBOpen} keyboardType="numeric" />
            <PrimaryButton title="Save Bank Account" loading={busy} onPress={saveBankAcc} />
          </View>
        </View>
      </Modal>

      {/* Cash Account Modal */}
      <Modal visible={cashModal} transparent animationType="slide">
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' }}>
          <View style={{ backgroundColor: BG_COLORS.white, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 18, gap: 10 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Text style={{ fontSize: 16, fontWeight: '800', color: BG_COLORS.navy }}>Add Cash Register / Drawer</Text>
              <TouchableOpacity onPress={() => setCashModal(false)}><X size={20} color={BG_COLORS.navy} /></TouchableOpacity>
            </View>
            <BgInput label="Cash Account Name *" value={cName} onChangeText={setCName} placeholder="e.g. Petty Cash" />
            <BgInput label="Opening Balance" value={cOpen} onChangeText={setCOpen} keyboardType="numeric" />
            <PrimaryButton title="Save Cash Account" loading={busy} onPress={saveCashAcc} />
          </View>
        </View>
      </Modal>

      {/* Cheque Modal */}
      <Modal visible={chequeModal} transparent animationType="slide">
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' }}>
          <ScrollView style={{ maxHeight: '85%', backgroundColor: BG_COLORS.white, borderTopLeftRadius: 20, borderTopRightRadius: 20 }} contentContainerStyle={{ padding: 18, gap: 10 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Text style={{ fontSize: 16, fontWeight: '800', color: BG_COLORS.navy }}>Record Cheque</Text>
              <TouchableOpacity onPress={() => setChequeModal(false)}><X size={20} color={BG_COLORS.navy} /></TouchableOpacity>
            </View>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              {(['received', 'issued'] as const).map((t) => (
                <TouchableOpacity
                  key={t}
                  onPress={() => setChqType(t)}
                  style={{ flex: 1, paddingVertical: 9, borderRadius: 8, borderWidth: 1, borderColor: chqType === t ? BG_COLORS.blue : BG_COLORS.border, backgroundColor: chqType === t ? BG_COLORS.blueSoft : BG_COLORS.white, alignItems: 'center' }}
                >
                  <Text style={{ fontSize: 12.5, fontWeight: '700', color: BG_COLORS.navy }}>{t === 'received' ? 'Cheque Received' : 'Cheque Issued'}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <BgInput label="Cheque Number *" value={chqNo} onChangeText={setChqNo} />
            <BgInput label="Party Name *" value={chqParty} onChangeText={setChqParty} />
            <BgInput label="Amount (INR) *" value={chqAmt} onChangeText={setChqAmt} keyboardType="numeric" />
            <BgInput label="Cheque Date (YYYY-MM-DD)" value={chqDate} onChangeText={setChqDate} />
            <BgInput label="Drawee Bank Name" value={chqBank} onChangeText={setChqBank} />
            <PrimaryButton title="Save Cheque" loading={busy} onPress={saveCheque} />
          </ScrollView>
        </View>
      </Modal>

      {/* Bounce Cheque Modal */}
      <Modal visible={Boolean(bounceTarget)} transparent animationType="slide">
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' }}>
          <View style={{ backgroundColor: BG_COLORS.white, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 18, gap: 10 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Text style={{ fontSize: 16, fontWeight: '800', color: BG_COLORS.red }}>Process Cheque Bounce #{bounceTarget?.chequeNumber}</Text>
              <TouchableOpacity onPress={() => setBounceTarget(null)}><X size={20} color={BG_COLORS.navy} /></TouchableOpacity>
            </View>
            <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>
              Automatically creates reversal journal entries, posts bank charges, and reopens linked invoice balances.
            </Text>
            <BgInput label="Bounce Reason *" value={bounceReason} onChangeText={setBounceReason} />
            <BgInput label="Bank Penalty Charges (INR)" value={bounceCharges} onChangeText={setBounceCharges} keyboardType="numeric" />
            <PrimaryButton title="Confirm Bounce & Post Reversal" loading={busy} color={BG_COLORS.red} onPress={confirmBounce} />
          </View>
        </View>
      </Modal>

      {/* Fund Transfer Modal */}
      <Modal visible={trfModal} transparent animationType="slide">
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' }}>
          <ScrollView style={{ maxHeight: '85%', backgroundColor: BG_COLORS.white, borderTopLeftRadius: 20, borderTopRightRadius: 20 }} contentContainerStyle={{ padding: 18, gap: 10 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Text style={{ fontSize: 16, fontWeight: '800', color: BG_COLORS.navy }}>Internal Fund Transfer (Contra)</Text>
              <TouchableOpacity onPress={() => setTrfModal(false)}><X size={20} color={BG_COLORS.navy} /></TouchableOpacity>
            </View>
            <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy }}>From Account</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
              {allFundAccounts.map((a) => (
                <TouchableOpacity key={a.key} onPress={() => setSrcKey(a.key)} style={{ paddingHorizontal: 10, paddingVertical: 7, borderRadius: 8, borderWidth: 1, borderColor: srcKey === a.key ? BG_COLORS.blue : BG_COLORS.border, backgroundColor: srcKey === a.key ? BG_COLORS.blueSoft : BG_COLORS.white }}>
                  <Text style={{ fontSize: 11.5, fontWeight: '700', color: BG_COLORS.navy }}>{a.label} ({formatINRCurrency(a.balance)})</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
            <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy }}>To Account</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
              {allFundAccounts.filter((a) => a.key !== srcKey).map((a) => (
                <TouchableOpacity key={a.key} onPress={() => setDestKey(a.key)} style={{ paddingHorizontal: 10, paddingVertical: 7, borderRadius: 8, borderWidth: 1, borderColor: destKey === a.key ? BG_COLORS.orange : BG_COLORS.border, backgroundColor: destKey === a.key ? BG_COLORS.orangeSoft : BG_COLORS.white }}>
                  <Text style={{ fontSize: 11.5, fontWeight: '700', color: BG_COLORS.navy }}>{a.label}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
            <BgInput label="Amount (INR) *" value={trfAmt} onChangeText={setTrfAmt} keyboardType="numeric" />
            <BgInput label="Narration" value={trfNarration} onChangeText={setTrfNarration} placeholder="e.g. Cash deposit into HDFC" />
            <PrimaryButton title="Execute Transfer" loading={busy} onPress={submitFundTransfer} />
          </ScrollView>
        </View>
      </Modal>

      {/* Manual Statement Match Modal */}
      <Modal visible={Boolean(matchLineTarget)} transparent animationType="slide">
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' }}>
          <View style={{ maxHeight: '70%', backgroundColor: BG_COLORS.white, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 18, gap: 10 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Text style={{ fontSize: 15, fontWeight: '800', color: BG_COLORS.navy }}>Select Book Transaction to Match</Text>
              <TouchableOpacity onPress={() => setMatchLineTarget(null)}><X size={20} color={BG_COLORS.navy} /></TouchableOpacity>
            </View>
            <ScrollView contentContainerStyle={{ gap: 8 }}>
              {(reconWs?.bookTransactions || []).map((bt: any) => (
                <TouchableOpacity
                  key={bt.id}
                  onPress={() => handleMatchAction(matchLineTarget.id, 'match', bt.id, bt.type)}
                  style={{ padding: 10, borderRadius: 8, borderWidth: 1, borderColor: BG_COLORS.border, backgroundColor: BG_COLORS.surface }}
                >
                  <Text style={{ fontSize: 13, fontWeight: '700', color: BG_COLORS.navy }}>{bt.referenceNumber} • {bt.particulars}</Text>
                  <Text style={{ fontSize: 11.5, color: BG_COLORS.muted }}>{bt.date} • Dr {bt.debit} • Cr {bt.credit}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </ScreenShell>
  );
}

function MiniBtn({ label, onPress, tone = 'blue' }: { label: string; onPress: () => void; tone?: 'blue' | 'green' | 'red' }) {
  const col = tone === 'red' ? BG_COLORS.red : tone === 'green' ? BG_COLORS.green : BG_COLORS.blue;
  return (
    <TouchableOpacity onPress={onPress} style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 7, borderWidth: 1, borderColor: col }}>
      <Text style={{ fontSize: 11, fontWeight: '700', color: col }}>{label}</Text>
    </TouchableOpacity>
  );
}
