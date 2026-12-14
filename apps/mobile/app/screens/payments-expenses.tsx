import React, { useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { formatINRCurrency } from '@business-rules';
import { generateIdempotencyKey } from '@api-client';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { useWorkspaceData } from '../../hooks/useWorkspaceData';
import { mobileApi } from '../../lib/api';
import { BG_COLORS } from '../../theme/tokens';
import { BgCard, BgInput, PrimaryButton, ScreenShell, SectionHeader } from '../../components/ui';
import { DocumentCaptureButton } from '../../components/DocumentCaptureButton';

export default function PaymentsExpensesScreen() {
  const queryClient = useQueryClient();
  const { activeBusinessId, isOnline, can } = useAuthBusiness();
  const { data } = useWorkspaceData();

  const [section, setSection] = useState<'payment' | 'expense'>('payment');
  const [payType, setPayType] = useState<'payment_in' | 'payment_out'>('payment_in');
  const [partyId, setPartyId] = useState('');
  const [amount, setAmount] = useState('');
  const [mode, setMode] = useState<'Cash' | 'UPI' | 'Bank Transfer' | 'Cheque'>('Cash');
  const [refNo, setRefNo] = useState('');

  const [expCategory, setExpCategory] = useState('Operating Expense');
  const [expDesc, setExpDesc] = useState('');
  const [expAmount, setExpAmount] = useState('');
  const [receiptPath, setReceiptPath] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleRecordPayment = async () => {
    if (!partyId || Number(amount) <= 0) {
      Alert.alert('Invalid Entry', 'Select a party and enter an amount greater than 0.');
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
          referenceNumber: refNo.trim() || undefined,
        },
        generateIdempotencyKey('pay')
      );
      setAmount('');
      setRefNo('');
      await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
      Alert.alert('Payment Recorded', 'Voucher posted and synchronized.');
    } catch (err: any) {
      Alert.alert('Payment Error', err?.message || 'Unable to record payment.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveExpense = async () => {
    if (!expDesc.trim() || Number(expAmount) <= 0) {
      Alert.alert('Invalid Expense', 'Enter description and amount > 0.');
      return;
    }
    setBusy(true);
    try {
      await mobileApi.saveExpense({
        category: (expCategory.trim() || 'Others') as any,
        description: expDesc.trim(),
        amount: Number(expAmount),
        paymentMode: mode as any,
        receiptUrl: receiptPath || undefined,
      });
      setExpDesc('');
      setExpAmount('');
      setReceiptPath(null);
      await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
      Alert.alert('Expense Saved', 'Operating expense recorded cleanly.');
    } catch (err: any) {
      Alert.alert('Expense Error', err?.message || 'Unable to save expense.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScreenShell isOnline={isOnline}>
      <SectionHeader title="Payments & Expenses" subtitle="Idempotent banking & receipt uploads" />

      <View style={{ flexDirection: 'row', gap: 8 }}>
        {(['payment', 'expense'] as const).map((t) => (
          <TouchableOpacity
            key={t}
            onPress={() => setSection(t)}
            style={[styles.tabChip, section === t && styles.tabChipActive]}
          >
            <Text style={{ fontSize: 12, fontWeight: '700', color: section === t ? '#FFFFFF' : BG_COLORS.muted }}>
              {t === 'payment' ? 'Payments' : 'Expenses'}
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

          <Text style={styles.label}>Select Party *</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
            {(data?.parties || []).map((p) => (
              <TouchableOpacity
                key={p.id}
                onPress={() => setPartyId(p.id)}
                style={[styles.partyChip, partyId === p.id && { backgroundColor: BG_COLORS.blueSoft, borderColor: BG_COLORS.blue }]}
              >
                <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy }}>{p.name}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>

          <BgInput label="Amount (₹) *" keyboardType="numeric" value={amount} onChangeText={setAmount} />
          <BgInput label="UTR / Reference #" value={refNo} onChangeText={setRefNo} placeholder="Optional reference" />

          {can('create', 'banking') ? (
            <PrimaryButton title="Record Payment Voucher" loading={busy} onPress={handleRecordPayment} />
          ) : null}
        </BgCard>
      ) : (
        <BgCard style={{ gap: 10 }}>
          <BgInput label="Category" value={expCategory} onChangeText={setExpCategory} />
          <BgInput label="Description *" value={expDesc} onChangeText={setExpDesc} placeholder="e.g. Electricity / Freight" />
          <BgInput label="Total Amount (₹) *" keyboardType="numeric" value={expAmount} onChangeText={setExpAmount} />

          <Text style={styles.label}>Attach Receipt Photo / PDF (Private Storage)</Text>
          <DocumentCaptureButton onUploaded={(doc) => setReceiptPath(doc.storagePath)} />
          {receiptPath ? (
            <Text style={{ fontSize: 11, color: BG_COLORS.green, fontWeight: '700' }}>
              Uploaded privately: {receiptPath.split('/').pop()}
            </Text>
          ) : null}

          {can('create', 'expenses') ? (
            <PrimaryButton title="Save Expense" loading={busy} onPress={handleSaveExpense} />
          ) : null}
        </BgCard>
      )}

      <BgCard style={{ gap: 8 }}>
        <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
          {section === 'payment' ? 'Recent Vouchers' : 'Recent Expenses'}
        </Text>
        {(section === 'payment' ? data?.paymentVouchers || [] : data?.expenses || []).slice(0, 8).map((row: any) => (
          <View key={row.id} style={styles.listRow}>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 13, fontWeight: '700', color: BG_COLORS.navy }}>
                {section === 'payment' ? `${row.voucherNumber} • ${row.partyName}` : row.description}
              </Text>
              <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>{row.date} • {row.paymentMode}</Text>
            </View>
            <Text style={{ fontSize: 13, fontWeight: '800', color: BG_COLORS.navy }}>
              {formatINRCurrency(section === 'payment' ? row.amount : row.totalAmount)}
            </Text>
          </View>
        ))}
      </BgCard>
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  label: { fontSize: 12, fontWeight: '700', color: BG_COLORS.muted },
  tabChip: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    backgroundColor: BG_COLORS.card,
    alignItems: 'center',
  },
  tabChipActive: { backgroundColor: BG_COLORS.blue, borderColor: BG_COLORS.blue },
  partyChip: {
    paddingVertical: 7,
    paddingHorizontal: 11,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    backgroundColor: BG_COLORS.surfaceSoft,
  },
  listRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderTopWidth: 1,
    borderTopColor: BG_COLORS.border,
    paddingTop: 8,
  },
});
