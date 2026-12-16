import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  RefreshControl,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Download, ShieldCheck, Trash2 } from 'lucide-react-native';
import {
  buildGstr1OfflineJson,
  buildGstr3bOfflineJson,
  formatINRCurrency,
} from '@business-rules';
import { validateGstinDetails } from '@validation';
import { mobileApi } from '../../lib/api';
import { shareSavedFile, writeExportFile } from '../../lib/fileShare';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { useWorkspaceData } from '../../hooks/useWorkspaceData';
import { BG_COLORS } from '../../theme/tokens';
import {
  BgCard,
  BgInput,
  OutlineButton,
  PrimaryButton,
  ScreenShell,
  SectionHeader,
} from '../../components/ui';

type GstMobileTab = 'dashboard' | 'gstr1' | 'gstr3b' | 'challans_lut' | 'eway' | 'validator';

const TABS: Array<{ id: GstMobileTab; label: string }> = [
  { id: 'dashboard', label: 'GST Overview' },
  { id: 'gstr1', label: 'GSTR-1' },
  { id: 'gstr3b', label: 'GSTR-3B' },
  { id: 'challans_lut', label: 'Challans & LUT' },
  { id: 'eway', label: 'Offline E-Way' },
  { id: 'validator', label: 'GSTIN & Rates' },
];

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
  const [tab, setTab] = useState<GstMobileTab>('dashboard');
  const [period, setPeriod] = useState(() => new Date().toISOString().slice(0, 7));
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [dashboard, setDashboard] = useState<any>(null);
  const [gstr1, setGstr1] = useState<any>(null);
  const [gstr3b, setGstr3b] = useState<any>(null);
  const [luts, setLuts] = useState<any[]>([]);
  const [challans, setChallans] = useState<any[]>([]);
  const [ewayBills, setEwayBills] = useState<any[]>([]);
  const [rates, setRates] = useState<any[]>([]);

  // LUT & Challan component entry
  const [lutNo, setLutNo] = useState('');
  const [cpin, setCpin] = useState('');
  const [challanIgst, setChallanIgst] = useState('');
  const [challanCgst, setChallanCgst] = useState('');
  const [challanSgst, setChallanSgst] = useState('');
  const [challanUtgst, setChallanUtgst] = useState('');
  const [challanCess, setChallanCess] = useState('');
  const [challanInterest, setChallanInterest] = useState('');
  const [challanLateFee, setChallanLateFee] = useState('');
  const [challanPenalty, setChallanPenalty] = useState('');

  // Offline EWB form
  const [ewbInvoiceId, setEwbInvoiceId] = useState('');
  const [vehicleNo, setVehicleNo] = useState('');
  const [distanceKm, setDistanceKm] = useState('50');
  const [fromPin, setFromPin] = useState('400001');
  const [toPin, setToPin] = useState('411001');

  // GSTIN Offline Validator
  const [gstinInput, setGstinInput] = useState('');
  const [gstinCheck, setGstinCheck] = useState<any>(null);

  const canEditAccounting = can('edit', 'accounting');
  const canExportReports = can('export', 'reports');

  const loadAll = useCallback(async () => {
    setLoadError(null);
    try {
      const [dRes, g1Res, g3Res, lRes, cRes, eRes, rRes] = await Promise.allSettled([
        mobileApi.getGstDashboard({ period }),
        mobileApi.previewGstReturn('GSTR1', { period }),
        mobileApi.previewGstReturn('GSTR3B', { period }),
        mobileApi.listGstLuts(),
        mobileApi.listGstChallans(),
        mobileApi.listEwayBills(),
        mobileApi.listGstMasterRates(),
      ]);
      const errors: string[] = [];
      if (dRes.status === 'fulfilled') setDashboard(dRes.value);
      else errors.push(dRes.reason?.message || 'GST dashboard failed');
      if (g1Res.status === 'fulfilled') setGstr1(g1Res.value.data);
      else errors.push(g1Res.reason?.message || 'GSTR-1 preview failed');
      if (g3Res.status === 'fulfilled') setGstr3b(g3Res.value.data);
      else errors.push(g3Res.reason?.message || 'GSTR-3B preview failed');
      if (lRes.status === 'fulfilled') setLuts(lRes.value.luts || []);
      if (cRes.status === 'fulfilled') setChallans(cRes.value.challans || []);
      if (eRes.status === 'fulfilled') setEwayBills(eRes.value.ewayBills || []);
      if (rRes.status === 'fulfilled') setRates(rRes.value.rates || []);
      if (errors.length > 0) setLoadError(errors[0]);
    } catch (err: any) {
      setLoadError(err?.message || 'Unable to load GST compliance data.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [period]);

  useEffect(() => {
    setLoading(true);
    void loadAll();
  }, [loadAll]);

  const exportOfflineJsonFile = async (filename: string, obj: any) => {
    if (!canExportReports) {
      Alert.alert('Permission Denied', 'Your role does not allow exporting GST return files.');
      return;
    }
    try {
      const jsonText = JSON.stringify(obj, null, 2);
      const uri = await writeExportFile({ filename, text: jsonText });
      await shareSavedFile(uri, {
        mimeType: 'application/json',
        dialogTitle: `Share ${filename}`,
      });
    } catch (err: any) {
      Alert.alert('Export Failed', err?.message || 'Unable to save or share offline JSON.');
    }
  };

  return (
    <ScreenShell scroll={false} isOnline={isOnline}>
      <View style={{ paddingHorizontal: 14, paddingTop: 8, gap: 10, flex: 1 }}>
        <SectionHeader
          title="GST Compliance Center"
          subtitle="Offline preparation & return exports (Zero Portal APIs)"
        />
        {loadError ? (
          <BgCard style={{ paddingVertical: 8, paddingHorizontal: 10, backgroundColor: '#FEF2F2', borderColor: '#FCA5A5' }}>
            <Text style={{ fontSize: 11.5, fontWeight: '700', color: BG_COLORS.red }}>{loadError}</Text>
          </BgCard>
        ) : null}
        <BgCard style={{ paddingVertical: 8, paddingHorizontal: 10, backgroundColor: '#EAF5FD' }}>
          <Text style={{ fontSize: 11, color: BG_COLORS.navy, lineHeight: 15 }}>
            Offline Preparation Mode: Download GSTR-1 / GSTR-3B / NIC E-Way JSON packages from this device and upload manually to your tax portal.
          </Text>
        </BgCard>

        <BgInput
          label="Return Period (YYYY-MM)"
          value={period}
          onChangeText={setPeriod}
          placeholder="2026-12"
        />

        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ maxHeight: 40 }} contentContainerStyle={{ gap: 8 }}>
          {TABS.map((t) => {
            const active = tab === t.id;
            return (
              <TouchableOpacity
                key={t.id}
                onPress={() => setTab(t.id)}
                style={{
                  paddingHorizontal: 12,
                  paddingVertical: 8,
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

          {!loading && tab === 'dashboard' && dashboard ? (
            <BgCard style={{ gap: 8 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <ShieldCheck size={18} color={BG_COLORS.blue} />
                <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
                  GST Liability & Rule 88A Summary ({period})
                </Text>
              </View>
              <MetricRow label="Outward Taxable Supply" value={formatINRCurrency(dashboard.gstr1Summary?.totals?.totalTaxableValue || 0)} />
              <MetricRow label="Total Output Tax" value={formatINRCurrency(dashboard.gstr1Summary?.totals?.totalTax || 0)} color={BG_COLORS.blue} />
              <MetricRow label="Net Eligible ITC" value={formatINRCurrency(dashboard.gstr3bSummary?.table6?.totals?.availableItcTotal || 0)} color={BG_COLORS.green} />
              <MetricRow label="Net Cash Payable" value={formatINRCurrency(dashboard.gstr3bSummary?.table6?.totals?.cashRequiredBeforeChallan || 0)} color={BG_COLORS.orange} bold />
              <Text style={{ fontSize: 11.5, color: dashboard.gstr3bSummary?.crossCheckWithGstr1?.aligned ? BG_COLORS.green : '#C23B3B', fontWeight: '700' }}>
                {dashboard.gstr3bSummary?.crossCheckWithGstr1?.aligned
                  ? '✓ GSTR-1 & GSTR-3B Outward Supplies Aligned'
                  : `⚠ Cross-check variance: ${formatINRCurrency(dashboard.gstr3bSummary?.crossCheckWithGstr1?.taxDifference || 0)}`}
              </Text>
            </BgCard>
          ) : null}

          {!loading && tab === 'gstr1' && gstr1 ? (
            <BgCard style={{ gap: 10 }}>
              <SectionHeader title={`GSTR-1 (${gstr1.dateFrom}..${gstr1.dateTo})`} subtitle="Offline portal upload JSON & Table 12 HSN summary" />
              <MetricRow label="B2B Invoices" value={String(gstr1.b2b?.length || 0)} />
              <MetricRow label="B2CL (>₹2.5L)" value={String(gstr1.b2cl?.length || 0)} />
              <MetricRow label="B2CS Groups" value={String(gstr1.b2cs?.length || 0)} />
              <MetricRow label="CDNR / CDNUR Notes" value={String((gstr1.cdnr?.length || 0) + (gstr1.cdnur?.length || 0))} />
              <MetricRow label="Exports / SEZ" value={String((gstr1.exp?.length || 0) + (gstr1.sez?.length || 0))} />
              <MetricRow label="Table 12 HSN Rows" value={String(gstr1.hsn?.length || 0)} />
              <PrimaryButton
                title="Export GSTR-1 Offline JSON"
                icon={<Download size={15} color="#FFF" />}
                onPress={() => exportOfflineJsonFile(`GSTR1_${period}_OfflinePrep.json`, buildGstr1OfflineJson(gstr1))}
              />
            </BgCard>
          ) : null}

          {!loading && tab === 'gstr3b' && gstr3b ? (
            <BgCard style={{ gap: 10 }}>
              <SectionHeader title={`GSTR-3B (${period})`} subtitle="Table 3.1, Eligible/RCM/Blocked ITC & Rule 88A Set-Off" />
              <MetricRow label="3.1(a) Outward Taxable" value={formatINRCurrency(gstr3b.table31?.outwardTaxableOtherThanZeroNil?.taxableValue || 0)} />
              <MetricRow label="3.1(b) Zero-Rated" value={formatINRCurrency(gstr3b.table31?.outwardZeroRated?.taxableValue || 0)} />
              <MetricRow label="3.1(d) Inward RCM Taxable" value={formatINRCurrency(gstr3b.table31?.inwardReverseCharge?.taxableValue || 0)} />
              <MetricRow label="4(C) Net ITC Available" value={formatINRCurrency(gstr3b.table6?.totals?.availableItcTotal || 0)} color={BG_COLORS.green} />
              <MetricRow label="6 Balance Cash Due" value={formatINRCurrency(gstr3b.table6?.totals?.remainingCashDue || 0)} color={BG_COLORS.orange} bold />
              <PrimaryButton
                title="Export GSTR-3B Offline JSON"
                icon={<Download size={15} color="#FFF" />}
                onPress={() => exportOfflineJsonFile(`GSTR3B_${period}_OfflinePrep.json`, buildGstr3bOfflineJson(gstr3b))}
              />
            </BgCard>
          ) : null}

          {!loading && tab === 'challans_lut' ? (
            <>
              <BgCard style={{ gap: 8 }}>
                <Text style={{ fontSize: 13.5, fontWeight: '800', color: BG_COLORS.navy }}>Export LUT Register</Text>
                <BgInput label="LUT Number" value={lutNo} onChangeText={setLutNo} placeholder="AD270426000123A" />
                {canEditAccounting ? (
                  <PrimaryButton
                    title="Save Active LUT"
                    loading={busy}
                    onPress={async () => {
                      if (!lutNo.trim()) return Alert.alert('Required', 'Enter LUT number.');
                      setBusy(true);
                      try {
                        const fy = getIndianFinancialYearBounds(`${period}-01`);
                        await mobileApi.saveGstLut({
                          lutNumber: lutNo.trim().toUpperCase(),
                          financialYear: fy.financialYear,
                          validFrom: fy.validFrom,
                          validTo: fy.validTo,
                          status: 'active',
                        });
                        setLutNo('');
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
                  <Text key={l.id} style={{ fontSize: 11.5, color: BG_COLORS.navy }}>
                    • {l.lutNumber} ({l.validFrom} to {l.validTo}) — {String(l.status).toUpperCase()}
                  </Text>
                ))}
              </BgCard>

              <BgCard style={{ gap: 8 }}>
                <Text style={{ fontSize: 13.5, fontWeight: '800', color: BG_COLORS.navy }}>GST Challan Payments</Text>
                <BgInput label="CPIN / Reference" value={cpin} onChangeText={setCpin} placeholder="Optional 14-digit CPIN" />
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
                    title={busy ? 'Saving...' : 'Record Challan Payment'}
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
                          period,
                          challanDate: new Date().toISOString().slice(0, 10),
                          cpin: cpin.trim() || undefined,
                          igstAmount: vals[0],
                          cgstAmount: vals[1],
                          sgstAmount: vals[2],
                          utgstAmount: vals[3],
                          cessAmount: vals[4],
                          interestAmount: vals[5],
                          lateFeeAmount: vals[6],
                          penaltyAmount: vals[7],
                        });
                        setCpin('');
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
                      <TouchableOpacity
                        onPress={() => {
                          Alert.alert('Delete Challan?', `Remove GST challan (${formatINRCurrency(c.totalAmount)})?`, [
                            { text: 'Keep', style: 'cancel' },
                            {
                              text: 'Delete',
                              style: 'destructive',
                              onPress: async () => {
                                try {
                                  await mobileApi.deleteGstChallan(c.id);
                                  await loadAll();
                                } catch (err: any) {
                                  Alert.alert('Delete Failed', err?.message || 'Unable to delete challan.');
                                }
                              },
                            },
                          ]);
                        }}
                      >
                        <Trash2 size={14} color="#C23B3B" />
                      </TouchableOpacity>
                    ) : null}
                  </View>
                ))}
              </BgCard>
            </>
          ) : null}

          {!loading && tab === 'eway' ? (
            <BgCard style={{ gap: 8 }}>
              <SectionHeader title="Offline E-Way Bill Preparation" subtitle="Prepares NIC JSON v1.0.0621 offline (No NIC API calls)" />
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                {(ws?.invoices || []).filter((i) => !i.deleted && i.status === 'Active').slice(0, 12).map((inv) => {
                  const sel = ewbInvoiceId === inv.id;
                  return (
                    <TouchableOpacity
                      key={inv.id}
                      onPress={() => setEwbInvoiceId(inv.id)}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 7,
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: sel ? BG_COLORS.orange : BG_COLORS.border,
                        backgroundColor: sel ? BG_COLORS.orangeSoft : BG_COLORS.white,
                      }}
                    >
                      <Text style={{ fontSize: 11, fontWeight: '700', color: BG_COLORS.navy }}>
                        {inv.invoiceNumber} ({formatINRCurrency(inv.grandTotal)})
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
              <BgInput label="Vehicle Number (Road)" value={vehicleNo} onChangeText={setVehicleNo} placeholder="MH12AB1234" />
              <BgInput label="Approx Distance (km)" value={distanceKm} onChangeText={setDistanceKm} keyboardType="numeric" />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View style={{ flex: 1 }}><BgInput label="From PIN" value={fromPin} onChangeText={setFromPin} keyboardType="numeric" /></View>
                <View style={{ flex: 1 }}><BgInput label="To PIN" value={toPin} onChangeText={setToPin} keyboardType="numeric" /></View>
              </View>
              <PrimaryButton
                title="Prepare & Validate E-Way JSON"
                loading={busy}
                onPress={async () => {
                  if (!canEditAccounting) {
                    Alert.alert('Permission Denied', 'Your role does not permit preparing E-Way bills.');
                    return;
                  }
                  if (!ewbInvoiceId) return Alert.alert('Required', 'Select an invoice first.');
                  setBusy(true);
                  try {
                    await mobileApi.saveEwayBillPrep({
                      invoiceId: ewbInvoiceId,
                      transMode: 'Road',
                      vehicleNo: vehicleNo.trim().toUpperCase(),
                      approxDistanceKm: Number(distanceKm || 50),
                      fromPinCode: fromPin.trim(),
                      toPinCode: toPin.trim(),
                    });
                    await loadAll();
                  } catch (err: any) {
                    Alert.alert('E-Way Prep Failed', err?.message || 'Unable to prepare E-Way bill JSON.');
                  } finally {
                    setBusy(false);
                  }
                }}
              />
              {ewayBills.map((e) => (
                <View key={e.id} style={{ borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 8, gap: 4 }}>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy }}>
                    {e.invoiceNumber} • {formatINRCurrency(e.consignmentValue)} • {e.vehicleNo || e.transMode}
                  </Text>
                  {e.validationErrors?.length ? (
                    <Text style={{ fontSize: 11, color: '#C23B3B' }}>Issues: {e.validationErrors.join('; ')}</Text>
                  ) : null}
                  <OutlineButton
                    title="Export NIC Offline JSON"
                    icon={<Download size={14} color={BG_COLORS.navy} />}
                    onPress={() => exportOfflineJsonFile(`EWB_Prep_${e.invoiceNumber}.json`, e.offlineJson)}
                  />
                </View>
              ))}
            </BgCard>
          ) : null}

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
