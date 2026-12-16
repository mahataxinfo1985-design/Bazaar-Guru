import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileCheck2,
  FileSpreadsheet,
  Info,
  Landmark,
  Layers,
  Lock,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  Truck,
  Upload,
} from 'lucide-react';
import type { BusinessProfile, Expense, Invoice, Party } from '../../types';
import { formatCurrency } from '../../utils/formatters';
import { round2 } from '../../utils/decimal';
import LucidTabBar from '../../components/shared/LucidTabBar';
import { buildGstr1OfflineJson, buildGstr1Report } from '../../services/gst/gstr1Engine';
import { buildGstr3bOfflineJson, buildGstr3bReport } from '../../services/gst/gstr3bEngine';
import { buildGstr4Report, buildGstr9Report } from '../../services/gst/gstrAnnualAndCompEngine';
import { GST_STATE_CODES } from '../../services/gst/gstConstants';
import { SYSTEM_DEFAULT_GST_RATES, type GstRateRecord } from '../../services/gst/gstRateService';
import {
  deleteGstChallan,
  downloadEwayBillJsonFile,
  downloadGstReturnFile,
  fetchGstMasterRates,
  importGstr2bFile,
  listBusinessLuts,
  listEwayBillPreps,
  listGstChallans,
  listGstr2bBatches,
  listGstReturnDrafts,
  saveBusinessLut,
  saveEwayBillPrep,
  saveGstChallan,
  saveGstRateOverride,
  saveGstReturnDraft,
  transitionGstReturnStatus,
  validateGstinViaApi,
  type EwayBillPrepDTO,
  type GstChallanRecordDTO,
  type GstLutRecordDTO,
} from '../../services/gst/gstClientService';
import { parseGstr2bUpload, reconcileGstr2bAgainstBooks } from '../../services/gst/gstr2bReconEngine';
import { convertToCSV, downloadCSV } from '../../utils/exportHelpers';
import { validateGstinDetails } from '../../../packages/validation/index';
import { searchHsnViaBackend } from '../../services/hsn/hsnClientService';

interface GstWorkbenchViewProps {
  businessProfile?: Partial<BusinessProfile>;
  invoices: Invoice[];
  expenses: Expense[];
  parties: Party[];
  dateFrom?: string;
  dateTo?: string;
}

type GstSubTab =
  | 'overview'
  | 'gstr1'
  | 'gstr3b'
  | 'gstr2b'
  | 'gstr4_9'
  | 'eway_challan'
  | 'masters_rates';

const TAB_ITEMS = [
  { id: 'overview', label: 'GST Dashboard & Set-Off', icon: <ShieldCheck size={14} /> },
  { id: 'gstr1', label: 'GSTR-1 Preparation', icon: <FileSpreadsheet size={14} /> },
  { id: 'gstr3b', label: 'GSTR-3B & ITC Credit', icon: <Layers size={14} /> },
  { id: 'gstr2b', label: 'GSTR-2B Import & Recon', icon: <Upload size={14} /> },
  { id: 'gstr4_9', label: 'GSTR-4 & GSTR-9/9C', icon: <FileCheck2 size={14} /> },
  { id: 'eway_challan', label: 'E-Way Prep, Challans & LUT', icon: <Truck size={14} /> },
  { id: 'masters_rates', label: 'HSN/SAC, Rates & GSTIN Check', icon: <Search size={14} /> },
];

export default function GstWorkbenchView({
  businessProfile = { name: 'Business', state: 'Maharashtra', gstin: '' },
  invoices,
  expenses,
  parties,
  dateFrom: propDateFrom,
  dateTo: propDateTo,
}: GstWorkbenchViewProps) {
  const [subTab, setSubTab] = useState<GstSubTab>('overview');
  const [periodMonth, setPeriodMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [financialYear, setFinancialYear] = useState('2026-27');

  // Persisted cloud compliance state
  const [luts, setLuts] = useState<GstLutRecordDTO[]>([]);
  const [challans, setChallans] = useState<GstChallanRecordDTO[]>([]);
  const [ewayPreps, setEwayPreps] = useState<EwayBillPrepDTO[]>([]);
  const [returnDrafts, setReturnDrafts] = useState<any[]>([]);
  const [reconBatches, setReconBatches] = useState<any[]>([]);
  const [rates, setRates] = useState<GstRateRecord[]>([...SYSTEM_DEFAULT_GST_RATES]);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [errorNotice, setErrorNotice] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState(false);

  // Opening ITC Carry-forward helper for Set-off simulation
  const [openingIgstItc, setOpeningIgstItc] = useState(0);
  const [openingCgstItc, setOpeningCgstItc] = useState(0);
  const [openingSgstItc, setOpeningSgstItc] = useState(0);

  // GSTR-2B interactive reconciliation
  const [g2bResult, setG2bResult] = useState<any | null>(null);
  const [g2bPendingPayload, setG2bPendingPayload] = useState<{ fileName: string; base64?: string; text?: string } | null>(null);

  // LUT Form
  const [lutForm, setLutForm] = useState({
    lutNumber: '',
    financialYear: '2026-27',
    validFrom: '2026-04-01',
    validTo: '2027-03-31',
    arnNumber: '',
  });

  // Challan Form
  const [challanForm, setChallanForm] = useState({
    challanDate: new Date().toISOString().slice(0, 10),
    cpin: '',
    cin: '',
    bankName: '',
    igstAmount: 0,
    cgstAmount: 0,
    sgstAmount: 0,
    utgstAmount: 0,
    cessAmount: 0,
    interestAmount: 0,
    lateFeeAmount: 0,
  });

  // Offline E-Way Bill Form
  const [ewbForm, setEwbForm] = useState({
    invoiceId: '',
    transMode: 'Road' as 'Road' | 'Rail' | 'Air' | 'Ship',
    vehicleType: 'Regular' as 'Regular' | 'ODC',
    vehicleNo: '',
    transporterId: '',
    transporterName: '',
    transDocNo: '',
    approxDistanceKm: 50,
    fromPinCode: '400001',
    toPinCode: '411001',
  });

  // Master Rate Override Form & HSN/SAC/GSTIN lookup
  const [rateForm, setRateForm] = useState({
    rateName: '',
    gstRate: 18,
    cessRate: 0,
    applicableHsnSac: '',
    effectiveFrom: new Date().toISOString().slice(0, 10),
  });
  const [masterQuery, setMasterQuery] = useState('');
  const [masterType, setMasterType] = useState<'HSN' | 'SAC'>('HSN');
  const [masterResults, setMasterResults] = useState<Array<{ code: string; description: string }>>([]);
  const [gstinCheckInput, setGstinCheckInput] = useState('');
  const [gstinCheckResult, setGstinCheckResult] = useState<any | null>(null);

  const loadComplianceData = async () => {
    try {
      const [lutRes, chlRes, ewbRes, draftRes, batchRes, rateRes] = await Promise.allSettled([
        listBusinessLuts(),
        listGstChallans(),
        listEwayBillPreps(),
        listGstReturnDrafts(),
        listGstr2bBatches(),
        fetchGstMasterRates(),
      ]);
      if (lutRes.status === 'fulfilled') setLuts(lutRes.value);
      if (chlRes.status === 'fulfilled') setChallans(chlRes.value);
      if (ewbRes.status === 'fulfilled') setEwayPreps(ewbRes.value);
      if (draftRes.status === 'fulfilled') setReturnDrafts(draftRes.value);
      if (batchRes.status === 'fulfilled') setReconBatches(batchRes.value);
      if (rateRes.status === 'fulfilled' && rateRes.value.length > 0) setRates(rateRes.value);
    } catch {
      // keep UI working offline cleanly
    }
  };

  useEffect(() => {
    loadComplianceData();
  }, []);

  const periodFilter = useMemo(() => {
    if (propDateFrom || propDateTo) {
      return { dateFrom: propDateFrom || undefined, dateTo: propDateTo || undefined };
    }
    return { period: periodMonth };
  }, [propDateFrom, propDateTo, periodMonth]);

  const gstr1 = useMemo(
    () =>
      buildGstr1Report({
        profile: businessProfile,
        invoices,
        parties,
        filter: periodFilter,
      }),
    [businessProfile, invoices, parties, periodFilter]
  );

  const periodChallans = useMemo(
    () => challans.filter((c) => !periodMonth || propDateFrom || c.period === periodMonth),
    [challans, periodMonth, propDateFrom]
  );

  const gstr3b = useMemo(
    () =>
      buildGstr3bReport({
        profile: businessProfile,
        invoices,
        expenses,
        parties,
        filter: periodFilter,
        openingCreditLedger: {
          igst: openingIgstItc,
          cgst: openingCgstItc,
          sgst: openingSgstItc,
        },
        challansPaid: {
          igst: periodChallans.reduce((s, c) => s + c.igstAmount, 0),
          cgst: periodChallans.reduce((s, c) => s + c.cgstAmount, 0),
          sgst: periodChallans.reduce((s, c) => s + c.sgstAmount, 0),
          utgst: periodChallans.reduce((s, c) => s + c.utgstAmount, 0),
          cess: periodChallans.reduce((s, c) => s + c.cessAmount, 0),
        },
      }),
    [businessProfile, invoices, expenses, parties, periodFilter, openingIgstItc, openingCgstItc, openingSgstItc, periodChallans]
  );

  const gstr4 = useMemo(
    () =>
      buildGstr4Report({
        profile: businessProfile,
        invoices,
        expenses,
        financialYear,
      }),
    [businessProfile, invoices, expenses, financialYear]
  );

  const gstr9 = useMemo(
    () =>
      buildGstr9Report({
        profile: businessProfile,
        invoices,
        expenses,
        parties,
        financialYear,
        challansTotalPaid: challans.reduce((s, c) => s + c.totalAmount, 0),
      }),
    [businessProfile, invoices, expenses, parties, financialYear, challans]
  );

  const notify = (msg: string, isErr = false) => {
    if (isErr) {
      setErrorNotice(msg);
      setStatusNotice(null);
    } else {
      setStatusNotice(msg);
      setErrorNotice(null);
    }
    setTimeout(() => {
      setStatusNotice(null);
      setErrorNotice(null);
    }, 5000);
  };

  const triggerLocalJsonDownload = (filename: string, data: unknown) => {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleBackendExport = async (
    returnType: 'GSTR1' | 'GSTR3B' | 'GSTR4' | 'GSTR9',
    format: 'json' | 'xlsx' | 'csv'
  ) => {
    setBusyAction(true);
    try {
      await downloadGstReturnFile({
        returnType,
        format,
        period: propDateFrom || propDateTo ? undefined : periodMonth,
        dateFrom: propDateFrom || undefined,
        dateTo: propDateTo || undefined,
        financialYear,
      });
      notify(`Downloaded ${returnType} (${format.toUpperCase()}) offline preparation file.`);
    } catch {
      if (format === 'json') {
        const json =
          returnType === 'GSTR1'
            ? buildGstr1OfflineJson(gstr1)
            : returnType === 'GSTR3B'
              ? buildGstr3bOfflineJson(gstr3b)
              : returnType === 'GSTR4'
                ? gstr4
                : gstr9;
        triggerLocalJsonDownload(`${returnType}_${periodMonth}_OfflinePrep.json`, json);
        notify(`Downloaded ${returnType} JSON locally (offline preparation mode).`);
      } else if (format === 'csv') {
        const rows = returnType === 'GSTR1' ? gstr1.b2b : returnType === 'GSTR3B' ? gstr3b.table32 : [gstr9.table4OutwardTaxable];
        downloadCSV(convertToCSV(rows.length ? rows : [{ Period: periodMonth, Taxable: gstr1.totals.totalTaxableValue }]), `${returnType}_${periodMonth}.csv`);
      }
    } finally {
      setBusyAction(false);
    }
  };

  const handleSaveDraft = async (returnType: 'GSTR1' | 'GSTR3B' | 'GSTR4' | 'GSTR9') => {
    setBusyAction(true);
    try {
      await saveGstReturnDraft({
        returnType,
        periodKey: returnType === 'GSTR4' || returnType === 'GSTR9' ? financialYear : periodMonth,
        financialYear,
        dateFrom: propDateFrom || gstr1.dateFrom,
        dateTo: propDateTo || gstr1.dateTo,
        status: 'reviewed',
      });
      await loadComplianceData();
      notify(`${returnType} offline return draft saved to workspace.`);
    } catch (err: any) {
      notify(err?.message || 'Unable to save return draft.', true);
    } finally {
      setBusyAction(false);
    }
  };

  const handleGstr2bFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusyAction(true);
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const parsed = parseGstr2bUpload({ fileName: file.name, buffer: buf });
      if (parsed.errors.length > 0) {
        notify(parsed.errors[0], true);
        return;
      }
      const localRecon = reconcileGstr2bAgainstBooks({
        lines2b: parsed.lines,
        invoices,
        expenses,
        parties,
      });
      setG2bResult({ previewOnly: true, warnings: parsed.warnings, reconciliation: localRecon });
      let b64 = '';
      for (let i = 0; i < buf.length; i++) b64 += String.fromCharCode(buf[i]);
      setG2bPendingPayload({ fileName: file.name, base64: btoa(b64) });
      notify(`Parsed ${parsed.lines.length} GSTR-2B lines. Review matches and click "Commit Recon Batch" to save.`);
    } catch (err: any) {
      notify(err?.message || 'Failed to parse GSTR-2B file.', true);
    } finally {
      setBusyAction(false);
    }
  };

  const handleCommitGstr2b = async () => {
    if (!g2bPendingPayload) return;
    setBusyAction(true);
    try {
      const res = await importGstr2bFile({
        period: periodMonth,
        fileName: g2bPendingPayload.fileName,
        base64Content: g2bPendingPayload.base64,
        commit: true,
      });
      setG2bResult(res);
      setG2bPendingPayload(null);
      await loadComplianceData();
      notify('GSTR-2B batch committed and persisted for audit.');
    } catch (err: any) {
      notify(err?.message || 'Unable to commit GSTR-2B batch.', true);
    } finally {
      setBusyAction(false);
    }
  };

  const eligibleEwbInvoices = useMemo(
    () => invoices.filter((i) => !i.deleted && i.status === 'Active' && (i.type === 'Tax Invoice' || i.type === 'Delivery Challan' || i.type === 'Purchase Invoice')),
    [invoices]
  );

  return (
    <div className="space-y-4">
      {/* Honest Zero-Gov-API Boundary Banner */}
      <div className="rounded-xl border border-[#3BA0E6]/35 bg-[#EAF5FD]/60 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 text-xs text-[#12263A]">
          <Info size={16} className="text-[#1F86CC] shrink-0 mt-0.5" />
          <div>
            <span className="font-bold">Offline GST Documentation & Return Preparation Mode:</span>{' '}
            All returns (GSTR-1, GSTR-3B, GSTR-4, GSTR-9), GSTR-2B reconciliations, Challans, LUTs, and NIC E-Way Bill files are prepared strictly inside Bazaar-Guru. Download generated JSON/Excel/CSV files and upload them on your tax portal manually. Zero external government API calls.
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0 text-xs">
          <label className="font-semibold text-[#3E5368]">Period:</label>
          <input
            type="month"
            value={periodMonth}
            onChange={(e) => setPeriodMonth(e.target.value)}
            className="h-8 rounded-lg border border-[#E8DFCF] bg-white px-2 text-xs text-[#12263A]"
          />
          <select
            value={financialYear}
            onChange={(e) => setFinancialYear(e.target.value)}
            className="h-8 rounded-lg border border-[#E8DFCF] bg-white px-2 text-xs text-[#12263A]"
          >
            <option value="2024-25">FY 2024-25</option>
            <option value="2025-26">FY 2025-26</option>
            <option value="2026-27">FY 2026-27</option>
          </select>
        </div>
      </div>

      {statusNotice && (
        <div className="rounded-lg border border-[#1E8E5A]/30 bg-[#E6F6EE] px-4 py-2.5 text-xs font-semibold text-[#1E8E5A] flex items-center gap-2">
          <CheckCircle2 size={15} /> <span>{statusNotice}</span>
        </div>
      )}
      {errorNotice && (
        <div className="rounded-lg border border-[#C23B3B]/30 bg-[#FDECEC] px-4 py-2.5 text-xs font-semibold text-[#C23B3B] flex items-center gap-2">
          <AlertTriangle size={15} /> <span>{errorNotice}</span>
        </div>
      )}

      <div className="overflow-x-auto">
        <LucidTabBar
          tabs={TAB_ITEMS}
          activeTab={subTab}
          onChange={(id) => setSubTab(id as GstSubTab)}
          layoutId="gst-workbench-subtabs"
        />
      </div>

      {/* 1. OVERVIEW & SET-OFF */}
      {subTab === 'overview' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div className="rounded-xl border border-[#E8DFCF] bg-white p-4 shadow-2xs">
              <p className="text-[11px] font-semibold text-[#3E5368]">Outward Output Tax (Net of CN/DN)</p>
              <h3 className="text-xl font-bold tabular-nums text-[#1F86CC] mt-1">{formatCurrency(gstr1.totals.totalTax)}</h3>
              <p className="text-[11px] text-[#3E5368] mt-1">
                CGST {formatCurrency(gstr1.totals.totalCgst)} | SGST/UT {formatCurrency(round2(gstr1.totals.totalSgst + gstr1.totals.totalUtgst))} | IGST {formatCurrency(gstr1.totals.totalIgst)}
              </p>
            </div>
            <div className="rounded-xl border border-[#E8DFCF] bg-white p-4 shadow-2xs">
              <p className="text-[11px] font-semibold text-[#3E5368]">Net Eligible ITC Available</p>
              <h3 className="text-xl font-bold tabular-nums text-[#1E8E5A] mt-1">{formatCurrency(gstr3b.table6.totals.availableItcTotal)}</h3>
              <p className="text-[11px] text-[#3E5368] mt-1">
                Ineligible (Sec 17(5)): {formatCurrency(round2(gstr3b.table4.ineligibleItc.igst + gstr3b.table4.ineligibleItc.cgst + gstr3b.table4.ineligibleItc.sgst + gstr3b.table4.ineligibleItc.utgst))}
              </p>
            </div>
            <div className="rounded-xl border border-[#E8DFCF] bg-white p-4 shadow-2xs">
              <p className="text-[11px] font-semibold text-[#3E5368]">Net Cash Payable (Rule 88A + RCM)</p>
              <h3 className="text-xl font-bold tabular-nums text-[#E0771A] mt-1">{formatCurrency(gstr3b.table6.totals.cashRequiredBeforeChallan)}</h3>
              <p className="text-[11px] text-[#3E5368] mt-1">
                Challans Paid: {formatCurrency(gstr3b.table6.challansRecorded.total)} | Due: {formatCurrency(gstr3b.table6.totals.remainingCashDue)}
              </p>
            </div>
            <div className="rounded-xl border border-[#E8DFCF] bg-white p-4 shadow-2xs">
              <p className="text-[11px] font-semibold text-[#3E5368]">GSTR-1 vs GSTR-3B Cross-Check</p>
              <h3 className={`text-base font-bold mt-1 ${gstr3b.crossCheckWithGstr1.aligned ? 'text-[#1E8E5A]' : 'text-[#C23B3B]'}`}>
                {gstr3b.crossCheckWithGstr1.aligned ? 'Aligned (Variance ₹0.00)' : `Variance: ${formatCurrency(gstr3b.crossCheckWithGstr1.taxDifference)}`}
              </h3>
              <p className="text-[11px] text-[#3E5368] mt-1">
                Docs: {gstr1.totals.documentCount} | Issues: {gstr1.validationIssues.length}
              </p>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-[#E8DFCF] p-4 shadow-2xs space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#E8DFCF] pb-2.5">
              <h3 className="font-bold text-sm text-[#12263A]">Rule 88A Tax Set-Off & Electronic Credit Carry-Forward</h3>
              <div className="flex flex-wrap gap-2 text-xs">
                <label className="flex items-center gap-1">Opening IGST ITC:<input type="number" value={openingIgstItc || ''} onChange={(e) => setOpeningIgstItc(Number(e.target.value) || 0)} className="w-20 h-7 border border-[#E8DFCF] rounded px-1.5" /></label>
                <label className="flex items-center gap-1">CGST:<input type="number" value={openingCgstItc || ''} onChange={(e) => setOpeningCgstItc(Number(e.target.value) || 0)} className="w-20 h-7 border border-[#E8DFCF] rounded px-1.5" /></label>
                <label className="flex items-center gap-1">SGST:<input type="number" value={openingSgstItc || ''} onChange={(e) => setOpeningSgstItc(Number(e.target.value) || 0)} className="w-20 h-7 border border-[#E8DFCF] rounded px-1.5" /></label>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-[#FFFBF3] text-[#3E5368] border-b border-[#E8DFCF]">
                  <tr>
                    <th className="p-2.5">Tax Head</th>
                    <th className="p-2.5 text-right">Output Liability</th>
                    <th className="p-2.5 text-right">RCM (Cash Only)</th>
                    <th className="p-2.5 text-right">Available ITC</th>
                    <th className="p-2.5 text-right">Cash Required</th>
                    <th className="p-2.5 text-right">Closing Credit C/F</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E8DFCF]/60">
                  {(['igst', 'cgst', 'sgst', 'utgst', 'cess'] as const).map((h) => (
                    <tr key={h}>
                      <td className="p-2.5 font-semibold uppercase text-[#12263A]">{h}</td>
                      <td className="p-2.5 text-right tabular-nums">{formatCurrency(gstr3b.table6.totalOutputLiability[h])}</td>
                      <td className="p-2.5 text-right tabular-nums text-[#E0771A]">{formatCurrency(gstr3b.table6.rcmCashOnlyLiability[h])}</td>
                      <td className="p-2.5 text-right tabular-nums text-[#1E8E5A]">{formatCurrency(gstr3b.table6.totalAvailableItc[h])}</td>
                      <td className="p-2.5 text-right tabular-nums font-bold text-[#12263A]">{formatCurrency(gstr3b.table6.netTaxPayableBeforeCash[h])}</td>
                      <td className="p-2.5 text-right tabular-nums text-[#1F86CC]">{formatCurrency(gstr3b.table6.closingItcCarryForward[h])}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* 2. GSTR-1 PREPARATION */}
      {subTab === 'gstr1' && (
        <div className="space-y-4">
          <div className="bg-white rounded-xl border border-[#E8DFCF] p-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-bold text-sm text-[#12263A]">GSTR-1 Outward Supplies ({gstr1.dateFrom} to {gstr1.dateTo})</h3>
              <p className="text-xs text-[#3E5368]">Prepared Offline — Ready for user review & manual GSTN portal upload</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busyAction} onClick={() => handleSaveDraft('GSTR1')} className="px-3 py-1.5 rounded-lg border border-[#E8DFCF] bg-[#FFFBF3] text-xs font-semibold text-[#12263A] hover:bg-[#EAF5FD] cursor-pointer">
                Save Reviewed Draft
              </button>
              <button type="button" disabled={busyAction} onClick={() => handleBackendExport('GSTR1', 'json')} className="px-3 py-1.5 rounded-lg bg-[#E0771A] text-white text-xs font-semibold hover:bg-[#B85D0F] flex items-center gap-1 cursor-pointer">
                <Download size={13} /> Offline JSON
              </button>
              <button type="button" disabled={busyAction} onClick={() => handleBackendExport('GSTR1', 'xlsx')} className="px-3 py-1.5 rounded-lg bg-[#1F86CC] text-white text-xs font-semibold hover:bg-[#14689F] flex items-center gap-1 cursor-pointer">
                <FileSpreadsheet size={13} /> Excel (.xlsx)
              </button>
              <button type="button" disabled={busyAction} onClick={() => handleBackendExport('GSTR1', 'csv')} className="px-3 py-1.5 rounded-lg border border-[#E8DFCF] text-xs font-semibold text-[#3E5368] hover:bg-slate-50 cursor-pointer">
                CSV
              </button>
            </div>
          </div>

          {gstr1.validationIssues.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 space-y-1 text-xs text-amber-900">
              <div className="font-bold flex items-center gap-1.5"><AlertTriangle size={14} /> Validation Checks ({gstr1.validationIssues.length})</div>
              {gstr1.validationIssues.slice(0, 8).map((v, i) => (
                <div key={i}>• [{v.severity.toUpperCase()}] {v.message}</div>
              ))}
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2.5 text-xs">
            {[
              ['B2B Invoices', gstr1.b2b.length],
              ['B2CL (>₹2.5L)', gstr1.b2cl.length],
              ['B2CS Groups', gstr1.b2cs.length],
              ['CDNR (Reg)', gstr1.cdnr.length],
              ['CDNUR', gstr1.cdnur.length],
              ['Exports', gstr1.exp.length],
              ['SEZ', gstr1.sez.length],
              ['HSN Rows (T12)', gstr1.hsn.length],
            ].map(([lbl, val]) => (
              <div key={String(lbl)} className="bg-white border border-[#E8DFCF] rounded-lg p-2.5">
                <div className="text-[10px] text-[#3E5368]">{lbl}</div>
                <div className="text-base font-bold text-[#12263A] tabular-nums">{val}</div>
              </div>
            ))}
          </div>

          <div className="bg-white rounded-xl border border-[#E8DFCF] overflow-x-auto">
            <div className="p-3 border-b border-[#E8DFCF] font-bold text-xs text-[#12263A]">Table 12 — HSN-wise Summary of Outward Supplies</div>
            <table className="w-full text-xs text-left">
              <thead className="bg-[#FFFBF3] text-[#3E5368] border-b border-[#E8DFCF]">
                <tr>
                  <th className="p-2.5">HSN/SAC</th>
                  <th className="p-2.5">UQC</th>
                  <th className="p-2.5 text-right">Qty</th>
                  <th className="p-2.5 text-right">Rate</th>
                  <th className="p-2.5 text-right">Taxable</th>
                  <th className="p-2.5 text-right">IGST</th>
                  <th className="p-2.5 text-right">CGST</th>
                  <th className="p-2.5 text-right">SGST/UT</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E8DFCF]/60">
                {gstr1.hsn.length === 0 ? (
                  <tr><td colSpan={8} className="p-6 text-center text-[#3E5368]">No outward supplies in selected period.</td></tr>
                ) : gstr1.hsn.map((h, i) => (
                  <tr key={i}>
                    <td className="p-2.5 font-mono font-semibold text-[#12263A]">{h.hsnSacCode}</td>
                    <td className="p-2.5">{h.uqc}</td>
                    <td className="p-2.5 text-right tabular-nums">{h.totalQty}</td>
                    <td className="p-2.5 text-right">{h.rate}%</td>
                    <td className="p-2.5 text-right tabular-nums">{formatCurrency(h.taxableValue)}</td>
                    <td className="p-2.5 text-right tabular-nums">{formatCurrency(h.igst)}</td>
                    <td className="p-2.5 text-right tabular-nums">{formatCurrency(h.cgst)}</td>
                    <td className="p-2.5 text-right tabular-nums">{formatCurrency(round2(h.sgst + h.utgst))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {returnDrafts.length > 0 && (
            <div className="bg-white rounded-xl border border-[#E8DFCF] p-3 text-xs space-y-2">
              <div className="font-bold text-[#12263A]">Saved Return Drafts & Locks</div>
              {returnDrafts.map((d) => (
                <div key={d.id} className="flex items-center justify-between border-b border-[#E8DFCF]/50 pb-1.5">
                  <span><strong className="font-mono">{d.returnType}</strong> — {d.periodKey} ({d.dateFrom}..{d.dateTo}) — <span className="uppercase font-bold text-[#1F86CC]">{d.status}</span></span>
                  <div className="flex gap-1.5">
                    {d.status !== 'locked' && (
                      <button type="button" onClick={() => transitionGstReturnStatus(d.id, 'locked').then(loadComplianceData)} className="px-2 py-0.5 rounded bg-[#12263A] text-white text-[11px] flex items-center gap-1 cursor-pointer"><Lock size={11} /> Lock</button>
                    )}
                    {d.status === 'locked' && (
                      <button type="button" onClick={() => transitionGstReturnStatus(d.id, 'draft').then(loadComplianceData)} className="px-2 py-0.5 rounded border border-[#E8DFCF] text-[11px] cursor-pointer">Reopen Draft</button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 3. GSTR-3B */}
      {subTab === 'gstr3b' && (
        <div className="space-y-4">
          <div className="bg-white rounded-xl border border-[#E8DFCF] p-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-bold text-sm text-[#12263A]">GSTR-3B Summary & Rule 88A ITC Schedule</h3>
              <p className="text-xs text-[#3E5368]">Includes Sales, Purchase ITC, Expense ITC, Sec 17(5) Ineligible ITC, & RCM Cash-only discharge</p>
            </div>
            <div className="flex gap-2">
              <button type="button" disabled={busyAction} onClick={() => handleSaveDraft('GSTR3B')} className="px-3 py-1.5 rounded-lg border border-[#E8DFCF] bg-[#FFFBF3] text-xs font-semibold cursor-pointer">Save Draft</button>
              <button type="button" disabled={busyAction} onClick={() => handleBackendExport('GSTR3B', 'json')} className="px-3 py-1.5 rounded-lg bg-[#E0771A] text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"><Download size={13} /> Offline JSON</button>
              <button type="button" disabled={busyAction} onClick={() => handleBackendExport('GSTR3B', 'xlsx')} className="px-3 py-1.5 rounded-lg bg-[#1F86CC] text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"><FileSpreadsheet size={13} /> Excel (.xlsx)</button>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-[#E8DFCF] overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-[#FFFBF3] text-[#3E5368] border-b border-[#E8DFCF]">
                <tr>
                  <th className="p-2.5">Table 3.1 Nature of Supplies</th>
                  <th className="p-2.5 text-right">Taxable</th>
                  <th className="p-2.5 text-right">IGST</th>
                  <th className="p-2.5 text-right">CGST</th>
                  <th className="p-2.5 text-right">SGST/UT</th>
                  <th className="p-2.5 text-right">Cess</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E8DFCF]/60">
                <tr><td className="p-2.5 font-semibold">3.1(a) Outward Taxable Supplies</td><td className="p-2.5 text-right">{formatCurrency(gstr3b.table31.outwardTaxableOtherThanZeroNil.taxableValue)}</td><td className="p-2.5 text-right">{formatCurrency(gstr3b.table31.outwardTaxableOtherThanZeroNil.igst)}</td><td className="p-2.5 text-right">{formatCurrency(gstr3b.table31.outwardTaxableOtherThanZeroNil.cgst)}</td><td className="p-2.5 text-right">{formatCurrency(round2(gstr3b.table31.outwardTaxableOtherThanZeroNil.sgst + gstr3b.table31.outwardTaxableOtherThanZeroNil.utgst))}</td><td className="p-2.5 text-right">{formatCurrency(gstr3b.table31.outwardTaxableOtherThanZeroNil.cess)}</td></tr>
                <tr><td className="p-2.5 font-semibold">3.1(b) Outward Zero-Rated (Export / SEZ)</td><td className="p-2.5 text-right">{formatCurrency(gstr3b.table31.outwardZeroRated.taxableValue)}</td><td className="p-2.5 text-right">{formatCurrency(gstr3b.table31.outwardZeroRated.igst)}</td><td className="p-2.5 text-right">₹0.00</td><td className="p-2.5 text-right">₹0.00</td><td className="p-2.5 text-right">{formatCurrency(gstr3b.table31.outwardZeroRated.cess)}</td></tr>
                <tr><td className="p-2.5 font-semibold">3.1(c) Nil Rated & Exempted</td><td className="p-2.5 text-right">{formatCurrency(gstr3b.table31.outwardNilExempt.taxableValue)}</td><td className="p-2.5 text-right">-</td><td className="p-2.5 text-right">-</td><td className="p-2.5 text-right">-</td><td className="p-2.5 text-right">-</td></tr>
                <tr><td className="p-2.5 font-semibold text-[#E0771A]">3.1(d) Inward Supplies Liable to RCM</td><td className="p-2.5 text-right">{formatCurrency(gstr3b.table31.inwardReverseCharge.taxableValue)}</td><td className="p-2.5 text-right">{formatCurrency(gstr3b.table31.inwardReverseCharge.igst)}</td><td className="p-2.5 text-right">{formatCurrency(gstr3b.table31.inwardReverseCharge.cgst)}</td><td className="p-2.5 text-right">{formatCurrency(round2(gstr3b.table31.inwardReverseCharge.sgst + gstr3b.table31.inwardReverseCharge.utgst))}</td><td className="p-2.5 text-right">{formatCurrency(gstr3b.table31.inwardReverseCharge.cess)}</td></tr>
                <tr><td className="p-2.5 font-semibold">3.1(e) Non-GST Outward Supplies</td><td className="p-2.5 text-right">{formatCurrency(gstr3b.table31.nonGstOutward.taxableValue)}</td><td className="p-2.5 text-right">-</td><td className="p-2.5 text-right">-</td><td className="p-2.5 text-right">-</td><td className="p-2.5 text-right">-</td></tr>
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 4. GSTR-2B IMPORT & RECONCILIATION */}
      {subTab === 'gstr2b' && (
        <div className="space-y-4">
          <div className="bg-white rounded-xl border border-[#E8DFCF] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="font-bold text-sm text-[#12263A]">GSTR-2B Portal File Import & Purchase Reconciliation</h3>
              <p className="text-xs text-[#3E5368]">Upload GSTR-2B downloaded manually from portal (.json, .xlsx, or .csv) to reconcile against Purchase Bills & GST Expenses</p>
            </div>
            <div className="flex items-center gap-2">
              <label className="px-3.5 py-2 rounded-lg bg-[#1F86CC] text-white text-xs font-semibold hover:bg-[#14689F] flex items-center gap-1.5 cursor-pointer">
                <Upload size={14} />
                <span>Upload GSTR-2B File</span>
                <input type="file" accept=".json,.xlsx,.xls,.csv" onChange={handleGstr2bFileUpload} className="hidden" />
              </label>
              {g2bPendingPayload && (
                <button type="button" disabled={busyAction} onClick={handleCommitGstr2b} className="px-3.5 py-2 rounded-lg bg-[#E0771A] text-white text-xs font-semibold hover:bg-[#B85D0F] cursor-pointer">
                  Commit Recon Batch
                </button>
              )}
            </div>
          </div>

          {g2bResult?.reconciliation && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5 text-xs">
                {[
                  ['Matched', g2bResult.reconciliation.summary.matched, 'text-[#1E8E5A]'],
                  ['Partial', g2bResult.reconciliation.summary.partiallyMatched, 'text-amber-600'],
                  ['Mismatched', g2bResult.reconciliation.summary.mismatched, 'text-[#C23B3B]'],
                  ['Missing in Books', g2bResult.reconciliation.summary.missingInBooks, 'text-[#E0771A]'],
                  ['Missing in 2B', g2bResult.reconciliation.summary.missingIn2b, 'text-[#1F86CC]'],
                  ['Variance (₹)', formatCurrency(g2bResult.reconciliation.summary.varianceAmount), 'text-[#12263A]'],
                ].map(([lbl, val, cls]) => (
                  <div key={String(lbl)} className="bg-white border border-[#E8DFCF] rounded-lg p-2.5">
                    <div className="text-[10px] text-[#3E5368]">{lbl}</div>
                    <div className={`text-base font-bold tabular-nums ${cls}`}>{val}</div>
                  </div>
                ))}
              </div>

              <div className="bg-white rounded-xl border border-[#E8DFCF] overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-[#FFFBF3] text-[#3E5368] border-b border-[#E8DFCF]">
                    <tr>
                      <th className="p-2.5">Status</th>
                      <th className="p-2.5">Supplier GSTIN</th>
                      <th className="p-2.5">Invoice No (2B / Books)</th>
                      <th className="p-2.5 text-right">2B Tax</th>
                      <th className="p-2.5 text-right">Books Tax</th>
                      <th className="p-2.5 text-right">Diff</th>
                      <th className="p-2.5">Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E8DFCF]/60">
                    {g2bResult.reconciliation.matches.map((m: any) => (
                      <tr key={m.id}>
                        <td className="p-2.5 font-bold uppercase text-[10px]">{m.status.replace(/_/g, ' ')}</td>
                        <td className="p-2.5 font-mono">{m.line2b?.supplierGstin || m.bookSupplierGstin || '-'}</td>
                        <td className="p-2.5">{m.line2b?.invoiceNumber || '-'} / {m.bookDocNumber || '-'}</td>
                        <td className="p-2.5 text-right tabular-nums">{formatCurrency(m.line2b?.totalTax || 0)}</td>
                        <td className="p-2.5 text-right tabular-nums">{formatCurrency(m.bookTotalTax || 0)}</td>
                        <td className="p-2.5 text-right tabular-nums">{formatCurrency(m.taxDifference || 0)}</td>
                        <td className="p-2.5 text-[#3E5368]">{(m.reasons || []).join(' ')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {reconBatches.length > 0 && (
            <div className="bg-white rounded-xl border border-[#E8DFCF] p-3 text-xs space-y-1.5">
              <div className="font-bold text-[#12263A]">Committed GSTR-2B Reconciliation Batches</div>
              {reconBatches.map((b) => (
                <div key={b.id} className="flex justify-between border-b border-[#E8DFCF]/50 py-1">
                  <span><strong>{b.fileName}</strong> ({b.period}) — {b.totalRecords} records</span>
                  <span className="text-[#3E5368]">Matched: {b.matchedCount} | Mismatched: {b.mismatchedCount} | Missing Books: {b.missingInBooksCount}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 5. GSTR-4 & GSTR-9/9C */}
      {subTab === 'gstr4_9' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white rounded-xl border border-[#E8DFCF] p-4 space-y-3">
            <div className="flex items-center justify-between border-b border-[#E8DFCF] pb-2">
              <h3 className="font-bold text-sm text-[#12263A]">GSTR-4 Composition Turnover Summary (FY {gstr4.financialYear})</h3>
              <button type="button" onClick={() => handleBackendExport('GSTR4', 'json')} className="px-2.5 py-1 rounded bg-[#E0771A] text-white text-xs font-semibold cursor-pointer">Export JSON</button>
            </div>
            <div className="space-y-1.5 text-xs text-[#3E5368]">
              <div className="flex justify-between"><span>Composition Category / Rate:</span><strong className="text-[#12263A]">{gstr4.category} ({gstr4.ratePercent}%)</strong></div>
              <div className="flex justify-between"><span>Taxable Outward Turnover:</span><strong>{formatCurrency(gstr4.taxableTurnover)}</strong></div>
              <div className="flex justify-between"><span>Composition Tax (CGST + SGST/UT):</span><strong>{formatCurrency(gstr4.totalCompositionTax)}</strong></div>
              <div className="flex justify-between"><span>Inward RCM Liability (Cash):</span><strong>{formatCurrency(gstr4.inwardRcmTax)}</strong></div>
              <div className="flex justify-between border-t border-[#E8DFCF] pt-1.5 font-bold text-[#12263A]"><span>Total Cash Payable (No ITC Allowed):</span><span className="text-[#E0771A]">{formatCurrency(gstr4.totalPayableInCash)}</span></div>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-[#E8DFCF] p-4 space-y-3">
            <div className="flex items-center justify-between border-b border-[#E8DFCF] pb-2">
              <h3 className="font-bold text-sm text-[#12263A]">GSTR-9 Annual Return & GSTR-9C Books vs Returns</h3>
              <button type="button" onClick={() => handleBackendExport('GSTR9', 'xlsx')} className="px-2.5 py-1 rounded bg-[#1F86CC] text-white text-xs font-semibold cursor-pointer">Export Excel</button>
            </div>
            <div className="space-y-1.5 text-xs text-[#3E5368]">
              <div className="flex justify-between"><span>B2B + B2C + Zero-Rated Taxable:</span><strong className="text-[#12263A]">{formatCurrency(gstr9.table4OutwardTaxable.totalTaxable)}</strong></div>
              <div className="flex justify-between"><span>Nil / Exempt / Non-GST Outward:</span><strong>{formatCurrency(gstr9.table5OutwardWithoutTax.total)}</strong></div>
              <div className="flex justify-between"><span>Net ITC Claimed (Table 6/7):</span><strong className="text-[#1E8E5A]">{formatCurrency(gstr9.table6And7ItcSummary.netItcClaimed)}</strong></div>
              <div className="flex justify-between"><span>GSTR-9C Books vs GSTR-3B Turnover Diff:</span><strong className={gstr9.gstr9cBooksVsReturns.reconciled ? 'text-[#1E8E5A]' : 'text-[#C23B3B]'}>{formatCurrency(gstr9.gstr9cBooksVsReturns.turnoverVariance)}</strong></div>
              <div className="flex justify-between"><span>GSTR-9C Tax Variance:</span><strong>{formatCurrency(gstr9.gstr9cBooksVsReturns.taxVariance)}</strong></div>
            </div>
          </div>
        </div>
      )}

      {/* 6. OFFLINE E-WAY PREP, CHALLANS & LUTs */}
      {subTab === 'eway_challan' && (
        <div className="space-y-4">
          {/* LUT Register */}
          <div className="bg-white rounded-xl border border-[#E8DFCF] p-4 space-y-3">
            <h3 className="font-bold text-sm text-[#12263A] flex items-center gap-1.5"><FileCheck2 size={15} className="text-[#1F86CC]" /> Export / SEZ Letters of Undertaking (LUT)</h3>
            <div className="grid grid-cols-1 sm:grid-cols-6 gap-2 text-xs">
              <input placeholder="LUT Number *" value={lutForm.lutNumber} onChange={(e) => setLutForm({ ...lutForm, lutNumber: e.target.value })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5" />
              <input placeholder="FY (2026-27)" value={lutForm.financialYear} onChange={(e) => setLutForm({ ...lutForm, financialYear: e.target.value })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5" />
              <input type="date" value={lutForm.validFrom} onChange={(e) => setLutForm({ ...lutForm, validFrom: e.target.value })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5" />
              <input type="date" value={lutForm.validTo} onChange={(e) => setLutForm({ ...lutForm, validTo: e.target.value })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5" />
              <input placeholder="ARN Ref (Opt)" value={lutForm.arnNumber} onChange={(e) => setLutForm({ ...lutForm, arnNumber: e.target.value })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5" />
              <button
                type="button"
                onClick={async () => {
                  try {
                    await saveBusinessLut(lutForm);
                    setLutForm({ ...lutForm, lutNumber: '', arnNumber: '' });
                    await loadComplianceData();
                    notify('LUT record saved.');
                  } catch (err: any) {
                    notify(err?.message || 'Unable to save LUT', true);
                  }
                }}
                className="h-9 rounded-lg bg-[#E0771A] text-white font-semibold hover:bg-[#B85D0F] flex items-center justify-center gap-1 cursor-pointer"
              >
                <Plus size={14} /> Add LUT
              </button>
            </div>
            {luts.length > 0 && (
              <div className="space-y-1 text-xs">
                {luts.map((l) => (
                  <div key={l.id} className="flex justify-between border-b border-[#E8DFCF]/60 py-1.5">
                    <span><strong className="font-mono">{l.lutNumber}</strong> (FY {l.financialYear}) • {l.validFrom} to {l.validTo}</span>
                    <span className="uppercase font-bold text-[#1E8E5A]">{l.status}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* GST Challans */}
          <div className="bg-white rounded-xl border border-[#E8DFCF] p-4 space-y-3">
            <h3 className="font-bold text-sm text-[#12263A] flex items-center gap-1.5"><Landmark size={15} className="text-[#1F86CC]" /> GST Challan Payment Ledger (Offline Entry)</h3>
            <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 text-xs">
              <input type="date" value={challanForm.challanDate} onChange={(e) => setChallanForm({ ...challanForm, challanDate: e.target.value })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5" />
              <input placeholder="CPIN / Ref" value={challanForm.cpin} onChange={(e) => setChallanForm({ ...challanForm, cpin: e.target.value })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5" />
              <input type="number" placeholder="IGST ₹" value={challanForm.igstAmount || ''} onChange={(e) => setChallanForm({ ...challanForm, igstAmount: Number(e.target.value) || 0 })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5" />
              <input type="number" placeholder="CGST ₹" value={challanForm.cgstAmount || ''} onChange={(e) => setChallanForm({ ...challanForm, cgstAmount: Number(e.target.value) || 0 })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5" />
              <input type="number" placeholder="SGST/UT ₹" value={challanForm.sgstAmount || ''} onChange={(e) => setChallanForm({ ...challanForm, sgstAmount: Number(e.target.value) || 0 })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5" />
              <button
                type="button"
                onClick={async () => {
                  try {
                    await saveGstChallan({ ...challanForm, period: periodMonth });
                    setChallanForm({ ...challanForm, cpin: '', igstAmount: 0, cgstAmount: 0, sgstAmount: 0 });
                    await loadComplianceData();
                    notify('Challan payment record saved.');
                  } catch (err: any) {
                    notify(err?.message || 'Unable to save challan', true);
                  }
                }}
                className="h-9 rounded-lg bg-[#1F86CC] text-white font-semibold hover:bg-[#14689F] cursor-pointer"
              >
                Record Challan
              </button>
            </div>
            {challans.length > 0 && (
              <div className="space-y-1 text-xs">
                {challans.map((c) => (
                  <div key={c.id} className="flex items-center justify-between border-b border-[#E8DFCF]/60 py-1.5">
                    <span>{c.challanDate} ({c.period}) • CPIN: {c.cpin || '-'} • Total: <strong>{formatCurrency(c.totalAmount)}</strong></span>
                    <button type="button" onClick={() => deleteGstChallan(c.id).then(loadComplianceData)} className="text-[#C23B3B] hover:underline flex items-center gap-1 cursor-pointer"><Trash2 size={12} /> Remove</button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Offline E-Way Bill Preparation */}
          <div className="bg-white rounded-xl border border-[#E8DFCF] p-4 space-y-3">
            <h3 className="font-bold text-sm text-[#12263A] flex items-center gap-1.5"><Truck size={15} className="text-[#E0771A]" /> Offline E-Way Bill Document Preparation (No NIC API)</h3>
            <div className="grid grid-cols-1 sm:grid-cols-6 gap-2 text-xs">
              <select value={ewbForm.invoiceId} onChange={(e) => setEwbForm({ ...ewbForm, invoiceId: e.target.value })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5 sm:col-span-2 bg-white">
                <option value="">-- Select Active Invoice / Challan --</option>
                {eligibleEwbInvoices.map((inv) => (
                  <option key={inv.id} value={inv.id}>{inv.invoiceNumber} — {formatCurrency(inv.grandTotal)} ({inv.date})</option>
                ))}
              </select>
              <select value={ewbForm.transMode} onChange={(e) => setEwbForm({ ...ewbForm, transMode: e.target.value as any })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5 bg-white">
                <option value="Road">Road</option>
                <option value="Rail">Rail</option>
                <option value="Air">Air</option>
                <option value="Ship">Ship</option>
              </select>
              <input placeholder="Vehicle No (MH12AB1234)" value={ewbForm.vehicleNo} onChange={(e) => setEwbForm({ ...ewbForm, vehicleNo: e.target.value.toUpperCase() })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5 font-mono" />
              <input placeholder="From PIN / To PIN (400001)" value={ewbForm.toPinCode} onChange={(e) => setEwbForm({ ...ewbForm, toPinCode: e.target.value })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5 font-mono" />
              <button
                type="button"
                onClick={async () => {
                  try {
                    if (!ewbForm.invoiceId) return notify('Select an invoice or challan first.', true);
                    await saveEwayBillPrep(ewbForm);
                    await loadComplianceData();
                    notify('Offline E-Way Bill JSON prepared (ready for manual NIC portal upload).');
                  } catch (err: any) {
                    notify(err?.message || 'Unable to prepare E-Way Bill', true);
                  }
                }}
                className="h-9 rounded-lg bg-[#E0771A] text-white font-semibold hover:bg-[#B85D0F] cursor-pointer"
              >
                Prepare EWB
              </button>
            </div>
            {ewayPreps.length > 0 && (
              <div className="space-y-1.5 text-xs">
                {ewayPreps.map((e) => (
                  <div key={e.id} className="flex flex-wrap items-center justify-between gap-2 border border-[#E8DFCF] rounded-lg p-2.5 bg-[#FFFBF3]">
                    <div>
                      <span className="font-bold text-[#12263A]">{e.invoiceNumber}</span> ({formatCurrency(e.consignmentValue)}) • {e.transMode} • {e.vehicleNo || e.transDocNo || 'No Vehicle'}
                      {e.validationErrors.length > 0 && (
                        <div className="text-[#C23B3B] text-[11px] mt-0.5">Missing/Invalid: {e.validationErrors.join('; ')}</div>
                      )}
                    </div>
                    <button type="button" onClick={() => downloadEwayBillJsonFile(e.id, e.invoiceNumber)} className="px-3 py-1 rounded bg-[#1F86CC] text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer">
                      <Download size={12} /> NIC Offline JSON
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 7. HSN/SAC MASTER, RATE MASTER & OFFLINE GSTIN CHECK */}
      {subTab === 'masters_rates' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Offline GSTIN Checksum Validator */}
            <div className="bg-white rounded-xl border border-[#E8DFCF] p-4 space-y-3">
              <h3 className="font-bold text-sm text-[#12263A]">Offline GSTIN Format & Mod-36 Checksum Validator</h3>
              <p className="text-[11px] text-[#3E5368]">Validates 15-character structure, state prefix (37 states/UTs + 97), PAN extract, and Luhn check digit offline (never calls GSTN API).</p>
              <div className="flex gap-2">
                <input
                  value={gstinCheckInput}
                  onChange={(e) => setGstinCheckInput(e.target.value.toUpperCase())}
                  placeholder="Enter 15-digit GSTIN (e.g. 27AAACA1234F1ZV)"
                  maxLength={15}
                  className="flex-1 h-9 border border-[#E8DFCF] rounded-lg px-3 text-xs font-mono uppercase"
                />
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const res = await validateGstinViaApi(gstinCheckInput, true);
                      setGstinCheckResult(res);
                    } catch {
                      setGstinCheckResult(validateGstinDetails(gstinCheckInput, { required: true, strictChecksum: true }));
                    }
                  }}
                  className="px-4 h-9 rounded-lg bg-[#1F86CC] text-white text-xs font-semibold cursor-pointer"
                >
                  Check Offline
                </button>
              </div>
              {gstinCheckResult && (
                <div className={`p-3 rounded-lg text-xs border ${gstinCheckResult.valid ? 'bg-[#E6F6EE] border-[#1E8E5A]/30 text-[#1E8E5A]' : 'bg-[#FDECEC] border-[#C23B3B]/30 text-[#C23B3B]'}`}>
                  {gstinCheckResult.valid
                    ? `Format & Mod-36 Checksum Valid — State: ${gstinCheckResult.stateCode} (${gstinCheckResult.stateName}) • PAN: ${gstinCheckResult.pan}`
                    : `${gstinCheckResult.error || 'Invalid GSTIN'} ${gstinCheckResult.expectedCheckDigit ? `(Expected check digit: ${gstinCheckResult.expectedCheckDigit})` : ''}`}
                </div>
              )}
            </div>

            {/* HSN / SAC Master Search (22,616 DB Records) */}
            <div className="bg-white rounded-xl border border-[#E8DFCF] p-4 space-y-3">
              <h3 className="font-bold text-sm text-[#12263A]">HSN (21,935) & SAC (681) Authoritative Master Search</h3>
              <div className="flex gap-2">
                <select value={masterType} onChange={(e) => setMasterType(e.target.value as any)} className="h-9 border border-[#E8DFCF] rounded-lg px-2 text-xs bg-white">
                  <option value="HSN">HSN Goods</option>
                  <option value="SAC">SAC Services</option>
                </select>
                <input
                  value={masterQuery}
                  onChange={(e) => setMasterQuery(e.target.value)}
                  placeholder="Search code (e.g. 84807900) or description..."
                  className="flex-1 h-9 border border-[#E8DFCF] rounded-lg px-3 text-xs"
                />
                <button
                  type="button"
                  onClick={async () => {
                    const res = await searchHsnViaBackend({ q: masterQuery, type: masterType, limit: 15 });
                    setMasterResults(
                      (res.results || []).map((r) => ({ code: r.code, description: r.description || '' }))
                    );
                  }}
                  className="px-4 h-9 rounded-lg bg-[#E0771A] text-white text-xs font-semibold cursor-pointer"
                >
                  Search
                </button>
              </div>
              {masterResults.length > 0 && (
                <div className="max-h-40 overflow-y-auto divide-y divide-[#E8DFCF]/60 text-xs">
                  {masterResults.map((r) => (
                    <div key={r.code} className="py-1.5 flex gap-2">
                      <span className="font-mono font-bold text-[#1F86CC] shrink-0">{r.code}</span>
                      <span className="text-[#3E5368]">{r.description}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* GST Rate Master + Override */}
          <div className="bg-white rounded-xl border border-[#E8DFCF] p-4 space-y-3">
            <h3 className="font-bold text-sm text-[#12263A]">GST Rate Master (System Slabs + Effective-Dated Business Overrides)</h3>
            <div className="grid grid-cols-1 sm:grid-cols-5 gap-2 text-xs">
              <input placeholder="Rule Name (e.g. Footwear 12%)" value={rateForm.rateName} onChange={(e) => setRateForm({ ...rateForm, rateName: e.target.value })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5" />
              <input type="number" step="0.05" placeholder="GST %" value={rateForm.gstRate} onChange={(e) => setRateForm({ ...rateForm, gstRate: Number(e.target.value) })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5" />
              <input placeholder="HSN/SAC Code (Opt)" value={rateForm.applicableHsnSac} onChange={(e) => setRateForm({ ...rateForm, applicableHsnSac: e.target.value })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5 font-mono" />
              <input type="date" value={rateForm.effectiveFrom} onChange={(e) => setRateForm({ ...rateForm, effectiveFrom: e.target.value })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5" />
              <button
                type="button"
                onClick={async () => {
                  try {
                    await saveGstRateOverride(rateForm);
                    setRateForm({ ...rateForm, rateName: '', applicableHsnSac: '' });
                    await loadComplianceData();
                    notify('Effective-dated GST rate override saved.');
                  } catch (err: any) {
                    notify(err?.message || 'Unable to save GST rate', true);
                  }
                }}
                className="h-9 rounded-lg bg-[#1F86CC] text-white font-semibold cursor-pointer"
              >
                Save Rate Override
              </button>
            </div>
            <div className="max-h-52 overflow-y-auto border border-[#E8DFCF] rounded-lg">
              <table className="w-full text-xs text-left">
                <thead className="bg-[#FFFBF3] text-[#3E5368] border-b border-[#E8DFCF]">
                  <tr><th className="p-2">Rate Name</th><th className="p-2 text-right">GST %</th><th className="p-2">HSN/SAC Scope</th><th className="p-2">Effective From</th><th className="p-2">Origin</th></tr>
                </thead>
                <tbody className="divide-y divide-[#E8DFCF]/60">
                  {rates.map((r) => (
                    <tr key={r.id}>
                      <td className="p-2 font-semibold">{r.rateName}</td>
                      <td className="p-2 text-right font-mono">{r.gstRate}%</td>
                      <td className="p-2 font-mono">{r.applicableHsnSac || 'All Codes'}</td>
                      <td className="p-2">{r.effectiveFrom}</td>
                      <td className="p-2">{r.isSystem ? 'System Default' : 'Business Override'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <details className="text-xs text-[#3E5368]">
              <summary className="cursor-pointer font-semibold text-[#12263A]">View All {GST_STATE_CODES.length} GST State / UT Codes (UTGST Flagged)</summary>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 mt-2">
                {GST_STATE_CODES.map((s) => (
                  <div key={s.code} className="p-1.5 bg-[#FFFBF3] rounded border border-[#E8DFCF]">
                    <strong className="font-mono">{s.code}</strong> - {s.name} {s.isUtgstTerritory ? '(UTGST)' : ''}
                  </div>
                ))}
              </div>
            </details>
          </div>
        </div>
      )}
    </div>
  );
}
