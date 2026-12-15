import React, { useEffect, useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { Pencil, Trash2 } from 'lucide-react-native';
import { formatINRCurrency } from '@business-rules';
import { generateIdempotencyKey } from '@api-client';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { useWorkspaceData } from '../../hooks/useWorkspaceData';
import { mobileApi } from '../../lib/api';
import { BG_COLORS } from '../../theme/tokens';
import { BgCard, BgInput, OutlineButton, PrimaryButton, ScreenShell, SectionHeader } from '../../components/ui';
import { DocumentCaptureButton } from '../../components/DocumentCaptureButton';
import type { ExpenseCategory } from '@shared-types';

const EXPENSE_CATEGORIES: ExpenseCategory[] = [
  'Rent',
  'Salary',
  'Electricity',
  'Internet',
  'Travel',
  'Food',
  'Office Supplies',
  'Marketing',
  'Maintenance',
  'Others',
];

export default function PaymentsExpensesScreen() {
  const params = useLocalSearchParams<{ section?: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { activeBusinessId, isOnline, can } = useAuthBusiness();
  const { data } = useWorkspaceData();

  const [section, setSection] = useState<'payment' | 'expense' | 'bank'>('payment');
  const [payType, setPayType] = useState<'payment_in' | 'payment_out'>('payment_in');
  const [partyId, setPartyId] = useState('');
  const [invoiceId, setInvoiceId] = useState('');
  const [amount, setAmount] = useState('');
  const [mode, setMode] = useState<'Cash' | 'UPI' | 'Bank Transfer' | 'Cheque'>('Cash');
  const [refNo, setRefNo] = useState('');

  const [expCategory, setExpCategory] = useState<ExpenseCategory>('Others');
  const [vendorName, setVendorName] = useState('');
  const [expDesc, setExpDesc] = useState('');
  const [expAmount, setExpAmount] = useState('');
  const [receiptPath, setReceiptPath] = useState<string | null>(null);
  const [editingExpenseId, setEditingExpenseId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (params.section === 'payment' || params.section === 'expense' || params.section === 'bank') {
      setSection(params.section);
    }
  }, [params.section]);

  const openPartyInvoices = (data?.invoices || []).filter(
    (inv) => !inv.deleted && inv.status === 'Active' && inv.partyId === partyId && inv.balanceDue > 0
  );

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
          invoiceId: invoiceId || undefined,
          referenceNumber: refNo.trim() || undefined,
        },
        generateIdempotencyKey('mob_pay')
      );
      setAmount('');
      setRefNo('');
      setInvoiceId('');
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
        ...(editingExpenseId ? { id: editingExpenseId } : {}),
        category: expCategory,
        vendorName: vendorName.trim() || 'Vendor',
        description: expDesc.trim(),
        amount: Number(expAmount),
        paymentMode: mode as any,
        receiptUrl: receiptPath || undefined,
      });
      const wasEditing = Boolean(editingExpenseId);
      setEditingExpenseId(null);
      setExpDesc('');
      setVendorName('');
      setExpAmount('');
      setReceiptPath(null);
      await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
      Alert.alert(wasEditing ? 'Expense Updated' : 'Expense Saved', 'Operating expense recorded cleanly.');
    } catch (err: any) {
      Alert.alert('Expense Error', err?.message || 'Unable to save expense.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScreenShell isOnline={isOnline}>
      <SectionHeader title="Payments, Banking & Expenses" subtitle="Idempotent vouchers, accounts & receipt uploads" />

      <View style={{ flexDirection: 'row', gap: 6 }}>
        {(
          [
            { id: 'payment', label: 'Payments' },
            { id: 'expense', label: 'Expenses' },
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

          <Text style={styles.label}>Select Party *</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
            {(data?.parties || []).map((p) => (
              <TouchableOpacity
                key={p.id}
                onPress={() => {
                  setPartyId(p.id);
                  setInvoiceId('');
                }}
                style={[styles.partyChip, partyId === p.id && { backgroundColor: BG_COLORS.blueSoft, borderColor: BG_COLORS.blue }]}
              >
                <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy }}>{p.name}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>

          {openPartyInvoices.length > 0 ? (
            <>
              <Text style={styles.label}>Allocate to Open Invoice (Optional)</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                {openPartyInvoices.map((inv) => (
                  <TouchableOpacity
                    key={inv.id}
                    onPress={() => {
                      setInvoiceId(inv.id);
                      if (!amount) setAmount(String(inv.balanceDue));
                    }}
                    style={[styles.partyChip, invoiceId === inv.id && { backgroundColor: '#FFF0DD', borderColor: BG_COLORS.orange }]}
                  >
                    <Text style={{ fontSize: 11.5, fontWeight: '700', color: BG_COLORS.navy }}>
                      #{inv.invoiceNumber} ({formatINRCurrency(inv.balanceDue)})
                    </Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            </>
          ) : null}

          <BgInput label="Amount (₹) *" keyboardType="numeric" value={amount} onChangeText={setAmount} />
          <BgInput label="UTR / Reference #" value={refNo} onChangeText={setRefNo} placeholder="Optional reference" />

          {can('create', 'banking') ? (
            <PrimaryButton title="Record Payment Voucher" loading={busy} onPress={handleRecordPayment} />
          ) : null}
          <OutlineButton
            title="Open Advanced Banking Hub (Cheques, Transfers & Recon)"
            onPress={() => router.push('/screens/banking-hub')}
          />
        </BgCard>
      ) : section === 'expense' ? (
        <BgCard style={{ gap: 10 }}>
          <Text style={styles.label}>Expense Category</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
            {EXPENSE_CATEGORIES.map((c) => (
              <TouchableOpacity
                key={c}
                onPress={() => setExpCategory(c)}
                style={[styles.partyChip, expCategory === c && { backgroundColor: BG_COLORS.blueSoft, borderColor: BG_COLORS.blue }]}
              >
                <Text style={{ fontSize: 11.5, fontWeight: '700', color: expCategory === c ? BG_COLORS.blueDark : BG_COLORS.muted }}>
                  {c}
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>

          <BgInput label="Vendor / Payee" value={vendorName} onChangeText={setVendorName} placeholder="e.g. MSEB / Landlord" />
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
            <View style={{ flexDirection: 'row', gap: 8 }}>
              {editingExpenseId ? (
                <View style={{ flex: 1 }}>
                  <OutlineButton
                    title="Cancel Edit"
                    onPress={() => {
                      setEditingExpenseId(null);
                      setExpDesc('');
                      setVendorName('');
                      setExpAmount('');
                      setReceiptPath(null);
                    }}
                  />
                </View>
              ) : null}
              <View style={{ flex: 1.5 }}>
                <PrimaryButton title={editingExpenseId ? 'Update Expense' : 'Save Expense'} loading={busy} onPress={handleSaveExpense} />
              </View>
            </View>
          ) : null}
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

      {section !== 'bank' ? (
        <BgCard style={{ gap: 8 }}>
          <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
            {section === 'payment' ? 'Recent Vouchers' : 'Recent Expenses'}
          </Text>
          {(section === 'payment' ? data?.paymentVouchers || [] : data?.expenses || []).slice(0, 12).map((row: any) => (
            <View key={row.id} style={styles.listRow}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 13, fontWeight: '700', color: BG_COLORS.navy }}>
                  {section === 'payment' ? `${row.voucherNumber} • ${row.partyName}` : `${row.category} • ${row.description}`}
                </Text>
                <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>{row.date} • {row.paymentMode}</Text>
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Text style={{ fontSize: 13, fontWeight: '800', color: BG_COLORS.navy }}>
                  {formatINRCurrency(section === 'payment' ? row.amount : row.amount + (row.gstAmount || 0))}
                </Text>
                {section === 'expense' && can('edit', 'expenses') ? (
                  <TouchableOpacity
                    onPress={() => {
                      setEditingExpenseId(row.id);
                      setExpCategory(row.category || 'Others');
                      setVendorName(row.vendorName || '');
                      setExpDesc(row.description || '');
                      setExpAmount(String(row.amount || 0));
                      setReceiptPath(row.receiptUrl || null);
                    }}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <Pencil size={14} color={BG_COLORS.blue} />
                  </TouchableOpacity>
                ) : null}
                {(section === 'payment' ? can('delete_draft', 'banking') : can('delete_draft', 'expenses')) ? (
                  <TouchableOpacity
                    onPress={() =>
                      Alert.alert(
                        section === 'payment' ? 'Delete Voucher?' : 'Delete Expense?',
                        section === 'payment'
                          ? `Delete ${row.voucherNumber} and reverse invoice payment allocations?`
                          : `Delete "${row.description}"?`,
                        [
                          { text: 'Cancel', style: 'cancel' },
                          {
                            text: 'Delete',
                            style: 'destructive',
                            onPress: async () => {
                              try {
                                if (section === 'payment') {
                                  await mobileApi.deletePayment(row.id);
                                } else {
                                  await mobileApi.deleteExpense(row.id);
                                }
                                await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
                              } catch (err: any) {
                                Alert.alert('Delete Failed', err?.message || 'Unable to delete record.');
                              }
                            },
                          },
                        ]
                      )
                    }
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <Trash2 size={14} color={BG_COLORS.red} />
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
    paddingVertical: 9,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    backgroundColor: BG_COLORS.white,
    alignItems: 'center',
  },
  tabChipActive: { backgroundColor: BG_COLORS.blue, borderColor: BG_COLORS.blue },
  partyChip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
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
