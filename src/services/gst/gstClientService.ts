import { supabase } from '../../lib/supabase';
import { getCachedBusinessId } from '../../lib/db';
import type { GstRateRecord } from './gstRateService';
import type { GstSupplyCategory } from './gstConstants';

async function getAuthHeaders(): Promise<Record<string, string>> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session?.access_token) {
    throw new Error('Authentication session is missing or expired.');
  }
  const bizId = getCachedBusinessId(session.user?.id);
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${session.access_token}`,
    ...(bizId ? { 'x-business-id': bizId } : {}),
  };
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json?.error || `Request failed with HTTP ${res.status}`);
  }
  return json as T;
}

export interface BusinessGstRegistrationDTO {
  id: string;
  businessId: string;
  gstin: string;
  legalName: string;
  tradeName?: string;
  stateCode: string;
  stateName: string;
  registrationType: 'regular' | 'composition' | 'sez_unit' | 'sez_developer' | 'isd' | 'casual';
  isPrimary: boolean;
  isActive: boolean;
  effectiveFrom?: string;
  effectiveTo?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface GstLutRecordDTO {
  id: string;
  businessId: string;
  financialYear: string;
  lutNumber: string;
  filingDate?: string;
  validFrom: string;
  validTo: string;
  arnNumber?: string;
  registrationGstin?: string;
  status: 'active' | 'expired' | 'revoked';
  notes?: string;
  createdAt: string;
}

export interface GstChallanRecordDTO {
  id: string;
  businessId: string;
  period: string;
  challanDate: string;
  cpin?: string;
  cin?: string;
  bankName?: string;
  paymentMode: string;
  igstAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  utgstAmount: number;
  cessAmount: number;
  interestAmount: number;
  lateFeeAmount: number;
  penaltyAmount: number;
  totalAmount: number;
  status: 'recorded' | 'verified_by_user';
  registrationGstin?: string;
  journalEntryId?: string;
  postJournalEntry?: boolean;
  notes?: string;
  createdAt: string;
}

export interface EwayBillPrepDTO {
  id: string;
  businessId: string;
  invoiceId: string;
  invoiceNumber: string;
  date: string;
  consignmentValue: number;
  applicable: boolean;
  applicabilityReason: string;
  transMode: 'Road' | 'Rail' | 'Air' | 'Ship';
  vehicleType: 'Regular' | 'ODC';
  vehicleNo?: string;
  transporterId?: string;
  transporterName?: string;
  transDocNo?: string;
  transDocDate?: string;
  approxDistanceKm: number;
  fromPinCode: string;
  toPinCode: string;
  fromPlace?: string;
  toPlace?: string;
  status: 'draft' | 'ready' | 'exported';
  externalEwbNumber?: string;
  externalEwbDate?: string;
  validationErrors: string[];
  validationWarnings: string[];
  offlineJson: Record<string, unknown>;
  createdAt: string;
}

export async function fetchGstMasterRates(): Promise<GstRateRecord[]> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/gst/master/rates', { headers });
  const data = await parseJsonOrThrow<{ rates: GstRateRecord[] }>(res);
  return data.rates || [];
}

export async function saveGstRateOverride(payload: {
  rateCode?: string;
  rateName: string;
  gstRate: number;
  cessRate?: number;
  cessFixedPerUnit?: number;
  supplyCategory?: GstSupplyCategory;
  applicableCodeType?: 'HSN' | 'SAC' | 'BOTH';
  applicableHsnSac?: string;
  effectiveFrom: string;
  notes?: string;
}): Promise<GstRateRecord> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/gst/master/rates', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{ rate: GstRateRecord }>(res);
  return data.rate;
}

export async function validateGstinViaApi(gstin: string, strictChecksum = true) {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/gst/validate-gstin', {
    method: 'POST',
    headers,
    body: JSON.stringify({ gstin, strictChecksum }),
  });
  return parseJsonOrThrow<any>(res);
}

export async function listBusinessGstRegistrations(): Promise<BusinessGstRegistrationDTO[]> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/gst/registrations', { headers });
  const data = await parseJsonOrThrow<{ registrations: BusinessGstRegistrationDTO[] }>(res);
  return data.registrations || [];
}

export async function saveBusinessGstRegistration(
  payload: Partial<BusinessGstRegistrationDTO>
): Promise<BusinessGstRegistrationDTO> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/gst/registrations', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{ registration: BusinessGstRegistrationDTO }>(res);
  return data.registration;
}

export async function deleteBusinessGstRegistration(id: string): Promise<void> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/gst/registrations/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers,
  });
  await parseJsonOrThrow(res);
}

export async function listBusinessLuts(): Promise<GstLutRecordDTO[]> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/gst/luts', { headers });
  const data = await parseJsonOrThrow<{ luts: GstLutRecordDTO[] }>(res);
  return data.luts || [];
}

export async function saveBusinessLut(payload: Partial<GstLutRecordDTO>): Promise<GstLutRecordDTO> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/gst/luts', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{ lut: GstLutRecordDTO }>(res);
  return data.lut;
}

export async function deleteBusinessLut(id: string): Promise<void> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/gst/luts/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers,
  });
  await parseJsonOrThrow(res);
}

export async function listGstChallans(): Promise<GstChallanRecordDTO[]> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/gst/challans', { headers });
  const data = await parseJsonOrThrow<{ challans: GstChallanRecordDTO[] }>(res);
  return data.challans || [];
}

export async function saveGstChallan(payload: Partial<GstChallanRecordDTO>): Promise<GstChallanRecordDTO> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/gst/challans', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{ challan: GstChallanRecordDTO }>(res);
  return data.challan;
}

export async function deleteGstChallan(id: string): Promise<void> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/gst/challans/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers,
  });
  await parseJsonOrThrow(res);
}

export async function saveGstReturnDraft(payload: {
  returnType: 'GSTR1' | 'GSTR3B' | 'GSTR4' | 'GSTR9' | 'GSTR9C';
  periodKey: string;
  financialYear?: string;
  dateFrom?: string;
  dateTo?: string;
  registrationGstin?: string;
  status?: 'draft' | 'reviewed' | 'locked';
}) {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/gst/returns/drafts', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  return parseJsonOrThrow<{ draft: any }>(res);
}

export async function previewGstReturn(
  returnType: 'GSTR1' | 'GSTR3B' | 'GSTR4' | 'GSTR9' | 'GSTR9C',
  params?: {
    period?: string;
    dateFrom?: string;
    dateTo?: string;
    financialYear?: string;
    registrationGstin?: string;
  }
) {
  const headers = await getAuthHeaders();
  const qs = new URLSearchParams();
  if (params?.period) qs.set('period', params.period);
  if (params?.dateFrom) qs.set('dateFrom', params.dateFrom);
  if (params?.dateTo) qs.set('dateTo', params.dateTo);
  if (params?.financialYear) qs.set('financialYear', params.financialYear);
  if (params?.registrationGstin) qs.set('registrationGstin', params.registrationGstin);
  const res = await fetch(`/api/gst/returns/preview/${returnType}?${qs.toString()}`, { headers });
  return parseJsonOrThrow<{ returnType: string; preparationOnly: boolean; data: any }>(res);
}

export async function listGstReturnDrafts() {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/gst/returns/drafts', { headers });
  const data = await parseJsonOrThrow<{ drafts: any[] }>(res);
  return data.drafts || [];
}

export async function transitionGstReturnStatus(id: string, status: 'draft' | 'reviewed' | 'locked') {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/gst/returns/drafts/${encodeURIComponent(id)}/status`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ status }),
  });
  return parseJsonOrThrow<{ draft: any }>(res);
}

async function triggerBlobDownload(res: Response, fallbackFileName: string) {
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error || `Export failed (${res.status})`);
  }
  const blob = await res.blob();
  const disp = res.headers.get('content-disposition') || '';
  const m = disp.match(/filename="([^"]+)"/);
  const fileName = m?.[1] || fallbackFileName;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export async function downloadGstReturnFile(params: {
  returnType: 'GSTR1' | 'GSTR3B' | 'GSTR4' | 'GSTR9' | 'GSTR9C';
  format: 'json' | 'xlsx' | 'csv' | 'pdf';
  period?: string;
  dateFrom?: string;
  dateTo?: string;
  financialYear?: string;
  registrationGstin?: string;
}) {
  const headers = await getAuthHeaders();
  const qs = new URLSearchParams({ format: params.format });
  if (params.period) qs.set('period', params.period);
  if (params.dateFrom) qs.set('dateFrom', params.dateFrom);
  if (params.dateTo) qs.set('dateTo', params.dateTo);
  if (params.financialYear) qs.set('financialYear', params.financialYear);
  if (params.registrationGstin) qs.set('registrationGstin', params.registrationGstin);

  const res = await fetch(`/api/gst/returns/export/${params.returnType}?${qs.toString()}`, {
    headers: {
      Authorization: headers.Authorization,
      ...(headers['x-business-id'] ? { 'x-business-id': headers['x-business-id'] } : {}),
    },
  });
  await triggerBlobDownload(res, `${params.returnType}_OfflinePrep.${params.format}`);
}

export async function fetchGstRegisters(
  registerType: string,
  filters?: { dateFrom?: string; dateTo?: string; partyId?: string; registrationGstin?: string }
) {
  const headers = await getAuthHeaders();
  const qs = new URLSearchParams({ type: registerType });
  if (filters?.dateFrom) qs.set('dateFrom', filters.dateFrom);
  if (filters?.dateTo) qs.set('dateTo', filters.dateTo);
  if (filters?.partyId) qs.set('partyId', filters.partyId);
  if (filters?.registrationGstin) qs.set('registrationGstin', filters.registrationGstin);
  const res = await fetch(`/api/gst/registers?${qs.toString()}`, { headers });
  return parseJsonOrThrow<{ registerType: string; rows: any[]; summary: any }>(res);
}

export async function downloadGstRegisterFile(
  registerType: string,
  format: 'json' | 'xlsx' | 'csv' | 'pdf',
  filters?: { dateFrom?: string; dateTo?: string; partyId?: string; registrationGstin?: string }
) {
  const headers = await getAuthHeaders();
  const qs = new URLSearchParams({ type: registerType, format });
  if (filters?.dateFrom) qs.set('dateFrom', filters.dateFrom);
  if (filters?.dateTo) qs.set('dateTo', filters.dateTo);
  if (filters?.partyId) qs.set('partyId', filters.partyId);
  if (filters?.registrationGstin) qs.set('registrationGstin', filters.registrationGstin);
  const res = await fetch(`/api/gst/registers/export?${qs.toString()}`, {
    headers: {
      Authorization: headers.Authorization,
      ...(headers['x-business-id'] ? { 'x-business-id': headers['x-business-id'] } : {}),
    },
  });
  await triggerBlobDownload(res, `GST_Register_${registerType}.${format}`);
}

export async function importGstr2bFile(payload: {
  period: string;
  fileName: string;
  textContent?: string;
  base64Content?: string;
  commit?: boolean;
  toleranceRupees?: number;
}) {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/gst/gstr2b/import', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  return parseJsonOrThrow<any>(res);
}

export async function listGstr2bBatches() {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/gst/gstr2b/batches', { headers });
  const data = await parseJsonOrThrow<{ batches: any[] }>(res);
  return data.batches || [];
}

export async function getGstr2bBatchDetail(batchId: string) {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/gst/gstr2b/batches/${encodeURIComponent(batchId)}`, { headers });
  const data = await parseJsonOrThrow<{ batch: any }>(res);
  return data.batch;
}

export async function resolveGstr2bMatch(
  matchId: string,
  patch: {
    status?: string;
    decisionNotes?: string;
    itcClaimDecision?: string;
    bookInvoiceId?: string | null;
    bookExpenseId?: string | null;
    manualOverride?: boolean;
  }
) {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/gst/gstr2b/matches/${encodeURIComponent(matchId)}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify(patch),
  });
  return parseJsonOrThrow<{ match: any }>(res);
}

export async function downloadGstr2bReconFile(batchId: string, format: 'json' | 'xlsx' | 'csv' | 'pdf') {
  const headers = await getAuthHeaders();
  const res = await fetch(
    `/api/gst/gstr2b/batches/${encodeURIComponent(batchId)}/export?format=${format}`,
    {
      headers: {
        Authorization: headers.Authorization,
        ...(headers['x-business-id'] ? { 'x-business-id': headers['x-business-id'] } : {}),
      },
    }
  );
  await triggerBlobDownload(res, `GSTR2B_Recon_${batchId}.${format}`);
}

export async function listEwayBillPreps(): Promise<EwayBillPrepDTO[]> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/gst/eway-bills', { headers });
  const data = await parseJsonOrThrow<{ ewayBills: EwayBillPrepDTO[] }>(res);
  return data.ewayBills || [];
}

export async function saveEwayBillPrep(payload: Record<string, any>): Promise<EwayBillPrepDTO> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/gst/eway-bills', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{ ewayBill: EwayBillPrepDTO }>(res);
  return data.ewayBill;
}

export async function deleteEwayBillPrep(ewbId: string): Promise<void> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/gst/eway-bills/${encodeURIComponent(ewbId)}`, {
    method: 'DELETE',
    headers,
  });
  await parseJsonOrThrow(res);
}

export async function downloadEwayBillFile(
  ewbId: string,
  invoiceNumber: string,
  format: 'json' | 'pdf' = 'json'
) {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/gst/eway-bills/${encodeURIComponent(ewbId)}/export?format=${format}`, {
    headers: {
      Authorization: headers.Authorization,
      ...(headers['x-business-id'] ? { 'x-business-id': headers['x-business-id'] } : {}),
    },
  });
  await triggerBlobDownload(
    res,
    `EWB_Prep_${invoiceNumber.replace(/[^a-zA-Z0-9_-]/g, '_')}.${format}`
  );
}

export async function downloadEwayBillJsonFile(ewbId: string, invoiceNumber: string) {
  return downloadEwayBillFile(ewbId, invoiceNumber, 'json');
}
