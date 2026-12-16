import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Building2,
  CheckCircle2,
  Download,
  Edit3,
  Eye,
  FileCheck2,
  FileSpreadsheet,
  FileText,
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
import type { Account, BusinessProfile, Expense, Invoice, JournalEntry, Party } from '../../types';
import { formatCurrency } from '../../utils/formatters';
import { round2 } from '../../utils/decimal';
import LucidTabBar from '../../components/shared/LucidTabBar';
import { buildGstr1OfflineJson, buildGstr1Report } from '../../services/gst/gstr1Engine';
import { buildGstr3bOfflineJson, buildGstr3bReport } from '../../services/gst/gstr3bEngine';
import {
  buildGstr4Report,
  buildGstr9Report,
  buildGstr9cReport,
} from '../../services/gst/gstrAnnualAndCompEngine';
import { GST_STATE_CODES } from '../../services/gst/gstConstants';
import { SYSTEM_DEFAULT_GST_RATES, type GstRateRecord } from '../../services/gst/gstRateService';
import { reconcileGstLedgersWithJournals } from '../../services/gst/gstSetOffService';
import { generateDefaultAccounts } from '../../services/accounting/chartOfAccounts';
import {
  buildGstRegisterRows,
  type GstRegisterType,
} from '../../utils/gstDocumentFilter';
import {
  hasPermission,
} from '../../services/auth/rbacService';
import type { BusinessRole } from '../../types/workspace';
import {
  deleteBusinessGstRegistration,
  deleteBusinessLut,
  deleteEwayBillPrep,
  deleteGstChallan,
  downloadEwayBillFile,
  downloadGstr2bReconFile,
  downloadGstRegisterFile,
  downloadGstReturnFile,
  fetchGstMasterRates,
  getGstr2bBatchDetail,
  importGstr2bFile,
  listBusinessGstRegistrations,
  listBusinessLuts,
  listEwayBillPreps,
  listGstChallans,
  listGstr2bBatches,
  listGstReturnDrafts,
  resolveGstr2bMatch,
  saveBusinessGstRegistration,
  saveBusinessLut,
  saveEwayBillPrep,
  saveGstChallan,
  saveGstRateOverride,
  saveGstReturnDraft,
  transitionGstReturnStatus,
  validateGstinViaApi,
  type BusinessGstRegistrationDTO,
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
  journalEntries?: JournalEntry[];
  accounts?: Account[];
  userRole?: BusinessRole | string | null;
  dateFrom?: string;
  dateTo?: string;
}

type GstSubTab =
  | 'overview'
  | 'gstr1'
  | 'gstr3b'
  | 'gstr2b'
  | 'registers'
  | 'gstr4_9'
  | 'eway_challan'
  | 'masters_rates';

type Gstr1SectionKey =
  | 'b2b'
  | 'b2cl'
  | 'b2cs'
  | 'cdnr'
  | 'cdnur'
  | 'exp'
  | 'sez'
  | 'nilExemptNonGst'
  | 'hsn'
  | 'docIssued';

const TAB_ITEMS = [
  { id: 'overview', label: 'GST Dashboard & Set-Off', icon: <ShieldCheck size={14} /> },
  { id: 'gstr1', label: 'GSTR-1 Preparation', icon: <FileSpreadsheet size={14} /> },
  { id: 'gstr3b', label: 'GSTR-3B & ITC Credit', icon: <Layers size={14} /> },
  { id: 'gstr2b', label: 'GSTR-2B Import & Recon', icon: <Upload size={14} /> },
  { id: 'registers', label: 'GST Registers', icon: <BookOpen size={14} /> },
  { id: 'gstr4_9', label: 'GSTR-4 & GSTR-9/9C', icon: <FileCheck2 size={14} /> },
  { id: 'eway_challan', label: 'Registrations, LUT, Challan & EWB', icon: <Truck size={14} /> },
  { id: 'masters_rates', label: 'HSN/SAC, Rates & GSTIN Check', icon: <Search size={14} /> },
];

const REGISTER_OPTIONS: Array<{ value: GstRegisterType; label: string }> = [
  { value: 'sales', label: 'Sales Register' },
  { value: 'purchase', label: 'Purchase Register' },
  { value: 'output_gst', label: 'Output GST Register' },
  { value: 'input_itc', label: 'Input Tax Credit (ITC) Register' },
  { value: 'credit_note', label: 'Credit Note Register' },
  { value: 'debit_note', label: 'Debit Note Register' },
  { value: 'rcm', label: 'Reverse Charge (RCM) Register' },
  { value: 'hsn_summary', label: 'HSN / SAC Summary Register' },
  { value: 'exempt_nil_nongst', label: 'Exempt / Nil / Non-GST Register' },
  { value: 'expenses', label: 'GST Expense Register' },
];

function getDynamicFyOptions(): string[] {
  const now = new Date();
  const yr = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
  const list: string[] = [];
  for (let y = yr - 3; y <= yr + 1; y++) {
    list.push(`${y}-${String((y + 1) % 100).padStart(2, '0')}`);
  }
  return list;
}

export default function GstWorkbenchView({
  businessProfile = { name: 'Business', state: 'Maharashtra', gstin: '' },
  invoices,
  expenses,
  parties,
  journalEntries = [],
  accounts = [],
  userRole = 'owner',
  dateFrom: propDateFrom,
  dateTo: propDateTo,
}: GstWorkbenchViewProps) {
  const fyOptions = useMemo(() => getDynamicFyOptions(), []);
  const defaultFy = useMemo(() => {
    const now = new Date();
    const y = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
    return `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
  }, []);

  const canEditGst = hasPermission(userRole, 'edit', 'accounting');
  const canExportGst = hasPermission(userRole, 'export', 'reports');
  const canPrepareEwb =
    canEditGst ||
    hasPermission(userRole, 'edit', 'sales') ||
    hasPermission(userRole, 'edit', 'purchases');

  const [subTab, setSubTab] = useState<GstSubTab>('overview');
  const [periodMonth, setPeriodMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [financialYear, setFinancialYear] = useState(defaultFy);
  const [selectedGstin, setSelectedGstin] = useState('');

  // Persisted cloud compliance state
  const [registrations, setRegistrations] = useState<BusinessGstRegistrationDTO[]>([]);
  const [luts, setLuts] = useState<GstLutRecordDTO[]>([]);
  const [challans, setChallans] = useState<GstChallanRecordDTO[]>([]);
  const [ewayPreps, setEwayPreps] = useState<EwayBillPrepDTO[]>([]);
  const [returnDrafts, setReturnDrafts] = useState<any[]>([]);
  const [inspectedDraft, setInspectedDraft] = useState<any | null>(null);
  const [reconBatches, setReconBatches] = useState<any[]>([]);
  const [rates, setRates] = useState<GstRateRecord[]>([...SYSTEM_DEFAULT_GST_RATES]);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [errorNotice, setErrorNotice] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState(false);

  // Rule 88A Opening ITC carry-forward (all 5 tax heads)
  const [openingIgstItc, setOpeningIgstItc] = useState(0);
  const [openingCgstItc, setOpeningCgstItc] = useState(0);
  const [openingSgstItc, setOpeningSgstItc] = useState(0);
  const [openingUtgstItc, setOpeningUtgstItc] = useState(0);
  const [openingCessItc, setOpeningCessItc] = useState(0);

  // GSTR-1 Section Drilldown
  const [gstr1Section, setGstr1Section] = useState<Gstr1SectionKey>('b2b');

  // GST Registers state
  const [registerType, setRegisterType] = useState<GstRegisterType>('sales');
  const [registerDateFrom, setRegisterDateFrom] = useState('');
  const [registerDateTo, setRegisterDateTo] = useState('');

  // GSTR-2B interactive reconciliation
  const [activeBatchId, setActiveBatchId] = useState<string | null>(null);
  const [g2bResult, setG2bResult] = useState<any | null>(null);
  const [g2bFilter, setG2bFilter] = useState<string>('all');
  const [g2bPendingPayload, setG2bPendingPayload] = useState<{ fileName: string; base64?: string; text?: string } | null>(null);
  const [matchEdits, setMatchEdits] = useState<Record<string, { status: string; itcClaimDecision: string; bookDocRef: string; decisionNotes: string }>>({});

  // Multi-GSTIN Registration Form
  const [regForm, setRegForm] = useState({
    id: '',
    gstin: '',
    legalName: '',
    tradeName: '',
    registrationType: 'regular' as BusinessGstRegistrationDTO['registrationType'],
    isPrimary: false,
    notes: '',
  });

  // LUT Form (with Edit support)
  const [lutForm, setLutForm] = useState({
    id: '',
    lutNumber: '',
    financialYear: defaultFy,
    filingDate: '',
    validFrom: `${defaultFy.slice(0, 4)}-04-01`,
    validTo: `${Number(defaultFy.slice(0, 4)) + 1}-03-31`,
    arnNumber: '',
    registrationGstin: '',
    notes: '',
  });

  // Challan Form (all 8 heads + edit)
  const [challanForm, setChallanForm] = useState({
    id: '',
    challanDate: new Date().toISOString().slice(0, 10),
    cpin: '',
    cin: '',
    bankName: '',
    paymentMode: 'Bank',
    igstAmount: 0,
    cgstAmount: 0,
    sgstAmount: 0,
    utgstAmount: 0,
    cessAmount: 0,
    interestAmount: 0,
    lateFeeAmount: 0,
    penaltyAmount: 0,
    status: 'recorded' as 'recorded' | 'verified_by_user',
    postJournalEntry: false,
    registrationGstin: '',
    notes: '',
  });

  // Complete Offline E-Way Bill Form
  const [ewbForm, setEwbForm] = useState({
    id: '',
    invoiceId: '',
    transMode: 'Road' as 'Road' | 'Rail' | 'Air' | 'Ship',
    vehicleType: 'Regular' as 'Regular' | 'ODC',
    vehicleNo: '',
    transporterId: '',
    transporterName: '',
    transDocNo: '',
    transDocDate: '',
    approxDistanceKm: 50,
    fromPinCode: '400001',
    toPinCode: '411001',
    fromPlace: '',
    toPlace: '',
    externalEwbNumber: '',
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

  const effectiveProfile = useMemo<Partial<BusinessProfile>>(() => {
    if (!selectedGstin) return businessProfile;
    const reg = registrations.find((r) => r.gstin === selectedGstin);
    if (!reg) return businessProfile;
    return {
      ...businessProfile,
      gstin: reg.gstin,
      state: reg.stateName || businessProfile.state,
      stateCode: reg.stateCode || businessProfile.stateCode,
      gstRegime:
        reg.registrationType === 'composition'
          ? 'composition'
          : businessProfile.gstRegime || 'regular',
      isComposition:
        reg.registrationType === 'composition' || businessProfile.isComposition,
    };
  }, [businessProfile, registrations, selectedGstin]);

  const loadComplianceData = async () => {
    try {
      const [regRes, lutRes, chlRes, ewbRes, draftRes, batchRes, rateRes] = await Promise.allSettled([
        listBusinessGstRegistrations(),
        listBusinessLuts(),
        listGstChallans(),
        listEwayBillPreps(),
        listGstReturnDrafts(),
        listGstr2bBatches(),
        fetchGstMasterRates(),
      ]);
      if (regRes.status === 'fulfilled') setRegistrations(regRes.value);
      if (lutRes.status === 'fulfilled') setLuts(lutRes.value);
      if (chlRes.status === 'fulfilled') setChallans(chlRes.value);
      if (ewbRes.status === 'fulfilled') setEwayPreps(ewbRes.value);
      if (draftRes.status === 'fulfilled') setReturnDrafts(draftRes.value);
      if (batchRes.status === 'fulfilled') setReconBatches(batchRes.value);
      if (rateRes.status === 'fulfilled' && rateRes.value.length > 0) setRates(rateRes.value);
    } catch {
      // keep client preview operational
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
        profile: effectiveProfile,
        invoices,
        parties,
        filter: periodFilter,
      }),
    [effectiveProfile, invoices, parties, periodFilter]
  );

  // Fix: properly filter challans by dateFrom..dateTo when active, otherwise period YYYY-MM
  const periodChallans = useMemo(
    () =>
      challans.filter((c) => {
        if (selectedGstin && c.registrationGstin && c.registrationGstin !== selectedGstin) {
          return false;
        }
        if (propDateFrom && propDateTo) {
          return c.challanDate >= propDateFrom && c.challanDate <= propDateTo;
        }
        if (propDateFrom) return c.challanDate >= propDateFrom;
        if (propDateTo) return c.challanDate <= propDateTo;
        return !periodMonth || c.period === periodMonth;
      }),
    [challans, periodMonth, propDateFrom, propDateTo, selectedGstin]
  );

  const gstr3b = useMemo(
    () =>
      buildGstr3bReport({
        profile: effectiveProfile,
        invoices,
        expenses,
        parties,
        filter: periodFilter,
        openingCreditLedger: {
          igst: openingIgstItc,
          cgst: openingCgstItc,
          sgst: openingSgstItc,
          utgst: openingUtgstItc,
          cess: openingCessItc,
        },
        challansPaid: {
          igst: periodChallans.reduce((s, c) => s + c.igstAmount, 0),
          cgst: periodChallans.reduce((s, c) => s + c.cgstAmount, 0),
          sgst: periodChallans.reduce((s, c) => s + c.sgstAmount, 0),
          utgst: periodChallans.reduce((s, c) => s + c.utgstAmount, 0),
          cess: periodChallans.reduce((s, c) => s + c.cessAmount, 0),
        },
      }),
    [
      effectiveProfile,
      invoices,
      expenses,
      parties,
      periodFilter,
      openingIgstItc,
      openingCgstItc,
      openingSgstItc,
      openingUtgstItc,
      openingCessItc,
      periodChallans,
    ]
  );

  const booksRecon = useMemo(() => {
    const activeAccounts = accounts.length > 0 ? accounts : generateDefaultAccounts();
    return reconcileGstLedgersWithJournals({
      accounts: activeAccounts,
      journalEntries,
      outputSummary: {
        cgst: gstr3b.table31.outwardTaxableOtherThanZeroNil.cgst + gstr3b.table31.inwardReverseCharge.cgst,
        sgst: gstr3b.table31.outwardTaxableOtherThanZeroNil.sgst + gstr3b.table31.inwardReverseCharge.sgst,
        utgst: gstr3b.table31.outwardTaxableOtherThanZeroNil.utgst + gstr3b.table31.inwardReverseCharge.utgst,
        igst:
          gstr3b.table31.outwardTaxableOtherThanZeroNil.igst +
          gstr3b.table31.outwardZeroRated.igst +
          gstr3b.table31.inwardReverseCharge.igst,
        cess:
          gstr3b.table31.outwardTaxableOtherThanZeroNil.cess +
          gstr3b.table31.outwardZeroRated.cess +
          gstr3b.table31.inwardReverseCharge.cess,
      },
      inputSummary: gstr3b.table4.netItcAvailable,
      dateFrom: propDateFrom || gstr3b.dateFrom,
      dateTo: propDateTo || gstr3b.dateTo,
    });
  }, [accounts, journalEntries, gstr3b, propDateFrom, propDateTo]);

  const gstr4 = useMemo(
    () =>
      buildGstr4Report({
        profile: effectiveProfile,
        invoices,
        expenses,
        financialYear,
      }),
    [effectiveProfile, invoices, expenses, financialYear]
  );

  const gstr9 = useMemo(
    () =>
      buildGstr9Report({
        profile: effectiveProfile,
        invoices,
        expenses,
        parties,
        accounts: accounts.length > 0 ? accounts : generateDefaultAccounts(),
        journalEntries,
        financialYear,
        challansTotalPaid: challans.reduce((s, c) => s + c.totalAmount, 0),
      }),
    [effectiveProfile, invoices, expenses, parties, accounts, journalEntries, financialYear, challans]
  );

  const gstr9c = useMemo(
    () =>
      buildGstr9cReport({
        profile: effectiveProfile,
        invoices,
        expenses,
        parties,
        accounts: accounts.length > 0 ? accounts : generateDefaultAccounts(),
        journalEntries,
        financialYear,
        challansTotalPaid: challans.reduce((s, c) => s + c.totalAmount, 0),
      }),
    [effectiveProfile, invoices, expenses, parties, accounts, journalEntries, financialYear, challans]
  );

  const registerRows = useMemo(
    () =>
      buildGstRegisterRows({
        registerType,
        invoices,
        expenses,
        parties,
        dateFrom: registerDateFrom || propDateFrom || undefined,
        dateTo: registerDateTo || propDateTo || undefined,
      }),
    [registerType, invoices, expenses, parties, registerDateFrom, registerDateTo, propDateFrom, propDateTo]
  );

  const registerTotals = useMemo(
    () => ({
      count: registerRows.length,
      taxable: round2(registerRows.reduce((s, r) => s + r.taxableAmount, 0)),
      cgst: round2(registerRows.reduce((s, r) => s + r.cgst, 0)),
      sgst: round2(registerRows.reduce((s, r) => s + r.sgst, 0)),
      utgst: round2(registerRows.reduce((s, r) => s + r.utgst, 0)),
      igst: round2(registerRows.reduce((s, r) => s + r.igst, 0)),
      cess: round2(registerRows.reduce((s, r) => s + r.cess, 0)),
      gstTotal: round2(registerRows.reduce((s, r) => s + r.gstTotal, 0)),
      grandTotal: round2(registerRows.reduce((s, r) => s + r.grandTotal, 0)),
    }),
    [registerRows]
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
    }, 5500);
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
    returnType: 'GSTR1' | 'GSTR3B' | 'GSTR4' | 'GSTR9' | 'GSTR9C',
    format: 'json' | 'xlsx' | 'csv' | 'pdf'
  ) => {
    if (!canExportGst) return notify('Your role cannot export GST compliance files.', true);
    setBusyAction(true);
    try {
      await downloadGstReturnFile({
        returnType,
        format,
        period: propDateFrom || propDateTo ? undefined : periodMonth,
        dateFrom: propDateFrom || undefined,
        dateTo: propDateTo || undefined,
        financialYear,
        registrationGstin: selectedGstin || undefined,
      });
      notify(`Downloaded ${returnType} (${format.toUpperCase()}) offline preparation file.`);
    } catch (err: any) {
      if (format === 'json') {
        const json =
          returnType === 'GSTR1'
            ? buildGstr1OfflineJson(gstr1)
            : returnType === 'GSTR3B'
              ? buildGstr3bOfflineJson(gstr3b)
              : returnType === 'GSTR4'
                ? gstr4
                : returnType === 'GSTR9C'
                  ? gstr9c
                  : gstr9;
        triggerLocalJsonDownload(`${returnType}_${periodMonth}_OfflinePrep.json`, json);
        notify(`Downloaded ${returnType} JSON locally (offline preparation mode).`);
      } else if (format === 'csv') {
        const rows =
          returnType === 'GSTR1'
            ? gstr1.b2b
            : returnType === 'GSTR3B'
              ? gstr3b.table32
              : [gstr9.table4OutwardTaxable];
        downloadCSV(
          convertToCSV(rows.length ? rows : [{ Period: periodMonth, Taxable: gstr1.totals.totalTaxableValue }]),
          `${returnType}_${periodMonth}.csv`
        );
      } else {
        notify(err?.message || `Unable to export ${returnType} (${format.toUpperCase()})`, true);
      }
    } finally {
      setBusyAction(false);
    }
  };

  const handleSaveDraft = async (
    returnType: 'GSTR1' | 'GSTR3B' | 'GSTR4' | 'GSTR9' | 'GSTR9C',
    status: 'draft' | 'reviewed' = 'draft'
  ) => {
    if (!canEditGst) return notify('Your role does not have permission to save GST return drafts.', true);
    setBusyAction(true);
    try {
      await saveGstReturnDraft({
        returnType,
        periodKey:
          returnType === 'GSTR4' || returnType === 'GSTR9' || returnType === 'GSTR9C'
            ? financialYear
            : periodMonth,
        financialYear,
        dateFrom: propDateFrom || gstr1.dateFrom,
        dateTo: propDateTo || gstr1.dateTo,
        registrationGstin: selectedGstin || undefined,
        status,
      });
      await loadComplianceData();
      notify(`${returnType} offline ${status} snapshot saved to workspace.`);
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
      setActiveBatchId(null);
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
      setActiveBatchId(res?.batch?.id || null);
      setG2bPendingPayload(null);
      await loadComplianceData();
      notify('GSTR-2B batch committed and persisted for audit.');
    } catch (err: any) {
      notify(err?.message || 'Unable to commit GSTR-2B batch.', true);
    } finally {
      setBusyAction(false);
    }
  };

  const handleLoadGstr2bBatch = async (batchId: string) => {
    setBusyAction(true);
    try {
      const batch = await getGstr2bBatchDetail(batchId);
      setActiveBatchId(batch.id);
      setG2bPendingPayload(null);
      const matches = batch.matches || [];
      setG2bResult({
        previewOnly: false,
        batch,
        reconciliation: {
          summary: {
            matched: batch.matchedCount,
            partiallyMatched: batch.partialCount,
            mismatched: batch.mismatchedCount,
            missingInBooks: batch.missingInBooksCount,
            missingIn2b: batch.missingIn2bCount,
            duplicate: batch.duplicateCount,
            varianceAmount: round2(matches.reduce((s: number, m: any) => s + Math.abs(m.taxDifference || 0), 0)),
          },
          matches,
        },
      });
      notify(`Loaded GSTR-2B batch ${batch.fileName} (${batch.period}).`);
    } catch (err: any) {
      notify(err?.message || 'Unable to load batch details.', true);
    } finally {
      setBusyAction(false);
    }
  };

  const eligibleEwbInvoices = useMemo(
    () =>
      invoices.filter(
        (i) =>
          !i.deleted &&
          i.status === 'Active' &&
          (i.type === 'Tax Invoice' ||
            i.type === 'Delivery Challan' ||
            i.type === 'Purchase Invoice' ||
            i.type === 'Export Invoice' ||
            i.type === 'SEZ Invoice')
      ),
    [invoices]
  );

  const bookPurchaseOptions = useMemo(
    () => [
      ...invoices
        .filter((i) => !i.deleted && i.status === 'Active' && String(i.type).toLowerCase().includes('purchase'))
        .map((i) => ({ key: `inv:${i.id}`, label: `Bill ${i.invoiceNumber} (${i.date}) • ₹${i.grandTotal}` })),
      ...expenses
        .filter((e) => Number(e.gstAmount || 0) > 0)
        .map((e) => ({ key: `exp:${e.id}`, label: `Exp ${e.category} (${e.date}) • ₹${e.amount}` })),
    ],
    [invoices, expenses]
  );

  const filteredG2bMatches = useMemo(() => {
    const all: any[] = g2bResult?.reconciliation?.matches || [];
    if (g2bFilter === 'all') return all;
    if (g2bFilter === 'exceptions') {
      return all.filter((m) => m.status !== 'matched');
    }
    return all.filter((m) => m.status === g2bFilter);
  }, [g2bResult, g2bFilter]);

  return (
    <div className="space-y-4">
      {/* Honest Zero-Gov-API Boundary Banner */}
      <div className="rounded-xl border border-[#3BA0E6]/35 bg-[#EAF5FD]/60 px-4 py-3 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 text-xs text-[#12263A]">
          <Info size={16} className="text-[#1F86CC] shrink-0 mt-0.5" />
          <div>
            <span className="font-bold">Offline GST Documentation & Return Preparation Mode:</span>{' '}
            All returns (GSTR-1, GSTR-3B, GSTR-4, GSTR-9/9C), GSTR-2B reconciliations, 9 GST Registers, Challans, LUTs, and NIC E-Way Bill files are prepared strictly inside Bazaar-Guru. Download generated JSON/Excel/CSV/PDF files and upload them to your portal manually. Zero external government API calls.
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0 text-xs">
          {registrations.length > 0 && (
            <select
              aria-label="Filter GSTIN Registration"
              value={selectedGstin}
              onChange={(e) => setSelectedGstin(e.target.value)}
              className="h-8 rounded-lg border border-[#E8DFCF] bg-white px-2 text-xs font-mono text-[#12263A]"
            >
              <option value="">Primary GSTIN ({businessProfile.gstin || 'Unregistered'})</option>
              {registrations.map((r) => (
                <option key={r.id} value={r.gstin}>
                  {r.gstin} ({r.stateName})
                </option>
              ))}
            </select>
          )}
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
            {fyOptions.map((fy) => (
              <option key={fy} value={fy}>
                FY {fy}
              </option>
            ))}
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
              <p className="text-[11px] font-semibold text-[#3E5368]">GSTR-1 vs GSTR-3B & Books Cross-Check</p>
              <h3 className={`text-base font-bold mt-1 ${gstr3b.crossCheckWithGstr1.aligned ? 'text-[#1E8E5A]' : 'text-[#C23B3B]'}`}>
                {gstr3b.crossCheckWithGstr1.aligned ? 'Aligned (Variance ₹0.00)' : `Variance: ${formatCurrency(gstr3b.crossCheckWithGstr1.taxDifference)}`}
              </h3>
              <p className="text-[11px] text-[#3E5368] mt-1">
                Docs: {gstr1.totals.documentCount} | Issues: {gstr1.validationIssues.length} | Books Output Var: {formatCurrency(booksRecon.outputVariance)}
              </p>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-[#E8DFCF] p-4 shadow-2xs space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#E8DFCF] pb-2.5">
              <h3 className="font-bold text-sm text-[#12263A]">Rule 88A Tax Set-Off & Electronic Credit Carry-Forward</h3>
              <div className="flex flex-wrap gap-2 text-xs">
                <label className="flex items-center gap-1">Opening IGST:<input type="number" min="0" value={openingIgstItc || ''} onChange={(e) => setOpeningIgstItc(Math.max(0, Number(e.target.value) || 0))} className="w-20 h-7 border border-[#E8DFCF] rounded px-1.5" /></label>
                <label className="flex items-center gap-1">CGST:<input type="number" min="0" value={openingCgstItc || ''} onChange={(e) => setOpeningCgstItc(Math.max(0, Number(e.target.value) || 0))} className="w-20 h-7 border border-[#E8DFCF] rounded px-1.5" /></label>
                <label className="flex items-center gap-1">SGST:<input type="number" min="0" value={openingSgstItc || ''} onChange={(e) => setOpeningSgstItc(Math.max(0, Number(e.target.value) || 0))} className="w-20 h-7 border border-[#E8DFCF] rounded px-1.5" /></label>
                <label className="flex items-center gap-1">UTGST:<input type="number" min="0" value={openingUtgstItc || ''} onChange={(e) => setOpeningUtgstItc(Math.max(0, Number(e.target.value) || 0))} className="w-20 h-7 border border-[#E8DFCF] rounded px-1.5" /></label>
                <label className="flex items-center gap-1">Cess:<input type="number" min="0" value={openingCessItc || ''} onChange={(e) => setOpeningCessItc(Math.max(0, Number(e.target.value) || 0))} className="w-20 h-7 border border-[#E8DFCF] rounded px-1.5" /></label>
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

          <div className="bg-white rounded-xl border border-[#E8DFCF] p-4 shadow-2xs text-xs space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-bold text-[#12263A]">Accounting Ledger vs GST Return Reconciliation (22xx / 15xx Accounts)</span>
              <span className={`font-bold px-2 py-0.5 rounded ${booksRecon.isReconciled ? 'bg-[#E6F6EE] text-[#1E8E5A]' : 'bg-amber-50 text-amber-800'}`}>
                {booksRecon.isReconciled ? 'Books Reconciled' : `Variance Detected`}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-[#3E5368]">
              <div>Summary Output: <strong className="text-[#12263A]">{formatCurrency(gstr3b.table6.totals.outputTotal)}</strong></div>
              <div>Posted Journal Output: <strong className="text-[#12263A]">{formatCurrency(booksRecon.outputTaxPerJournals.total)}</strong></div>
              <div>Summary Net ITC: <strong className="text-[#12263A]">{formatCurrency(gstr3b.table6.totals.availableItcTotal)}</strong></div>
              <div>Posted Journal Input: <strong className="text-[#12263A]">{formatCurrency(booksRecon.inputItcPerJournals.total)}</strong></div>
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
              {canEditGst && (
                <>
                  <button type="button" disabled={busyAction} onClick={() => handleSaveDraft('GSTR1', 'draft')} className="px-3 py-1.5 rounded-lg border border-[#E8DFCF] bg-[#FFFBF3] text-xs font-semibold text-[#12263A] hover:bg-[#EAF5FD] cursor-pointer">
                    Save Draft
                  </button>
                  <button type="button" disabled={busyAction} onClick={() => handleSaveDraft('GSTR1', 'reviewed')} className="px-3 py-1.5 rounded-lg border border-[#1E8E5A]/30 bg-[#E6F6EE] text-xs font-semibold text-[#1E8E5A] hover:bg-[#d5f0e3] cursor-pointer">
                    Mark Reviewed
                  </button>
                </>
              )}
              {canExportGst && (
                <>
                  <button type="button" disabled={busyAction} onClick={() => handleBackendExport('GSTR1', 'json')} className="px-3 py-1.5 rounded-lg bg-[#E0771A] text-white text-xs font-semibold hover:bg-[#B85D0F] flex items-center gap-1 cursor-pointer">
                    <Download size={13} /> JSON
                  </button>
                  <button type="button" disabled={busyAction} onClick={() => handleBackendExport('GSTR1', 'xlsx')} className="px-3 py-1.5 rounded-lg bg-[#1F86CC] text-white text-xs font-semibold hover:bg-[#14689F] flex items-center gap-1 cursor-pointer">
                    <FileSpreadsheet size={13} /> Excel
                  </button>
                  <button type="button" disabled={busyAction} onClick={() => handleBackendExport('GSTR1', 'csv')} className="px-3 py-1.5 rounded-lg border border-[#E8DFCF] text-xs font-semibold text-[#3E5368] hover:bg-slate-50 cursor-pointer">
                    CSV
                  </button>
                  <button type="button" disabled={busyAction} onClick={() => handleBackendExport('GSTR1', 'pdf')} className="px-3 py-1.5 rounded-lg border border-[#E8DFCF] text-xs font-semibold text-[#12263A] hover:bg-slate-50 flex items-center gap-1 cursor-pointer">
                    <FileText size={13} /> PDF
                  </button>
                </>
              )}
            </div>
          </div>

          {gstr1.validationIssues.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 space-y-1 text-xs text-amber-900">
              <div className="font-bold flex items-center gap-1.5"><AlertTriangle size={14} /> Pre-Filing Validation Checks ({gstr1.validationIssues.length})</div>
              {gstr1.validationIssues.map((v, i) => (
                <div key={i}>• [{v.severity.toUpperCase()}] {v.invoiceNumber}: {v.message}</div>
              ))}
            </div>
          )}

          {/* Clickable Section Tiles */}
          <div className="grid grid-cols-2 sm:grid-cols-5 lg:grid-cols-10 gap-2 text-xs">
            {(
              [
                ['b2b', 'B2B (4)', gstr1.b2b.length],
                ['b2cl', 'B2CL (5)', gstr1.b2cl.length],
                ['b2cs', 'B2CS (7)', gstr1.b2cs.length],
                ['cdnr', 'CDNR (9B)', gstr1.cdnr.length],
                ['cdnur', 'CDNUR (9B)', gstr1.cdnur.length],
                ['exp', 'Exports (6A)', gstr1.exp.length],
                ['sez', 'SEZ (6B)', gstr1.sez.length],
                ['nilExemptNonGst', 'Nil/Exempt (8)', gstr1.nilExemptNonGst.length],
                ['hsn', 'HSN (12)', gstr1.hsn.length],
                ['docIssued', 'Docs (13)', gstr1.docIssued.length],
              ] as Array<[Gstr1SectionKey, string, number]>
            ).map(([key, lbl, val]) => (
              <button
                key={key}
                type="button"
                onClick={() => setGstr1Section(key)}
                className={`text-left border rounded-lg p-2.5 transition cursor-pointer ${
                  gstr1Section === key
                    ? 'bg-[#EAF5FD] border-[#1F86CC]'
                    : 'bg-white border-[#E8DFCF] hover:bg-[#FFFBF3]'
                }`}
              >
                <div className="text-[10px] text-[#3E5368]">{lbl}</div>
                <div className="text-base font-bold text-[#12263A] tabular-nums">{val}</div>
              </button>
            ))}
          </div>

          {/* Interactive Section Drilldown Table */}
          <div className="bg-white rounded-xl border border-[#E8DFCF] overflow-x-auto">
            <div className="p-3 border-b border-[#E8DFCF] font-bold text-xs text-[#12263A] flex justify-between">
              <span>GSTR-1 Section Preview: {gstr1Section.toUpperCase()}</span>
              <span className="text-[#3E5368] font-normal">Total Rows: {(gstr1[gstr1Section] as any[]).length}</span>
            </div>
            {gstr1Section === 'hsn' ? (
              <table className="w-full text-xs text-left">
                <thead className="bg-[#FFFBF3] text-[#3E5368] border-b border-[#E8DFCF]">
                  <tr>
                    <th className="p-2.5">HSN/SAC</th><th className="p-2.5">UQC</th><th className="p-2.5 text-right">Qty</th>
                    <th className="p-2.5 text-right">Rate</th><th className="p-2.5 text-right">Taxable</th>
                    <th className="p-2.5 text-right">IGST</th><th className="p-2.5 text-right">CGST</th><th className="p-2.5 text-right">SGST/UT</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E8DFCF]/60">
                  {gstr1.hsn.length === 0 ? (
                    <tr><td colSpan={8} className="p-6 text-center text-[#3E5368]">No HSN records in selected period.</td></tr>
                  ) : gstr1.hsn.map((h, i) => (
                    <tr key={i}>
                      <td className="p-2.5 font-mono font-semibold">{h.hsnSacCode}</td>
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
            ) : (
              <table className="w-full text-xs text-left">
                <thead className="bg-[#FFFBF3] text-[#3E5368] border-b border-[#E8DFCF]">
                  <tr>
                    <th className="p-2.5">Doc / Party / Category</th>
                    <th className="p-2.5">GSTIN / PoS</th>
                    <th className="p-2.5">Date</th>
                    <th className="p-2.5 text-right">Taxable</th>
                    <th className="p-2.5 text-right">IGST</th>
                    <th className="p-2.5 text-right">CGST</th>
                    <th className="p-2.5 text-right">SGST/UT</th>
                    <th className="p-2.5 text-right">Invoice Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E8DFCF]/60">
                  {(gstr1[gstr1Section] as any[]).length === 0 ? (
                    <tr><td colSpan={8} className="p-6 text-center text-[#3E5368]">No entries in {gstr1Section.toUpperCase()} for selected period.</td></tr>
                  ) : (gstr1[gstr1Section] as any[]).map((row: any, idx: number) => (
                    <tr key={idx}>
                      <td className="p-2.5 font-semibold text-[#12263A]">
                        {row.invoiceNumber || row.noteNumber || row.natureOfDocument || row.supplyType || '-'}
                        {row.partyName ? ` — ${row.partyName}` : ''}
                      </td>
                      <td className="p-2.5 font-mono">{row.ctin || row.pos || row.posCode || '-'}</td>
                      <td className="p-2.5">{row.invoiceDate || row.noteDate || (row.fromSerial ? `${row.fromSerial}..${row.toSerial}` : '-')}</td>
                      <td className="p-2.5 text-right tabular-nums">{formatCurrency(row.taxableValue ?? row.nilRatedAmount ?? 0)}</td>
                      <td className="p-2.5 text-right tabular-nums">{formatCurrency(row.igst || 0)}</td>
                      <td className="p-2.5 text-right tabular-nums">{formatCurrency(row.cgst || 0)}</td>
                      <td className="p-2.5 text-right tabular-nums">{formatCurrency(round2((row.sgst || 0) + (row.utgst || 0)))}</td>
                      <td className="p-2.5 text-right tabular-nums font-bold">{formatCurrency(row.invoiceValue ?? row.totalCount ?? 0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {returnDrafts.length > 0 && (
            <div className="bg-white rounded-xl border border-[#E8DFCF] p-3 text-xs space-y-2">
              <div className="font-bold text-[#12263A]">Saved Return Drafts, Snapshots & Locks</div>
              {returnDrafts.map((d) => (
                <div key={d.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E8DFCF]/50 pb-1.5">
                  <span>
                    <strong className="font-mono">{d.returnType}</strong> — {d.periodKey} ({d.dateFrom}..{d.dateTo}) —{' '}
                    <span className="uppercase font-bold text-[#1F86CC]">{d.status}</span>
                  </span>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => setInspectedDraft(inspectedDraft?.id === d.id ? null : d)}
                      className="px-2 py-0.5 rounded border border-[#E8DFCF] text-[11px] flex items-center gap-1 cursor-pointer"
                    >
                      <Eye size={11} /> {inspectedDraft?.id === d.id ? 'Hide Snapshot' : 'Inspect Snapshot'}
                    </button>
                    {canEditGst && d.status === 'draft' && (
                      <button type="button" onClick={() => transitionGstReturnStatus(d.id, 'reviewed').then(loadComplianceData)} className="px-2 py-0.5 rounded bg-[#E6F6EE] text-[#1E8E5A] text-[11px] font-semibold cursor-pointer">
                        Review
                      </button>
                    )}
                    {canEditGst && d.status !== 'locked' && (
                      <button type="button" onClick={() => transitionGstReturnStatus(d.id, 'locked').then(loadComplianceData)} className="px-2 py-0.5 rounded bg-[#12263A] text-white text-[11px] flex items-center gap-1 cursor-pointer">
                        <Lock size={11} /> Lock
                      </button>
                    )}
                    {canEditGst && d.status === 'locked' && (
                      <button type="button" onClick={() => transitionGstReturnStatus(d.id, 'draft').then(loadComplianceData)} className="px-2 py-0.5 rounded border border-[#E8DFCF] text-[11px] cursor-pointer">
                        Reopen Draft
                      </button>
                    )}
                  </div>
                </div>
              ))}
              {inspectedDraft && (
                <pre className="p-2.5 bg-[#FFFBF3] border border-[#E8DFCF] rounded text-[11px] overflow-x-auto max-h-56">
                  {JSON.stringify(inspectedDraft.summaryPayload || {}, null, 2)}
                </pre>
              )}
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
              <p className="text-xs text-[#3E5368]">Includes Tables 3.1, 3.2, 4, 5, Sec 17(5) Ineligible ITC, RCM Cash discharge & Ledger Recon</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {canEditGst && (
                <button type="button" disabled={busyAction} onClick={() => handleSaveDraft('GSTR3B', 'draft')} className="px-3 py-1.5 rounded-lg border border-[#E8DFCF] bg-[#FFFBF3] text-xs font-semibold cursor-pointer">Save Draft</button>
              )}
              {canExportGst && (
                <>
                  <button type="button" disabled={busyAction} onClick={() => handleBackendExport('GSTR3B', 'json')} className="px-3 py-1.5 rounded-lg bg-[#E0771A] text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"><Download size={13} /> JSON</button>
                  <button type="button" disabled={busyAction} onClick={() => handleBackendExport('GSTR3B', 'xlsx')} className="px-3 py-1.5 rounded-lg bg-[#1F86CC] text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"><FileSpreadsheet size={13} /> Excel</button>
                  <button type="button" disabled={busyAction} onClick={() => handleBackendExport('GSTR3B', 'csv')} className="px-3 py-1.5 rounded-lg border border-[#E8DFCF] text-xs font-semibold cursor-pointer">CSV</button>
                  <button type="button" disabled={busyAction} onClick={() => handleBackendExport('GSTR3B', 'pdf')} className="px-3 py-1.5 rounded-lg border border-[#E8DFCF] text-xs font-semibold flex items-center gap-1 cursor-pointer"><FileText size={13} /> PDF</button>
                </>
              )}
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

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white rounded-xl border border-[#E8DFCF] p-4 space-y-2 text-xs">
              <h4 className="font-bold text-[#12263A]">Table 4 — Eligible ITC Summary</h4>
              <div className="flex justify-between"><span>4(A)(3) Inward RCM ITC:</span><strong>{formatCurrency(round2(gstr3b.table4.itcAvailable.inwardRcm.igst + gstr3b.table4.itcAvailable.inwardRcm.cgst + gstr3b.table4.itcAvailable.inwardRcm.sgst + gstr3b.table4.itcAvailable.inwardRcm.utgst))}</strong></div>
              <div className="flex justify-between"><span>4(A)(5) All Other Eligible ITC:</span><strong>{formatCurrency(round2(gstr3b.table4.itcAvailable.allOtherItc.igst + gstr3b.table4.itcAvailable.allOtherItc.cgst + gstr3b.table4.itcAvailable.allOtherItc.sgst + gstr3b.table4.itcAvailable.allOtherItc.utgst))}</strong></div>
              <div className="flex justify-between text-[#C23B3B]"><span>4(B) ITC Reversed:</span><strong>-{formatCurrency(round2(gstr3b.table4.itcReversed.totalReversed.igst + gstr3b.table4.itcReversed.totalReversed.cgst + gstr3b.table4.itcReversed.totalReversed.sgst + gstr3b.table4.itcReversed.totalReversed.utgst))}</strong></div>
              <div className="flex justify-between font-bold text-[#1E8E5A] border-t border-[#E8DFCF] pt-1.5"><span>4(C) Net ITC Available:</span><span>{formatCurrency(round2(gstr3b.table4.netItcAvailable.igst + gstr3b.table4.netItcAvailable.cgst + gstr3b.table4.netItcAvailable.sgst + gstr3b.table4.netItcAvailable.utgst + gstr3b.table4.netItcAvailable.cess))}</span></div>
              <div className="flex justify-between text-[#3E5368]"><span>4(D) Ineligible ITC (Sec 17(5)):</span><span>{formatCurrency(round2(gstr3b.table4.ineligibleItc.igst + gstr3b.table4.ineligibleItc.cgst + gstr3b.table4.ineligibleItc.sgst + gstr3b.table4.ineligibleItc.utgst))}</span></div>
            </div>

            <div className="bg-white rounded-xl border border-[#E8DFCF] p-4 space-y-2 text-xs">
              <h4 className="font-bold text-[#12263A]">Table 3.2 (Unregistered Interstate) & Table 5 (Exempt Inward)</h4>
              <div className="flex justify-between"><span>Table 5 Exempt / Nil Inward (Inter):</span><strong>{formatCurrency(gstr3b.table5.interStateExemptNilNonGst)}</strong></div>
              <div className="flex justify-between"><span>Table 5 Exempt / Nil Inward (Intra):</span><strong>{formatCurrency(gstr3b.table5.intraStateExemptNilNonGst)}</strong></div>
              {gstr3b.table32.length === 0 ? (
                <div className="text-[#3E5368] pt-1">No interstate unregistered supplies in Table 3.2.</div>
              ) : (
                <div className="pt-1 space-y-1">
                  {gstr3b.table32.map((t) => (
                    <div key={t.posCode} className="flex justify-between border-t border-[#E8DFCF]/50 pt-1">
                      <span>{t.posName} ({t.posCode})</span>
                      <span>Taxable {formatCurrency(t.supplyToUnregisteredTaxable)} | IGST {formatCurrency(t.supplyToUnregisteredIgst)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 4. GSTR-2B IMPORT & RECONCILIATION */}
      {subTab === 'gstr2b' && (
        <div className="space-y-4">
          <div className="bg-white rounded-xl border border-[#E8DFCF] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="font-bold text-sm text-[#12263A]">GSTR-2B Portal File Import & Purchase Reconciliation</h3>
              <p className="text-xs text-[#3E5368]">Upload GSTR-2B downloaded manually from portal (.json, .xlsx, or .csv) to reconcile Purchase Bills & GST Expenses</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="px-3.5 py-2 rounded-lg bg-[#1F86CC] text-white text-xs font-semibold hover:bg-[#14689F] flex items-center gap-1.5 cursor-pointer">
                <Upload size={14} />
                <span>Upload GSTR-2B File</span>
                <input type="file" accept=".json,.xlsx,.xls,.csv" onChange={handleGstr2bFileUpload} className="hidden" />
              </label>
              {g2bPendingPayload && canEditGst && (
                <button type="button" disabled={busyAction} onClick={handleCommitGstr2b} className="px-3.5 py-2 rounded-lg bg-[#E0771A] text-white text-xs font-semibold hover:bg-[#B85D0F] cursor-pointer">
                  Commit Recon Batch
                </button>
              )}
              {activeBatchId && canExportGst && (
                <>
                  <button type="button" onClick={() => downloadGstr2bReconFile(activeBatchId, 'xlsx')} className="px-3 py-1.5 rounded-lg border border-[#E8DFCF] text-xs font-semibold cursor-pointer">Export Excel</button>
                  <button type="button" onClick={() => downloadGstr2bReconFile(activeBatchId, 'csv')} className="px-3 py-1.5 rounded-lg border border-[#E8DFCF] text-xs font-semibold cursor-pointer">CSV</button>
                  <button type="button" onClick={() => downloadGstr2bReconFile(activeBatchId, 'pdf')} className="px-3 py-1.5 rounded-lg border border-[#E8DFCF] text-xs font-semibold cursor-pointer">PDF</button>
                </>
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

              <div className="flex flex-wrap gap-2 text-xs">
                {[
                  ['all', 'All Rows'],
                  ['exceptions', 'Exceptions Only'],
                  ['matched', 'Matched'],
                  ['partially_matched', 'Partial Match'],
                  ['mismatched', 'Mismatched'],
                  ['missing_in_books', 'Missing in Books'],
                  ['missing_in_2b', 'Missing in 2B'],
                ].map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setG2bFilter(k)}
                    className={`px-3 py-1 rounded-full border text-[11px] font-semibold cursor-pointer ${
                      g2bFilter === k ? 'bg-[#12263A] text-white border-[#12263A]' : 'bg-white text-[#3E5368] border-[#E8DFCF]'
                    }`}
                  >
                    {lbl}
                  </button>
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
                      <th className="p-2.5">ITC / Book Link / Resolution</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E8DFCF]/60">
                    {filteredG2bMatches.map((m: any) => {
                      const draft = matchEdits[m.id] || {
                        status: m.status,
                        itcClaimDecision: m.itcClaimDecision || 'review_required',
                        bookDocRef: m.bookInvoiceId ? `inv:${m.bookInvoiceId}` : m.bookExpenseId ? `exp:${m.bookExpenseId}` : '',
                        decisionNotes: m.decisionNotes || '',
                      };
                      return (
                        <tr key={m.id}>
                          <td className="p-2.5 font-bold uppercase text-[10px]">{m.status.replace(/_/g, ' ')}</td>
                          <td className="p-2.5 font-mono">{m.line2b?.supplierGstin || m.bookSupplierGstin || '-'}</td>
                          <td className="p-2.5">{m.line2b?.invoiceNumber || '-'} / {m.bookDocNumber || '-'}</td>
                          <td className="p-2.5 text-right tabular-nums">{formatCurrency(m.line2b?.totalTax || 0)}</td>
                          <td className="p-2.5 text-right tabular-nums">{formatCurrency(m.bookTotalTax || 0)}</td>
                          <td className="p-2.5 text-right tabular-nums">{formatCurrency(m.taxDifference || 0)}</td>
                          <td className="p-2.5 space-y-1.5">
                            <div className="text-[#3E5368] text-[11px]">{(m.reasons || []).join(' ')}</div>
                            {activeBatchId && canEditGst && (
                              <div className="flex flex-wrap gap-1.5 items-center">
                                <select
                                  value={draft.status}
                                  onChange={(e) => setMatchEdits({ ...matchEdits, [m.id]: { ...draft, status: e.target.value } })}
                                  className="h-7 border border-[#E8DFCF] rounded px-1.5 text-[11px] bg-white"
                                >
                                  <option value="matched">Matched</option>
                                  <option value="partially_matched">Partial Match</option>
                                  <option value="mismatched">Mismatched</option>
                                  <option value="missing_in_books">Missing in Books</option>
                                  <option value="missing_in_2b">Missing in 2B</option>
                                  <option value="ineligible">Ineligible</option>
                                </select>
                                <select
                                  value={draft.itcClaimDecision}
                                  onChange={(e) => setMatchEdits({ ...matchEdits, [m.id]: { ...draft, itcClaimDecision: e.target.value } })}
                                  className="h-7 border border-[#E8DFCF] rounded px-1.5 text-[11px] bg-white"
                                >
                                  <option value="eligible">ITC Eligible</option>
                                  <option value="review_required">ITC Hold / Review</option>
                                  <option value="ineligible">ITC Ineligible</option>
                                </select>
                                <select
                                  value={draft.bookDocRef}
                                  onChange={(e) => setMatchEdits({ ...matchEdits, [m.id]: { ...draft, bookDocRef: e.target.value } })}
                                  className="h-7 border border-[#E8DFCF] rounded px-1.5 text-[11px] bg-white max-w-[175px]"
                                >
                                  <option value="">Unlinked</option>
                                  {bookPurchaseOptions.map((opt) => (
                                    <option key={opt.key} value={opt.key}>{opt.label}</option>
                                  ))}
                                </select>
                                <input
                                  placeholder="Notes"
                                  value={draft.decisionNotes}
                                  onChange={(e) => setMatchEdits({ ...matchEdits, [m.id]: { ...draft, decisionNotes: e.target.value } })}
                                  className="h-7 border border-[#E8DFCF] rounded px-1.5 text-[11px] w-28"
                                />
                                <button
                                  type="button"
                                  onClick={async () => {
                                    try {
                                      const [kind, docId] = draft.bookDocRef ? draft.bookDocRef.split(':') : ['', ''];
                                      await resolveGstr2bMatch(m.id, {
                                        status: draft.status,
                                        itcClaimDecision: draft.itcClaimDecision,
                                        decisionNotes: draft.decisionNotes,
                                        bookInvoiceId: kind === 'inv' ? docId : null,
                                        bookExpenseId: kind === 'exp' ? docId : null,
                                        manualOverride: true,
                                      });
                                      await handleLoadGstr2bBatch(activeBatchId);
                                    } catch (err: any) {
                                      notify(err?.message || 'Unable to update GSTR-2B decision', true);
                                    }
                                  }}
                                  className="h-7 px-2 rounded bg-[#1F86CC] text-white text-[11px] font-semibold cursor-pointer"
                                >
                                  Save
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {reconBatches.length > 0 && (
            <div className="bg-white rounded-xl border border-[#E8DFCF] p-3 text-xs space-y-1.5">
              <div className="font-bold text-[#12263A]">Committed GSTR-2B Reconciliation Batches (Click to Inspect / Export)</div>
              {reconBatches.map((b) => (
                <div key={b.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E8DFCF]/50 py-1.5">
                  <button
                    type="button"
                    onClick={() => handleLoadGstr2bBatch(b.id)}
                    className="text-left hover:underline font-semibold text-[#1F86CC] cursor-pointer"
                  >
                    <strong>{b.fileName}</strong> ({b.period}) — {b.totalRecords} records
                  </button>
                  <div className="flex items-center gap-3 text-[#3E5368]">
                    <span>Matched: {b.matchedCount} | Mismatched: {b.mismatchedCount} | Missing Books: {b.missingInBooksCount}</span>
                    {canExportGst && (
                      <button type="button" onClick={() => downloadGstr2bReconFile(b.id, 'xlsx')} className="text-[#12263A] font-semibold hover:underline cursor-pointer">
                        Excel
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 5. DEDICATED GST REGISTERS */}
      {subTab === 'registers' && (
        <div className="space-y-4">
          <div className="bg-white rounded-xl border border-[#E8DFCF] p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <select
                aria-label="Select GST Register"
                value={registerType}
                onChange={(e) => setRegisterType(e.target.value as GstRegisterType)}
                className="h-9 rounded-lg border border-[#E8DFCF] px-3 font-semibold text-[#12263A] bg-white"
              >
                {REGISTER_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
              <input type="date" value={registerDateFrom} onChange={(e) => setRegisterDateFrom(e.target.value)} className="h-9 rounded-lg border border-[#E8DFCF] px-2.5" />
              <input type="date" value={registerDateTo} onChange={(e) => setRegisterDateTo(e.target.value)} className="h-9 rounded-lg border border-[#E8DFCF] px-2.5" />
            </div>
            {canExportGst && (
              <div className="flex gap-2">
                <button type="button" onClick={() => downloadGstRegisterFile(registerType, 'xlsx', { dateFrom: registerDateFrom || undefined, dateTo: registerDateTo || undefined })} className="px-3 py-1.5 rounded-lg bg-[#1F86CC] text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"><FileSpreadsheet size={13} /> Excel</button>
                <button type="button" onClick={() => downloadGstRegisterFile(registerType, 'csv', { dateFrom: registerDateFrom || undefined, dateTo: registerDateTo || undefined })} className="px-3 py-1.5 rounded-lg border border-[#E8DFCF] text-xs font-semibold cursor-pointer">CSV</button>
                <button type="button" onClick={() => downloadGstRegisterFile(registerType, 'pdf', { dateFrom: registerDateFrom || undefined, dateTo: registerDateTo || undefined })} className="px-3 py-1.5 rounded-lg border border-[#E8DFCF] text-xs font-semibold flex items-center gap-1 cursor-pointer"><FileText size={13} /> PDF</button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5 text-xs">
            <div className="bg-white border border-[#E8DFCF] rounded-lg p-3"><div className="text-[10px] text-[#3E5368]">Rows</div><div className="font-bold text-base">{registerTotals.count}</div></div>
            <div className="bg-white border border-[#E8DFCF] rounded-lg p-3"><div className="text-[10px] text-[#3E5368]">Taxable Value</div><div className="font-bold text-base">{formatCurrency(registerTotals.taxable)}</div></div>
            <div className="bg-white border border-[#E8DFCF] rounded-lg p-3"><div className="text-[10px] text-[#3E5368]">IGST</div><div className="font-bold text-base">{formatCurrency(registerTotals.igst)}</div></div>
            <div className="bg-white border border-[#E8DFCF] rounded-lg p-3"><div className="text-[10px] text-[#3E5368]">CGST</div><div className="font-bold text-base">{formatCurrency(registerTotals.cgst)}</div></div>
            <div className="bg-white border border-[#E8DFCF] rounded-lg p-3"><div className="text-[10px] text-[#3E5368]">SGST + UTGST</div><div className="font-bold text-base">{formatCurrency(round2(registerTotals.sgst + registerTotals.utgst))}</div></div>
            <div className="bg-white border border-[#E8DFCF] rounded-lg p-3"><div className="text-[10px] text-[#3E5368]">Grand Total</div><div className="font-bold text-base text-[#E0771A]">{formatCurrency(registerTotals.grandTotal)}</div></div>
          </div>

          <div className="bg-white rounded-xl border border-[#E8DFCF] overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-[#FFFBF3] text-[#3E5368] border-b border-[#E8DFCF]">
                <tr>
                  <th className="p-2.5">Date</th>
                  <th className="p-2.5">Doc No</th>
                  <th className="p-2.5">Type</th>
                  <th className="p-2.5">Party</th>
                  <th className="p-2.5">GSTIN</th>
                  <th className="p-2.5 text-right">Taxable</th>
                  <th className="p-2.5 text-right">IGST</th>
                  <th className="p-2.5 text-right">CGST</th>
                  <th className="p-2.5 text-right">SGST/UT</th>
                  <th className="p-2.5 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E8DFCF]/60">
                {registerRows.length === 0 ? (
                  <tr><td colSpan={10} className="p-6 text-center text-[#3E5368]">No posted GST register rows for selected filter (Drafts, Cancelled, Quotations & Challans excluded).</td></tr>
                ) : registerRows.map((r) => (
                  <tr key={r.id}>
                    <td className="p-2.5">{r.date}</td>
                    <td className="p-2.5 font-mono font-semibold">{r.invoiceNumber}</td>
                    <td className="p-2.5">{r.type}</td>
                    <td className="p-2.5">{r.partyName}</td>
                    <td className="p-2.5 font-mono">{r.gstin || 'Unregistered'}</td>
                    <td className="p-2.5 text-right tabular-nums">{formatCurrency(r.taxableAmount)}</td>
                    <td className="p-2.5 text-right tabular-nums">{formatCurrency(r.igst)}</td>
                    <td className="p-2.5 text-right tabular-nums">{formatCurrency(r.cgst)}</td>
                    <td className="p-2.5 text-right tabular-nums">{formatCurrency(round2(r.sgst + r.utgst))}</td>
                    <td className="p-2.5 text-right tabular-nums font-bold">{formatCurrency(r.grandTotal)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 6. GSTR-4 & GSTR-9/9C */}
      {subTab === 'gstr4_9' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white rounded-xl border border-[#E8DFCF] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E8DFCF] pb-2">
              <h3 className="font-bold text-sm text-[#12263A]">GSTR-4 / CMP-08 Composition Summary (FY {gstr4.financialYear})</h3>
              {canExportGst && (
                <div className="flex gap-1.5">
                  <button type="button" onClick={() => handleBackendExport('GSTR4', 'json')} className="px-2.5 py-1 rounded bg-[#E0771A] text-white text-xs font-semibold cursor-pointer">JSON</button>
                  <button type="button" onClick={() => handleBackendExport('GSTR4', 'xlsx')} className="px-2.5 py-1 rounded bg-[#1F86CC] text-white text-xs font-semibold cursor-pointer">Excel</button>
                  <button type="button" onClick={() => handleBackendExport('GSTR4', 'pdf')} className="px-2.5 py-1 rounded border border-[#E8DFCF] text-xs font-semibold cursor-pointer">PDF</button>
                </div>
              )}
            </div>
            {gstr4.eligibilityWarnings.length > 0 && (
              <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
                {gstr4.eligibilityWarnings.map((w, i) => (
                  <div key={i}>• {w}</div>
                ))}
              </div>
            )}
            <div className="space-y-1.5 text-xs text-[#3E5368]">
              <div className="flex justify-between"><span>Composition Category / Rate:</span><strong className="text-[#12263A]">{gstr4.category} ({gstr4.ratePercent}%)</strong></div>
              <div className="flex justify-between"><span>Taxable Outward Turnover:</span><strong>{formatCurrency(gstr4.taxableTurnover)}</strong></div>
              <div className="flex justify-between"><span>Composition Tax (CGST + SGST/UT):</span><strong>{formatCurrency(gstr4.totalCompositionTax)}</strong></div>
              <div className="flex justify-between"><span>Inward RCM Liability (Cash):</span><strong>{formatCurrency(gstr4.inwardRcmTax)}</strong></div>
              <div className="flex justify-between border-t border-[#E8DFCF] pt-1.5 font-bold text-[#12263A]"><span>Total Cash Payable (No ITC Allowed):</span><span className="text-[#E0771A]">{formatCurrency(gstr4.totalPayableInCash)}</span></div>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-[#E8DFCF] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E8DFCF] pb-2">
              <h3 className="font-bold text-sm text-[#12263A]">GSTR-9 Annual & GSTR-9C Working Reconciliation</h3>
              {canExportGst && (
                <div className="flex gap-1.5">
                  <button type="button" onClick={() => handleBackendExport('GSTR9', 'xlsx')} className="px-2.5 py-1 rounded bg-[#1F86CC] text-white text-xs font-semibold cursor-pointer">GSTR-9 Excel</button>
                  <button type="button" onClick={() => handleBackendExport('GSTR9C', 'xlsx')} className="px-2.5 py-1 rounded bg-[#E0771A] text-white text-xs font-semibold cursor-pointer">GSTR-9C Excel</button>
                  <button type="button" onClick={() => handleBackendExport('GSTR9C', 'pdf')} className="px-2.5 py-1 rounded border border-[#E8DFCF] text-xs font-semibold cursor-pointer">9C PDF</button>
                </div>
              )}
            </div>
            <div className="space-y-1.5 text-xs text-[#3E5368]">
              <div className="flex justify-between"><span>B2B + B2C + Zero-Rated Taxable:</span><strong className="text-[#12263A]">{formatCurrency(gstr9.table4OutwardTaxable.totalTaxable)}</strong></div>
              <div className="flex justify-between"><span>Nil / Exempt / Non-GST Outward:</span><strong>{formatCurrency(gstr9.table5OutwardWithoutTax.total)}</strong></div>
              <div className="flex justify-between"><span>Net ITC Claimed (Table 6/7):</span><strong className="text-[#1E8E5A]">{formatCurrency(gstr9.table6And7ItcSummary.netItcClaimed)}</strong></div>
              <div className="flex justify-between"><span>Posted Books Turnover (4010/4030):</span><strong>{formatCurrency(gstr9c.reconciliation.booksTurnover)}</strong></div>
              <div className="flex justify-between"><span>GSTR-9C Books vs GSTR-3B Turnover Diff:</span><strong className={gstr9c.reconciliation.reconciled ? 'text-[#1E8E5A]' : 'text-[#C23B3B]'}>{formatCurrency(gstr9c.reconciliation.turnoverVariance)}</strong></div>
              <div className="flex justify-between"><span>GSTR-9C Tax Variance:</span><strong>{formatCurrency(gstr9c.reconciliation.taxVariance)}</strong></div>
            </div>
            <div className="p-2 rounded bg-[#FFFBF3] border border-[#E8DFCF] text-[11px] text-[#3E5368]">
              <strong>Disclaimer:</strong> {gstr9c.disclaimer}
            </div>
          </div>
        </div>
      )}

      {/* 7. REGISTRATIONS, LUTs, CHALLANS & OFFLINE E-WAY PREP */}
      {subTab === 'eway_challan' && (
        <div className="space-y-4">
          {/* Multi-GSTIN Business Registrations */}
          <div className="bg-white rounded-xl border border-[#E8DFCF] p-4 space-y-3">
            <h3 className="font-bold text-sm text-[#12263A] flex items-center gap-1.5"><Building2 size={15} className="text-[#1F86CC]" /> Additional State GSTIN Registrations</h3>
            {canEditGst && (
              <div className="grid grid-cols-1 sm:grid-cols-6 gap-2 text-xs">
                <input placeholder="15-digit GSTIN *" maxLength={15} value={regForm.gstin} onChange={(e) => setRegForm({ ...regForm, gstin: e.target.value.toUpperCase() })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5 font-mono uppercase" />
                <input placeholder="Legal / Branch Name *" value={regForm.legalName} onChange={(e) => setRegForm({ ...regForm, legalName: e.target.value })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5 sm:col-span-2" />
                <select value={regForm.registrationType} onChange={(e) => setRegForm({ ...regForm, registrationType: e.target.value as any })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5 bg-white">
                  <option value="regular">Regular</option>
                  <option value="composition">Composition</option>
                  <option value="sez_unit">SEZ Unit</option>
                  <option value="sez_developer">SEZ Developer</option>
                  <option value="isd">ISD</option>
                  <option value="casual">Casual</option>
                </select>
                <label className="flex items-center gap-1.5 px-2 text-xs">
                  <input type="checkbox" checked={regForm.isPrimary} onChange={(e) => setRegForm({ ...regForm, isPrimary: e.target.checked })} />
                  <span>Primary</span>
                </label>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await saveBusinessGstRegistration(regForm);
                      setRegForm({ id: '', gstin: '', legalName: '', tradeName: '', registrationType: 'regular', isPrimary: false, notes: '' });
                      await loadComplianceData();
                      notify('Business GSTIN registration saved.');
                    } catch (err: any) {
                      notify(err?.message || 'Unable to save GSTIN registration', true);
                    }
                  }}
                  className="h-9 rounded-lg bg-[#1F86CC] text-white font-semibold hover:bg-[#14689F] cursor-pointer"
                >
                  {regForm.id ? 'Update GSTIN' : 'Add GSTIN'}
                </button>
              </div>
            )}
            {registrations.length > 0 && (
              <div className="space-y-1 text-xs">
                {registrations.map((r) => (
                  <div key={r.id} className="flex items-center justify-between border-b border-[#E8DFCF]/60 py-1.5">
                    <span><strong className="font-mono">{r.gstin}</strong> • {r.legalName} ({r.stateName}) • <span className="uppercase">{r.registrationType}</span> {r.isPrimary ? '★ Primary' : ''}</span>
                    {canEditGst && (
                      <div className="flex gap-2">
                        <button type="button" onClick={() => setRegForm({ id: r.id, gstin: r.gstin, legalName: r.legalName, tradeName: r.tradeName || '', registrationType: r.registrationType, isPrimary: r.isPrimary, notes: r.notes || '' })} className="text-[#1F86CC] hover:underline flex items-center gap-0.5 cursor-pointer"><Edit3 size={12} /> Edit</button>
                        <button type="button" onClick={() => deleteBusinessGstRegistration(r.id).then(loadComplianceData)} className="text-[#C23B3B] hover:underline flex items-center gap-0.5 cursor-pointer"><Trash2 size={12} /> Remove</button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* LUT Register */}
          <div className="bg-white rounded-xl border border-[#E8DFCF] p-4 space-y-3">
            <h3 className="font-bold text-sm text-[#12263A] flex items-center gap-1.5"><FileCheck2 size={15} className="text-[#1F86CC]" /> Export / SEZ Letters of Undertaking (LUT)</h3>
            {canEditGst && (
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
                      await saveBusinessLut({
                        ...lutForm,
                        id: lutForm.id || undefined,
                        registrationGstin: selectedGstin || undefined,
                      });
                      setLutForm({ ...lutForm, id: '', lutNumber: '', arnNumber: '' });
                      await loadComplianceData();
                      notify('LUT record saved.');
                    } catch (err: any) {
                      notify(err?.message || 'Unable to save LUT', true);
                    }
                  }}
                  className="h-9 rounded-lg bg-[#E0771A] text-white font-semibold hover:bg-[#B85D0F] flex items-center justify-center gap-1 cursor-pointer"
                >
                  <Plus size={14} /> {lutForm.id ? 'Update LUT' : 'Add LUT'}
                </button>
              </div>
            )}
            {luts.length > 0 && (
              <div className="space-y-1 text-xs">
                {luts.map((l) => (
                  <div key={l.id} className="flex items-center justify-between border-b border-[#E8DFCF]/60 py-1.5">
                    <span><strong className="font-mono">{l.lutNumber}</strong> (FY {l.financialYear}) • {l.validFrom} to {l.validTo} {l.arnNumber ? `• ARN: ${l.arnNumber}` : ''}</span>
                    <div className="flex items-center gap-2">
                      <span className={`uppercase font-bold ${l.status === 'active' ? 'text-[#1E8E5A]' : l.status === 'revoked' ? 'text-[#C23B3B]' : 'text-amber-700'}`}>{l.status}</span>
                      {canEditGst && (
                        <>
                          <button type="button" onClick={() => setLutForm({ id: l.id, lutNumber: l.lutNumber, financialYear: l.financialYear, filingDate: l.filingDate || '', validFrom: l.validFrom, validTo: l.validTo, arnNumber: l.arnNumber || '', registrationGstin: l.registrationGstin || '', notes: l.notes || '' })} className="text-[#1F86CC] hover:underline cursor-pointer">Edit</button>
                          {l.status === 'active' && (
                            <button type="button" onClick={() => saveBusinessLut({ ...l, status: 'revoked' }).then(loadComplianceData)} className="text-amber-700 hover:underline cursor-pointer">Revoke</button>
                          )}
                          <button type="button" onClick={() => deleteBusinessLut(l.id).then(loadComplianceData)} className="text-[#C23B3B] hover:underline cursor-pointer">Delete</button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* GST Challans */}
          <div className="bg-white rounded-xl border border-[#E8DFCF] p-4 space-y-3">
            <h3 className="font-bold text-sm text-[#12263A] flex items-center gap-1.5"><Landmark size={15} className="text-[#1F86CC]" /> GST Challan Payment Ledger (Offline Entry)</h3>
            {canEditGst && (
              <div className="space-y-2 text-xs">
                <div className="grid grid-cols-2 sm:grid-cols-6 gap-2">
                  <input type="date" value={challanForm.challanDate} onChange={(e) => setChallanForm({ ...challanForm, challanDate: e.target.value })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5" />
                  <input placeholder="CPIN (14 digits)" value={challanForm.cpin} onChange={(e) => setChallanForm({ ...challanForm, cpin: e.target.value })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5 font-mono" />
                  <input placeholder="CIN / BRN" value={challanForm.cin} onChange={(e) => setChallanForm({ ...challanForm, cin: e.target.value })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5 font-mono" />
                  <input placeholder="Bank Name" value={challanForm.bankName} onChange={(e) => setChallanForm({ ...challanForm, bankName: e.target.value })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5" />
                  <select value={challanForm.status} onChange={(e) => setChallanForm({ ...challanForm, status: e.target.value as any })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5 bg-white">
                    <option value="recorded">Recorded (User Entry)</option>
                    <option value="verified_by_user">Verified by User (Req CPIN/CIN)</option>
                  </select>
                  <label className="flex items-center gap-1.5 px-2">
                    <input type="checkbox" checked={challanForm.postJournalEntry} onChange={(e) => setChallanForm({ ...challanForm, postJournalEntry: e.target.checked })} />
                    <span>Post Ledger JE</span>
                  </label>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-9 gap-2">
                  <input type="number" min="0" placeholder="IGST ₹" value={challanForm.igstAmount || ''} onChange={(e) => setChallanForm({ ...challanForm, igstAmount: Number(e.target.value) || 0 })} className="h-9 border border-[#E8DFCF] rounded-lg px-2" />
                  <input type="number" min="0" placeholder="CGST ₹" value={challanForm.cgstAmount || ''} onChange={(e) => setChallanForm({ ...challanForm, cgstAmount: Number(e.target.value) || 0 })} className="h-9 border border-[#E8DFCF] rounded-lg px-2" />
                  <input type="number" min="0" placeholder="SGST ₹" value={challanForm.sgstAmount || ''} onChange={(e) => setChallanForm({ ...challanForm, sgstAmount: Number(e.target.value) || 0 })} className="h-9 border border-[#E8DFCF] rounded-lg px-2" />
                  <input type="number" min="0" placeholder="UTGST ₹" value={challanForm.utgstAmount || ''} onChange={(e) => setChallanForm({ ...challanForm, utgstAmount: Number(e.target.value) || 0 })} className="h-9 border border-[#E8DFCF] rounded-lg px-2" />
                  <input type="number" min="0" placeholder="Cess ₹" value={challanForm.cessAmount || ''} onChange={(e) => setChallanForm({ ...challanForm, cessAmount: Number(e.target.value) || 0 })} className="h-9 border border-[#E8DFCF] rounded-lg px-2" />
                  <input type="number" min="0" placeholder="Interest ₹" value={challanForm.interestAmount || ''} onChange={(e) => setChallanForm({ ...challanForm, interestAmount: Number(e.target.value) || 0 })} className="h-9 border border-[#E8DFCF] rounded-lg px-2" />
                  <input type="number" min="0" placeholder="Late Fee ₹" value={challanForm.lateFeeAmount || ''} onChange={(e) => setChallanForm({ ...challanForm, lateFeeAmount: Number(e.target.value) || 0 })} className="h-9 border border-[#E8DFCF] rounded-lg px-2" />
                  <input type="number" min="0" placeholder="Penalty ₹" value={challanForm.penaltyAmount || ''} onChange={(e) => setChallanForm({ ...challanForm, penaltyAmount: Number(e.target.value) || 0 })} className="h-9 border border-[#E8DFCF] rounded-lg px-2" />
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await saveGstChallan({
                          ...challanForm,
                          id: challanForm.id || undefined,
                          period: periodMonth,
                          registrationGstin: selectedGstin || undefined,
                        });
                        setChallanForm({
                          id: '', challanDate: new Date().toISOString().slice(0, 10), cpin: '', cin: '', bankName: '', paymentMode: 'Bank',
                          igstAmount: 0, cgstAmount: 0, sgstAmount: 0, utgstAmount: 0, cessAmount: 0, interestAmount: 0, lateFeeAmount: 0, penaltyAmount: 0,
                          status: 'recorded', postJournalEntry: false, registrationGstin: '', notes: '',
                        });
                        await loadComplianceData();
                        notify('Challan payment record saved.');
                      } catch (err: any) {
                        notify(err?.message || 'Unable to save challan', true);
                      }
                    }}
                    className="h-9 rounded-lg bg-[#1F86CC] text-white font-semibold hover:bg-[#14689F] cursor-pointer"
                  >
                    {challanForm.id ? 'Update Challan' : 'Record Challan'}
                  </button>
                </div>
              </div>
            )}
            {challans.length > 0 && (
              <div className="space-y-1 text-xs">
                {challans.map((c) => (
                  <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E8DFCF]/60 py-1.5">
                    <span>
                      {c.challanDate} ({c.period}) • CPIN: {c.cpin || '-'} • CIN: {c.cin || '-'} • Total: <strong>{formatCurrency(c.totalAmount)}</strong>{' '}
                      {c.journalEntryId ? <span className="text-[#1E8E5A]">(JE Linked)</span> : null}
                    </span>
                    {canEditGst && (
                      <div className="flex gap-2">
                        <button type="button" onClick={() => setChallanForm({ id: c.id, challanDate: c.challanDate, cpin: c.cpin || '', cin: c.cin || '', bankName: c.bankName || '', paymentMode: c.paymentMode || 'Bank', igstAmount: c.igstAmount, cgstAmount: c.cgstAmount, sgstAmount: c.sgstAmount, utgstAmount: c.utgstAmount, cessAmount: c.cessAmount, interestAmount: c.interestAmount, lateFeeAmount: c.lateFeeAmount, penaltyAmount: c.penaltyAmount, status: c.status, postJournalEntry: false, registrationGstin: c.registrationGstin || '', notes: c.notes || '' })} className="text-[#1F86CC] hover:underline cursor-pointer">Edit</button>
                        <button type="button" onClick={() => deleteGstChallan(c.id).then(loadComplianceData)} className="text-[#C23B3B] hover:underline flex items-center gap-1 cursor-pointer"><Trash2 size={12} /> Remove</button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Offline E-Way Bill Preparation */}
          <div className="bg-white rounded-xl border border-[#E8DFCF] p-4 space-y-3">
            <h3 className="font-bold text-sm text-[#12263A] flex items-center gap-1.5"><Truck size={15} className="text-[#E0771A]" /> Offline E-Way Bill Document Preparation (No NIC API)</h3>
            {canPrepareEwb && (
              <div className="space-y-2 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-6 gap-2">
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
                  <select value={ewbForm.vehicleType} onChange={(e) => setEwbForm({ ...ewbForm, vehicleType: e.target.value as any })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5 bg-white">
                    <option value="Regular">Regular Vehicle</option>
                    <option value="ODC">ODC</option>
                  </select>
                  <input placeholder="Vehicle No (MH12AB1234)" value={ewbForm.vehicleNo} onChange={(e) => setEwbForm({ ...ewbForm, vehicleNo: e.target.value.toUpperCase() })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5 font-mono" />
                  <input type="number" min="1" placeholder="Distance Km" value={ewbForm.approxDistanceKm || ''} onChange={(e) => setEwbForm({ ...ewbForm, approxDistanceKm: Number(e.target.value) || 0 })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5" />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-6 gap-2">
                  <input placeholder="From PIN (400001)" maxLength={6} value={ewbForm.fromPinCode} onChange={(e) => setEwbForm({ ...ewbForm, fromPinCode: e.target.value })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5 font-mono" />
                  <input placeholder="To PIN (411001)" maxLength={6} value={ewbForm.toPinCode} onChange={(e) => setEwbForm({ ...ewbForm, toPinCode: e.target.value })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5 font-mono" />
                  <input placeholder="Transporter GSTIN/ID" value={ewbForm.transporterId} onChange={(e) => setEwbForm({ ...ewbForm, transporterId: e.target.value.toUpperCase() })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5 font-mono" />
                  <input placeholder="Trans Doc / LR No" value={ewbForm.transDocNo} onChange={(e) => setEwbForm({ ...ewbForm, transDocNo: e.target.value })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5" />
                  <input placeholder="External Portal EWB No (Opt)" value={ewbForm.externalEwbNumber} onChange={(e) => setEwbForm({ ...ewbForm, externalEwbNumber: e.target.value })} className="h-9 border border-[#E8DFCF] rounded-lg px-2.5 font-mono" />
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        if (!ewbForm.invoiceId) return notify('Select an invoice or challan first.', true);
                        await saveEwayBillPrep({ ...ewbForm, id: ewbForm.id || undefined });
                        setEwbForm({ ...ewbForm, id: '', vehicleNo: '', transDocNo: '', externalEwbNumber: '' });
                        await loadComplianceData();
                        notify('Offline E-Way Bill JSON prepared (ready for manual NIC portal upload).');
                      } catch (err: any) {
                        notify(err?.message || 'Unable to prepare E-Way Bill', true);
                      }
                    }}
                    className="h-9 rounded-lg bg-[#E0771A] text-white font-semibold hover:bg-[#B85D0F] cursor-pointer"
                  >
                    {ewbForm.id ? 'Update EWB' : 'Prepare EWB'}
                  </button>
                </div>
              </div>
            )}
            {ewayPreps.length > 0 && (
              <div className="space-y-1.5 text-xs">
                {ewayPreps.map((e) => (
                  <div key={e.id} className="flex flex-wrap items-center justify-between gap-2 border border-[#E8DFCF] rounded-lg p-2.5 bg-[#FFFBF3]">
                    <div>
                      <span className="font-bold text-[#12263A]">{e.invoiceNumber}</span> ({formatCurrency(e.consignmentValue)}) • {e.transMode} • {e.vehicleNo || e.transDocNo || 'No Vehicle'} • {e.fromPinCode}→{e.toPinCode} ({e.approxDistanceKm} km)
                      {e.externalEwbNumber && <span className="ml-2 font-mono text-[#1E8E5A]">Portal EWB: {e.externalEwbNumber}</span>}
                      {e.validationErrors.length > 0 && (
                        <div className="text-[#C23B3B] text-[11px] mt-0.5">Missing/Invalid: {e.validationErrors.join('; ')}</div>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {canPrepareEwb && (
                        <button type="button" onClick={() => setEwbForm({ id: e.id, invoiceId: e.invoiceId, transMode: e.transMode, vehicleType: e.vehicleType, vehicleNo: e.vehicleNo || '', transporterId: e.transporterId || '', transporterName: e.transporterName || '', transDocNo: e.transDocNo || '', transDocDate: e.transDocDate || '', approxDistanceKm: e.approxDistanceKm, fromPinCode: e.fromPinCode, toPinCode: e.toPinCode, fromPlace: e.fromPlace || '', toPlace: e.toPlace || '', externalEwbNumber: e.externalEwbNumber || '' })} className="px-2 py-1 rounded border border-[#E8DFCF] bg-white text-[11px] cursor-pointer">
                          Edit
                        </button>
                      )}
                      {canExportGst && (
                        <>
                          <button type="button" onClick={() => downloadEwayBillFile(e.id, e.invoiceNumber, 'json')} className="px-3 py-1 rounded bg-[#1F86CC] text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer">
                            <Download size={12} /> NIC JSON
                          </button>
                          <button type="button" onClick={() => downloadEwayBillFile(e.id, e.invoiceNumber, 'pdf')} className="px-3 py-1 rounded border border-[#E8DFCF] bg-white text-[#12263A] text-[11px] font-semibold flex items-center gap-1 cursor-pointer">
                            <FileText size={12} /> Slip PDF
                          </button>
                        </>
                      )}
                      {canPrepareEwb && (
                        <button type="button" onClick={() => deleteEwayBillPrep(e.id).then(loadComplianceData)} className="px-2 py-1 rounded text-[#C23B3B] hover:bg-red-50 text-[11px] cursor-pointer">
                          Delete
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 8. HSN/SAC MASTER, RATE MASTER & OFFLINE GSTIN CHECK */}
      {subTab === 'masters_rates' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Offline GSTIN Checksum Validator */}
            <div className="bg-white rounded-xl border border-[#E8DFCF] p-4 space-y-3">
              <h3 className="font-bold text-sm text-[#12263A]">Offline GSTIN Format & Mod-36 Checksum Validator</h3>
              <p className="text-[11px] text-[#3E5368]">Validates 15-character structure, state prefix (37 states/UTs + 97), PAN extract, and check digit offline (never calls GSTN API).</p>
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
            {canEditGst && (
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
            )}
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
