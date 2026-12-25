import React, { useEffect, useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react-native';
import { formatINRCurrency } from '@business-rules';
import { getDocumentPermissionScope } from '@permissions';
import { generateIdempotencyKey } from '@api-client';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { useWorkspaceData } from '../../hooks/useWorkspaceData';
import { mobileApi } from '../../lib/api';
import { confirmAction } from '../../lib/confirm';
import { BG_COLORS } from '../../theme/tokens';
import { BgCard, BgInput, OutlineButton, PrimaryButton, ScreenShell, SectionHeader } from '../../components/ui';
import { SearchableSelectField } from '../../components/SearchableSelectModal';

export default function PaymentsExpensesScreen() {
  const params = useLocalSearchParams<{ section?: string; partyId?: string; payType?: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { activeBusinessId, isOnline, can } = useAuthBusiness();
  const { data } = useWorkspaceData();

  const [section, setSection] = useState<'payment' | 'bank'>('payment');
  const [payType, setPayType] = useState<'payment_in' | 'payment_out'>(
    params.payType === 'payment_out' ? 'payment_out' : 'payment_in'
  );
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [accountId, setAccountId] = useState('');
  const [partyId, setPartyId] = useState(params.partyId || '');
  const [invoiceId, setInvoiceId] = useState('');
  const [amount, setAmount] = useState('');
  const [mode, setMode] = useState<'Cash' | 'UPI' | 'Bank Transfer' | 'Cheque'>('Cash');
  const [refNo, setRefNo] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (params.section === 'payment' || params.section === 'bank') {
      setSection(params.section);
    }
    if (params.partyId) setPartyId(params.partyId);
    if (params.payType === 'payment_in' || params.payType === 'payment_out') {
      setPayType(params.payType);
    }
  }, [params.section, params.partyId, params.payType]);

  const openPartyInvoices = (data?.invoices || []).filter((inv) => {
    if (inv.deleted || inv.status !== 'Active' || inv.partyId !== partyId || !(inv.balanceDue > 0.01)) {
      return false;
    }
    const scope = getDocumentPermissionScope(inv.type);
    return payType === 'payment_in' ? scope === 'sales' : scope === 'purchases';
  });

  const handleRecordPayment = async () => {
    const amtNum = Number(amount);
    if (!partyId) {
      Alert.alert('Party Required', `Select a ${payType === 'payment_in' ? 'customer' : 'supplier'} first.`);
      return;
    }
    if (!Number.isFinite(amtNum) || amtNum <= 0) {
      Alert.alert('Invalid Amount', 'Enter a valid payment amount greater than ₹0.');
      return;
    }
    setBusy(true);
    try {
      await mobileApi.recordPayment(
        {
          partyId,
          type: payType,
          amount: Number(amount),
          paymentMode: mode,
          date: date.trim() || undefined,
          accountId: accountId || undefined,
          invoiceId: invoiceId || undefined,
          referenceNumber: refNo.trim() || undefined,
          notes: notes.trim() || undefined,
        } as any,
        generateIdempotencyKey('mob_pay')
      );
      setAmount('');
      setRefNo('');
      setNotes('');
      setInvoiceId('');
      await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
      Alert.alert('Payment Recorded', 'Voucher posted and synchronized.');
    } catch (err: any) {
      Alert.alert('Payment Error', err?.message || 'Unable to record payment.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScreenShell isOnline={isOnline}>
      <SectionHeader title="Payments & Banking" subtitle="Idempotent payment vouchers & configured bank accounts" />

      <View style={{ flexDirection: 'row', gap: 6 }}>
        {(
          [
            { id: 'payment', label: 'Payments' },
            { id: 'bank', label: 'Bank Accounts' },
          ] as const
        ).map((t) => (
          <TouchableOpacity
            key={t.id}
            onPress={() => setSection(t.id)}
            style={[styles.tabChip, section === t.id && styles.tabChipActive]}
          >
            <Text style={{ fontSize: 12, fontWeight: '700', color: section === t.id ? '#FFFFFF' : BG_COLORS.muted }}>
              {t.label}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {section === 'payment' ? (
        <BgCard style={{ gap: 10 }}>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <TouchableOpacity
              onPress={() => setPayType('payment_in')}
              style={[styles.tabChip, payType === 'payment_in' && { backgroundColor: BG_COLORS.green, borderColor: BG_COLORS.green }]}
            >
              <Text style={{ fontSize: 12, fontWeight: '700', color: payType === 'payment_in' ? '#FFFFFF' : BG_COLORS.muted }}>
                Receipt (In)
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => setPayType('payment_out')}
              style={[styles.tabChip, payType === 'payment_out' && { backgroundColor: BG_COLORS.red, borderColor: BG_COLORS.red }]}
            >
              <Text style={{ fontSize: 12, fontWeight: '700', color: payType === 'payment_out' ? '#FFFFFF' : BG_COLORS.muted }}>
                Payout (Out)
              </Text>
            </TouchableOpacity>
          </View>

          <Text style={styles.label}>Payment Mode</Text>
          <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
            {(['Cash', 'UPI', 'Bank Transfer', 'Cheque'] as const).map((m) => (
              <TouchableOpacity
                key={m}
                onPress={() => setMode(m)}
                style={[styles.partyChip, mode === m && { backgroundColor: BG_COLORS.blueSoft, borderColor: BG_COLORS.blue }]}
              >
                <Text style={{ fontSize: 11.5, fontWeight: '700', color: mode === m ? BG_COLORS.blueDark : BG_COLORS.muted }}>
                  {m}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <SearchableSelectField
            label="Select Party *"
            valueId={partyId}
            placeholder="Tap to search & select party..."
            modalTitle="Select Party"
            searchPlaceholder="Search party by name, GSTIN, phone..."
            options={(data?.parties || []).map((p: any) => ({
              id: p.id,
              label: p.name,
              subtitle: `${p.type || 'party'} • ${p.state || 'Maharashtra'}${p.gstin ? ` • ${p.gstin}` : ''}`,
              keywords: `${p.phone || ''} ${p.gstin || ''}`,
            }))}
            onSelect={(id) => {
              setPartyId(id);
              setInvoiceId('');
            }}
          />

          {openPartyInvoices.length > 0 ? (
            <SearchableSelectField
              label="Allocate to Open Invoice (Optional)"
              valueId={invoiceId}
              placeholder="Tap to select open invoice..."
              modalTitle="Allocate to Open Invoice"
              searchPlaceholder="Search by invoice #, date, amount..."
              allowClear
              clearLabel="Keep Unallocated / Advance"
              options={openPartyInvoices.map((inv) => ({
                id: inv.id,
                label: `#${inv.invoiceNumber} (${formatINRCurrency(inv.balanceDue)} due)`,
                subtitle: `${inv.type} • ${inv.date} • Total ${formatINRCurrency(inv.grandTotal)}`,
              }))}
              onSelect={(id) => {
                setInvoiceId(id);
                const chosen = openPartyInvoices.find((i) => i.id === id);
                if (chosen && !amount) {
                  setAmount(String(chosen.balanceDue));
                }
              }}
            />
          ) : null}

          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1 }}>
              <BgInput label="Payment Date" value={date} onChangeText={setDate} placeholder="YYYY-MM-DD" />
            </View>
            <View style={{ flex: 1 }}>
              <BgInput label="Amount (₹) *" keyboardType="numeric" value={amount} onChangeText={setAmount} />
            </View>
          </View>
          {(data?.bankAccounts || []).length > 0 ? (
            <SearchableSelectField
              label="Bank / Payment Account (Optional)"
              valueId={accountId}
              placeholder="Default Account"
              modalTitle="Select Bank Account"
              searchPlaceholder="Search bank account name..."
              allowClear
              clearLabel="Use Default Account"
              options={(data?.bankAccounts || []).map((b: any) => ({
                id: b.id,
                label: b.accountName || b.bankName,
                subtitle: `${b.bankName || ''} • Bal ${formatINRCurrency(Number(b.currentBalance || 0))}`,
              }))}
              onSelect={setAccountId}
            />
          ) : null}
          <BgInput label="UTR / Reference #" value={refNo} onChangeText={setRefNo} placeholder="Optional reference" />
          <BgInput label="Notes" value={notes} onChangeText={setNotes} placeholder="Optional remarks" />

          {can('create', 'banking') ? (
            <PrimaryButton title="Record Payment Voucher" loading={busy} onPress={handleRecordPayment} />
          ) : null}
          <OutlineButton
            title="Open Advanced Banking Hub (Cheques, Transfers & Recon)"
            onPress={() => router.push('/screens/banking-hub')}
          />
        </BgCard>
      ) : (
        <BgCard style={{ gap: 8 }}>
          <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
            Configured Bank Accounts ({data?.bankAccounts.length || 0})
          </Text>
          {(data?.bankAccounts || []).length === 0 ? (
            <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>
              No bank accounts added yet. Add default bank & UPI details in Settings Centre.
            </Text>
          ) : (
            (data?.bankAccounts || []).map((b: any) => (
              <View key={b.id} style={styles.listRow}>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 13, fontWeight: '800', color: BG_COLORS.navy }}>
                    {b.bankName} {b.isDefault ? '(Default)' : ''}
                  </Text>
                  <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>
                    A/C: {b.accountNumber ? `••••${String(b.accountNumber).slice(-4)}` : 'N/A'} • IFSC: {b.ifscCode || '—'}
                  </Text>
                  {b.upiId ? <Text style={{ fontSize: 11, color: BG_COLORS.blue }}>UPI: {b.upiId}</Text> : null}
                </View>
                <Text style={{ fontSize: 13, fontWeight: '800', color: BG_COLORS.green }}>
                  {formatINRCurrency(Number(b.currentBalance || 0))}
                </Text>
              </View>
            ))
          )}
        </BgCard>
      )}

      {section === 'payment' ? (
        <BgCard style={{ gap: 8 }}>
          <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
            Recent Vouchers
          </Text>
          {(data?.paymentVouchers || []).slice(0, 15).map((row: any) => (
            <View key={row.id} style={styles.listRow}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 13, fontWeight: '700', color: BG_COLORS.navy }}>
                  {row.voucherNumber} • {row.partyName}
                </Text>
                <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>{row.date} • {row.paymentMode}</Text>
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Text style={{ fontSize: 13, fontWeight: '800', color: BG_COLORS.navy }}>
                  {formatINRCurrency(row.amount)}
                </Text>
                {can('delete_draft', 'banking') ? (
                  <TouchableOpacity
                    style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
                    accessibilityRole="button"
                    accessibilityLabel={`Delete voucher ${row.voucherNumber}`}
                    onPress={() =>
                      confirmAction({
                        title: 'Delete Voucher?',
                        message: `Delete ${row.voucherNumber} and reverse invoice payment allocations?`,
                        confirmText: 'Delete',
                        destructive: true,
                        onConfirm: async () => {
                          try {
                            await mobileApi.deletePayment(row.id);
                            await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
                          } catch (err: any) {
                            Alert.alert('Delete Failed', err?.message || 'Unable to delete voucher.');
                          }
                        },
                      })
                    }
                  >
                    <Trash2 size={15} color={BG_COLORS.red} />
                  </TouchableOpacity>
                ) : null}
              </View>
            </View>
          ))}
        </BgCard>
      ) : null}
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  label: { fontSize: 12, fontWeight: '700', color: BG_COLORS.muted },
  tabChip: {
    flex: 1,
    minHeight: 44,
    justifyContent: 'center',
    paddingVertical: 10,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    backgroundColor: BG_COLORS.white,
    alignItems: 'center',
  },
  tabChipActive: { backgroundColor: BG_COLORS.blue, borderColor: BG_COLORS.blue },
  partyChip: {
    minHeight: 42,
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    backgroundColor: BG_COLORS.surface,
  },
  listRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    borderTopColor: BG_COLORS.border,
    paddingTop: 8,
  },
});
