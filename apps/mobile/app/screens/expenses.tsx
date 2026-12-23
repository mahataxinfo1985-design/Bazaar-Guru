import React, { useMemo, useState } from 'react';
import { Alert, Linking, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { Download, Pencil, Plus, Trash2 } from 'lucide-react-native';
import { calculateGstDocument, formatINRCurrency, round2, safeAdd, safeSub } from '@business-rules';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { useWorkspaceData } from '../../hooks/useWorkspaceData';
import { mobileApi } from '../../lib/api';
import { confirmAction } from '../../lib/confirm';
import { exportMobileTable } from '../../lib/tableExport';
import { BG_COLORS } from '../../theme/tokens';
import {
  BgCard,
  BgInput,
  OutlineButton,
  PrimaryButton,
  ScreenShell,
  SectionHeader,
} from '../../components/ui';
import { DocumentCaptureButton } from '../../components/DocumentCaptureButton';
import { ModalSheet } from '../../components/ModalSheet';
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

export default function ExpensesScreen() {
  const queryClient = useQueryClient();
  const { activeBusinessId, isOnline, can } = useAuthBusiness();
  const { data } = useWorkspaceData();

  const [query, setQuery] = useState('');
  const [catFilter, setCatFilter] = useState<'ALL' | ExpenseCategory>('ALL');
  const [modalOpen, setModalOpen] = useState(false);
  const [editingExpenseId, setEditingExpenseId] = useState<string | null>(null);
  const [expDate, setExpDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [expCategory, setExpCategory] = useState<ExpenseCategory>('Others');
  const [vendorName, setVendorName] = useState('');
  const [expDesc, setExpDesc] = useState('');
  const [expAmount, setExpAmount] = useState('');
  const [gstRate, setGstRate] = useState<number>(0);
  const [gstAmount, setGstAmount] = useState('');
  const [cessAmount, setCessAmount] = useState('');
  const [hsnSacCode, setHsnSacCode] = useState('');
  const [placeOfSupplyState, setPlaceOfSupplyState] = useState('');
  const [vendorGstin, setVendorGstin] = useState('');
  const [itcEligibility, setItcEligibility] = useState<'eligible' | 'ineligible' | 'partial'>('eligible');
  const [reverseChargeApplicable, setReverseChargeApplicable] = useState(false);
  const [mode, setMode] = useState<'Cash' | 'UPI' | 'Bank Transfer' | 'Cheque' | 'Card'>('Cash');
  const [receiptPath, setReceiptPath] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);

  const expenses = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data?.expenses || []).filter((e: any) => {
      if (catFilter !== 'ALL' && e.category !== catFilter) return false;
      if (!q) return true;
      return (
        String(e.category || '').toLowerCase().includes(q) ||
        String(e.description || '').toLowerCase().includes(q) ||
        String(e.vendorName || '').toLowerCase().includes(q) ||
        String(e.hsnSacCode || '').toLowerCase().includes(q)
      );
    });
  }, [data?.expenses, query, catFilter]);

  const totalSpent = useMemo(
    () =>
      expenses.reduce((sum: number, e: any) => {
        const amt = Number(e.amount || 0);
        const gst = Number(e.gstAmount || 0);
        const isAlreadyInclusive =
          typeof e.taxableAmount === 'number' || (gst > 0 && amt > gst);
        return sum + (isAlreadyInclusive ? amt : amt + gst);
      }, 0),
    [expenses]
  );

  const openCreateModal = () => {
    setEditingExpenseId(null);
    setExpDate(new Date().toISOString().slice(0, 10));
    setExpCategory('Others');
    setVendorName('');
    setExpDesc('');
    setExpAmount('');
    setGstRate(0);
    setGstAmount('');
    setCessAmount('');
    setHsnSacCode('');
    setPlaceOfSupplyState('');
    setVendorGstin('');
    setItcEligibility('eligible');
    setReverseChargeApplicable(false);
    setMode('Cash');
    setReceiptPath(null);
    setModalOpen(true);
  };

  const openEditModal = (row: any) => {
    setEditingExpenseId(row.id);
    setExpDate(row.date || new Date().toISOString().slice(0, 10));
    setExpCategory(row.category || 'Others');
    setVendorName(row.vendorName || '');
    setExpDesc(row.description || '');
    setExpAmount(String(row.amount || 0));
    setGstRate(Number(row.gstRate || 0));
    setGstAmount(row.gstAmount ? String(row.gstAmount) : '');
    setCessAmount(row.cess ? String(row.cess) : '');
    setHsnSacCode(row.hsnSacCode || '');
    setPlaceOfSupplyState(row.placeOfSupply || row.placeOfSupplyCode || '');
    setVendorGstin(row.vendorGstin || '');
    setItcEligibility(
      row.itcEligibility === 'ineligible'
        ? 'ineligible'
        : row.itcEligibility === 'partial'
          ? 'partial'
          : 'eligible'
    );
    setReverseChargeApplicable(Boolean(row.reverseChargeApplicable));
    setMode((row.paymentMode as any) || 'Cash');
    setReceiptPath(row.receiptUrl || null);
    setModalOpen(true);
  };

  const computeInclusiveExpenseTax = (totalNum: number, rate: number) => {
    if (!(rate > 0) || !(totalNum > 0)) {
      return { taxableValue: round2(Math.max(0, totalNum)), gstAmount: 0 };
    }
    const calc = calculateGstDocument(
      [
        {
          id: 'exp_calc',
          name: 'Expense',
          hsnCode: '999999',
          qty: 1,
          unit: 'NOS',
          entryMode: 'line_total',
          enteredLineTotal: totalNum,
          unitPrice: totalNum,
          taxInclusive: true,
          discount: 0,
          discountType: 'percentage',
          gstRate: rate,
        },
      ],
      {
        businessState: data?.profile?.state || 'Maharashtra',
        businessGstin: data?.profile?.gstin,
        partyState: placeOfSupplyState.trim() || data?.profile?.state || 'Maharashtra',
        documentType: 'Tax Invoice',
        taxInclusiveDefault: true,
        roundOffEnabled: false,
      }
    );
    return { taxableValue: calc.taxableAmount, gstAmount: calc.totalTax };
  };

  const handleSaveExpense = async () => {
    const totalNum = Number(expAmount);
    if (!expDesc.trim() || !Number.isFinite(totalNum) || totalNum <= 0) {
      Alert.alert('Invalid Expense', 'Enter a description and total amount greater than 0.');
      return;
    }
    const manualGst = Number(gstAmount || 0);
    const cessVal = Number(cessAmount || 0);
    if (!Number.isFinite(manualGst) || manualGst < 0 || !Number.isFinite(cessVal) || cessVal < 0) {
      Alert.alert('Invalid Tax', 'GST and Cess amounts cannot be negative.');
      return;
    }
    if (safeAdd(manualGst, cessVal) > totalNum + 0.01) {
      Alert.alert('Invalid Tax', 'GST + Cess cannot exceed the total expense amount.');
      return;
    }
    const shared = computeInclusiveExpenseTax(totalNum, gstRate);
    const derivedGst = manualGst > 0 ? round2(manualGst) : shared.gstAmount;
    const taxableVal =
      manualGst > 0
        ? Math.max(0, round2(safeSub(safeSub(totalNum, derivedGst), cessVal)))
        : Math.max(0, round2(safeSub(shared.taxableValue, cessVal)));
    setBusy(true);
    try {
      await mobileApi.saveExpense({
        ...(editingExpenseId ? { id: editingExpenseId } : {}),
        date: expDate.trim() || new Date().toISOString().slice(0, 10),
        category: expCategory,
        vendorName: vendorName.trim() || 'Vendor',
        description: expDesc.trim(),
        amount: totalNum,
        taxableAmount: taxableVal,
        gstRate: gstRate > 0 ? gstRate : undefined,
        gstAmount: derivedGst,
        cess: cessVal > 0 ? cessVal : undefined,
        hsnSacCode: hsnSacCode.trim() || undefined,
        placeOfSupply: placeOfSupplyState.trim() || undefined,
        vendorGstin: vendorGstin.trim().toUpperCase() || undefined,
        itcEligibility,
        reverseChargeApplicable,
        paymentMode: mode as any,
        receiptUrl: receiptPath || undefined,
      } as any);
      setModalOpen(false);
      setEditingExpenseId(null);
      await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
      Alert.alert(editingExpenseId ? 'Expense Updated' : 'Expense Saved', 'Operating expense and ledger journal recorded.');
    } catch (err: any) {
      Alert.alert('Expense Error', err?.message || 'Unable to save expense.');
    } finally {
      setBusy(false);
    }
  };

  const handleExport = (format: 'csv' | 'xlsx') => {
    if (expenses.length === 0) {
      Alert.alert('Nothing to Export', 'No expenses match your filter.');
      return;
    }
    void (async () => {
      setExporting(true);
      try {
        const res = await exportMobileTable({
          filenameBase: 'BazaarGuru_Expenses',
          sheetName: 'Expenses',
          format,
          rows: expenses.map((e: any) => {
            const amt = Number(e.amount || 0);
            const gst = Number(e.gstAmount || 0);
            const isAlreadyInclusive = typeof e.taxableAmount === 'number' || (gst > 0 && amt > gst);
            const total = isAlreadyInclusive ? amt : safeAdd(amt, gst);
            return {
              Date: e.date || '',
              Category: e.category || '',
              Vendor: e.vendorName || '',
              Description: e.description || '',
              PaymentMode: e.paymentMode || '',
              Taxable: typeof e.taxableAmount === 'number' ? e.taxableAmount : Math.max(0, safeSub(total, gst)),
              GST: gst,
              Total: round2(total),
            };
          }),
        });
        if (!res.shared) {
          Alert.alert('Export Ready', `Saved ${res.filename}`);
        }
      } catch (err: any) {
        Alert.alert('Export Error', err?.message || 'Unable to export expenses.');
      } finally {
        setExporting(false);
      }
    })();
  };

  return (
    <ScreenShell isOnline={isOnline}>
      <SectionHeader
        title="Expenses"
        subtitle={`Operating expenses & GST receipts • Total ${formatINRCurrency(totalSpent)}`}
      />

      {/* Per-page Add + Export bar */}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {can('create', 'expenses') ? (
          <View style={{ flex: 1.4 }}>
            <PrimaryButton
              title="Add Expense"
              onPress={openCreateModal}
              icon={<Plus size={15} color="#FFF" />}
            />
          </View>
        ) : null}
        <View style={{ flex: 1 }}>
          <OutlineButton
            title={exporting ? '...' : 'CSV'}
            onPress={() => handleExport('csv')}
            icon={<Download size={14} color={BG_COLORS.navy} />}
          />
        </View>
        <View style={{ flex: 1 }}>
          <OutlineButton
            title={exporting ? '...' : 'Excel'}
            color={BG_COLORS.green}
            onPress={() => handleExport('xlsx')}
            icon={<Download size={14} color={BG_COLORS.green} />}
          />
        </View>
      </View>

      <BgInput
        value={query}
        onChangeText={setQuery}
        placeholder="Search by category, description, HSN/SAC, or vendor..."
      />

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
        {(['ALL', ...EXPENSE_CATEGORIES] as const).map((c) => (
          <TouchableOpacity
            key={c}
            onPress={() => setCatFilter(c)}
            style={[styles.chip, catFilter === c && styles.chipActive]}
          >
            <Text style={{ fontSize: 11, fontWeight: '700', color: catFilter === c ? '#FFF' : BG_COLORS.muted }}>
              {c}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      {expenses.length === 0 ? (
        <BgCard>
          <Text style={{ fontSize: 13, color: BG_COLORS.muted, textAlign: 'center', paddingVertical: 16 }}>
            No expenses recorded yet.
          </Text>
        </BgCard>
      ) : (
        expenses.map((row: any) => (
          <BgCard key={row.id} style={{ gap: 6 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
                  {row.category} • {row.description}
                </Text>
                <Text style={{ fontSize: 11.5, color: BG_COLORS.muted }}>
                  {row.date} • {row.vendorName || 'Vendor'} • {row.paymentMode}
                </Text>
                {Number(row.gstAmount || 0) > 0 || row.reverseChargeApplicable ? (
                  <Text style={{ fontSize: 10.5, color: BG_COLORS.blue, fontWeight: '700' }}>
                    Taxable: {formatINRCurrency(row.taxableAmount ?? Math.max(0, Number(row.amount || 0) - Number(row.gstAmount || 0)))} • GST: {formatINRCurrency(row.gstAmount || 0)} • ITC: {row.itcEligibility || 'eligible'}{row.reverseChargeApplicable ? ' • RCM' : ''}
                  </Text>
                ) : null}
              </View>
              <Text style={{ fontSize: 15, fontWeight: '800', color: BG_COLORS.navy }}>
                {formatINRCurrency(
                  typeof row.taxableAmount === 'number' || (Number(row.gstAmount || 0) > 0 && Number(row.amount || 0) > Number(row.gstAmount || 0))
                    ? Number(row.amount || 0)
                    : Number(row.amount || 0) + Number(row.gstAmount || 0)
                )}
              </Text>
            </View>
            <View style={styles.cardActions}>
              {can('edit', 'expenses') ? (
                <TouchableOpacity
                  onPress={() => openEditModal(row)}
                  style={styles.actionPill}
                  accessibilityRole="button"
                  accessibilityLabel={`Edit expense ${row.description}`}
                >
                  <Pencil size={13} color={BG_COLORS.blue} />
                  <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.blue }}>Edit</Text>
                </TouchableOpacity>
              ) : null}
              {can('delete_draft', 'expenses') ? (
                <TouchableOpacity
                  onPress={() =>
                    confirmAction({
                      title: 'Delete Expense?',
                      message: `Delete "${row.description}"?`,
                      confirmText: 'Delete',
                      destructive: true,
                      onConfirm: async () => {
                        try {
                          await mobileApi.deleteExpense(row.id);
                          await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
                        } catch (err: any) {
                          Alert.alert('Delete Failed', err?.message || 'Unable to delete expense.');
                        }
                      },
                    })
                  }
                  style={styles.actionPill}
                  accessibilityRole="button"
                  accessibilityLabel={`Delete expense ${row.description}`}
                >
                  <Trash2 size={13} color={BG_COLORS.red} />
                  <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.red }}>Delete</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          </BgCard>
        ))
      )}

      <ModalSheet
        visible={modalOpen}
        title={editingExpenseId ? 'Edit Expense' : 'Record New Expense'}
        onClose={() => setModalOpen(false)}
        footer={
          <PrimaryButton
            title={editingExpenseId ? 'Update Expense' : 'Save Expense'}
            loading={busy}
            onPress={handleSaveExpense}
          />
        }
      >
        <Text style={styles.label}>Category</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
          {EXPENSE_CATEGORIES.map((c) => (
            <TouchableOpacity
              key={c}
              onPress={() => setExpCategory(c)}
              accessibilityRole="button"
              accessibilityState={{ selected: expCategory === c }}
              style={[styles.chip, expCategory === c && styles.chipActive]}
            >
              <Text style={{ fontSize: 11.5, fontWeight: '700', color: expCategory === c ? '#FFFFFF' : BG_COLORS.muted }}>
                {c}
              </Text>
            </TouchableOpacity>
          ))}
        </ScrollView>

        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <BgInput label="Expense Date *" value={expDate} onChangeText={setExpDate} placeholder="YYYY-MM-DD" />
          </View>
          <View style={{ flex: 1 }}>
            <BgInput label="HSN / SAC" value={hsnSacCode} onChangeText={setHsnSacCode} placeholder="e.g. 996511" />
          </View>
        </View>
        <BgInput label="Vendor / Payee" value={vendorName} onChangeText={setVendorName} placeholder="e.g. MSEB / Landlord" />
        <BgInput label="Description *" value={expDesc} onChangeText={setExpDesc} placeholder="e.g. Electricity / Freight" />
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1.2 }}>
            <BgInput label="Total Amount (₹) *" keyboardType="numeric" value={expAmount} onChangeText={setExpAmount} />
          </View>
          <View style={{ flex: 1 }}>
            <BgInput label="Place of Supply" value={placeOfSupplyState} onChangeText={setPlaceOfSupplyState} placeholder="Maharashtra" />
          </View>
        </View>

        <Text style={styles.label}>GST Rate (Optional)</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
          {[0, 5, 12, 18, 28].map((r) => (
            <TouchableOpacity
              key={r}
              onPress={() => {
                setGstRate(r);
                const amt = Number(expAmount || 0);
                if (r > 0 && amt > 0) {
                  setGstAmount(String(computeInclusiveExpenseTax(amt, r).gstAmount));
                } else if (r === 0) {
                  setGstAmount('');
                }
              }}
              accessibilityRole="button"
              accessibilityState={{ selected: gstRate === r }}
              style={[styles.chip, gstRate === r && styles.chipActive]}
            >
              <Text style={{ fontSize: 11.5, fontWeight: '700', color: gstRate === r ? '#FFFFFF' : BG_COLORS.muted }}>
                {r}%
              </Text>
            </TouchableOpacity>
          ))}
        </ScrollView>

        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <BgInput label="GST Amount (₹)" keyboardType="numeric" value={gstAmount} onChangeText={setGstAmount} placeholder="0" />
          </View>
          <View style={{ flex: 1 }}>
            <BgInput label="Cess (₹)" keyboardType="numeric" value={cessAmount} onChangeText={setCessAmount} placeholder="0" />
          </View>
          <View style={{ flex: 1.2 }}>
            <BgInput label="Vendor GSTIN" value={vendorGstin} onChangeText={setVendorGstin} placeholder="Optional" />
          </View>
        </View>

        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <TouchableOpacity
            onPress={() =>
              setItcEligibility((prev) =>
                prev === 'eligible' ? 'partial' : prev === 'partial' ? 'ineligible' : 'eligible'
              )
            }
            accessibilityRole="button"
            style={[styles.chip, itcEligibility === 'ineligible' && { backgroundColor: '#FEF2F2', borderColor: '#FCA5A5' }]}
          >
            <Text style={{ fontSize: 11.5, fontWeight: '700', color: itcEligibility === 'ineligible' ? BG_COLORS.red : BG_COLORS.navy }}>
              ITC: {itcEligibility === 'eligible' ? 'Eligible' : itcEligibility === 'partial' ? 'Partial' : 'Ineligible'}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => setReverseChargeApplicable((prev) => !prev)}
            accessibilityRole="switch"
            accessibilityState={{ checked: reverseChargeApplicable }}
            style={[styles.chip, reverseChargeApplicable && styles.chipActive]}
          >
            <Text style={{ fontSize: 11.5, fontWeight: '700', color: reverseChargeApplicable ? '#FFFFFF' : BG_COLORS.muted }}>
              RCM: {reverseChargeApplicable ? 'Yes' : 'No'}
            </Text>
          </TouchableOpacity>
        </View>

        <Text style={styles.label}>Payment Mode</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {(['Cash', 'UPI', 'Bank Transfer', 'Cheque', 'Card'] as const).map((m) => (
            <TouchableOpacity
              key={m}
              onPress={() => setMode(m)}
              accessibilityRole="button"
              accessibilityState={{ selected: mode === m }}
              style={[styles.chip, mode === m && styles.chipActive]}
            >
              <Text style={{ fontSize: 11.5, fontWeight: '700', color: mode === m ? '#FFFFFF' : BG_COLORS.muted }}>{m}</Text>
            </TouchableOpacity>
          ))}
        </View>

        <Text style={styles.label}>Attach Receipt Photo / PDF</Text>
        <DocumentCaptureButton onUploaded={(doc) => setReceiptPath(doc.storagePath)} />
        {receiptPath ? (
          <TouchableOpacity
            style={{ minHeight: 44, justifyContent: 'center' }}
            onPress={() => {
              if (/^https?:\/\//i.test(receiptPath)) void Linking.openURL(receiptPath);
            }}
          >
            <Text style={{ fontSize: 11, color: BG_COLORS.green, fontWeight: '700' }}>
              Uploaded privately: {receiptPath.split('/').pop()}
            </Text>
          </TouchableOpacity>
        ) : null}
      </ModalSheet>
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  label: { fontSize: 12, fontWeight: '700', color: BG_COLORS.muted },
  cardActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
    borderTopWidth: 1,
    borderTopColor: BG_COLORS.border,
    paddingTop: 4,
  },
  actionPill: { minHeight: 44, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', gap: 5 },
  chip: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    backgroundColor: BG_COLORS.surface,
  },
  chipActive: { backgroundColor: BG_COLORS.blue, borderColor: BG_COLORS.blue },
});
