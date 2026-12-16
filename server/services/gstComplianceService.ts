import crypto from 'crypto';
import * as XLSX from 'xlsx';
import { getSupabaseAdmin } from '../lib/supabaseAdmin';
import { computeIndianFY } from './concurrencyService';
import { BusinessProfile, Expense, Invoice, Party } from '../../src/types';
import { round2 } from '../../src/utils/decimal';
import { GST_STATE_CODES, GST_SUPPLY_CATEGORIES } from '../../src/services/gst/gstConstants';
import {
  GstRateRecord,
  GstRateHistoryEntry,
  listEffectiveGstRates,
  SYSTEM_DEFAULT_GST_RATES,
  validateGstRateCandidate,
} from '../../src/services/gst/gstRateService';
import { calculateGstDocument } from '../../src/utils/gstEngine';
import {
  buildGstr1OfflineJson,
  buildGstr1Report,
  buildGstr1WorkbookBuffer,
} from '../../src/services/gst/gstr1Engine';
import {
  buildGstr3bOfflineJson,
  buildGstr3bReport,
  buildGstr3bWorkbookBuffer,
} from '../../src/services/gst/gstr3bEngine';
import {
  buildGstr4Report,
  buildGstr9Report,
  buildGstr9WorkbookBuffer,
} from '../../src/services/gst/gstrAnnualAndCompEngine';
import {
  Gstr2bMatchStatus,
  ParsedGstr2bLine,
  parseGstr2bUpload,
  reconcileGstr2bAgainstBooks,
} from '../../src/services/gst/gstr2bReconEngine';
import {
  buildEwayBillOfflineJson,
  EwayBillPreparationInput,
  EwbTransMode,
  validateEwayBillPreparation,
} from '../../src/services/gst/ewayBillPrepEngine';
import { validateGstinDetails } from '../../packages/validation/index';
import { getHsnRepository, HsnRepository } from '../hsn/hsnRepository';
import { importWorkbookToSupabase, resolveDefaultWorkbookPath } from '../hsn/supabaseHsnImporter';
import { MobileSyncStore, SupabaseMobileSyncStore } from './mobileSyncService';

export class GstComplianceError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(message: string, code: string, statusCode = 400, details?: unknown) {
    super(message);
    this.name = 'GstComplianceError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export interface BusinessLutRecord {
  id: string;
  businessId: string;
  financialYear: string;
  lutNumber: string;
  filingDate?: string;
  validFrom: string;
  validTo: string;
  arnNumber?: string;
  status: 'active' | 'expired' | 'revoked';
  notes?: string;
  createdAt: string;
}

export interface GstChallanRecord {
  id: string;
  businessId: string;
  period: string; // YYYY-MM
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
  notes?: string;
  createdAt: string;
}

export interface GstReturnPeriodRecord {
  id: string;
  businessId: string;
  returnType: 'GSTR1' | 'GSTR3B' | 'GSTR4' | 'GSTR9' | 'GSTR9C';
  periodKey: string;
  financialYear: string;
  dateFrom: string;
  dateTo: string;
  status: 'draft' | 'reviewed' | 'locked';
  summaryPayload?: Record<string, unknown>;
  validationErrors?: unknown[];
  generatedAt: string;
  updatedAt: string;
}

export interface Gstr2bBatchRecord {
  id: string;
  businessId: string;
  period: string;
  fileName: string;
  fileFormat: 'json' | 'xlsx' | 'csv';
  fileChecksum: string;
  status: 'imported' | 'reconciled' | 'archived';
  totalRecords: number;
  matchedCount: number;
  partialCount: number;
  mismatchedCount: number;
  missingInBooksCount: number;
  missingIn2bCount: number;
  duplicateCount: number;
  lines: ParsedGstr2bLine[];
  matches: Array<any>;
  createdAt: string;
}

export interface EwayBillPrepRecord {
  id: string;
  businessId: string;
  invoiceId: string;
  invoiceNumber: string;
  date: string;
  consignmentValue: number;
  applicable: boolean;
  applicabilityReason: string;
  transMode: EwbTransMode;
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
  validationErrors: string[];
  validationWarnings: string[];
  offlineJson: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface GstDocumentFileRecord {
  id: string;
  businessId: string;
  docCategory: 'GSTR1' | 'GSTR3B' | 'GSTR4' | 'GSTR9' | 'GSTR9C' | 'GSTR2B' | 'EWAY_BILL' | 'CHALLAN';
  periodKey?: string;
  fileName: string;
  mimeType: string;
  checksum: string;
  createdAt: string;
  preparationOnly: true;
}

export interface GstComplianceStore {
  listRates(businessId: string, opts?: { includeInactive?: boolean; asOfDate?: string; codeType?: 'HSN' | 'SAC' }): Promise<GstRateRecord[]>;
  upsertRate(businessId: string, rate: Partial<GstRateRecord>, actorId?: string): Promise<GstRateRecord>;
  listRateHistory?(businessId: string, rateMasterId?: string): Promise<GstRateHistoryEntry[]>;

  listLuts(businessId: string): Promise<BusinessLutRecord[]>;
  saveLut(businessId: string, lut: BusinessLutRecord): Promise<BusinessLutRecord>;

  listChallans(businessId: string): Promise<GstChallanRecord[]>;
  saveChallan(businessId: string, challan: GstChallanRecord): Promise<GstChallanRecord>;
  deleteChallan(businessId: string, challanId: string): Promise<void>;

  listReturnPeriods(businessId: string): Promise<GstReturnPeriodRecord[]>;
  saveReturnPeriod(businessId: string, record: GstReturnPeriodRecord): Promise<GstReturnPeriodRecord>;

  listGstr2bBatches(businessId: string): Promise<Gstr2bBatchRecord[]>;
  getGstr2bBatch(businessId: string, batchId: string): Promise<Gstr2bBatchRecord | null>;
  saveGstr2bBatch(businessId: string, batch: Gstr2bBatchRecord): Promise<Gstr2bBatchRecord>;
  updateGstr2bMatchDecision(
    businessId: string,
    matchId: string,
    patch: { status?: Gstr2bMatchStatus; decisionNotes?: string; itcClaimDecision?: string }
  ): Promise<any>;

  listEwayBills(businessId: string): Promise<EwayBillPrepRecord[]>;
  saveEwayBill(businessId: string, rec: EwayBillPrepRecord): Promise<EwayBillPrepRecord>;

  listDocumentFiles(businessId: string): Promise<GstDocumentFileRecord[]>;
  saveDocumentFile(businessId: string, file: GstDocumentFileRecord): Promise<GstDocumentFileRecord>;
}

function isSchemaMissing(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = String(err.message || '');
  return code === '42P01' || code === 'PGRST205' || msg.includes('does not exist') || msg.includes('schema cache');
}

interface EmbeddedGstBucket {
  rates: GstRateRecord[];
  luts: BusinessLutRecord[];
  challans: GstChallanRecord[];
  returnPeriods: GstReturnPeriodRecord[];
  gstr2bBatches: Gstr2bBatchRecord[];
  ewayBills: EwayBillPrepRecord[];
  documentFiles: GstDocumentFileRecord[];
}

const DEFAULT_BUCKET = (): EmbeddedGstBucket => ({
  rates: [],
  luts: [],
  challans: [],
  returnPeriods: [],
  gstr2bBatches: [],
  ewayBills: [],
  documentFiles: [],
});

export class InMemoryGstComplianceStore implements GstComplianceStore {
  private buckets = new Map<string, EmbeddedGstBucket>();

  private b(businessId: string): EmbeddedGstBucket {
    if (!this.buckets.has(businessId)) {
      this.buckets.set(businessId, DEFAULT_BUCKET());
    }
    return this.buckets.get(businessId)!;
  }

  private rateHistoryMap = new Map<string, GstRateHistoryEntry[]>();

  async listRates(businessId: string, opts?: { includeInactive?: boolean; asOfDate?: string; codeType?: 'HSN' | 'SAC' }) {
    const custom = this.b(businessId).rates;
    if (opts?.includeInactive && !opts?.asOfDate) {
      return [...SYSTEM_DEFAULT_GST_RATES, ...custom];
    }
    return listEffectiveGstRates({
      customRates: custom,
      includeInactive: opts?.includeInactive,
      asOfDate: opts?.asOfDate,
      codeType: opts?.codeType,
    });
  }
  async upsertRate(businessId: string, input: Partial<GstRateRecord>) {
    const id = input.id || `rate_${crypto.randomUUID().slice(0, 10)}`;
    const pct = Number(input.gstRate ?? 18);
    const half = round2(pct / 2);
    const rec: GstRateRecord = {
      id,
      businessId,
      rateCode: input.rateCode || `CUSTOM_${pct}`,
      rateName: input.rateName || `Custom ${pct}%`,
      gstRate: pct,
      cgstRate: input.cgstRate ?? half,
      sgstRate: input.sgstRate ?? half,
      utgstRate: input.utgstRate ?? half,
      igstRate: input.igstRate ?? pct,
      cessRate: Number(input.cessRate ?? 0),
      cessFixedPerUnit: Number(input.cessFixedPerUnit ?? 0),
      supplyCategory: input.supplyCategory || 'taxable',
      applicableCodeType: input.applicableCodeType || 'BOTH',
      applicableHsnSac: input.applicableHsnSac || null,
      effectiveFrom: input.effectiveFrom || new Date().toISOString().slice(0, 10),
      effectiveTo: input.effectiveTo || null,
      isActive: input.isActive !== false,
      isSystem: false,
      notes: input.notes || null,
    };
    const arr = this.b(businessId).rates;
    const idx = arr.findIndex((r) => r.id === id);
    if (idx >= 0) arr[idx] = rec;
    else arr.push(rec);

    const hist = this.rateHistoryMap.get(businessId) || [];
    hist.unshift({
      id: `grh_${crypto.randomUUID().slice(0, 10)}`,
      rateMasterId: rec.id,
      gstRate: rec.gstRate,
      cessRate: rec.cessRate,
      cessFixedPerUnit: rec.cessFixedPerUnit,
      supplyCategory: rec.supplyCategory,
      effectiveFrom: rec.effectiveFrom,
      effectiveTo: rec.effectiveTo,
      changeReason: rec.notes || (idx >= 0 ? 'Updated rate' : 'Created rate'),
      recordedAt: new Date().toISOString(),
    });
    this.rateHistoryMap.set(businessId, hist);
    return rec;
  }
  async listRateHistory(businessId: string, rateMasterId?: string) {
    const list = this.rateHistoryMap.get(businessId) || [];
    return rateMasterId ? list.filter((h) => h.rateMasterId === rateMasterId) : list;
  }

  async listLuts(businessId: string) {
    return [...this.b(businessId).luts];
  }
  async saveLut(businessId: string, lut: BusinessLutRecord) {
    const arr = this.b(businessId).luts;
    const idx = arr.findIndex((l) => l.id === lut.id);
    if (idx >= 0) arr[idx] = lut;
    else arr.unshift(lut);
    return lut;
  }

  async listChallans(businessId: string) {
    return [...this.b(businessId).challans];
  }
  async saveChallan(businessId: string, challan: GstChallanRecord) {
    const arr = this.b(businessId).challans;
    const idx = arr.findIndex((c) => c.id === challan.id);
    if (idx >= 0) arr[idx] = challan;
    else arr.unshift(challan);
    return challan;
  }
  async deleteChallan(businessId: string, challanId: string) {
    this.b(businessId).challans = this.b(businessId).challans.filter((c) => c.id !== challanId);
  }

  async listReturnPeriods(businessId: string) {
    return [...this.b(businessId).returnPeriods];
  }
  async saveReturnPeriod(businessId: string, record: GstReturnPeriodRecord) {
    const arr = this.b(businessId).returnPeriods;
    const idx = arr.findIndex((r) => r.id === record.id);
    if (idx >= 0) arr[idx] = record;
    else arr.unshift(record);
    return record;
  }

  async listGstr2bBatches(businessId: string) {
    return [...this.b(businessId).gstr2bBatches];
  }
  async getGstr2bBatch(businessId: string, batchId: string) {
    return this.b(businessId).gstr2bBatches.find((x) => x.id === batchId) || null;
  }
  async saveGstr2bBatch(businessId: string, batch: Gstr2bBatchRecord) {
    const arr = this.b(businessId).gstr2bBatches;
    const idx = arr.findIndex((x) => x.id === batch.id);
    if (idx >= 0) arr[idx] = batch;
    else arr.unshift(batch);
    return batch;
  }
  async updateGstr2bMatchDecision(
    businessId: string,
    matchId: string,
    patch: { status?: Gstr2bMatchStatus; decisionNotes?: string; itcClaimDecision?: string }
  ) {
    for (const b of this.b(businessId).gstr2bBatches) {
      const m = b.matches.find((x) => x.id === matchId);
      if (m) {
        if (patch.status) m.status = patch.status;
        if (patch.decisionNotes !== undefined) m.decisionNotes = patch.decisionNotes;
        if (patch.itcClaimDecision !== undefined) m.itcClaimDecision = patch.itcClaimDecision;
        return m;
      }
    }
    throw new GstComplianceError('Reconciliation match not found.', 'MATCH_NOT_FOUND', 404);
  }

  async listEwayBills(businessId: string) {
    return [...this.b(businessId).ewayBills];
  }
  async saveEwayBill(businessId: string, rec: EwayBillPrepRecord) {
    const arr = this.b(businessId).ewayBills;
    const idx = arr.findIndex((x) => x.id === rec.id);
    if (idx >= 0) arr[idx] = rec;
    else arr.unshift(rec);
    return rec;
  }

  async listDocumentFiles(businessId: string) {
    return [...this.b(businessId).documentFiles];
  }
  async saveDocumentFile(businessId: string, file: GstDocumentFileRecord) {
    this.b(businessId).documentFiles.unshift(file);
    return file;
  }
}

export class SupabaseGstComplianceStore implements GstComplianceStore {
  private async readEmbeddedBucket(businessId: string): Promise<{ settingsPayload: Record<string, any>; bucket: EmbeddedGstBucket }> {
    const admin = getSupabaseAdmin();
    const { data } = await admin.from('businesses').select('settings_payload').eq('id', businessId).maybeSingle();
    const settingsPayload =
      data?.settings_payload && typeof data.settings_payload === 'object' ? { ...data.settings_payload } : {};
    const rawBucket = settingsPayload.gstComplianceStore || {};
    return {
      settingsPayload,
      bucket: {
        rates: Array.isArray(rawBucket.rates) ? rawBucket.rates : [],
        luts: Array.isArray(rawBucket.luts) ? rawBucket.luts : [],
        challans: Array.isArray(rawBucket.challans) ? rawBucket.challans : [],
        returnPeriods: Array.isArray(rawBucket.returnPeriods) ? rawBucket.returnPeriods : [],
        gstr2bBatches: Array.isArray(rawBucket.gstr2bBatches) ? rawBucket.gstr2bBatches : [],
        ewayBills: Array.isArray(rawBucket.ewayBills) ? rawBucket.ewayBills : [],
        documentFiles: Array.isArray(rawBucket.documentFiles) ? rawBucket.documentFiles : [],
      },
    };
  }

  private async writeEmbeddedBucket(businessId: string, mutate: (b: EmbeddedGstBucket) => void) {
    const admin = getSupabaseAdmin();
    const { settingsPayload, bucket } = await this.readEmbeddedBucket(businessId);
    mutate(bucket);
    await admin
      .from('businesses')
      .update({
        settings_payload: { ...settingsPayload, gstComplianceStore: bucket },
        updated_at: new Date().toISOString(),
      })
      .eq('id', businessId);
  }

  async listRates(
    businessId: string,
    opts?: { includeInactive?: boolean; asOfDate?: string; codeType?: 'HSN' | 'SAC' }
  ): Promise<GstRateRecord[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('gst_rate_master')
      .select('*')
      .or(`business_id.is.null,business_id.eq.${businessId}`);
    if (error && isSchemaMissing(error)) {
      const { bucket } = await this.readEmbeddedBucket(businessId);
      if (opts?.includeInactive && !opts?.asOfDate) {
        return [...SYSTEM_DEFAULT_GST_RATES, ...bucket.rates];
      }
      return listEffectiveGstRates({
        customRates: bucket.rates,
        includeInactive: opts?.includeInactive,
        asOfDate: opts?.asOfDate,
        codeType: opts?.codeType,
      });
    }
    if (error) throw new GstComplianceError(error.message, 'DB_ERROR', 500);
    const custom: GstRateRecord[] = (data || [])
      .filter((r: any) => Boolean(r.business_id))
      .map((r: any) => {
        const pct = Number(r.gst_rate ?? r.rate_percent ?? 0);
        const half = round2(pct / 2);
        return {
          id: String(r.id),
          businessId: String(r.business_id),
          rateCode: String(r.rate_code || `CUSTOM_${pct}`),
          rateName: String(r.rate_name || `Custom ${pct}%`),
          gstRate: pct,
          cgstRate: Number(r.cgst_rate ?? half),
          sgstRate: Number(r.sgst_rate ?? half),
          utgstRate: Number(r.utgst_rate ?? half),
          igstRate: Number(r.igst_rate ?? pct),
          cessRate: Number(r.cess_rate ?? r.cess_percent ?? 0),
          cessFixedPerUnit: Number(r.cess_fixed_per_unit ?? 0),
          supplyCategory: r.supply_category || 'taxable',
          applicableCodeType: r.applicable_code_type || 'BOTH',
          applicableHsnSac: r.applicable_hsn_sac || r.hsn_or_sac_code || null,
          effectiveFrom: String(r.effective_from),
          effectiveTo: r.effective_to ? String(r.effective_to) : null,
          isActive: r.is_active !== false,
          isSystem: false,
          notes: r.notes || r.description || null,
        };
      });
    if (opts?.includeInactive && !opts?.asOfDate) {
      return [...SYSTEM_DEFAULT_GST_RATES, ...custom];
    }
    return listEffectiveGstRates({
      customRates: custom,
      includeInactive: opts?.includeInactive,
      asOfDate: opts?.asOfDate,
      codeType: opts?.codeType,
    });
  }

  async upsertRate(businessId: string, input: Partial<GstRateRecord>, actorId?: string): Promise<GstRateRecord> {
    const pct = Number(input.gstRate ?? 18);
    const half = round2(pct / 2);
    const rec: GstRateRecord = {
      id: input.id || `rate_${crypto.randomUUID().slice(0, 10)}`,
      businessId,
      rateCode: input.rateCode || `CUSTOM_${pct}`,
      rateName: input.rateName || `Custom ${pct}%`,
      gstRate: pct,
      cgstRate: input.cgstRate ?? half,
      sgstRate: input.sgstRate ?? half,
      utgstRate: input.utgstRate ?? half,
      igstRate: input.igstRate ?? pct,
      cessRate: Number(input.cessRate ?? 0),
      cessFixedPerUnit: Number(input.cessFixedPerUnit ?? 0),
      supplyCategory: input.supplyCategory || 'taxable',
      applicableCodeType: input.applicableCodeType || 'BOTH',
      applicableHsnSac: input.applicableHsnSac || null,
      effectiveFrom: input.effectiveFrom || new Date().toISOString().slice(0, 10),
      effectiveTo: input.effectiveTo || null,
      isActive: input.isActive !== false,
      isSystem: false,
      notes: input.notes || null,
    };
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('gst_rate_master').upsert({
      id: rec.id,
      business_id: businessId,
      rate_code: rec.rateCode,
      rate_name: rec.rateName,
      gst_rate: rec.gstRate,
      cgst_rate: rec.cgstRate,
      sgst_rate: rec.sgstRate,
      utgst_rate: rec.utgstRate,
      igst_rate: rec.igstRate,
      cess_rate: rec.cessRate || 0,
      cess_fixed_per_unit: rec.cessFixedPerUnit || 0,
      supply_category: rec.supplyCategory,
      applicable_code_type: rec.applicableCodeType,
      applicable_hsn_sac: rec.applicableHsnSac || null,
      effective_from: rec.effectiveFrom,
      effective_to: rec.effectiveTo || null,
      notes: rec.notes || null,
      is_active: rec.isActive,
      updated_at: new Date().toISOString(),
    });
    if (error && isSchemaMissing(error)) {
      await this.writeEmbeddedBucket(businessId, (b) => {
        const idx = b.rates.findIndex((r) => r.id === rec.id);
        if (idx >= 0) b.rates[idx] = rec;
        else b.rates.push(rec);
      });
      return rec;
    }
    if (error) throw new GstComplianceError(error.message, 'DB_ERROR', 500);

    try {
      await admin.from('gst_rate_history').insert({
        id: `grh_${crypto.randomUUID().slice(0, 12)}`,
        business_id: businessId,
        rate_master_id: rec.id,
        gst_rate: rec.gstRate,
        cess_rate: rec.cessRate || 0,
        cess_fixed_per_unit: rec.cessFixedPerUnit || 0,
        supply_category: rec.supplyCategory,
        effective_from: rec.effectiveFrom,
        effective_to: rec.effectiveTo || null,
        changed_by: actorId || null,
        change_reason: input.notes || (input.id ? 'Updated custom GST rate' : 'Created custom GST rate'),
      });
    } catch {
      // Optional audit table fallback when older schema lacks gst_rate_history
    }

    return rec;
  }

  async listRateHistory(businessId: string, rateMasterId?: string): Promise<GstRateHistoryEntry[]> {
    const admin = getSupabaseAdmin();
    let q = admin
      .from('gst_rate_history')
      .select('*')
      .eq('business_id', businessId)
      .order('recorded_at', { ascending: false });
    if (rateMasterId) q = q.eq('rate_master_id', rateMasterId);
    const { data, error } = await q;
    if (error) return [];
    return (data || []).map((h: any) => ({
      id: String(h.id),
      rateMasterId: String(h.rate_master_id),
      gstRate: Number(h.gst_rate || 0),
      cessRate: Number(h.cess_rate || 0),
      cessFixedPerUnit: Number(h.cess_fixed_per_unit || 0),
      supplyCategory: h.supply_category || 'taxable',
      effectiveFrom: String(h.effective_from),
      effectiveTo: h.effective_to ? String(h.effective_to) : null,
      changeReason: h.change_reason || null,
      recordedAt: String(h.recorded_at),
    }));
  }

  async listLuts(businessId: string): Promise<BusinessLutRecord[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('business_lut_records')
      .select('*')
      .eq('business_id', businessId)
      .order('valid_from', { ascending: false });
    if (error && isSchemaMissing(error)) {
      return (await this.readEmbeddedBucket(businessId)).bucket.luts;
    }
    if (error) throw new GstComplianceError(error.message, 'DB_ERROR', 500);
    return (data || []).map((r: any) => ({
      id: String(r.id),
      businessId: String(r.business_id),
      financialYear: String(r.financial_year),
      lutNumber: String(r.lut_number),
      filingDate: r.filing_date || undefined,
      validFrom: String(r.valid_from),
      validTo: String(r.valid_to),
      arnNumber: r.arn_number || undefined,
      status: r.status || 'active',
      notes: r.notes || undefined,
      createdAt: String(r.created_at),
    }));
  }

  async saveLut(businessId: string, lut: BusinessLutRecord): Promise<BusinessLutRecord> {
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('business_lut_records').upsert({
      id: lut.id,
      business_id: businessId,
      financial_year: lut.financialYear,
      lut_number: lut.lutNumber,
      filing_date: lut.filingDate || null,
      valid_from: lut.validFrom,
      valid_to: lut.validTo,
      arn_number: lut.arnNumber || null,
      status: lut.status,
      notes: lut.notes || null,
      updated_at: new Date().toISOString(),
    });
    if (error && isSchemaMissing(error)) {
      await this.writeEmbeddedBucket(businessId, (b) => {
        const idx = b.luts.findIndex((x) => x.id === lut.id);
        if (idx >= 0) b.luts[idx] = lut;
        else b.luts.unshift(lut);
      });
      return lut;
    }
    if (error) throw new GstComplianceError(error.message, 'DB_ERROR', 500);
    return lut;
  }

  async listChallans(businessId: string): Promise<GstChallanRecord[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('gst_challans')
      .select('*')
      .eq('business_id', businessId)
      .order('challan_date', { ascending: false });
    if (error && isSchemaMissing(error)) {
      return (await this.readEmbeddedBucket(businessId)).bucket.challans;
    }
    if (error) throw new GstComplianceError(error.message, 'DB_ERROR', 500);
    return (data || []).map((r: any) => ({
      id: String(r.id),
      businessId: String(r.business_id),
      period: String(r.period),
      challanDate: String(r.challan_date),
      cpin: r.cpin || undefined,
      cin: r.cin || undefined,
      bankName: r.bank_name || undefined,
      paymentMode: String(r.payment_mode || 'Bank'),
      igstAmount: Number(r.igst_amount || 0),
      cgstAmount: Number(r.cgst_amount || 0),
      sgstAmount: Number(r.sgst_amount || 0),
      utgstAmount: Number(r.utgst_amount || 0),
      cessAmount: Number(r.cess_amount || 0),
      interestAmount: Number(r.interest_amount || 0),
      lateFeeAmount: Number(r.late_fee_amount || 0),
      penaltyAmount: Number(r.penalty_amount || 0),
      totalAmount: Number(r.total_amount || 0),
      status: r.status || 'recorded',
      notes: r.notes || undefined,
      createdAt: String(r.created_at),
    }));
  }

  async saveChallan(businessId: string, challan: GstChallanRecord): Promise<GstChallanRecord> {
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('gst_challans').upsert({
      id: challan.id,
      business_id: businessId,
      period: challan.period,
      challan_date: challan.challanDate,
      cpin: challan.cpin || null,
      cin: challan.cin || null,
      bank_name: challan.bankName || null,
      payment_mode: challan.paymentMode,
      igst_amount: challan.igstAmount,
      cgst_amount: challan.cgstAmount,
      sgst_amount: challan.sgstAmount,
      utgst_amount: challan.utgstAmount,
      cess_amount: challan.cessAmount,
      interest_amount: challan.interestAmount,
      late_fee_amount: challan.lateFeeAmount,
      penalty_amount: challan.penaltyAmount,
      total_amount: challan.totalAmount,
      status: challan.status,
      notes: challan.notes || null,
      updated_at: new Date().toISOString(),
    });
    if (error && isSchemaMissing(error)) {
      await this.writeEmbeddedBucket(businessId, (b) => {
        const idx = b.challans.findIndex((x) => x.id === challan.id);
        if (idx >= 0) b.challans[idx] = challan;
        else b.challans.unshift(challan);
      });
      return challan;
    }
    if (error) throw new GstComplianceError(error.message, 'DB_ERROR', 500);
    return challan;
  }

  async deleteChallan(businessId: string, challanId: string): Promise<void> {
    const admin = getSupabaseAdmin();
    const { error } = await admin
      .from('gst_challans')
      .delete()
      .eq('business_id', businessId)
      .eq('id', challanId);
    if (error && isSchemaMissing(error)) {
      await this.writeEmbeddedBucket(businessId, (b) => {
        b.challans = b.challans.filter((x) => x.id !== challanId);
      });
      return;
    }
    if (error) throw new GstComplianceError(error.message, 'DB_ERROR', 500);
  }

  async listReturnPeriods(businessId: string): Promise<GstReturnPeriodRecord[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('gst_return_periods')
      .select('*')
      .eq('business_id', businessId)
      .order('updated_at', { ascending: false });
    if (error && isSchemaMissing(error)) {
      return (await this.readEmbeddedBucket(businessId)).bucket.returnPeriods;
    }
    if (error) throw new GstComplianceError(error.message, 'DB_ERROR', 500);
    return (data || []).map((r: any) => ({
      id: String(r.id),
      businessId: String(r.business_id),
      returnType: r.return_type,
      periodKey: String(r.period_key),
      financialYear: String(r.financial_year),
      dateFrom: String(r.date_from),
      dateTo: String(r.date_to),
      status: r.status || 'draft',
      summaryPayload: r.summary_payload || undefined,
      validationErrors: r.validation_errors || [],
      generatedAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  async saveReturnPeriod(businessId: string, rec: GstReturnPeriodRecord): Promise<GstReturnPeriodRecord> {
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('gst_return_periods').upsert({
      id: rec.id,
      business_id: businessId,
      return_type: rec.returnType,
      period_key: rec.periodKey,
      financial_year: rec.financialYear,
      date_from: rec.dateFrom,
      date_to: rec.dateTo,
      status: rec.status,
      summary_payload: rec.summaryPayload || null,
      validation_errors: rec.validationErrors || [],
      updated_at: rec.updatedAt,
    });
    if (error && isSchemaMissing(error)) {
      await this.writeEmbeddedBucket(businessId, (b) => {
        const idx = b.returnPeriods.findIndex((x) => x.id === rec.id);
        if (idx >= 0) b.returnPeriods[idx] = rec;
        else b.returnPeriods.unshift(rec);
      });
      return rec;
    }
    if (error) throw new GstComplianceError(error.message, 'DB_ERROR', 500);
    return rec;
  }

  async listGstr2bBatches(businessId: string): Promise<Gstr2bBatchRecord[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('gstr2b_import_batches')
      .select('*')
      .eq('business_id', businessId)
      .order('created_at', { ascending: false });
    if (error && isSchemaMissing(error)) {
      return (await this.readEmbeddedBucket(businessId)).bucket.gstr2bBatches;
    }
    if (error) throw new GstComplianceError(error.message, 'DB_ERROR', 500);
    return (data || []).map((r: any) => ({
      id: String(r.id),
      businessId: String(r.business_id),
      period: String(r.period),
      fileName: String(r.file_name),
      fileFormat: r.file_format,
      fileChecksum: String(r.file_checksum),
      status: r.status || 'reconciled',
      totalRecords: Number(r.total_records || 0),
      matchedCount: Number(r.matched_count || 0),
      partialCount: Number(r.partial_count || 0),
      mismatchedCount: Number(r.mismatched_count || 0),
      missingInBooksCount: Number(r.missing_in_books_count || 0),
      missingIn2bCount: Number(r.missing_in_2b_count || 0),
      duplicateCount: Number(r.duplicate_count || 0),
      lines: [],
      matches: [],
      createdAt: String(r.created_at),
    }));
  }

  async getGstr2bBatch(businessId: string, batchId: string): Promise<Gstr2bBatchRecord | null> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('gstr2b_import_batches')
      .select('*')
      .eq('business_id', businessId)
      .eq('id', batchId)
      .maybeSingle();
    if (error && isSchemaMissing(error)) {
      return (await this.readEmbeddedBucket(businessId)).bucket.gstr2bBatches.find((x) => x.id === batchId) || null;
    }
    if (!data) return null;
    const [{ data: lines }, { data: matches }] = await Promise.all([
      admin.from('gstr2b_lines').select('*').eq('batch_id', batchId),
      admin.from('gstr2b_reconciliation_matches').select('*').eq('batch_id', batchId),
    ]);
    return {
      id: String(data.id),
      businessId: String(data.business_id),
      period: String(data.period),
      fileName: String(data.file_name),
      fileFormat: data.file_format,
      fileChecksum: String(data.file_checksum),
      status: data.status || 'reconciled',
      totalRecords: Number(data.total_records || 0),
      matchedCount: Number(data.matched_count || 0),
      partialCount: Number(data.partial_count || 0),
      mismatchedCount: Number(data.mismatched_count || 0),
      missingInBooksCount: Number(data.missing_in_books_count || 0),
      missingIn2bCount: Number(data.missing_in_2b_count || 0),
      duplicateCount: Number(data.duplicate_count || 0),
      lines: (lines || []) as ParsedGstr2bLine[],
      matches: matches || [],
      createdAt: String(data.created_at),
    };
  }

  async saveGstr2bBatch(businessId: string, batch: Gstr2bBatchRecord): Promise<Gstr2bBatchRecord> {
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('gstr2b_import_batches').upsert({
      id: batch.id,
      business_id: businessId,
      period: batch.period,
      file_name: batch.fileName,
      file_format: batch.fileFormat,
      file_checksum: batch.fileChecksum,
      status: batch.status,
      total_records: batch.totalRecords,
      matched_count: batch.matchedCount,
      partial_count: batch.partialCount,
      mismatched_count: batch.mismatchedCount,
      missing_in_books_count: batch.missingInBooksCount,
      missing_in_2b_count: batch.missingIn2bCount,
      duplicate_count: batch.duplicateCount,
      updated_at: new Date().toISOString(),
    });
    if (error && isSchemaMissing(error)) {
      await this.writeEmbeddedBucket(businessId, (b) => {
        const idx = b.gstr2bBatches.findIndex((x) => x.id === batch.id);
        if (idx >= 0) b.gstr2bBatches[idx] = batch;
        else b.gstr2bBatches.unshift(batch);
      });
      return batch;
    }
    if (error) throw new GstComplianceError(error.message, 'DB_ERROR', 500);
    return batch;
  }

  async updateGstr2bMatchDecision(
    businessId: string,
    matchId: string,
    patch: { status?: Gstr2bMatchStatus; decisionNotes?: string; itcClaimDecision?: string }
  ) {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('gstr2b_reconciliation_matches')
      .update({
        ...(patch.status ? { status: patch.status } : {}),
        ...(patch.decisionNotes !== undefined ? { decision_notes: patch.decisionNotes } : {}),
        ...(patch.itcClaimDecision !== undefined ? { itc_claim_decision: patch.itcClaimDecision } : {}),
        updated_at: new Date().toISOString(),
      })
      .eq('business_id', businessId)
      .eq('id', matchId)
      .select('*')
      .maybeSingle();
    if (error && isSchemaMissing(error)) {
      let updated: any = null;
      await this.writeEmbeddedBucket(businessId, (b) => {
        for (const batch of b.gstr2bBatches) {
          const m = batch.matches.find((x: any) => x.id === matchId);
          if (m) {
            if (patch.status) m.status = patch.status;
            if (patch.decisionNotes !== undefined) m.decisionNotes = patch.decisionNotes;
            if (patch.itcClaimDecision !== undefined) m.itcClaimDecision = patch.itcClaimDecision;
            updated = m;
          }
        }
      });
      if (!updated) throw new GstComplianceError('Match record not found.', 'MATCH_NOT_FOUND', 404);
      return updated;
    }
    if (error) throw new GstComplianceError(error.message, 'DB_ERROR', 500);
    return data;
  }

  async listEwayBills(businessId: string): Promise<EwayBillPrepRecord[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('eway_bill_preparations')
      .select('*')
      .eq('business_id', businessId)
      .order('created_at', { ascending: false });
    if (error && isSchemaMissing(error)) {
      return (await this.readEmbeddedBucket(businessId)).bucket.ewayBills;
    }
    if (error) throw new GstComplianceError(error.message, 'DB_ERROR', 500);
    return (data || []).map((r: any) => ({
      id: String(r.id),
      businessId: String(r.business_id),
      invoiceId: String(r.invoice_id),
      invoiceNumber: String(r.invoice_number),
      date: String(r.doc_date),
      consignmentValue: Number(r.consignment_value || 0),
      applicable: Boolean(r.applicable),
      applicabilityReason: String(r.applicability_reason || ''),
      transMode: r.trans_mode,
      vehicleType: r.vehicle_type || 'Regular',
      vehicleNo: r.vehicle_no || undefined,
      transporterId: r.transporter_id || undefined,
      transporterName: r.transporter_name || undefined,
      transDocNo: r.trans_doc_no || undefined,
      transDocDate: r.trans_doc_date || undefined,
      approxDistanceKm: Number(r.approx_distance_km || 0),
      fromPinCode: String(r.from_pin_code || ''),
      toPinCode: String(r.to_pin_code || ''),
      fromPlace: r.from_place || undefined,
      toPlace: r.to_place || undefined,
      status: r.status || 'draft',
      validationErrors: r.validation_errors || [],
      validationWarnings: r.validation_warnings || [],
      offlineJson: r.offline_json || {},
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  async saveEwayBill(businessId: string, rec: EwayBillPrepRecord): Promise<EwayBillPrepRecord> {
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('eway_bill_preparations').upsert({
      id: rec.id,
      business_id: businessId,
      invoice_id: rec.invoiceId,
      invoice_number: rec.invoiceNumber,
      doc_date: rec.date,
      consignment_value: rec.consignmentValue,
      applicable: rec.applicable,
      applicability_reason: rec.applicabilityReason,
      trans_mode: rec.transMode,
      vehicle_type: rec.vehicleType,
      vehicle_no: rec.vehicleNo || null,
      transporter_id: rec.transporterId || null,
      transporter_name: rec.transporterName || null,
      trans_doc_no: rec.transDocNo || null,
      trans_doc_date: rec.transDocDate || null,
      approx_distance_km: rec.approxDistanceKm,
      from_pin_code: rec.fromPinCode,
      to_pin_code: rec.toPinCode,
      from_place: rec.fromPlace || null,
      to_place: rec.toPlace || null,
      status: rec.status,
      validation_errors: rec.validationErrors,
      validation_warnings: rec.validationWarnings,
      offline_json: rec.offlineJson,
      updated_at: rec.updatedAt,
    });
    if (error && isSchemaMissing(error)) {
      await this.writeEmbeddedBucket(businessId, (b) => {
        const idx = b.ewayBills.findIndex((x) => x.id === rec.id);
        if (idx >= 0) b.ewayBills[idx] = rec;
        else b.ewayBills.unshift(rec);
      });
      return rec;
    }
    if (error) throw new GstComplianceError(error.message, 'DB_ERROR', 500);
    return rec;
  }

  async listDocumentFiles(businessId: string): Promise<GstDocumentFileRecord[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('gst_document_files')
      .select('*')
      .eq('business_id', businessId)
      .order('created_at', { ascending: false });
    if (error && isSchemaMissing(error)) {
      return (await this.readEmbeddedBucket(businessId)).bucket.documentFiles;
    }
    if (error) throw new GstComplianceError(error.message, 'DB_ERROR', 500);
    return (data || []).map((r: any) => ({
      id: String(r.id),
      businessId: String(r.business_id),
      docCategory: r.doc_category,
      periodKey: r.period_key || undefined,
      fileName: String(r.file_name),
      mimeType: String(r.mime_type || 'application/json'),
      checksum: String(r.checksum),
      createdAt: String(r.created_at),
      preparationOnly: true,
    }));
  }

  async saveDocumentFile(businessId: string, file: GstDocumentFileRecord): Promise<GstDocumentFileRecord> {
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('gst_document_files').insert({
      id: file.id,
      business_id: businessId,
      doc_category: file.docCategory,
      period_key: file.periodKey || null,
      file_name: file.fileName,
      mime_type: file.mimeType,
      checksum: file.checksum,
    });
    if (error && isSchemaMissing(error)) {
      await this.writeEmbeddedBucket(businessId, (b) => {
        b.documentFiles.unshift(file);
        b.documentFiles = b.documentFiles.slice(0, 100);
      });
      return file;
    }
    if (error) throw new GstComplianceError(error.message, 'DB_ERROR', 500);
    return file;
  }
}

export class GstComplianceService {
  constructor(
    private readonly store: GstComplianceStore = new SupabaseGstComplianceStore(),
    private readonly syncStore: MobileSyncStore = new SupabaseMobileSyncStore(),
    private readonly hsnRepo: HsnRepository = getHsnRepository()
  ) {}

  public getMasterStates() {
    return GST_STATE_CODES;
  }

  public getSupplyCategories() {
    return GST_SUPPLY_CATEGORIES;
  }

  public validateGstin(gstin: string, strictChecksum = false) {
    return validateGstinDetails(gstin, { required: true, strictChecksum });
  }

  public async listRates(
    businessId: string,
    opts?: { includeInactive?: boolean; asOfDate?: string; codeType?: 'HSN' | 'SAC' }
  ) {
    return this.store.listRates(businessId, opts);
  }

  public async saveRate(businessId: string, payload: Partial<GstRateRecord>, actorId?: string) {
    const existing = await this.store.listRates(businessId, { includeInactive: true });
    const businessOnly = existing.filter((r) => Boolean(r.businessId));
    const check = validateGstRateCandidate(payload, businessOnly);
    if (!check.valid) {
      throw new GstComplianceError(check.error || 'Invalid GST rate configuration.', 'INVALID_GST_RATE', 400);
    }
    return this.store.upsertRate(businessId, payload, actorId);
  }

  public async deactivateRate(businessId: string, rateId: string, actorId?: string) {
    const existing = await this.store.listRates(businessId, { includeInactive: true });
    const target = existing.find((r) => r.id === rateId && r.businessId === businessId);
    if (!target) {
      throw new GstComplianceError('Custom GST rate not found in this business.', 'NOT_FOUND', 404);
    }
    return this.store.upsertRate(businessId, { ...target, isActive: false }, actorId);
  }

  public async listRateHistory(businessId: string, rateMasterId?: string) {
    if (!this.store.listRateHistory) return [];
    return this.store.listRateHistory(businessId, rateMasterId);
  }

  public calculateAuthoritativePreview(body: {
    items: any[];
    options: Parameters<typeof calculateGstDocument>[1];
  }) {
    if (!Array.isArray(body?.items) || body.items.length === 0) {
      throw new GstComplianceError('At least one line item is required for GST calculation.', 'VALIDATION_ERROR', 400);
    }
    return calculateGstDocument(body.items, body.options);
  }

  public async getHsnSacStats() {
    return this.hsnRepo.getStats();
  }

  public async runHsnSacImport(force = false) {
    const workbookPath = resolveDefaultWorkbookPath();
    if (!workbookPath) {
      throw new GstComplianceError('HSN_SAC.xlsx workbook file could not be located on server.', 'WORKBOOK_NOT_FOUND', 404);
    }
    return importWorkbookToSupabase(workbookPath, { force });
  }

  public async listLuts(businessId: string) {
    return this.store.listLuts(businessId);
  }

  public async saveLut(businessId: string, payload: Partial<BusinessLutRecord>) {
    if (!payload.lutNumber || !String(payload.lutNumber).trim()) {
      throw new GstComplianceError('LUT number is required.', 'VALIDATION_ERROR', 400);
    }
    if (!payload.validFrom || !payload.validTo) {
      throw new GstComplianceError('Valid From and Valid To dates are required.', 'VALIDATION_ERROR', 400);
    }
    const lut: BusinessLutRecord = {
      id: payload.id || `lut_${crypto.randomUUID().slice(0, 10)}`,
      businessId,
      financialYear: String(payload.financialYear || computeIndianFY(payload.validFrom)),
      lutNumber: String(payload.lutNumber).trim().toUpperCase(),
      filingDate: payload.filingDate,
      validFrom: String(payload.validFrom),
      validTo: String(payload.validTo),
      arnNumber: payload.arnNumber?.trim(),
      status: payload.status || 'active',
      notes: payload.notes,
      createdAt: payload.createdAt || new Date().toISOString(),
    };
    return this.store.saveLut(businessId, lut);
  }

  public async listChallans(businessId: string) {
    return this.store.listChallans(businessId);
  }

  public async saveChallan(businessId: string, payload: Partial<GstChallanRecord>) {
    const rawComponents = {
      IGST: Number(payload.igstAmount || 0),
      CGST: Number(payload.cgstAmount || 0),
      SGST: Number(payload.sgstAmount || 0),
      UTGST: Number(payload.utgstAmount || 0),
      Cess: Number(payload.cessAmount || 0),
      Interest: Number(payload.interestAmount || 0),
      'Late Fee': Number(payload.lateFeeAmount || 0),
      Penalty: Number(payload.penaltyAmount || 0),
    };
    for (const [label, val] of Object.entries(rawComponents)) {
      if (!Number.isFinite(val) || val < 0) {
        throw new GstComplianceError(
          `Challan ${label} amount must be a valid non-negative number.`,
          'VALIDATION_ERROR',
          400
        );
      }
    }

    const igstAmount = round2(rawComponents.IGST);
    const cgstAmount = round2(rawComponents.CGST);
    const sgstAmount = round2(rawComponents.SGST);
    const utgstAmount = round2(rawComponents.UTGST);
    const cessAmount = round2(rawComponents.Cess);
    const interestAmount = round2(rawComponents.Interest);
    const lateFeeAmount = round2(rawComponents['Late Fee']);
    const penaltyAmount = round2(rawComponents.Penalty);
    const totalAmount = round2(
      igstAmount + cgstAmount + sgstAmount + utgstAmount + cessAmount + interestAmount + lateFeeAmount + penaltyAmount
    );
    if (totalAmount <= 0) {
      throw new GstComplianceError('Total challan payment amount must be greater than zero.', 'VALIDATION_ERROR', 400);
    }
    if (payload.totalAmount !== undefined) {
      const submittedTotal = round2(Number(payload.totalAmount));
      if (!Number.isFinite(submittedTotal) || Math.abs(submittedTotal - totalAmount) > 0.01) {
        throw new GstComplianceError(
          `Challan total (${submittedTotal}) does not match sum of tax components (${totalAmount}).`,
          'CHALLAN_TOTAL_MISMATCH',
          400
        );
      }
    }
    const rec: GstChallanRecord = {
      id: payload.id || `chl_${crypto.randomUUID().slice(0, 10)}`,
      businessId,
      period: String(payload.period || new Date().toISOString().slice(0, 7)),
      challanDate: String(payload.challanDate || new Date().toISOString().slice(0, 10)),
      cpin: payload.cpin?.trim(),
      cin: payload.cin?.trim(),
      bankName: payload.bankName?.trim(),
      paymentMode: String(payload.paymentMode || 'Bank'),
      igstAmount,
      cgstAmount,
      sgstAmount,
      utgstAmount,
      cessAmount,
      interestAmount,
      lateFeeAmount,
      penaltyAmount,
      totalAmount,
      status: payload.status === 'verified_by_user' ? 'verified_by_user' : 'recorded',
      notes: payload.notes,
      createdAt: payload.createdAt || new Date().toISOString(),
    };
    return this.store.saveChallan(businessId, rec);
  }

  public async deleteChallan(businessId: string, challanId: string) {
    await this.store.deleteChallan(businessId, challanId);
    return { deleted: true };
  }

  private async loadWorkspaceInputs(businessId: string) {
    const [bizData, parties, invoices, expenses, challans] = await Promise.all([
      this.syncStore.getBusinessProfile(businessId),
      this.syncStore.listParties(businessId),
      this.syncStore.listInvoices(businessId),
      this.syncStore.listExpenses(businessId),
      this.store.listChallans(businessId),
    ]);
    const profile: Partial<BusinessProfile> = bizData?.profile || {
      name: 'My Business',
      gstin: '',
      state: 'Maharashtra',
    };
    return { profile, parties, invoices, expenses, challans };
  }

  public async previewReturn(
    businessId: string,
    returnType: 'GSTR1' | 'GSTR3B' | 'GSTR4' | 'GSTR9',
    params?: { period?: string; dateFrom?: string; dateTo?: string; financialYear?: string }
  ) {
    const { profile, parties, invoices, expenses, challans } = await this.loadWorkspaceInputs(businessId);
    if (returnType === 'GSTR1') {
      return buildGstr1Report({
        profile,
        invoices,
        parties,
        filter: { period: params?.period, dateFrom: params?.dateFrom, dateTo: params?.dateTo },
      });
    }
    if (returnType === 'GSTR3B') {
      const periodChallans = challans.filter((c) => !params?.period || c.period === params.period);
      return buildGstr3bReport({
        profile,
        invoices,
        expenses,
        parties,
        filter: { period: params?.period, dateFrom: params?.dateFrom, dateTo: params?.dateTo },
        challansPaid: {
          igst: periodChallans.reduce((s, c) => s + c.igstAmount, 0),
          cgst: periodChallans.reduce((s, c) => s + c.cgstAmount, 0),
          sgst: periodChallans.reduce((s, c) => s + c.sgstAmount, 0),
          utgst: periodChallans.reduce((s, c) => s + c.utgstAmount, 0),
          cess: periodChallans.reduce((s, c) => s + c.cessAmount, 0),
        },
      });
    }
    if (returnType === 'GSTR4') {
      return buildGstr4Report({
        profile,
        invoices,
        expenses,
        dateFrom: params?.dateFrom,
        dateTo: params?.dateTo,
        financialYear: params?.financialYear,
      });
    }
    return buildGstr9Report({
      profile,
      invoices,
      expenses,
      parties,
      financialYear: params?.financialYear,
      challansTotalPaid: challans.reduce((s, c) => s + c.totalAmount, 0),
    });
  }

  public async listReturnPeriods(businessId: string) {
    return this.store.listReturnPeriods(businessId);
  }

  public async saveReturnDraft(
    businessId: string,
    payload: {
      id?: string;
      returnType: 'GSTR1' | 'GSTR3B' | 'GSTR4' | 'GSTR9' | 'GSTR9C';
      periodKey: string;
      financialYear?: string;
      dateFrom?: string;
      dateTo?: string;
      status?: 'draft' | 'reviewed' | 'locked';
    }
  ) {
    const existingAll = await this.store.listReturnPeriods(businessId);
    const existing = existingAll.find(
      (r) => (payload.id && r.id === payload.id) || (r.returnType === payload.returnType && r.periodKey === payload.periodKey)
    );
    if (existing?.status === 'locked' && payload.status !== 'draft') {
      throw new GstComplianceError(`Return period ${payload.periodKey} is locked.`, 'RETURN_PERIOD_LOCKED', 423);
    }

    const preview =
      payload.returnType === 'GSTR9C'
        ? await this.previewReturn(businessId, 'GSTR9', { financialYear: payload.financialYear })
        : await this.previewReturn(businessId, payload.returnType, {
            period: /^\d{4}-\d{2}$/.test(payload.periodKey) ? payload.periodKey : undefined,
            dateFrom: payload.dateFrom,
            dateTo: payload.dateTo,
            financialYear: payload.financialYear,
          });

    const now = new Date().toISOString();
    const rec: GstReturnPeriodRecord = {
      id: existing?.id || payload.id || `ret_${payload.returnType}_${payload.periodKey}`,
      businessId,
      returnType: payload.returnType,
      periodKey: payload.periodKey,
      financialYear:
        payload.financialYear ||
        computeIndianFY(
          payload.dateFrom ||
            (/^\d{4}-\d{2}$/.test(payload.periodKey) ? `${payload.periodKey}-01` : undefined)
        ),
      dateFrom: (preview as any).dateFrom || payload.dateFrom || now.slice(0, 10),
      dateTo: (preview as any).dateTo || payload.dateTo || now.slice(0, 10),
      status: payload.status || 'draft',
      summaryPayload: preview as any,
      validationErrors: (preview as any).validationIssues || [],
      generatedAt: existing?.generatedAt || now,
      updatedAt: now,
    };
    return this.store.saveReturnPeriod(businessId, rec);
  }

  public async transitionReturnStatus(
    businessId: string,
    periodId: string,
    status: 'draft' | 'reviewed' | 'locked'
  ) {
    const existingAll = await this.store.listReturnPeriods(businessId);
    const existing = existingAll.find((r) => r.id === periodId);
    if (!existing) throw new GstComplianceError('Return period draft not found.', 'NOT_FOUND', 404);
    if (existing.status === 'locked' && status === 'reviewed') {
      throw new GstComplianceError('Locked period must be reopened to draft before editing.', 'LOCKED_TRANSITION', 400);
    }
    return this.store.saveReturnPeriod(businessId, {
      ...existing,
      status,
      updatedAt: new Date().toISOString(),
    });
  }

  public async exportReturnArtifact(
    businessId: string,
    returnType: 'GSTR1' | 'GSTR3B' | 'GSTR4' | 'GSTR9',
    format: 'json' | 'xlsx' | 'csv',
    params?: { period?: string; dateFrom?: string; dateTo?: string; financialYear?: string }
  ): Promise<{ fileName: string; mimeType: string; content: Buffer | string }> {
    const report = await this.previewReturn(businessId, returnType, params);
    const periodTag = params?.period || params?.financialYear || (report as any).financialPeriod || 'period';
    let fileName = `${returnType}_${periodTag}_OfflinePrep.${format}`;
    let mimeType = 'application/json';
    let content: Buffer | string;

    if (format === 'json') {
      const payload =
        returnType === 'GSTR1'
          ? buildGstr1OfflineJson(report as any)
          : returnType === 'GSTR3B'
            ? buildGstr3bOfflineJson(report as any)
            : report;
      content = JSON.stringify(payload, null, 2);
      mimeType = 'application/json; charset=utf-8';
    } else if (format === 'xlsx') {
      if (returnType === 'GSTR1') content = buildGstr1WorkbookBuffer(report as any);
      else if (returnType === 'GSTR3B') content = buildGstr3bWorkbookBuffer(report as any);
      else if (returnType === 'GSTR9') content = buildGstr9WorkbookBuffer(report as any);
      else {
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([report as any]), 'GSTR4');
        const out = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
        content = Buffer.isBuffer(out) ? out : Buffer.from(out);
      }
      mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    } else {
      const rows =
        returnType === 'GSTR1'
          ? [...(report as any).b2b, ...(report as any).b2cs]
          : returnType === 'GSTR3B'
            ? [(report as any).table31.outwardTaxableOtherThanZeroNil, (report as any).table6.cashPayable]
            : [report as any];
      const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{ Period: periodTag, Status: 'No Records' }]);
      content = XLSX.utils.sheet_to_csv(ws);
      mimeType = 'text/csv; charset=utf-8';
    }

    const checksum = crypto.createHash('sha256').update(content).digest('hex');
    await this.store.saveDocumentFile(businessId, {
      id: `gdoc_${crypto.randomUUID().slice(0, 10)}`,
      businessId,
      docCategory: returnType,
      periodKey: String(periodTag),
      fileName,
      mimeType,
      checksum,
      createdAt: new Date().toISOString(),
      preparationOnly: true,
    });

    return { fileName, mimeType, content };
  }

  public async importGstr2b(
    businessId: string,
    payload: {
      period: string;
      fileName: string;
      textContent?: string;
      base64Content?: string;
      commit?: boolean;
      toleranceRupees?: number;
    }
  ) {
    const buffer = payload.base64Content ? Buffer.from(payload.base64Content, 'base64') : undefined;
    const rawForHash = buffer || payload.textContent || '';
    const fileChecksum = crypto.createHash('sha256').update(rawForHash).digest('hex');

    const existingBatches = await this.store.listGstr2bBatches(businessId);
    const dupBatch = existingBatches.find((b) => b.fileChecksum === fileChecksum && b.status !== 'archived');
    if (dupBatch && payload.commit) {
      throw new GstComplianceError(
        `This GSTR-2B file was already imported in batch ${dupBatch.id} (${dupBatch.period}).`,
        'DUPLICATE_GSTR2B_BATCH',
        409
      );
    }

    const parsed = parseGstr2bUpload({
      fileName: payload.fileName,
      buffer,
      textContent: payload.textContent,
    });
    if (parsed.errors.length > 0) {
      throw new GstComplianceError(parsed.errors[0], 'INVALID_GSTR2B_FILE', 400, { errors: parsed.errors });
    }

    const { parties, invoices, expenses } = await this.loadWorkspaceInputs(businessId);
    const recon = reconcileGstr2bAgainstBooks({
      lines2b: parsed.lines,
      invoices,
      expenses,
      parties,
      toleranceRupees: payload.toleranceRupees ?? 1,
    });

    if (!payload.commit) {
      return {
        previewOnly: true,
        fileChecksum,
        warnings: [...parsed.warnings, ...recon.warnings],
        reconciliation: recon,
      };
    }

    const ext = payload.fileName.toLowerCase().endsWith('.xlsx')
      ? 'xlsx'
      : payload.fileName.toLowerCase().endsWith('.csv')
        ? 'csv'
        : 'json';

    const batch: Gstr2bBatchRecord = {
      id: `g2b_${crypto.randomUUID().slice(0, 10)}`,
      businessId,
      period: payload.period || new Date().toISOString().slice(0, 7),
      fileName: payload.fileName,
      fileFormat: ext,
      fileChecksum,
      status: 'reconciled',
      totalRecords: parsed.lines.length,
      matchedCount: recon.summary.matched,
      partialCount: recon.summary.partiallyMatched,
      mismatchedCount: recon.summary.mismatched,
      missingInBooksCount: recon.summary.missingInBooks,
      missingIn2bCount: recon.summary.missingIn2b,
      duplicateCount: recon.summary.duplicate,
      lines: parsed.lines,
      matches: recon.matches,
      createdAt: new Date().toISOString(),
    };
    await this.store.saveGstr2bBatch(businessId, batch);
    return {
      previewOnly: false,
      batch,
      warnings: [...parsed.warnings, ...recon.warnings],
      reconciliation: recon,
    };
  }

  public async listGstr2bBatches(businessId: string) {
    return this.store.listGstr2bBatches(businessId);
  }

  public async getGstr2bBatch(businessId: string, batchId: string) {
    const batch = await this.store.getGstr2bBatch(businessId, batchId);
    if (!batch) throw new GstComplianceError('GSTR-2B batch not found.', 'NOT_FOUND', 404);
    return batch;
  }

  public async resolveGstr2bMatch(
    businessId: string,
    matchId: string,
    patch: { status?: Gstr2bMatchStatus; decisionNotes?: string; itcClaimDecision?: string }
  ) {
    return this.store.updateGstr2bMatchDecision(businessId, matchId, patch);
  }

  public async listEwayBills(businessId: string) {
    return this.store.listEwayBills(businessId);
  }

  public async saveEwayBillPrep(
    businessId: string,
    payload: Partial<EwayBillPreparationInput> & { invoiceId: string; status?: 'draft' | 'ready' | 'exported' }
  ) {
    const { profile, parties, invoices } = await this.loadWorkspaceInputs(businessId);
    const invoice = invoices.find((i) => i.id === payload.invoiceId);
    if (!invoice) {
      throw new GstComplianceError('Linked invoice/challan not found in this business.', 'INVOICE_NOT_FOUND', 404);
    }
    const party = parties.find((p) => p.id === invoice.partyId);
    const input: EwayBillPreparationInput = {
      id: payload.id,
      invoice,
      profile,
      party,
      thresholdAmount: payload.thresholdAmount ?? profile.ewayBillThreshold ?? 50000,
      transMode: payload.transMode || 'Road',
      vehicleType: payload.vehicleType || 'Regular',
      vehicleNo: payload.vehicleNo,
      transporterId: payload.transporterId,
      transporterName: payload.transporterName,
      transDocNo: payload.transDocNo,
      transDocDate: payload.transDocDate,
      approxDistanceKm: Number(payload.approxDistanceKm || 0),
      fromPinCode: String(payload.fromPinCode || ''),
      toPinCode: String(payload.toPinCode || ''),
      fromPlace: payload.fromPlace,
      toPlace: payload.toPlace,
    };

    const validation = validateEwayBillPreparation(input);
    const offlineJson = buildEwayBillOfflineJson(input);
    const now = new Date().toISOString();

    const rec: EwayBillPrepRecord = {
      id: payload.id || `ewb_${crypto.randomUUID().slice(0, 10)}`,
      businessId,
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      date: invoice.date,
      consignmentValue: round2(invoice.grandTotal || 0),
      applicable: validation.applicable,
      applicabilityReason: validation.applicabilityReason,
      transMode: input.transMode,
      vehicleType: input.vehicleType || 'Regular',
      vehicleNo: input.vehicleNo,
      transporterId: input.transporterId,
      transporterName: input.transporterName,
      transDocNo: input.transDocNo,
      transDocDate: input.transDocDate,
      approxDistanceKm: input.approxDistanceKm,
      fromPinCode: input.fromPinCode,
      toPinCode: input.toPinCode,
      fromPlace: input.fromPlace,
      toPlace: input.toPlace,
      status: validation.valid ? (payload.status || 'ready') : 'draft',
      validationErrors: validation.errors,
      validationWarnings: validation.warnings,
      offlineJson,
      createdAt: now,
      updatedAt: now,
    };
    return this.store.saveEwayBill(businessId, rec);
  }

  public async exportEwayBillJson(businessId: string, ewbId: string) {
    const all = await this.store.listEwayBills(businessId);
    const rec = all.find((x) => x.id === ewbId);
    if (!rec) throw new GstComplianceError('E-Way Bill preparation record not found.', 'NOT_FOUND', 404);
    const content = JSON.stringify(rec.offlineJson, null, 2);
    const fileName = `EWB_Prep_${rec.invoiceNumber.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`;
    const checksum = crypto.createHash('sha256').update(content).digest('hex');
    await this.store.saveDocumentFile(businessId, {
      id: `gdoc_${crypto.randomUUID().slice(0, 10)}`,
      businessId,
      docCategory: 'EWAY_BILL',
      periodKey: rec.date.slice(0, 7),
      fileName,
      mimeType: 'application/json; charset=utf-8',
      checksum,
      createdAt: new Date().toISOString(),
      preparationOnly: true,
    });
    return { fileName, mimeType: 'application/json; charset=utf-8', content };
  }

  public async getGstDashboard(businessId: string, params?: { period?: string; dateFrom?: string; dateTo?: string }) {
    const [gstr1, gstr3b, luts, challans, ewayBills, batches, periods] = await Promise.all([
      this.previewReturn(businessId, 'GSTR1', params),
      this.previewReturn(businessId, 'GSTR3B', params),
      this.store.listLuts(businessId),
      this.store.listChallans(businessId),
      this.store.listEwayBills(businessId),
      this.store.listGstr2bBatches(businessId),
      this.store.listReturnPeriods(businessId),
    ]);
    return {
      preparationOnly: true,
      governmentVerified: false,
      gstr1Summary: {
        totals: (gstr1 as any).totals,
        validationIssueCount: (gstr1 as any).validationIssues?.length || 0,
        hasBlockingErrors: (gstr1 as any).hasBlockingErrors,
      },
      gstr3bSummary: {
        table31: (gstr3b as any).table31,
        table4: (gstr3b as any).table4,
        table6: (gstr3b as any).table6,
        crossCheckWithGstr1: (gstr3b as any).crossCheckWithGstr1,
      },
      counts: {
        activeLuts: luts.filter((l) => l.status === 'active').length,
        challans: challans.length,
        ewayPreps: ewayBills.length,
        gstr2bBatches: batches.length,
        savedReturnDrafts: periods.length,
      },
    };
  }

  public async listDocumentFiles(businessId: string) {
    return this.store.listDocumentFiles(businessId);
  }
}
