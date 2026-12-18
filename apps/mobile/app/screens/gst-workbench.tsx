import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  RefreshControl,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { Download, Edit3, FileSpreadsheet, ShieldCheck, Trash2, Upload } from 'lucide-react-native';
import { formatINRCurrency } from '@business-rules';
import { validateGstinDetails } from '@validation';
import { mobileApi } from '../../lib/api';
import { confirmAction } from '../../lib/confirm';
import { readPickerFileBytes, shareSavedFile, uint8ArrayToBase64, writeExportFile } from '../../lib/fileShare';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { useWorkspaceData } from '../../hooks/useWorkspaceData';
import { BG_COLORS } from '../../theme/tokens';
import {
  Badge,
  BgCard,
  BgInput,
  OutlineButton,
  PrimaryButton,
  ScreenShell,
  SectionHeader,
} from '../../components/ui';
import { SearchableSelectField } from '../../components/SearchableSelectModal';

type GstMobileTab =
  | 'dashboard'
  | 'gstr1'
  | 'gstr3b'
  | 'gstr2b'
  | 'registers'
  | 'gstr4_9'
  | 'challans_lut'
  | 'eway'
  | 'validator';

const TABS: Array<{ id: GstMobileTab; label: string }> = [
  { id: 'dashboard', label: 'GST Overview' },
  { id: 'gstr1', label: 'GSTR-1' },
  { id: 'gstr3b', label: 'GSTR-3B' },
  { id: 'gstr2b', label: 'GSTR-2B Recon' },
  { id: 'registers', label: 'GST Registers' },
  { id: 'gstr4_9', label: 'GSTR-4 & 9/9C' },
  { id: 'challans_lut', label: 'GSTIN, LUT & Challan' },
  { id: 'eway', label: 'Offline E-Way' },
  { id: 'validator', label: 'HSN, Rates & Check' },
];

const REGISTER_OPTIONS = [
  { value: 'sales', label: 'Sales Register' },
  { value: 'purchase', label: 'Purchase Register' },
  { value: 'output_gst', label: 'Output GST' },
  { value: 'input_itc', label: 'Input ITC' },
  { value: 'credit_note', label: 'Credit Notes' },
  { value: 'debit_note', label: 'Debit Notes' },
  { value: 'rcm', label: 'RCM Register' },
  { value: 'hsn_summary', label: 'HSN Summary' },
  { value: 'exempt_nil_nongst', label: 'Exempt / Nil / Non-GST' },
  { value: 'expenses', label: 'GST Expenses' },
] as const;

function getIndianFinancialYearBounds(dateStr?: string) {
  const d = dateStr ? new Date(dateStr) : new Date();
  const yr = d.getFullYear();
  const mo = d.getMonth() + 1;
  const startYr = mo >= 4 ? yr : yr - 1;
  const endYr = startYr + 1;
  return {
    financialYear: `${startYr}-${String(endYr).slice(-2)}`,
    validFrom: `${startYr}-04-01`,
    validTo: `${endYr}-03-31`,
  };
}

export default function GstWorkbenchScreen() {
  const { data: ws } = useWorkspaceData();
  const { isOnline, can } = useAuthBusiness();
  const defaultFy = useMemo(() => getIndianFinancialYearBounds().financialYear, []);

  const [tab, setTab] = useState<GstMobileTab>('dashboard');
  const [period, setPeriod] = useState(() => new Date().toISOString().slice(0, 7));
  const [financialYear, setFinancialYear] = useState(defaultFy);
  const [selectedGstin, setSelectedGstin] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [dashboard, setDashboard] = useState<any>(null);
  const [registrations, setRegistrations] = useState<any[]>([]);
  const [gstr1, setGstr1] = useState<any>(null);
  const [gstr3b, setGstr3b] = useState<any>(null);
  const [gstr4, setGstr4] = useState<any>(null);
  const [gstr9c, setGstr9c] = useState<any>(null);
  const [drafts, setDrafts] = useState<any[]>([]);
  const [batches, setBatches] = useState<any[]>([]);
  const [activeBatch, setActiveBatch] = useState<any>(null);
  const [registerType, setRegisterType] = useState<string>('sales');
  const [registerData, setRegisterData] = useState<{ rows: any[]; summary: any }>({ rows: [], summary: {} });
  const [luts, setLuts] = useState<any[]>([]);
  const [challans, setChallans] = useState<any[]>([]);
  const [ewayBills, setEwayBills] = useState<any[]>([]);
  const [rates, setRates] = useState<any[]>([]);

  // Registration & LUT forms
  const [regGstin, setRegGstin] = useState('');
  const [regLegalName, setRegLegalName] = useState('');
  const [lutNo, setLutNo] = useState('');
  const [lutEditId, setLutEditId] = useState<string | undefined>();

  // Challan form (with edit support)
  const [challanEditId, setChallanEditId] = useState<string | undefined>();
  const [cpin, setCpin] = useState('');
  const [cin, setCin] = useState('');
  const [challanIgst, setChallanIgst] = useState('');
  const [challanCgst, setChallanCgst] = useState('');
  const [challanSgst, setChallanSgst] = useState('');
  const [challanUtgst, setChallanUtgst] = useState('');
  const [challanCess, setChallanCess] = useState('');
  const [challanInterest, setChallanInterest] = useState('');
  const [challanLateFee, setChallanLateFee] = useState('');
  const [challanPenalty, setChallanPenalty] = useState('');

  // Complete Offline EWB form (with edit)
  const [ewbEditId, setEwbEditId] = useState<string | undefined>();
  const [ewbInvoiceId, setEwbInvoiceId] = useState('');
  const [transMode, setTransMode] = useState<'Road' | 'Rail' | 'Air' | 'Ship'>('Road');
  const [vehicleNo, setVehicleNo] = useState('');
  const [transporterId, setTransporterId] = useState('');
  const [distanceKm, setDistanceKm] = useState('50');
  const [fromPin, setFromPin] = useState('400001');
  const [toPin, setToPin] = useState('411001');
  const [externalEwbNo, setExternalEwbNo] = useState('');

  // HSN & GSTIN Validator
  const [gstinInput, setGstinInput] = useState('');
  const [gstinCheck, setGstinCheck] = useState<any>(null);
  const [hsnQuery, setHsnQuery] = useState('');
  const [hsnResults, setHsnResults] = useState<any[]>([]);

  const canEditAccounting = can('edit', 'accounting');
  const canExportReports = can('export', 'reports');
  const canPrepareEwb = canEditAccounting || can('edit', 'sales') || can('edit', 'purchases');

  const loadRegister = useCallback(
    async (rt = registerType) => {
      try {
        const res = await mobileApi.getGstRegisters(rt, {
          registrationGstin: selectedGstin || undefined,
        });
        setRegisterData({ rows: res.rows || [], summary: res.summary || {} });
      } catch {
        setRegisterData({ rows: [], summary: {} });
      }
    },
    [registerType, selectedGstin]
  );

  const loadAll = useCallback(async () => {
    setLoadError(null);
    try {
      const regParam = selectedGstin || undefined;
      const [dRes, regRes, g1Res, g3Res, g4Res, g9cRes, drRes, bRes, lRes, cRes, eRes, rRes] =
        await Promise.allSettled([
          mobileApi.getGstDashboard({ period, registrationGstin: regParam }),
          mobileApi.listGstRegistrations(),
          mobileApi.previewGstReturn('GSTR1', { period, registrationGstin: regParam }),
          mobileApi.previewGstReturn('GSTR3B', { period, registrationGstin: regParam }),
          mobileApi.previewGstReturn('GSTR4', { financialYear, registrationGstin: regParam }),
          mobileApi.previewGstReturn('GSTR9C', { financialYear, registrationGstin: regParam }),
          mobileApi.listGstReturnDrafts(),
          mobileApi.listGstr2bBatches(),
          mobileApi.listGstLuts(),
          mobileApi.listGstChallans(),
          mobileApi.listEwayBills(),
          mobileApi.listGstMasterRates(),
        ]);

      if (dRes.status === 'fulfilled') setDashboard(dRes.value);
      else setLoadError(dRes.reason?.message || 'GST dashboard load failed');
      if (regRes.status === 'fulfilled') setRegistrations(regRes.value.registrations || []);
      if (g1Res.status === 'fulfilled') setGstr1(g1Res.value.data);
      if (g3Res.status === 'fulfilled') setGstr3b(g3Res.value.data);
      if (g4Res.status === 'fulfilled') setGstr4(g4Res.value.data);
      if (g9cRes.status === 'fulfilled') setGstr9c(g9cRes.value.data);
      if (drRes.status === 'fulfilled') setDrafts(drRes.value.drafts || []);
      if (bRes.status === 'fulfilled') setBatches(bRes.value.batches || []);
      if (lRes.status === 'fulfilled') setLuts(lRes.value.luts || []);
      if (cRes.status === 'fulfilled') setChallans(cRes.value.challans || []);
      if (eRes.status === 'fulfilled') setEwayBills(eRes.value.ewayBills || []);
      if (rRes.status === 'fulfilled') setRates(rRes.value.rates || []);
      await loadRegister(registerType);
    } catch (err: any) {
      setLoadError(err?.message || 'Unable to load GST compliance data.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [period, financialYear, selectedGstin, loadRegister, registerType]);

  useEffect(() => {
    setLoading(true);
    void loadAll();
  }, [loadAll]);

  const downloadAndShareServerExport = async (relativePath: string) => {
    if (!canExportReports) {
      Alert.alert('Permission Denied', 'Your role cannot export GST compliance files.');
      return;
    }
    setBusy(true);
    try {
      const file = await mobileApi.downloadGstBinary(relativePath);
      const uri = await writeExportFile({ filename: file.filename, bytes: file.bytes });
      const shared = await shareSavedFile(uri, {
        mimeType: file.mimeType,
        dialogTitle: `Share ${file.filename}`,
      });
      if (!shared) {
        Alert.alert('Export Ready', `Saved ${file.filename}`);
      }
    } catch (err: any) {
      Alert.alert('Export Failed', err?.message || 'Unable to export compliance file.');
    } finally {
      setBusy(false);
    }
  };

  const handleUploadGstr2b = async () => {
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ['application/json', 'text/csv', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '*/*'],
        copyToCacheDirectory: true,
      });
      if (picked.canceled || !picked.assets?.[0]) return;
      const asset = picked.assets[0];
      setBusy(true);
      const bytes = await readPickerFileBytes(asset.uri);
      const b64 = uint8ArrayToBase64(bytes);
      const res = await mobileApi.importGstr2b({
        period,
        fileName: asset.name || 'gstr2b.json',
        base64Content: b64,
        commit: true,
      });
      setActiveBatch(res.batch || null);
      await loadAll();
      Alert.alert(
        'GSTR-2B Imported',
        `Matched: ${res.batch?.matchedCount ?? 0} • Mismatched: ${res.batch?.mismatchedCount ?? 0} • Missing in Books: ${res.batch?.missingInBooksCount ?? 0}`
      );
    } catch (err: any) {
      Alert.alert('GSTR-2B Import Failed', err?.message || 'Unable to parse uploaded GSTR-2B file.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScreenShell scroll={false} isOnline={isOnline}>
      <View style={{ paddingHorizontal: 14, paddingTop: 8, gap: 10, flex: 1 }}>
        <SectionHeader
          title="GST Compliance Center"
          subtitle="Offline returns, 9 GST registers, 2B recon & E-Way Prep (No Gov APIs)"
        />
        {loadError ? (
          <BgCard style={{ paddingVertical: 8, paddingHorizontal: 10, backgroundColor: '#FEF2F2', borderColor: '#FCA5A5' }}>
            <Text style={{ fontSize: 11.5, fontWeight: '700', color: BG_COLORS.red }}>{loadError}</Text>
          </BgCard>
        ) : null}

        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1.2 }}>
            <BgInput label="Return Period" value={period} onChangeText={setPeriod} placeholder="YYYY-MM" />
          </View>
          <View style={{ flex: 1 }}>
            <BgInput label="Financial Year" value={financialYear} onChangeText={setFinancialYear} placeholder="2026-27" />
          </View>
        </View>

        {registrations.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ maxHeight: 36 }} contentContainerStyle={{ gap: 6 }}>
            <TouchableOpacity
              onPress={() => setSelectedGstin('')}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 6,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: !selectedGstin ? BG_COLORS.orange : BG_COLORS.border,
                backgroundColor: !selectedGstin ? BG_COLORS.orangeSoft : BG_COLORS.white,
              }}
            >
              <Text style={{ fontSize: 11, fontWeight: '700', color: BG_COLORS.navy }}>Primary GSTIN</Text>
            </TouchableOpacity>
            {registrations.map((r) => (
              <TouchableOpacity
                key={r.id}
                onPress={() => setSelectedGstin(r.gstin)}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: selectedGstin === r.gstin ? BG_COLORS.orange : BG_COLORS.border,
                  backgroundColor: selectedGstin === r.gstin ? BG_COLORS.orangeSoft : BG_COLORS.white,
                }}
              >
                <Text style={{ fontSize: 11, fontWeight: '700', color: BG_COLORS.navy }}>
                  {r.gstin} ({r.stateCode})
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        ) : null}

        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ maxHeight: 46 }} contentContainerStyle={{ gap: 8, alignItems: 'center' }}>
          {TABS.map((t) => {
            const active = tab === t.id;
            return (
              <TouchableOpacity
                key={t.id}
                onPress={() => setTab(t.id)}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                style={{
                  minHeight: 42,
                  justifyContent: 'center',
                  paddingHorizontal: 13,
                  paddingVertical: 9,
                  borderRadius: 9,
                  borderWidth: 1,
                  borderColor: active ? BG_COLORS.blue : BG_COLORS.border,
                  backgroundColor: active ? BG_COLORS.blue : BG_COLORS.white,
                }}
              >
                <Text style={{ fontSize: 11.5, fontWeight: '700', color: active ? '#FFF' : BG_COLORS.muted }}>
                  {t.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ gap: 12, paddingBottom: 32 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void loadAll(); }} />}
        >
          {loading ? (
            <View style={{ padding: 32, alignItems: 'center' }}>
              <ActivityIndicator size="large" color={BG_COLORS.orange} />
            </View>
          ) : null}

          {/* 1. OVERVIEW */}
          {!loading && tab === 'dashboard' && dashboard ? (
            <BgCard style={{ gap: 8 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <ShieldCheck size={18} color={BG_COLORS.blue} />
                <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
                  GST Liability & Ledger Reconciliation ({period})
                </Text>
              </View>
              <MetricRow label="Outward Taxable Supply" value={formatINRCurrency(dashboard.gstr1Summary?.totals?.totalTaxableValue || 0)} />
              <MetricRow label="Total Output Tax" value={formatINRCurrency(dashboard.gstr1Summary?.totals?.totalTax || 0)} color={BG_COLORS.blue} />
              <MetricRow label="Net Eligible ITC" value={formatINRCurrency(dashboard.gstr3bSummary?.table6?.totals?.availableItcTotal || 0)} color={BG_COLORS.green} />
              <MetricRow label="Net Cash Payable" value={formatINRCurrency(dashboard.gstr3bSummary?.table6?.totals?.cashRequiredBeforeChallan || 0)} color={BG_COLORS.orange} bold />
              <MetricRow
                label="Books Journal Output Variance"
                value={formatINRCurrency(dashboard.gstr3bSummary?.booksReconciliation?.outputVariance || 0)}
                color={dashboard.gstr3bSummary?.booksReconciliation?.isReconciled ? BG_COLORS.green : BG_COLORS.red}
              />
              <Text style={{ fontSize: 11.5, color: dashboard.gstr3bSummary?.crossCheckWithGstr1?.aligned ? BG_COLORS.green : '#C23B3B', fontWeight: '700' }}>
                {dashboard.gstr3bSummary?.crossCheckWithGstr1?.aligned
                  ? '✓ GSTR-1 & GSTR-3B Outward Supplies Aligned'
                  : `⚠ Cross-check variance: ${formatINRCurrency(dashboard.gstr3bSummary?.crossCheckWithGstr1?.taxDifference || 0)}`}
              </Text>
            </BgCard>
          ) : null}

          {/* 2. GSTR-1 */}
          {!loading && tab === 'gstr1' && gstr1 ? (
            <BgCard style={{ gap: 10 }}>
              <SectionHeader title={`GSTR-1 (${gstr1.dateFrom}..${gstr1.dateTo})`} subtitle="Offline portal export & validation checks" />
              <MetricRow label="B2B / B2CL / B2CS" value={`${gstr1.b2b?.length || 0} / ${gstr1.b2cl?.length || 0} / ${gstr1.b2cs?.length || 0}`} />
              <MetricRow label="CDNR / CDNUR Notes" value={String((gstr1.cdnr?.length || 0) + (gstr1.cdnur?.length || 0))} />
              <MetricRow label="Exports / SEZ / Nil" value={`${gstr1.exp?.length || 0} / ${gstr1.sez?.length || 0} / ${gstr1.nilExemptNonGst?.length || 0}`} />
              <MetricRow label="Table 12 HSN Rows" value={String(gstr1.hsn?.length || 0)} />
              {gstr1.validationIssues?.length > 0 ? (
                <Text style={{ fontSize: 11, color: BG_COLORS.red, fontWeight: '700' }}>
                  Validation Issues ({gstr1.validationIssues.length}): {gstr1.validationIssues[0].message}
                </Text>
              ) : null}
              <View style={{ flexDirection: 'row', gap: 6 }}>
                <View style={{ flex: 1 }}><PrimaryButton title="JSON" loading={busy} onPress={() => downloadAndShareServerExport(`/api/gst/returns/export/GSTR1?period=${encodeURIComponent(period)}&format=json`)} /></View>
                <View style={{ flex: 1 }}><OutlineButton title="Excel" color={BG_COLORS.blue} onPress={() => downloadAndShareServerExport(`/api/gst/returns/export/GSTR1?period=${encodeURIComponent(period)}&format=xlsx`)} /></View>
                <View style={{ flex: 1 }}><OutlineButton title="PDF" onPress={() => downloadAndShareServerExport(`/api/gst/returns/export/GSTR1?period=${encodeURIComponent(period)}&format=pdf`)} /></View>
              </View>
              {canEditAccounting ? (
                <OutlineButton
                  title="Save Return Draft Snapshot"
                  onPress={() =>
                    mobileApi
                      .saveGstReturnDraft({ returnType: 'GSTR1', periodKey: period, financialYear, status: 'draft' })
                      .then(() => { void loadAll(); Alert.alert('Saved', 'GSTR-1 draft snapshot saved.'); })
                      .catch((e: any) => Alert.alert('Error', e?.message))
                  }
                />
              ) : null}
              {drafts.filter((d) => d.returnType === 'GSTR1').map((d) => (
                <View key={d.id} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 6 }}>
                  <Text style={{ fontSize: 11.5, fontWeight: '700', color: BG_COLORS.navy }}>
                    {d.periodKey} • {String(d.status).toUpperCase()}
                  </Text>
                  {canEditAccounting && d.status !== 'locked' ? (
                    <TouchableOpacity
                      style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 }}
                      accessibilityRole="button"
                      onPress={() => mobileApi.transitionGstReturnStatus(d.id, 'locked').then(loadAll)}
                    >
                      <Text style={{ fontSize: 11.5, fontWeight: '800', color: BG_COLORS.blue }}>Lock Period</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              ))}
            </BgCard>
          ) : null}

          {/* 3. GSTR-3B */}
          {!loading && tab === 'gstr3b' && gstr3b ? (
            <BgCard style={{ gap: 10 }}>
              <SectionHeader title={`GSTR-3B (${period})`} subtitle="Tables 3.1, 4, 5 & Rule 88A Tax Set-Off" />
              <MetricRow label="3.1(a) Outward Taxable" value={formatINRCurrency(gstr3b.table31?.outwardTaxableOtherThanZeroNil?.taxableValue || 0)} />
              <MetricRow label="3.1(b) Zero-Rated" value={formatINRCurrency(gstr3b.table31?.outwardZeroRated?.taxableValue || 0)} />
              <MetricRow label="3.1(d) Inward RCM Taxable" value={formatINRCurrency(gstr3b.table31?.inwardReverseCharge?.taxableValue || 0)} />
              <MetricRow label="4(C) Net ITC Available" value={formatINRCurrency(gstr3b.table6?.totals?.availableItcTotal || 0)} color={BG_COLORS.green} />
              <MetricRow label="6 Balance Cash Due" value={formatINRCurrency(gstr3b.table6?.totals?.remainingCashDue || 0)} color={BG_COLORS.orange} bold />
              <View style={{ flexDirection: 'row', gap: 6 }}>
                <View style={{ flex: 1 }}><PrimaryButton title="JSON" loading={busy} onPress={() => downloadAndShareServerExport(`/api/gst/returns/export/GSTR3B?period=${encodeURIComponent(period)}&format=json`)} /></View>
                <View style={{ flex: 1 }}><OutlineButton title="Excel" color={BG_COLORS.blue} onPress={() => downloadAndShareServerExport(`/api/gst/returns/export/GSTR3B?period=${encodeURIComponent(period)}&format=xlsx`)} /></View>
                <View style={{ flex: 1 }}><OutlineButton title="PDF" onPress={() => downloadAndShareServerExport(`/api/gst/returns/export/GSTR3B?period=${encodeURIComponent(period)}&format=pdf`)} /></View>
              </View>
            </BgCard>
          ) : null}

          {/* 4. GSTR-2B RECONCILIATION */}
          {!loading && tab === 'gstr2b' ? (
            <>
              <BgCard style={{ gap: 8 }}>
                <SectionHeader title="GSTR-2B Import & Reconciliation" subtitle="Upload portal .json, .xlsx, or .csv" />
                <PrimaryButton
                  title="Pick & Import GSTR-2B File"
                  loading={busy}
                  icon={<Upload size={15} color="#FFF" />}
                  onPress={handleUploadGstr2b}
                />
              </BgCard>

              {activeBatch ? (
                <BgCard style={{ gap: 8 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text style={{ fontSize: 13.5, fontWeight: '800', color: BG_COLORS.navy }}>
                      {activeBatch.fileName} ({activeBatch.period})
                    </Text>
                    <OutlineButton
                      title="Excel"
                      icon={<FileSpreadsheet size={13} color={BG_COLORS.navy} />}
                      onPress={() => downloadAndShareServerExport(`/api/gst/gstr2b/batches/${encodeURIComponent(activeBatch.id)}/export?format=xlsx`)}
                    />
                  </View>
                  <MetricRow label="Matched / Partial" value={`${activeBatch.matchedCount} / ${activeBatch.partialCount}`} color={BG_COLORS.green} />
                  <MetricRow label="Mismatched / Missing Books" value={`${activeBatch.mismatchedCount} / ${activeBatch.missingInBooksCount}`} color={BG_COLORS.red} />
                  {(activeBatch.matches || []).slice(0, 25).map((m: any) => (
                    <View key={m.id} style={{ borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 6, gap: 4 }}>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                        <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy }}>
                          {m.line2b?.invoiceNumber || '-'} • {m.line2b?.supplierGstin || m.bookSupplierGstin || ''}
                        </Text>
                        <Badge label={String(m.status).replace(/_/g, ' ')} tone={m.status === 'matched' ? 'green' : 'orange'} />
                      </View>
                      <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>
                        2B Tax: {formatINRCurrency(m.line2b?.totalTax || 0)} | Books: {formatINRCurrency(m.bookTotalTax || 0)} • ITC: {m.itcClaimDecision || 'review_required'}
                      </Text>
                      {canEditAccounting ? (
                        <View style={{ flexDirection: 'row', gap: 6 }}>
                          {(['eligible', 'ineligible'] as const).map((dec) => (
                            <TouchableOpacity
                              key={dec}
                              style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 }}
                              accessibilityRole="button"
                              onPress={() =>
                                mobileApi
                                  .resolveGstr2bMatch(m.id, { itcClaimDecision: dec, manualOverride: true })
                                  .then(() => mobileApi.getGstr2bBatch(activeBatch.id).then((r) => setActiveBatch(r.batch)))
                              }
                            >
                              <Text style={{ fontSize: 11.5, fontWeight: '700', color: dec === 'eligible' ? BG_COLORS.green : BG_COLORS.red }}>
                                Mark ITC {dec}
                              </Text>
                            </TouchableOpacity>
                          ))}
                        </View>
                      ) : null}
                    </View>
                  ))}
                </BgCard>
              ) : null}

              <BgCard style={{ gap: 6 }}>
                <Text style={{ fontSize: 13.5, fontWeight: '800', color: BG_COLORS.navy }}>Committed Batches ({batches.length})</Text>
                {batches.map((b) => (
                  <TouchableOpacity
                    key={b.id}
                    onPress={() => mobileApi.getGstr2bBatch(b.id).then((r) => setActiveBatch(r.batch))}
                    style={{ borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 6, flexDirection: 'row', justifyContent: 'space-between' }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.blue }}>{b.fileName} ({b.period})</Text>
                    <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>Match {b.matchedCount}/{b.totalRecords}</Text>
                  </TouchableOpacity>
                ))}
              </BgCard>
            </>
          ) : null}

          {/* 5. 9 DEDICATED GST REGISTERS */}
          {!loading && tab === 'registers' ? (
            <BgCard style={{ gap: 10 }}>
              <SectionHeader title="GST Registers" subtitle="Excludes Drafts, Cancelled, Quotations & Challans" />
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                {REGISTER_OPTIONS.map((opt) => (
                  <TouchableOpacity
                    key={opt.value}
                    onPress={() => { setRegisterType(opt.value); void loadRegister(opt.value); }}
                    style={{
                      paddingHorizontal: 10,
                      paddingVertical: 7,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: registerType === opt.value ? BG_COLORS.blue : BG_COLORS.border,
                      backgroundColor: registerType === opt.value ? BG_COLORS.blue : BG_COLORS.white,
                    }}
                  >
                    <Text style={{ fontSize: 11, fontWeight: '700', color: registerType === opt.value ? '#FFF' : BG_COLORS.muted }}>
                      {opt.label}
                    </Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
              <MetricRow label="Records" value={String(registerData.summary?.count || 0)} />
              <MetricRow label="Taxable Value" value={formatINRCurrency(registerData.summary?.taxableAmount || 0)} />
              <MetricRow label="Total GST" value={formatINRCurrency(registerData.summary?.gstTotal || 0)} color={BG_COLORS.blue} />
              <MetricRow label="Grand Total" value={formatINRCurrency(registerData.summary?.grandTotal || 0)} color={BG_COLORS.orange} bold />
              <View style={{ flexDirection: 'row', gap: 6 }}>
                <View style={{ flex: 1 }}><PrimaryButton title="Excel" onPress={() => downloadAndShareServerExport(`/api/gst/registers/export?type=${encodeURIComponent(registerType)}&format=xlsx`)} /></View>
                <View style={{ flex: 1 }}><OutlineButton title="CSV" onPress={() => downloadAndShareServerExport(`/api/gst/registers/export?type=${encodeURIComponent(registerType)}&format=csv`)} /></View>
                <View style={{ flex: 1 }}><OutlineButton title="PDF" onPress={() => downloadAndShareServerExport(`/api/gst/registers/export?type=${encodeURIComponent(registerType)}&format=pdf`)} /></View>
              </View>
              {(registerData.rows || []).slice(0, 20).map((r) => (
                <View key={r.id} style={{ borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 6, flexDirection: 'row', justifyContent: 'space-between' }}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy }}>{r.invoiceNumber} • {r.partyName}</Text>
                    <Text style={{ fontSize: 10.5, color: BG_COLORS.muted }}>{r.date} • {r.type}</Text>
                  </View>
                  <Text style={{ fontSize: 12, fontWeight: '800', color: BG_COLORS.navy }}>{formatINRCurrency(r.grandTotal)}</Text>
                </View>
              ))}
            </BgCard>
          ) : null}

          {/* 6. GSTR-4 & GSTR-9/9C */}
          {!loading && tab === 'gstr4_9' ? (
            <>
              {gstr4 ? (
                <BgCard style={{ gap: 8 }}>
                  <SectionHeader title={`GSTR-4 / CMP-08 (FY ${financialYear})`} subtitle="Composition scheme summary (No ITC)" />
                  {gstr4.eligibilityWarnings?.length > 0 ? (
                    <Text style={{ fontSize: 11, color: BG_COLORS.red, fontWeight: '700' }}>
                      ⚠ {gstr4.eligibilityWarnings.join(' ')}
                    </Text>
                  ) : null}
                  <MetricRow label="Taxable Turnover" value={formatINRCurrency(gstr4.taxableTurnover || 0)} />
                  <MetricRow label="Composition Tax" value={formatINRCurrency(gstr4.totalCompositionTax || 0)} />
                  <MetricRow label="Total Cash Payable" value={formatINRCurrency(gstr4.totalPayableInCash || 0)} color={BG_COLORS.orange} bold />
                  <View style={{ flexDirection: 'row', gap: 6 }}>
                    <View style={{ flex: 1 }}><PrimaryButton title="Export Excel" onPress={() => downloadAndShareServerExport(`/api/gst/returns/export/GSTR4?financialYear=${encodeURIComponent(financialYear)}&format=xlsx`)} /></View>
                    <View style={{ flex: 1 }}><OutlineButton title="PDF" onPress={() => downloadAndShareServerExport(`/api/gst/returns/export/GSTR4?financialYear=${encodeURIComponent(financialYear)}&format=pdf`)} /></View>
                  </View>
                </BgCard>
              ) : null}

              {gstr9c ? (
                <BgCard style={{ gap: 8 }}>
                  <SectionHeader title={`GSTR-9 & 9C Working Paper (FY ${financialYear})`} subtitle="Books vs Returns internal reconciliation" />
                  <MetricRow label="Returns Turnover" value={formatINRCurrency(gstr9c.reconciliation?.gstr3bTurnover || 0)} />
                  <MetricRow label="Posted Books Turnover" value={formatINRCurrency(gstr9c.reconciliation?.booksTurnover || 0)} />
                  <MetricRow label="Turnover Variance" value={formatINRCurrency(gstr9c.reconciliation?.turnoverVariance || 0)} color={gstr9c.reconciliation?.reconciled ? BG_COLORS.green : BG_COLORS.red} bold />
                  <Text style={{ fontSize: 10.5, color: BG_COLORS.muted }}>{gstr9c.disclaimer}</Text>
                  <View style={{ flexDirection: 'row', gap: 6 }}>
                    <View style={{ flex: 1 }}><PrimaryButton title="9C Excel" onPress={() => downloadAndShareServerExport(`/api/gst/returns/export/GSTR9C?financialYear=${encodeURIComponent(financialYear)}&format=xlsx`)} /></View>
                    <View style={{ flex: 1 }}><OutlineButton title="9C PDF" onPress={() => downloadAndShareServerExport(`/api/gst/returns/export/GSTR9C?financialYear=${encodeURIComponent(financialYear)}&format=pdf`)} /></View>
                  </View>
                </BgCard>
              ) : null}
            </>
          ) : null}

          {/* 7. REGISTRATIONS, LUT & CHALLAN */}
          {!loading && tab === 'challans_lut' ? (
            <>
              <BgCard style={{ gap: 8 }}>
                <Text style={{ fontSize: 13.5, fontWeight: '800', color: BG_COLORS.navy }}>Business GSTIN Registrations</Text>
                <BgInput label="15-Digit GSTIN" autoCapitalize="characters" value={regGstin} onChangeText={setRegGstin} placeholder="24..." />
                <BgInput label="Legal / Unit Name" value={regLegalName} onChangeText={setRegLegalName} placeholder="Gujarat Branch Unit" />
                {canEditAccounting ? (
                  <PrimaryButton
                    title="Save GSTIN Registration"
                    loading={busy}
                    onPress={async () => {
                      setBusy(true);
                      try {
                        await mobileApi.saveGstRegistration({ gstin: regGstin.trim().toUpperCase(), legalName: regLegalName.trim() });
                        setRegGstin('');
                        setRegLegalName('');
                        await loadAll();
                      } catch (e: any) {
                        Alert.alert('Save Failed', e?.message || 'Invalid GSTIN');
                      } finally {
                        setBusy(false);
                      }
                    }}
                  />
                ) : null}
                {registrations.map((r) => (
                  <View key={r.id} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 4 }}>
                    <Text style={{ fontSize: 11.5, color: BG_COLORS.navy, flex: 1 }}>{r.gstin} • {r.legalName}</Text>
                    {canEditAccounting ? (
                      <TouchableOpacity
                        style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
                        accessibilityRole="button"
                        accessibilityLabel={`Delete GSTIN ${r.gstin}`}
                        onPress={() =>
                          confirmAction({
                            title: 'Delete GSTIN Registration?',
                            message: `Remove ${r.gstin}?`,
                            confirmText: 'Delete',
                            destructive: true,
                            onConfirm: () => mobileApi.deleteGstRegistration(r.id).then(loadAll),
                          })
                        }
                      >
                        <Trash2 size={15} color={BG_COLORS.red} />
                      </TouchableOpacity>
                    ) : null}
                  </View>
                ))}
              </BgCard>

              <BgCard style={{ gap: 8 }}>
                <Text style={{ fontSize: 13.5, fontWeight: '800', color: BG_COLORS.navy }}>Export LUT Register</Text>
                <BgInput label="LUT Number" value={lutNo} onChangeText={setLutNo} placeholder="AD270426000123A" />
                {canEditAccounting ? (
                  <PrimaryButton
                    title={lutEditId ? 'Update LUT' : 'Save Active LUT'}
                    loading={busy}
                    onPress={async () => {
                      if (!lutNo.trim()) return Alert.alert('Required', 'Enter LUT number.');
                      setBusy(true);
                      try {
                        const fy = getIndianFinancialYearBounds(`${period}-01`);
                        await mobileApi.saveGstLut({
                          ...(lutEditId ? { id: lutEditId } : {}),
                          lutNumber: lutNo.trim().toUpperCase(),
                          financialYear: fy.financialYear,
                          validFrom: fy.validFrom,
                          validTo: fy.validTo,
                          status: 'active',
                        });
                        setLutNo('');
                        setLutEditId(undefined);
                        await loadAll();
                      } catch (err: any) {
                        Alert.alert('Save LUT Failed', err?.message || 'Unable to save LUT record.');
                      } finally {
                        setBusy(false);
                      }
                    }}
                  />
                ) : null}
                {luts.map((l) => (
                  <View key={l.id} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 4 }}>
                    <Text style={{ fontSize: 11.5, color: BG_COLORS.navy, flex: 1 }}>
                      • {l.lutNumber} ({l.validFrom}..{l.validTo}) — {String(l.status).toUpperCase()}
                    </Text>
                    {canEditAccounting ? (
                      <View style={{ flexDirection: 'row', gap: 4 }}>
                        <TouchableOpacity
                          style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
                          accessibilityRole="button"
                          accessibilityLabel={`Edit LUT ${l.lutNumber}`}
                          onPress={() => { setLutEditId(l.id); setLutNo(l.lutNumber); }}
                        >
                          <Edit3 size={15} color={BG_COLORS.blue} />
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
                          accessibilityRole="button"
                          accessibilityLabel={`Delete LUT ${l.lutNumber}`}
                          onPress={() =>
                            confirmAction({
                              title: 'Delete LUT?',
                              message: `Remove LUT ${l.lutNumber}?`,
                              confirmText: 'Delete',
                              destructive: true,
                              onConfirm: () => mobileApi.deleteGstLut(l.id).then(loadAll),
                            })
                          }
                        >
                          <Trash2 size={15} color={BG_COLORS.red} />
                        </TouchableOpacity>
                      </View>
                    ) : null}
                  </View>
                ))}
              </BgCard>

              <BgCard style={{ gap: 8 }}>
                <Text style={{ fontSize: 13.5, fontWeight: '800', color: BG_COLORS.navy }}>GST Challan Payments</Text>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <View style={{ flex: 1 }}><BgInput label="CPIN" value={cpin} onChangeText={setCpin} placeholder="14-digit CPIN" /></View>
                  <View style={{ flex: 1 }}><BgInput label="CIN / BRN" value={cin} onChangeText={setCin} placeholder="Optional" /></View>
                </View>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <View style={{ flex: 1 }}><BgInput label="IGST (₹)" value={challanIgst} onChangeText={setChallanIgst} keyboardType="numeric" placeholder="0" /></View>
                  <View style={{ flex: 1 }}><BgInput label="CGST (₹)" value={challanCgst} onChangeText={setChallanCgst} keyboardType="numeric" placeholder="0" /></View>
                </View>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <View style={{ flex: 1 }}><BgInput label="SGST (₹)" value={challanSgst} onChangeText={setChallanSgst} keyboardType="numeric" placeholder="0" /></View>
                  <View style={{ flex: 1 }}><BgInput label="UTGST (₹)" value={challanUtgst} onChangeText={setChallanUtgst} keyboardType="numeric" placeholder="0" /></View>
                </View>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <View style={{ flex: 1 }}><BgInput label="Cess (₹)" value={challanCess} onChangeText={setChallanCess} keyboardType="numeric" placeholder="0" /></View>
                  <View style={{ flex: 1 }}><BgInput label="Interest (₹)" value={challanInterest} onChangeText={setChallanInterest} keyboardType="numeric" placeholder="0" /></View>
                </View>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <View style={{ flex: 1 }}><BgInput label="Late Fee (₹)" value={challanLateFee} onChangeText={setChallanLateFee} keyboardType="numeric" placeholder="0" /></View>
                  <View style={{ flex: 1 }}><BgInput label="Penalty (₹)" value={challanPenalty} onChangeText={setChallanPenalty} keyboardType="numeric" placeholder="0" /></View>
                </View>
                {canEditAccounting ? (
                  <OutlineButton
                    title={busy ? 'Saving...' : challanEditId ? 'Update Challan' : 'Record Challan Payment'}
                    onPress={async () => {
                      const vals = [challanIgst, challanCgst, challanSgst, challanUtgst, challanCess, challanInterest, challanLateFee, challanPenalty].map((s) => Number(s || 0));
                      if (vals.some((n) => !Number.isFinite(n) || n < 0)) {
                        return Alert.alert('Invalid Amount', 'Challan tax and fee amounts cannot be negative.');
                      }
                      const total = vals.reduce((sum, n) => sum + n, 0);
                      if (total <= 0) return Alert.alert('Invalid Amount', 'Enter at least one challan component > 0.');
                      setBusy(true);
                      try {
                        await mobileApi.saveGstChallan({
                          ...(challanEditId ? { id: challanEditId } : {}),
                          period,
                          challanDate: new Date().toISOString().slice(0, 10),
                          cpin: cpin.trim() || undefined,
                          cin: cin.trim() || undefined,
                          igstAmount: vals[0],
                          cgstAmount: vals[1],
                          sgstAmount: vals[2],
                          utgstAmount: vals[3],
                          cessAmount: vals[4],
                          interestAmount: vals[5],
                          lateFeeAmount: vals[6],
                          penaltyAmount: vals[7],
                        });
                        setChallanEditId(undefined);
                        setCpin('');
                        setCin('');
                        setChallanIgst('');
                        setChallanCgst('');
                        setChallanSgst('');
                        setChallanUtgst('');
                        setChallanCess('');
                        setChallanInterest('');
                        setChallanLateFee('');
                        setChallanPenalty('');
                        await loadAll();
                      } catch (err: any) {
                        Alert.alert('Save Challan Failed', err?.message || 'Unable to record challan payment.');
                      } finally {
                        setBusy(false);
                      }
                    }}
                  />
                ) : null}
                {challans.map((c) => (
                  <View key={c.id} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 6 }}>
                    <Text style={{ fontSize: 11.5, color: BG_COLORS.navy, flex: 1 }}>
                      {c.challanDate} • {c.cpin || 'No CPIN'} • {formatINRCurrency(c.totalAmount)}
                    </Text>
                    {canEditAccounting ? (
                      <View style={{ flexDirection: 'row', gap: 4 }}>
                        <TouchableOpacity
                          style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
                          accessibilityRole="button"
                          accessibilityLabel={`Edit challan ${c.cpin || c.challanDate}`}
                          onPress={() => {
                            setChallanEditId(c.id);
                            setCpin(c.cpin || '');
                            setCin(c.cin || '');
                            setChallanIgst(String(c.igstAmount || 0));
                            setChallanCgst(String(c.cgstAmount || 0));
                            setChallanSgst(String(c.sgstAmount || 0));
                            setChallanUtgst(String(c.utgstAmount || 0));
                            setChallanCess(String(c.cessAmount || 0));
                            setChallanInterest(String(c.interestAmount || 0));
                            setChallanLateFee(String(c.lateFeeAmount || 0));
                            setChallanPenalty(String(c.penaltyAmount || 0));
                          }}
                        >
                          <Edit3 size={15} color={BG_COLORS.blue} />
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
                          accessibilityRole="button"
                          accessibilityLabel={`Delete challan ${c.cpin || c.challanDate}`}
                          onPress={() =>
                            confirmAction({
                              title: 'Delete Challan?',
                              message: `Remove GST challan (${formatINRCurrency(c.totalAmount)})?`,
                              confirmText: 'Delete',
                              cancelText: 'Keep',
                              destructive: true,
                              onConfirm: () => mobileApi.deleteGstChallan(c.id).then(loadAll),
                            })
                          }
                        >
                          <Trash2 size={15} color="#C23B3B" />
                        </TouchableOpacity>
                      </View>
                    ) : null}
                  </View>
                ))}
              </BgCard>
            </>
          ) : null}

          {/* 8. OFFLINE E-WAY PREP */}
          {!loading && tab === 'eway' ? (
            <BgCard style={{ gap: 8 }}>
              <SectionHeader title="Offline E-Way Bill Preparation" subtitle="Prepares NIC JSON & PDF Slip offline (No NIC API calls)" />
              <SearchableSelectField
                label="Select Invoice *"
                valueId={ewbInvoiceId}
                placeholder="Tap to search & select invoice..."
                modalTitle="Select Invoice for E-Way Bill"
                searchPlaceholder="Search by invoice #, party, date..."
                options={(ws?.invoices || [])
                  .filter((i) => !i.deleted && i.status === 'Active')
                  .map((inv) => {
                    const p = ws?.parties.find((x) => x.id === inv.partyId);
                    return {
                      id: inv.id,
                      label: `${inv.invoiceNumber} • ${formatINRCurrency(inv.grandTotal)}`,
                      subtitle: `${p?.name || 'Party'} • ${inv.date} • ${inv.type}`,
                    };
                  })}
                onSelect={setEwbInvoiceId}
              />
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                {(['Road', 'Rail', 'Air', 'Ship'] as const).map((tm) => (
                  <TouchableOpacity
                    key={tm}
                    onPress={() => setTransMode(tm)}
                    style={{
                      paddingHorizontal: 10,
                      paddingVertical: 6,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: transMode === tm ? BG_COLORS.blue : BG_COLORS.border,
                      backgroundColor: transMode === tm ? BG_COLORS.blue : BG_COLORS.white,
                    }}
                  >
                    <Text style={{ fontSize: 11, fontWeight: '700', color: transMode === tm ? '#FFF' : BG_COLORS.muted }}>{tm}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View style={{ flex: 1 }}><BgInput label="Vehicle Number" value={vehicleNo} onChangeText={setVehicleNo} placeholder="MH12AB1234" /></View>
                <View style={{ flex: 1 }}><BgInput label="Distance (km)" value={distanceKm} onChangeText={setDistanceKm} keyboardType="numeric" /></View>
              </View>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View style={{ flex: 1 }}><BgInput label="From PIN" value={fromPin} onChangeText={setFromPin} keyboardType="numeric" /></View>
                <View style={{ flex: 1 }}><BgInput label="To PIN" value={toPin} onChangeText={setToPin} keyboardType="numeric" /></View>
              </View>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View style={{ flex: 1 }}><BgInput label="Transporter GSTIN/ID" value={transporterId} onChangeText={setTransporterId} /></View>
                <View style={{ flex: 1 }}><BgInput label="Portal EWB No (Opt)" value={externalEwbNo} onChangeText={setExternalEwbNo} /></View>
              </View>
              <PrimaryButton
                title={ewbEditId ? 'Update E-Way Prep' : 'Prepare & Validate E-Way JSON'}
                loading={busy}
                onPress={async () => {
                  if (!canPrepareEwb) {
                    Alert.alert('Permission Denied', 'Your role does not permit preparing E-Way bills.');
                    return;
                  }
                  if (!ewbInvoiceId) return Alert.alert('Required', 'Select an invoice first.');
                  setBusy(true);
                  try {
                    await mobileApi.saveEwayBillPrep({
                      ...(ewbEditId ? { id: ewbEditId } : {}),
                      invoiceId: ewbInvoiceId,
                      transMode,
                      vehicleNo: vehicleNo.trim().toUpperCase(),
                      transporterId: transporterId.trim().toUpperCase() || undefined,
                      approxDistanceKm: Number(distanceKm || 50),
                      fromPinCode: fromPin.trim(),
                      toPinCode: toPin.trim(),
                      externalEwbNumber: externalEwbNo.trim() || undefined,
                    });
                    setEwbEditId(undefined);
                    setExternalEwbNo('');
                    await loadAll();
                  } catch (err: any) {
                    Alert.alert('E-Way Prep Failed', err?.message || 'Unable to prepare E-Way bill JSON.');
                  } finally {
                    setBusy(false);
                  }
                }}
              />
              {ewayBills.map((e) => (
                <View key={e.id} style={{ borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 8, gap: 6 }}>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy }}>
                    {e.invoiceNumber} • {formatINRCurrency(e.consignmentValue)} • {e.transMode} • {e.vehicleNo || 'No Vehicle'}
                  </Text>
                  {e.validationErrors?.length ? (
                    <Text style={{ fontSize: 11, color: '#C23B3B' }}>Issues: {e.validationErrors.join('; ')}</Text>
                  ) : null}
                  <View style={{ flexDirection: 'row', gap: 6 }}>
                    <View style={{ flex: 1 }}><OutlineButton title="NIC JSON" icon={<Download size={13} color={BG_COLORS.navy} />} onPress={() => downloadAndShareServerExport(`/api/gst/eway-bills/${encodeURIComponent(e.id)}/export?format=json`)} /></View>
                    <View style={{ flex: 1 }}><OutlineButton title="PDF Slip" onPress={() => downloadAndShareServerExport(`/api/gst/eway-bills/${encodeURIComponent(e.id)}/export?format=pdf`)} /></View>
                    {canPrepareEwb ? (
                      <TouchableOpacity
                        style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
                        accessibilityRole="button"
                        accessibilityLabel={`Edit E-Way bill ${e.invoiceNumber}`}
                        onPress={() => {
                          setEwbEditId(e.id);
                          setEwbInvoiceId(e.invoiceId);
                          setTransMode(e.transMode || 'Road');
                          setVehicleNo(e.vehicleNo || '');
                          setTransporterId(e.transporterId || '');
                          setDistanceKm(String(e.approxDistanceKm || 50));
                          setFromPin(e.fromPinCode || '400001');
                          setToPin(e.toPinCode || '411001');
                          setExternalEwbNo(e.externalEwbNumber || '');
                        }}
                      >
                        <Edit3 size={16} color={BG_COLORS.blue} />
                      </TouchableOpacity>
                    ) : null}
                    {canPrepareEwb ? (
                      <TouchableOpacity
                        style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
                        accessibilityRole="button"
                        accessibilityLabel={`Delete E-Way bill ${e.invoiceNumber}`}
                        onPress={() =>
                          confirmAction({
                            title: 'Delete E-Way Prep?',
                            message: `Remove offline E-Way preparation for ${e.invoiceNumber}?`,
                            confirmText: 'Delete',
                            destructive: true,
                            onConfirm: () => mobileApi.deleteEwayBillPrep(e.id).then(loadAll),
                          })
                        }
                      >
                        <Trash2 size={16} color={BG_COLORS.red} />
                      </TouchableOpacity>
                    ) : null}
                  </View>
                </View>
              ))}
            </BgCard>
          ) : null}

          {/* 9. HSN/SAC SEARCH, RATES & OFFLINE GSTIN CHECK */}
          {!loading && tab === 'validator' ? (
            <>
              <BgCard style={{ gap: 8 }}>
                <SectionHeader title="Offline GSTIN Validator" subtitle="Checks format, state code (37 states + 97) & Mod-36 checksum offline" />
                <BgInput
                  label="15-Digit GSTIN"
                  value={gstinInput}
                  onChangeText={(v) => setGstinInput(v.toUpperCase())}
                  placeholder="27AAACA1234F1ZV"
                />
                <PrimaryButton
                  title="Validate Offline"
                  onPress={() => {
                    setGstinCheck(validateGstinDetails(gstinInput, { required: true, strictChecksum: true }));
                  }}
                />
                {gstinCheck ? (
                  <Text style={{ fontSize: 12, fontWeight: '700', color: gstinCheck.valid ? BG_COLORS.green : '#C23B3B' }}>
                    {gstinCheck.valid
                      ? `✓ Valid Format & Mod-36 Checksum (${gstinCheck.stateCode} - ${gstinCheck.stateName} | PAN ${gstinCheck.pan})`
                      : `✕ ${gstinCheck.error || 'Invalid GSTIN'} ${gstinCheck.expectedCheckDigit ? `(Expected: ${gstinCheck.expectedCheckDigit})` : ''}`}
                  </Text>
                ) : null}
              </BgCard>

              <BgCard style={{ gap: 8 }}>
                <SectionHeader title="HSN / SAC Authoritative Master Search" subtitle="Searches all 22,616 government HSN & SAC codes" />
                <BgInput label="Code or Description" value={hsnQuery} onChangeText={setHsnQuery} placeholder="e.g. 84807900 or rubber" />
                <OutlineButton
                  title="Search HSN / SAC"
                  onPress={() => mobileApi.searchHsn(hsnQuery.trim()).then((r) => setHsnResults(r.results || []))}
                />
                {hsnResults.slice(0, 12).map((h) => (
                  <View key={h.code} style={{ borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 4 }}>
                    <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.blue }}>{h.code}</Text>
                    <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>{h.description}</Text>
                  </View>
                ))}
              </BgCard>

              <BgCard style={{ gap: 6 }}>
                <Text style={{ fontSize: 13.5, fontWeight: '800', color: BG_COLORS.navy }}>GST Rate Master ({rates.length})</Text>
                {rates.map((r) => (
                  <MetricRow
                    key={r.id}
                    label={`${r.rateName} (${r.applicableHsnSac || 'All'})`}
                    value={`${r.gstRate}%`}
                  />
                ))}
              </BgCard>
            </>
          ) : null}
        </ScrollView>
      </View>
    </ScreenShell>
  );
}

function MetricRow({
  label,
  value,
  color = BG_COLORS.navy,
  bold,
}: {
  label: string;
  value: string;
  color?: string;
  bold?: boolean;
}) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 4 }}>
      <Text style={{ fontSize: 12, color: BG_COLORS.muted, fontWeight: bold ? '800' : '500' }}>{label}</Text>
      <Text style={{ fontSize: 12.5, color, fontWeight: bold ? '800' : '700' }}>{value}</Text>
    </View>
  );
}
