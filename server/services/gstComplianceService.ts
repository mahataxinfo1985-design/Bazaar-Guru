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
  buildGstr4WorkbookBuffer,
  buildGstr9Report,
  buildGstr9cReport,
  buildGstr9WorkbookBuffer,
} from '../../src/services/gst/gstrAnnualAndCompEngine';
import {
  buildGstr2bReconExportRows,
  buildGstr2bReconWorkbookBuffer,
  Gstr2bMatchStatus,
  ParsedGstr2bLine,
  parseGstr2bUpload,
  reconcileGstr2bAgainstBooks,
} from '../../src/services/gst/gstr2bReconEngine';
import { reconcileGstLedgersWithJournals } from '../../src/services/gst/gstSetOffService';
import { generateGstReportPdfBuffer } from '../../src/services/gst/gstPdfExportService';
import { buildGstRegisterRows, type GstRegisterType } from '../../src/utils/gstDocumentFilter';
import {
  createGstChallanJournalEntry,
  createReversalJournalEntry,
} from '../../src/services/accounting/journalEngine';
import { generateDefaultAccounts } from '../../src/services/accounting/chartOfAccounts';
import {
  buildEwayBillOfflineJson,
  EwayBillPreparationInput,
  EwbTransMode,
  validateEwayBillPreparation,
} from '../../src/services/gst/ewayBillPrepEngine';
import { resolveGstState } from '../../src/services/gst/gstConstants';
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

export interface BusinessGstRegistrationRecord {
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

export interface BusinessLutRecord {
  id: string;
  businessId: string;
  financialYear: string;
  lutNumber: string;
  filingDate?: string;
  validFrom: string;
  validTo: string;
  arnNumber?: string;
  registrationGstin?: string;
  documentFileId?: string;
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
  registrationGstin?: string;
  journalEntryId?: string;
  receiptFileId?: string;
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
  externalEwbNumber?: string;
  externalEwbDate?: string;
  validationErrors: string[];
  validationWarnings: string[];
  offlineJson: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface GstDocumentFileRecord {
  id: string;
  businessId: string;
  docCategory:
    | 'GSTR1'
    | 'GSTR3B'
    | 'GSTR4'
    | 'GSTR9'
    | 'GSTR9C'
    | 'GSTR2B'
    | 'GSTR2B_RECON'
    | 'GST_REGISTER'
    | 'EWAY_BILL'
    | 'CHALLAN'
    | 'LUT';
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

  listRegistrations?(businessId: string): Promise<BusinessGstRegistrationRecord[]>;
  saveRegistration?(businessId: string, reg: BusinessGstRegistrationRecord, actorId?: string): Promise<BusinessGstRegistrationRecord>;
  deleteRegistration?(businessId: string, regId: string): Promise<void>;

  listLuts(businessId: string): Promise<BusinessLutRecord[]>;
  saveLut(businessId: string, lut: BusinessLutRecord, actorId?: string): Promise<BusinessLutRecord>;
  deleteLut?(businessId: string, lutId: string): Promise<void>;

  listChallans(businessId: string): Promise<GstChallanRecord[]>;
  saveChallan(businessId: string, challan: GstChallanRecord, actorId?: string): Promise<GstChallanRecord>;
  deleteChallan(businessId: string, challanId: string): Promise<void>;

  listReturnPeriods(businessId: string): Promise<GstReturnPeriodRecord[]>;
  saveReturnPeriod(businessId: string, record: GstReturnPeriodRecord, actorId?: string): Promise<GstReturnPeriodRecord>;

  listGstr2bBatches(businessId: string): Promise<Gstr2bBatchRecord[]>;
  getGstr2bBatch(businessId: string, batchId: string): Promise<Gstr2bBatchRecord | null>;
  saveGstr2bBatch(businessId: string, batch: Gstr2bBatchRecord, actorId?: string): Promise<Gstr2bBatchRecord>;
  updateGstr2bMatchDecision(
    businessId: string,
    matchId: string,
    patch: {
      status?: Gstr2bMatchStatus;
      decisionNotes?: string;
      itcClaimDecision?: string;
      bookInvoiceId?: string | null;
      bookExpenseId?: string | null;
      manualOverride?: boolean;
    },
    actorId?: string
  ): Promise<any>;

  listEwayBills(businessId: string): Promise<EwayBillPrepRecord[]>;
  saveEwayBill(businessId: string, rec: EwayBillPrepRecord, actorId?: string): Promise<EwayBillPrepRecord>;
  deleteEwayBill?(businessId: string, ewbId: string): Promise<void>;

  listDocumentFiles(businessId: string): Promise<GstDocumentFileRecord[]>;
  saveDocumentFile(businessId: string, file: GstDocumentFileRecord, actorId?: string): Promise<GstDocumentFileRecord>;
}

function isSchemaMissing(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = String(err.message || '');
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    code === '42703' ||
    code === 'PGRST204' ||
    msg.includes('does not exist') ||
    msg.includes('schema cache')
  );
}

interface EmbeddedGstBucket {
  registrations?: BusinessGstRegistrationRecord[];
  rates: GstRateRecord[];
  luts: BusinessLutRecord[];
  challans: GstChallanRecord[];
  returnPeriods: GstReturnPeriodRecord[];
  gstr2bBatches: Gstr2bBatchRecord[];
  ewayBills: EwayBillPrepRecord[];
  documentFiles: GstDocumentFileRecord[];
}

const DEFAULT_BUCKET = (): EmbeddedGstBucket => ({
  registrations: [],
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

  async listRegistrations(businessId: string) {
    return [...(this.b(businessId).registrations || [])];
  }
  async saveRegistration(businessId: string, reg: BusinessGstRegistrationRecord) {
    const bucket = this.b(businessId);
    if (!bucket.registrations) bucket.registrations = [];
    if (reg.isPrimary) {
      bucket.registrations = bucket.registrations.map((r) => ({ ...r, isPrimary: false }));
    }
    const idx = bucket.registrations.findIndex((r) => r.id === reg.id);
    if (idx >= 0) bucket.registrations[idx] = reg;
    else bucket.registrations.unshift(reg);
    return reg;
  }
  async deleteRegistration(businessId: string, regId: string) {
    const bucket = this.b(businessId);
    bucket.registrations = (bucket.registrations || []).filter((r) => r.id !== regId);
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
  async deleteLut(businessId: string, lutId: string) {
    this.b(businessId).luts = this.b(businessId).luts.filter((l) => l.id !== lutId);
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
    patch: {
      status?: Gstr2bMatchStatus;
      decisionNotes?: string;
      itcClaimDecision?: string;
      bookInvoiceId?: string | null;
      bookExpenseId?: string | null;
      manualOverride?: boolean;
    }
  ) {
    for (const b of this.b(businessId).gstr2bBatches) {
      const m = b.matches.find((x) => x.id === matchId);
      if (m) {
        if (patch.bookInvoiceId !== undefined) {
          if (patch.bookInvoiceId) {
            const dup = b.matches.find(
              (other) => other.id !== matchId && other.bookDocId === patch.bookInvoiceId
            );
            if (dup) {
              throw new GstComplianceError(
                'This book invoice is already linked to another GSTR-2B line.',
                'DUPLICATE_RECON_LINK',
                409
              );
            }
          }
          m.bookDocId = patch.bookInvoiceId || undefined;
          m.bookDocType = patch.bookInvoiceId ? 'purchase' : undefined;
        }
        if (patch.bookExpenseId !== undefined) {
          if (patch.bookExpenseId) {
            const dup = b.matches.find(
              (other) => other.id !== matchId && other.bookDocId === patch.bookExpenseId
            );
            if (dup) {
              throw new GstComplianceError(
                'This book expense is already linked to another GSTR-2B line.',
                'DUPLICATE_RECON_LINK',
                409
              );
            }
          }
          m.bookDocId = patch.bookExpenseId || undefined;
          m.bookDocType = patch.bookExpenseId ? 'expense' : undefined;
        }
        if (patch.status) m.status = patch.status;
        if (patch.decisionNotes !== undefined) m.decisionNotes = patch.decisionNotes;
        if (patch.itcClaimDecision !== undefined) m.itcClaimDecision = patch.itcClaimDecision;
        if (patch.manualOverride !== undefined) m.manualOverride = patch.manualOverride;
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
  async deleteEwayBill(businessId: string, ewbId: string) {
    this.b(businessId).ewayBills = this.b(businessId).ewayBills.filter((x) => x.id !== ewbId);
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
        registrations: Array.isArray(rawBucket.registrations) ? rawBucket.registrations : [],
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

  async listRegistrations(businessId: string): Promise<BusinessGstRegistrationRecord[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('business_gst_registrations')
      .select('*')
      .eq('business_id', businessId)
      .order('is_primary', { ascending: false });
    if (error && isSchemaMissing(error)) {
      return (await this.readEmbeddedBucket(businessId)).bucket.registrations || [];
    }
    if (error) throw new GstComplianceError(error.message, 'DB_ERROR', 500);
    return (data || []).map((r: any) => ({
      id: String(r.id),
      businessId: String(r.business_id),
      gstin: String(r.gstin),
      legalName: String(r.legal_name || ''),
      tradeName: r.trade_name || undefined,
      stateCode: String(r.state_code),
      stateName: String(r.state_name),
      registrationType: r.registration_type || 'regular',
      isPrimary: Boolean(r.is_primary),
      isActive: r.is_active !== false,
      effectiveFrom: r.effective_from || undefined,
      effectiveTo: r.effective_to || undefined,
      notes: r.notes || undefined,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at || r.created_at),
    }));
  }

  async saveRegistration(
    businessId: string,
    reg: BusinessGstRegistrationRecord,
    actorId?: string
  ): Promise<BusinessGstRegistrationRecord> {
    const admin = getSupabaseAdmin();
    if (reg.isPrimary) {
      await admin
        .from('business_gst_registrations')
        .update({ is_primary: false })
        .eq('business_id', businessId)
        .neq('id', reg.id)
        .then(() => {}, () => {});
    }
    const { error } = await admin.from('business_gst_registrations').upsert({
      id: reg.id,
      business_id: businessId,
      gstin: reg.gstin,
      legal_name: reg.legalName,
      trade_name: reg.tradeName || null,
      state_code: reg.stateCode,
      state_name: reg.stateName,
      registration_type: reg.registrationType,
      is_primary: reg.isPrimary,
      is_active: reg.isActive,
      effective_from: reg.effectiveFrom || null,
      effective_to: reg.effectiveTo || null,
      notes: reg.notes || null,
      created_by: actorId || null,
      updated_at: reg.updatedAt,
    });
    if (error && isSchemaMissing(error)) {
      await this.writeEmbeddedBucket(businessId, (b) => {
        if (!b.registrations) b.registrations = [];
        if (reg.isPrimary) b.registrations = b.registrations.map((x) => ({ ...x, isPrimary: false }));
        const idx = b.registrations.findIndex((x) => x.id === reg.id);
        if (idx >= 0) b.registrations[idx] = reg;
        else b.registrations.unshift(reg);
      });
      return reg;
    }
    if (error) throw new GstComplianceError(error.message, 'DB_ERROR', 500);
    return reg;
  }

  async deleteRegistration(businessId: string, regId: string): Promise<void> {
    const admin = getSupabaseAdmin();
    const { error } = await admin
      .from('business_gst_registrations')
      .delete()
      .eq('business_id', businessId)
      .eq('id', regId);
    if (error && isSchemaMissing(error)) {
      await this.writeEmbeddedBucket(businessId, (b) => {
        b.registrations = (b.registrations || []).filter((x) => x.id !== regId);
      });
      return;
    }
    if (error) throw new GstComplianceError(error.message, 'DB_ERROR', 500);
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
    const today = new Date().toISOString().slice(0, 10);
    return (data || []).map((r: any) => {
      const isActive = r.is_active !== false;
      const derivedStatus: 'active' | 'expired' | 'revoked' = !isActive
        ? 'revoked'
        : String(r.valid_to) < today
          ? 'expired'
          : 'active';
      return {
        id: String(r.id),
        businessId: String(r.business_id),
        financialYear: String(r.financial_year),
        lutNumber: String(r.lut_number),
        filingDate: r.filing_date || undefined,
        validFrom: String(r.valid_from),
        validTo: String(r.valid_to),
        arnNumber: r.arn_reference || r.arn_number || undefined,
        registrationGstin: r.registration_gstin || undefined,
        documentFileId: r.document_file_id || undefined,
        status: (r.status || derivedStatus) as 'active' | 'expired' | 'revoked',
        notes: r.notes || undefined,
        createdAt: String(r.created_at),
      };
    });
  }

  async saveLut(businessId: string, lut: BusinessLutRecord, actorId?: string): Promise<BusinessLutRecord> {
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('business_lut_records').upsert({
      id: lut.id,
      business_id: businessId,
      financial_year: lut.financialYear,
      lut_number: lut.lutNumber,
      filing_date: lut.filingDate || null,
      valid_from: lut.validFrom,
      valid_to: lut.validTo,
      arn_reference: lut.arnNumber || null,
      is_active: lut.status === 'active',
      notes: lut.notes || null,
      document_file_id: lut.documentFileId || null,
      registration_gstin: lut.registrationGstin || null,
      created_by: actorId || null,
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

  async deleteLut(businessId: string, lutId: string): Promise<void> {
    const admin = getSupabaseAdmin();
    const { error } = await admin
      .from('business_lut_records')
      .delete()
      .eq('business_id', businessId)
      .eq('id', lutId);
    if (error && isSchemaMissing(error)) {
      await this.writeEmbeddedBucket(businessId, (b) => {
        b.luts = b.luts.filter((x) => x.id !== lutId);
      });
      return;
    }
    if (error) throw new GstComplianceError(error.message, 'DB_ERROR', 500);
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
      period: String(r.tax_period || r.period || ''),
      challanDate: String(r.challan_date),
      cpin: r.challan_reference || r.cpin || undefined,
      cin: r.cin || undefined,
      bankName: r.bank_reference || r.bank_name || undefined,
      paymentMode: String(r.payment_mode || 'NEFT'),
      igstAmount: Number(r.igst ?? r.igst_amount ?? 0),
      cgstAmount: Number(r.cgst ?? r.cgst_amount ?? 0),
      sgstAmount: Number(r.sgst ?? r.sgst_amount ?? 0),
      utgstAmount: Number(r.utgst ?? r.utgst_amount ?? 0),
      cessAmount: Number(r.cess ?? r.cess_amount ?? 0),
      interestAmount: Number(r.interest ?? r.interest_amount ?? 0),
      lateFeeAmount: Number(r.late_fee ?? r.late_fee_amount ?? 0),
      penaltyAmount: Number(r.penalty ?? r.penalty_amount ?? 0),
      totalAmount: Number(r.total_paid ?? r.total_amount ?? 0),
      status: r.status === 'verified' || r.status === 'verified_by_user' ? 'verified_by_user' : 'recorded',
      registrationGstin: r.registration_gstin || undefined,
      journalEntryId: r.journal_entry_id || undefined,
      receiptFileId: r.receipt_file_id || undefined,
      notes: r.notes || undefined,
      createdAt: String(r.created_at),
    }));
  }

  async saveChallan(businessId: string, challan: GstChallanRecord, actorId?: string): Promise<GstChallanRecord> {
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('gst_challans').upsert({
      id: challan.id,
      business_id: businessId,
      challan_reference: challan.cpin || `REF-${challan.id.slice(-8)}`,
      challan_date: challan.challanDate,
      financial_year: computeIndianFY(challan.challanDate),
      tax_period: challan.period,
      major_head: 'GST',
      cgst: challan.cgstAmount,
      sgst: challan.sgstAmount,
      utgst: challan.utgstAmount,
      igst: challan.igstAmount,
      cess: challan.cessAmount,
      interest: challan.interestAmount,
      penalty: challan.penaltyAmount,
      late_fee: challan.lateFeeAmount,
      total_paid: challan.totalAmount,
      payment_mode: challan.paymentMode,
      bank_reference: challan.bankName || challan.cin || null,
      receipt_file_id: challan.receiptFileId || null,
      status: challan.status === 'verified_by_user' ? 'verified' : 'recorded',
      notes: challan.notes || null,
      journal_entry_id: challan.journalEntryId || null,
      registration_gstin: challan.registrationGstin || null,
      created_by: actorId || null,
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
    const [{ data: periods, error }, { data: drafts }] = await Promise.all([
      admin
        .from('gst_return_periods')
        .select('*')
        .eq('business_id', businessId)
        .order('updated_at', { ascending: false }),
      admin
        .from('gst_return_drafts')
        .select('*')
        .eq('business_id', businessId),
    ]);
    if (error && isSchemaMissing(error)) {
      return (await this.readEmbeddedBucket(businessId)).bucket.returnPeriods;
    }
    if (error) throw new GstComplianceError(error.message, 'DB_ERROR', 500);
    const draftByPeriodId = new Map<string, any>((drafts || []).map((d: any) => [String(d.period_id), d]));
    return (periods || []).map((r: any) => {
      const draft = draftByPeriodId.get(String(r.id));
      return {
        id: String(r.id),
        businessId: String(r.business_id),
        returnType: r.return_type,
        periodKey: String(r.period_key),
        financialYear: String(r.financial_year),
        dateFrom: String(r.date_from),
        dateTo: String(r.date_to),
        status: r.status || 'draft',
        summaryPayload: draft?.summary_payload || r.summary_payload || undefined,
        validationErrors: draft?.validation_warnings || r.validation_errors || [],
        generatedAt: String(r.created_at),
        updatedAt: String(r.updated_at),
      };
    });
  }

  async saveReturnPeriod(
    businessId: string,
    rec: GstReturnPeriodRecord,
    actorId?: string
  ): Promise<GstReturnPeriodRecord> {
    const admin = getSupabaseAdmin();
    const periodRow: Record<string, any> = {
      id: rec.id,
      business_id: businessId,
      return_type: rec.returnType,
      period_key: rec.periodKey,
      financial_year: rec.financialYear,
      date_from: rec.dateFrom,
      date_to: rec.dateTo,
      status: rec.status,
      updated_at: rec.updatedAt,
    };
    if (rec.status === 'reviewed' && actorId) {
      periodRow.reviewed_by = actorId;
      periodRow.reviewed_at = rec.updatedAt;
    }
    if (rec.status === 'locked' && actorId) {
      periodRow.locked_by = actorId;
      periodRow.locked_at = rec.updatedAt;
    }
    const { error } = await admin.from('gst_return_periods').upsert(periodRow);
    if (error && isSchemaMissing(error)) {
      await this.writeEmbeddedBucket(businessId, (b) => {
        const idx = b.returnPeriods.findIndex((x) => x.id === rec.id);
        if (idx >= 0) b.returnPeriods[idx] = rec;
        else b.returnPeriods.unshift(rec);
      });
      return rec;
    }
    if (error) throw new GstComplianceError(error.message, 'DB_ERROR', 500);
    await admin.from('gst_return_drafts').upsert(
      {
        id: `grd_${rec.id}`,
        business_id: businessId,
        period_id: rec.id,
        return_type: rec.returnType,
        schema_version: '1.0',
        summary_payload: rec.summaryPayload || {},
        validation_warnings: rec.validationErrors || [],
        prepared_by: actorId || null,
        updated_at: rec.updatedAt,
      },
      { onConflict: 'period_id' }
    );
    return rec;
  }

  async listGstr2bBatches(businessId: string): Promise<Gstr2bBatchRecord[]> {
    const admin = getSupabaseAdmin();
    const [{ data, error }, { data: matches }] = await Promise.all([
      admin
        .from('gstr2b_import_batches')
        .select('*')
        .eq('business_id', businessId)
        .order('created_at', { ascending: false }),
      admin
        .from('gstr2b_reconciliation_matches')
        .select('batch_id, match_status')
        .eq('business_id', businessId),
    ]);
    if (error && isSchemaMissing(error)) {
      return (await this.readEmbeddedBucket(businessId)).bucket.gstr2bBatches;
    }
    if (error) throw new GstComplianceError(error.message, 'DB_ERROR', 500);
    const matchCounts = new Map<string, Record<string, number>>();
    for (const m of matches || []) {
      const bid = String(m.batch_id);
      if (!matchCounts.has(bid)) matchCounts.set(bid, {});
      const bucket = matchCounts.get(bid)!;
      const st = String(m.match_status || 'matched');
      bucket[st] = (bucket[st] || 0) + 1;
    }
    return (data || []).map((r: any) => {
      const cnt = matchCounts.get(String(r.id)) || {};
      return {
        id: String(r.id),
        businessId: String(r.business_id),
        period: String(r.period_key || r.period || ''),
        fileName: String(r.file_name),
        fileFormat: r.file_format,
        fileChecksum: String(r.file_checksum),
        status: r.status || 'reconciled',
        totalRecords: Number(r.total_rows ?? r.total_records ?? 0),
        matchedCount: cnt.matched ?? Number(r.matched_count || 0),
        partialCount: cnt.partially_matched ?? Number(r.partial_count || 0),
        mismatchedCount: cnt.mismatched ?? Number(r.mismatched_count || 0),
        missingInBooksCount: cnt.missing_in_books ?? Number(r.missing_in_books_count || 0),
        missingIn2bCount: cnt.missing_in_2b ?? Number(r.missing_in_2b_count || 0),
        duplicateCount: Number(r.duplicate_rows ?? cnt.duplicate ?? r.duplicate_count ?? 0),
        lines: [],
        matches: [],
        createdAt: String(r.created_at),
      };
    });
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
      admin.from('gstr2b_lines').select('*').eq('business_id', businessId).eq('batch_id', batchId),
      admin.from('gstr2b_reconciliation_matches').select('*').eq('business_id', businessId).eq('batch_id', batchId),
    ]);
    const mappedLines: ParsedGstr2bLine[] = (lines || []).map((l: any, idx: number) => ({
      lineNumber: Number(l.raw_payload?.lineNumber || idx + 1),
      supplierGstin: String(l.supplier_gstin),
      supplierName: l.supplier_name || undefined,
      docType: l.invoice_type === 'CR' ? 'CR' : l.invoice_type === 'DR' ? 'DR' : 'INV',
      invoiceNumber: String(l.invoice_number),
      invoiceDate: String(l.invoice_date),
      placeOfSupply: l.place_of_supply_code || undefined,
      reverseCharge: Boolean(l.reverse_charge),
      itcAvailableFlag: l.itc_available === 'N' ? 'N' : 'Y',
      taxableValue: Number(l.taxable_value || 0),
      igst: Number(l.igst || 0),
      cgst: Number(l.cgst || 0),
      sgst: Number(l.sgst || 0),
      cess: Number(l.cess || 0),
      totalTax: round2(Number(l.igst || 0) + Number(l.cgst || 0) + Number(l.sgst || 0) + Number(l.cess || 0)),
      raw: l.raw_payload || undefined,
    }));
    const lineById = new Map<string, ParsedGstr2bLine>();
    (lines || []).forEach((l: any, idx: number) => {
      lineById.set(String(l.id), mappedLines[idx]);
    });
    const mappedMatches = (matches || []).map((m: any) => ({
      id: String(m.id),
      status: (m.match_status || 'matched') as Gstr2bMatchStatus,
      line2b: m.gstr2b_line_id ? lineById.get(String(m.gstr2b_line_id)) : undefined,
      bookDocId: m.book_invoice_id || m.book_expense_id || undefined,
      bookDocType: m.book_invoice_id ? 'purchase' : m.book_expense_id ? 'expense' : undefined,
      taxableDifference: Number(m.variance_taxable || 0),
      taxDifference: Number(m.variance_tax || 0),
      reasons: Array.isArray(m.mismatch_reasons) ? m.mismatch_reasons : [],
      decisionNotes: m.notes || undefined,
      itcClaimDecision: m.itc_decision || 'review_required',
      manualOverride: Boolean(m.manual_override),
    }));
    return {
      id: String(data.id),
      businessId: String(data.business_id),
      period: String(data.period_key || data.period || ''),
      fileName: String(data.file_name),
      fileFormat: data.file_format,
      fileChecksum: String(data.file_checksum),
      status: data.status || 'reconciled',
      totalRecords: Number(data.total_rows ?? mappedLines.length),
      matchedCount: mappedMatches.filter((m) => m.status === 'matched').length,
      partialCount: mappedMatches.filter((m) => m.status === 'partially_matched').length,
      mismatchedCount: mappedMatches.filter((m) => m.status === 'mismatched').length,
      missingInBooksCount: mappedMatches.filter((m) => m.status === 'missing_in_books').length,
      missingIn2bCount: mappedMatches.filter((m) => m.status === 'missing_in_2b').length,
      duplicateCount: mappedMatches.filter((m) => m.status === 'duplicate').length,
      lines: mappedLines,
      matches: mappedMatches,
      createdAt: String(data.created_at),
    };
  }

  async saveGstr2bBatch(businessId: string, batch: Gstr2bBatchRecord, actorId?: string): Promise<Gstr2bBatchRecord> {
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('gstr2b_import_batches').upsert({
      id: batch.id,
      business_id: businessId,
      period_key: batch.period,
      financial_year: computeIndianFY(/^\d{4}-\d{2}$/.test(batch.period) ? `${batch.period}-01` : undefined),
      file_name: batch.fileName,
      file_format: batch.fileFormat,
      file_checksum: batch.fileChecksum,
      total_rows: batch.totalRecords,
      valid_rows: Math.max(0, batch.totalRecords - batch.duplicateCount),
      duplicate_rows: batch.duplicateCount,
      error_rows: 0,
      status: batch.status,
      imported_by: actorId || null,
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

    const lineIdByLineNo = new Map<number, string>();
    if (batch.lines.length > 0) {
      const lineRows = batch.lines.map((l) => {
        const lineId = `g2bl_${batch.id.slice(-8)}_${l.lineNumber}`;
        lineIdByLineNo.set(l.lineNumber, lineId);
        return {
          id: lineId,
          business_id: businessId,
          batch_id: batch.id,
          supplier_gstin: l.supplierGstin,
          supplier_name: l.supplierName || null,
          invoice_number: l.invoiceNumber,
          invoice_date: l.invoiceDate || new Date().toISOString().slice(0, 10),
          invoice_type: l.docType === 'CR' ? 'CR' : l.docType === 'DR' ? 'DR' : 'R',
          place_of_supply_code: l.placeOfSupply || null,
          reverse_charge: Boolean(l.reverseCharge),
          taxable_value: l.taxableValue,
          igst: l.igst,
          cgst: l.cgst,
          sgst: l.sgst,
          cess: l.cess,
          invoice_value: round2(l.taxableValue + l.totalTax),
          itc_available: l.itcAvailableFlag,
          raw_payload: { ...(l.raw || {}), lineNumber: l.lineNumber },
        };
      });
      await admin.from('gstr2b_lines').upsert(lineRows);
    }

    if (batch.matches.length > 0) {
      const matchRows = batch.matches.map((m: any) => ({
        id: m.id,
        business_id: businessId,
        batch_id: batch.id,
        gstr2b_line_id: m.line2b ? lineIdByLineNo.get(m.line2b.lineNumber) || null : null,
        book_invoice_id: m.bookDocType === 'purchase' ? m.bookDocId || null : null,
        book_expense_id: m.bookDocType === 'expense' ? m.bookDocId || null : null,
        match_status: m.status,
        // Never auto-grant ITC on GSTR-2B match; require explicit accountant/CA review.
        itc_decision: m.itcClaimDecision || 'review_required',
        variance_taxable: Number(m.taxableDifference || 0),
        variance_tax: Number(m.taxDifference || 0),
        mismatch_reasons: Array.isArray(m.reasons) ? m.reasons : [],
        manual_override: Boolean(m.manualOverride),
        notes: m.decisionNotes || null,
      }));
      await admin.from('gstr2b_reconciliation_matches').upsert(matchRows);
    }
    return batch;
  }

  async updateGstr2bMatchDecision(
    businessId: string,
    matchId: string,
    patch: {
      status?: Gstr2bMatchStatus;
      decisionNotes?: string;
      itcClaimDecision?: string;
      bookInvoiceId?: string | null;
      bookExpenseId?: string | null;
      manualOverride?: boolean;
    },
    actorId?: string
  ) {
    const admin = getSupabaseAdmin();
    const updatePatch: Record<string, any> = {
      manual_override: patch.manualOverride !== undefined ? patch.manualOverride : true,
      resolved_by: actorId || null,
      resolved_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    if (patch.status) updatePatch.match_status = patch.status;
    if (patch.decisionNotes !== undefined) updatePatch.notes = patch.decisionNotes;
    if (patch.itcClaimDecision !== undefined) updatePatch.itc_decision = patch.itcClaimDecision;
    if (patch.bookInvoiceId !== undefined) updatePatch.book_invoice_id = patch.bookInvoiceId;
    if (patch.bookExpenseId !== undefined) updatePatch.book_expense_id = patch.bookExpenseId;

    const { data, error } = await admin
      .from('gstr2b_reconciliation_matches')
      .update(updatePatch)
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
            if (patch.bookInvoiceId !== undefined) {
              m.bookDocId = patch.bookInvoiceId || undefined;
              m.bookDocType = patch.bookInvoiceId ? 'purchase' : undefined;
            }
            if (patch.bookExpenseId !== undefined) {
              m.bookDocId = patch.bookExpenseId || undefined;
              m.bookDocType = patch.bookExpenseId ? 'expense' : undefined;
            }
            updated = m;
          }
        }
      });
      if (!updated) throw new GstComplianceError('Match record not found.', 'MATCH_NOT_FOUND', 404);
      return updated;
    }
    if (error) throw new GstComplianceError(error.message, 'DB_ERROR', 500);
    if (!data) throw new GstComplianceError('Match record not found.', 'MATCH_NOT_FOUND', 404);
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
    return (data || []).map((r: any) => {
      const meta = r.item_list && !Array.isArray(r.item_list) ? r.item_list : {};
      return {
        id: String(r.id),
        businessId: String(r.business_id),
        invoiceId: String(r.invoice_id || ''),
        invoiceNumber: String(r.doc_number || r.invoice_number || ''),
        date: String(r.doc_date),
        consignmentValue: Number(r.total_invoice_value ?? r.consignment_value ?? 0),
        applicable: meta.applicable !== undefined ? Boolean(meta.applicable) : true,
        applicabilityReason: String(meta.applicabilityReason || ''),
        transMode:
          r.trans_mode === '2' || r.trans_mode === 'Rail'
            ? 'Rail'
            : r.trans_mode === '3' || r.trans_mode === 'Air'
              ? 'Air'
              : r.trans_mode === '4' || r.trans_mode === 'Ship'
                ? 'Ship'
                : 'Road',
        vehicleType: r.vehicle_type === 'O' || r.vehicle_type === 'ODC' ? 'ODC' : 'Regular',
        vehicleNo: r.vehicle_number || r.vehicle_no || undefined,
        transporterId: r.transporter_id || undefined,
        transporterName: r.transporter_name || undefined,
        transDocNo: r.trans_doc_no || undefined,
        transDocDate: r.trans_doc_date || undefined,
        approxDistanceKm: Number(r.trans_distance_km ?? r.approx_distance_km ?? 0),
        fromPinCode: String(r.dispatch_pincode ?? r.from_pin_code ?? ''),
        toPinCode: String(r.delivery_pincode ?? r.to_pin_code ?? ''),
        fromPlace: meta.fromPlace || r.dispatch_from_address || undefined,
        toPlace: meta.toPlace || r.delivery_to_address || undefined,
        status:
          r.status === 'exported_for_portal' || r.status === 'exported'
            ? 'exported'
            : r.status === 'prepared' || r.status === 'ready'
              ? 'ready'
              : 'draft',
        externalEwbNumber: r.external_ewb_number || undefined,
        externalEwbDate: r.external_ewb_date || undefined,
        validationErrors: Array.isArray(meta.validationErrors) ? meta.validationErrors : [],
        validationWarnings: Array.isArray(meta.validationWarnings) ? meta.validationWarnings : [],
        offlineJson: meta.offlineJson || {},
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
      };
    });
  }

  async saveEwayBill(businessId: string, rec: EwayBillPrepRecord, actorId?: string): Promise<EwayBillPrepRecord> {
    const admin = getSupabaseAdmin();
    const transModeCode =
      rec.transMode === 'Rail' ? '2' : rec.transMode === 'Air' ? '3' : rec.transMode === 'Ship' ? '4' : '1';
    const sqlStatus =
      rec.status === 'exported' ? 'exported_for_portal' : rec.status === 'ready' ? 'prepared' : 'draft';
    const offlineAny: any = rec.offlineJson || {};
    const { error } = await admin.from('eway_bill_preparations').upsert({
      id: rec.id,
      business_id: businessId,
      invoice_id: rec.invoiceId || null,
      doc_type: 'INV',
      doc_number: rec.invoiceNumber,
      doc_date: rec.date,
      supply_type: offlineAny.supplyType === 'I' ? 'I' : 'O',
      sub_supply_type: String(offlineAny.subSupplyType || '1'),
      supplier_gstin: offlineAny.fromGstin || null,
      supplier_state_code: String(offlineAny.fromStateCode || '27'),
      recipient_gstin: offlineAny.toGstin || null,
      recipient_state_code: String(offlineAny.toStateCode || '27'),
      dispatch_from_address: rec.fromPlace || offlineAny.fromAddr1 || null,
      dispatch_pincode: rec.fromPinCode || null,
      delivery_to_address: rec.toPlace || offlineAny.toAddr1 || null,
      delivery_pincode: rec.toPinCode || null,
      trans_mode: transModeCode,
      trans_distance_km: Math.max(0, Math.round(Number(rec.approxDistanceKm || 0))),
      transporter_id: rec.transporterId || null,
      transporter_name: rec.transporterName || null,
      vehicle_number: rec.vehicleNo || null,
      vehicle_type: rec.vehicleType === 'ODC' ? 'O' : 'R',
      trans_doc_no: rec.transDocNo || null,
      trans_doc_date: rec.transDocDate || null,
      total_taxable_value: Number(offlineAny.totalValue || 0),
      cgst_value: Number(offlineAny.cgstValue || 0),
      sgst_value: Number(offlineAny.sgstValue || 0),
      igst_value: Number(offlineAny.igstValue || 0),
      cess_value: Number(offlineAny.cessValue || 0),
      total_invoice_value: rec.consignmentValue,
      item_list: {
        applicable: rec.applicable,
        applicabilityReason: rec.applicabilityReason,
        fromPlace: rec.fromPlace,
        toPlace: rec.toPlace,
        validationErrors: rec.validationErrors,
        validationWarnings: rec.validationWarnings,
        offlineJson: rec.offlineJson,
      },
      external_ewb_number: rec.externalEwbNumber || null,
      external_ewb_date: rec.externalEwbDate || null,
      status: sqlStatus,
      created_by: actorId || null,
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

  async deleteEwayBill(businessId: string, ewbId: string): Promise<void> {
    const admin = getSupabaseAdmin();
    const { error } = await admin
      .from('eway_bill_preparations')
      .delete()
      .eq('business_id', businessId)
      .eq('id', ewbId);
    if (error && isSchemaMissing(error)) {
      await this.writeEmbeddedBucket(businessId, (b) => {
        b.ewayBills = b.ewayBills.filter((x) => x.id !== ewbId);
      });
      return;
    }
    if (error) throw new GstComplianceError(error.message, 'DB_ERROR', 500);
  }

  private mapCategoryToDb(cat: GstDocumentFileRecord['docCategory']): string {
    switch (cat) {
      case 'GSTR1': return 'gstr1_export';
      case 'GSTR3B': return 'gstr3b_export';
      case 'GSTR4': return 'gstr4_export';
      case 'GSTR9': return 'gstr9_export';
      case 'GSTR9C': return 'gstr9c_export';
      case 'GSTR2B': return 'gstr2b_import';
      case 'GSTR2B_RECON': return 'gstr2b_recon_export';
      case 'GST_REGISTER': return 'gst_register_export';
      case 'EWAY_BILL': return 'eway_export';
      case 'CHALLAN': return 'challan_export';
      case 'LUT': return 'lut_export';
      default: return 'other';
    }
  }

  private mapCategoryFromDb(cat?: string): GstDocumentFileRecord['docCategory'] {
    switch (cat) {
      case 'gstr1_export': return 'GSTR1';
      case 'gstr3b_export': return 'GSTR3B';
      case 'gstr4_export': return 'GSTR4';
      case 'gstr9_export': return 'GSTR9';
      case 'gstr9c_export': return 'GSTR9C';
      case 'gstr2b_import': return 'GSTR2B';
      case 'gstr2b_recon_export': return 'GSTR2B_RECON';
      case 'gst_register_export': return 'GST_REGISTER';
      case 'eway_export': return 'EWAY_BILL';
      case 'challan_export':
      case 'challan_receipt': return 'CHALLAN';
      case 'lut_export':
      case 'lut_certificate': return 'LUT';
      default: return 'GSTR1';
    }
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
      docCategory: this.mapCategoryFromDb(r.category || r.doc_category),
      periodKey: r.period_key || undefined,
      fileName: String(r.file_name),
      mimeType: String(r.mime_type || 'application/json'),
      checksum: String(r.checksum_sha256 || r.checksum || ''),
      createdAt: String(r.created_at),
      preparationOnly: true,
    }));
  }

  async saveDocumentFile(businessId: string, file: GstDocumentFileRecord, actorId?: string): Promise<GstDocumentFileRecord> {
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('gst_document_files').insert({
      id: file.id,
      business_id: businessId,
      category: this.mapCategoryToDb(file.docCategory),
      period_key: file.periodKey || null,
      file_name: file.fileName,
      mime_type: file.mimeType,
      checksum_sha256: file.checksum,
      uploaded_by: actorId || null,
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
  private readonly auditEvents: Array<{
    id: string;
    businessId: string;
    userId: string;
    action: string;
    entityType: string;
    entityId: string;
    details: Record<string, any>;
    timestamp: string;
  }> = [];

  constructor(
    private readonly store: GstComplianceStore = new SupabaseGstComplianceStore(),
    private readonly syncStore: MobileSyncStore = new SupabaseMobileSyncStore(),
    private readonly hsnRepo: HsnRepository = getHsnRepository()
  ) {}

  public getAuditEvents(businessId?: string) {
    return businessId
      ? this.auditEvents.filter((e) => e.businessId === businessId)
      : [...this.auditEvents];
  }

  private async recordAudit(input: {
    businessId: string;
    userId?: string;
    action: string;
    entityType: string;
    entityId: string;
    details?: Record<string, any>;
  }): Promise<void> {
    const evt = {
      id: `audit_gst_${crypto.randomUUID().slice(0, 10)}`,
      businessId: input.businessId,
      userId: input.userId || 'system',
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      details: input.details || {},
      timestamp: new Date().toISOString(),
    };
    this.auditEvents.unshift(evt);
    if (this.auditEvents.length > 200) this.auditEvents.length = 200;
    try {
      const admin = getSupabaseAdmin();
      await admin.from('audit_events').insert({
        id: evt.id,
        business_id: evt.businessId,
        user_id: evt.userId,
        action: evt.action,
        entity_type: evt.entityType,
        entity_id: evt.entityId,
        details: evt.details,
        timestamp: evt.timestamp,
      });
    } catch {
      // Best-effort when running without live Supabase credentials (unit tests)
    }
  }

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

  public async listRegistrations(businessId: string) {
    if (!this.store.listRegistrations) return [];
    return this.store.listRegistrations(businessId);
  }

  public async saveRegistration(
    businessId: string,
    payload: Partial<BusinessGstRegistrationRecord>,
    actorId?: string
  ) {
    const gstinRaw = String(payload.gstin || '').trim().toUpperCase();
    const check = validateGstinDetails(gstinRaw, { required: true, strictChecksum: true });
    if (!check.valid) {
      throw new GstComplianceError(
        check.error || 'Valid 15-character GSTIN is required.',
        'INVALID_GSTIN',
        400
      );
    }
    if (
      payload.effectiveFrom &&
      payload.effectiveTo &&
      payload.effectiveTo < payload.effectiveFrom
    ) {
      throw new GstComplianceError(
        'Registration effectiveTo cannot be before effectiveFrom.',
        'VALIDATION_ERROR',
        400
      );
    }
    const existing = await this.listRegistrations(businessId);
    const duplicate = existing.find(
      (r) => r.gstin.toUpperCase() === gstinRaw && r.id !== payload.id
    );
    if (duplicate) {
      throw new GstComplianceError(
        `GSTIN ${gstinRaw} is already registered under this business.`,
        'DUPLICATE_GSTIN',
        409
      );
    }
    const st = resolveGstState(check.stateCode, gstinRaw);
    const now = new Date().toISOString();
    const reg: BusinessGstRegistrationRecord = {
      id: payload.id || `greg_${crypto.randomUUID().slice(0, 10)}`,
      businessId,
      gstin: gstinRaw,
      legalName: String(payload.legalName || payload.tradeName || 'Registered Unit').trim(),
      tradeName: payload.tradeName?.trim() || undefined,
      stateCode: check.stateCode || st?.code || gstinRaw.slice(0, 2),
      stateName: String(payload.stateName || st?.name || 'India'),
      registrationType: payload.registrationType || 'regular',
      isPrimary: Boolean(payload.isPrimary),
      isActive: payload.isActive !== false,
      effectiveFrom: payload.effectiveFrom || undefined,
      effectiveTo: payload.effectiveTo || undefined,
      notes: payload.notes || undefined,
      createdAt: payload.createdAt || now,
      updatedAt: now,
    };
    const saved = this.store.saveRegistration
      ? await this.store.saveRegistration(businessId, reg, actorId)
      : reg;
    await this.recordAudit({
      businessId,
      userId: actorId,
      action: payload.id ? 'gst_registration_updated' : 'gst_registration_created',
      entityType: 'business_gst_registration',
      entityId: saved.id,
      details: { gstin: saved.gstin, registrationType: saved.registrationType, isPrimary: saved.isPrimary },
    });
    return saved;
  }

  public async deleteRegistration(businessId: string, regId: string, actorId?: string) {
    const existing = (await this.store.listRegistrations(businessId)).find((r) => r.id === regId);
    if (!existing) {
      throw new GstComplianceError('GST registration not found in this business.', 'REGISTRATION_NOT_FOUND', 404);
    }
    if (this.store.deleteRegistration) {
      await this.store.deleteRegistration(businessId, regId);
    }
    await this.recordAudit({
      businessId,
      userId: actorId,
      action: 'gst_registration_deleted',
      entityType: 'business_gst_registration',
      entityId: regId,
    });
    return { deleted: true };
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

  public async saveLut(
    businessId: string,
    payload: Partial<BusinessLutRecord>,
    actorId?: string
  ) {
    const lutNumber = String(payload.lutNumber || '').trim().toUpperCase();
    if (!lutNumber) {
      throw new GstComplianceError('LUT number is required.', 'VALIDATION_ERROR', 400);
    }
    if (!payload.validFrom || !payload.validTo) {
      throw new GstComplianceError('Valid From and Valid To dates are required.', 'VALIDATION_ERROR', 400);
    }
    if (String(payload.validTo) < String(payload.validFrom)) {
      throw new GstComplianceError('LUT Valid To date must be on or after Valid From date.', 'INVALID_DATE_RANGE', 400);
    }
    const existing = await this.store.listLuts(businessId);
    const fy = String(payload.financialYear || computeIndianFY(payload.validFrom));
    const dup = existing.find(
      (l) =>
        l.id !== payload.id &&
        l.status === 'active' &&
        (l.lutNumber.toUpperCase() === lutNumber ||
          (l.financialYear === fy &&
            (l.registrationGstin || '') === (payload.registrationGstin || '')))
    );
    if (dup && (!payload.status || payload.status === 'active')) {
      throw new GstComplianceError(
        `An active LUT (${dup.lutNumber}) already exists for FY ${fy}. Revoke or edit the existing LUT first.`,
        'DUPLICATE_LUT',
        409
      );
    }

    const today = new Date().toISOString().slice(0, 10);
    const derivedStatus =
      payload.status === 'revoked'
        ? 'revoked'
        : String(payload.validTo) < today
          ? 'expired'
          : payload.status || 'active';

    const lut: BusinessLutRecord = {
      id: payload.id || `lut_${crypto.randomUUID().slice(0, 10)}`,
      businessId,
      financialYear: fy,
      lutNumber,
      filingDate: payload.filingDate,
      validFrom: String(payload.validFrom),
      validTo: String(payload.validTo),
      arnNumber: payload.arnNumber?.trim(),
      registrationGstin: payload.registrationGstin?.trim().toUpperCase() || undefined,
      documentFileId: payload.documentFileId,
      status: derivedStatus,
      notes: payload.notes,
      createdAt: payload.createdAt || new Date().toISOString(),
    };
    const saved = await this.store.saveLut(businessId, lut, actorId);
    await this.recordAudit({
      businessId,
      userId: actorId,
      action: payload.id ? 'gst_lut_updated' : 'gst_lut_created',
      entityType: 'business_lut',
      entityId: saved.id,
      details: { lutNumber: saved.lutNumber, financialYear: saved.financialYear, status: saved.status },
    });
    return saved;
  }

  public async deleteLut(businessId: string, lutId: string, actorId?: string) {
    const existing = (await this.store.listLuts(businessId)).find((l) => l.id === lutId);
    if (!existing) {
      throw new GstComplianceError('LUT record not found in this business.', 'LUT_NOT_FOUND', 404);
    }
    if (this.store.deleteLut) {
      await this.store.deleteLut(businessId, lutId);
    } else {
      await this.store.saveLut(businessId, { ...existing, status: 'revoked' }, actorId);
    }
    await this.recordAudit({
      businessId,
      userId: actorId,
      action: 'gst_lut_deleted',
      entityType: 'business_lut',
      entityId: lutId,
    });
    return { deleted: true };
  }

  public async listChallans(businessId: string) {
    return this.store.listChallans(businessId);
  }

  public async saveChallan(
    businessId: string,
    payload: Partial<GstChallanRecord> & { postJournalEntry?: boolean },
    actorId?: string
  ) {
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
    if (payload.status === 'verified_by_user' && !payload.cin?.trim() && !payload.cpin?.trim()) {
      throw new GstComplianceError(
        'A user-verified challan requires a CPIN or CIN/BRN reference number.',
        'CHALLAN_EVIDENCE_REQUIRED',
        400
      );
    }

    const id = payload.id || `chl_${crypto.randomUUID().slice(0, 10)}`;
    const challanDate = String(payload.challanDate || new Date().toISOString().slice(0, 10));
    const paymentMode = String(payload.paymentMode || 'Bank');
    let journalEntryId = payload.journalEntryId;

    if (payload.postJournalEntry && !journalEntryId && this.syncStore.saveJournalEntry) {
      const existingAccounts =
        typeof (this.syncStore as any).listAccounts === 'function'
          ? await (this.syncStore as any).listAccounts(businessId)
          : [];
      const accounts = existingAccounts.length > 0 ? existingAccounts : generateDefaultAccounts();
      const challanRef = payload.cin?.trim() || payload.cpin?.trim() || id;
      const entry = createGstChallanJournalEntry({
        challanId: id,
        challanReference: challanRef,
        date: challanDate,
        totalPaid: totalAmount,
        paymentMode,
        accounts,
      });
      await this.syncStore.saveJournalEntry(businessId, entry);
      journalEntryId = entry.id;
    }

    const rec: GstChallanRecord = {
      id,
      businessId,
      period: String(payload.period || challanDate.slice(0, 7)),
      challanDate,
      cpin: payload.cpin?.trim(),
      cin: payload.cin?.trim(),
      bankName: payload.bankName?.trim(),
      paymentMode,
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
      registrationGstin: payload.registrationGstin?.trim().toUpperCase() || undefined,
      journalEntryId,
      receiptFileId: payload.receiptFileId,
      notes: payload.notes,
      createdAt: payload.createdAt || new Date().toISOString(),
    };
    const saved = await this.store.saveChallan(businessId, rec, actorId);
    await this.recordAudit({
      businessId,
      userId: actorId,
      action: payload.id ? 'gst_challan_updated' : 'gst_challan_recorded',
      entityType: 'gst_challan',
      entityId: saved.id,
      details: { period: saved.period, totalAmount: saved.totalAmount, status: saved.status, journalEntryId: saved.journalEntryId },
    });
    return saved;
  }

  public async deleteChallan(businessId: string, challanId: string, actorId?: string) {
    const existing = (await this.store.listChallans(businessId)).find((c) => c.id === challanId);
    if (!existing) {
      throw new GstComplianceError('GST challan not found in this business.', 'CHALLAN_NOT_FOUND', 404);
    }
    if (existing.journalEntryId && this.syncStore.saveJournalEntry) {
      const journals = await this.syncStore.listJournalEntries(businessId);
      const original = journals.find((j) => j.id === existing.journalEntryId && j.status === 'posted');
      if (original) {
        const rev = createReversalJournalEntry(original, `Challan ${challanId} deleted`);
        await this.syncStore.saveJournalEntry(businessId, { ...original, status: 'voided', reversalEntryId: rev.id });
        await this.syncStore.saveJournalEntry(businessId, rev);
      }
    }
    await this.store.deleteChallan(businessId, challanId);
    await this.recordAudit({
      businessId,
      userId: actorId,
      action: 'gst_challan_deleted',
      entityType: 'gst_challan',
      entityId: challanId,
    });
    return { deleted: true };
  }

  private async loadWorkspaceInputs(businessId: string, registrationGstin?: string) {
    const [bizData, parties, invoices, expenses, challans, journals, accounts, registrations] = await Promise.all([
      this.syncStore.getBusinessProfile(businessId),
      this.syncStore.listParties(businessId),
      this.syncStore.listInvoices(businessId),
      this.syncStore.listExpenses(businessId),
      this.store.listChallans(businessId),
      this.syncStore.listJournalEntries(businessId),
      typeof (this.syncStore as any).listAccounts === 'function'
        ? (this.syncStore as any).listAccounts(businessId)
        : Promise.resolve([]),
      this.listRegistrations(businessId),
    ]);
    let profile: Partial<BusinessProfile> = bizData?.profile || {
      name: 'My Business',
      gstin: '',
      state: 'Maharashtra',
    };
    const normGstin = registrationGstin?.trim().toUpperCase();
    if (normGstin) {
      const reg = registrations.find((r) => r.gstin.toUpperCase() === normGstin);
      if (reg) {
        profile = {
          ...profile,
          gstin: reg.gstin,
          state: reg.stateName || profile.state,
          stateCode: reg.stateCode || profile.stateCode,
          gstRegime: reg.registrationType === 'composition' ? 'composition' : (profile.gstRegime || 'regular'),
          isComposition: reg.registrationType === 'composition' || profile.isComposition,
        };
      }
    }
    return { profile, parties, invoices, expenses, challans, journals, accounts, registrations };
  }

  public async previewReturn(
    businessId: string,
    returnType: 'GSTR1' | 'GSTR3B' | 'GSTR4' | 'GSTR9' | 'GSTR9C',
    params?: {
      period?: string;
      dateFrom?: string;
      dateTo?: string;
      financialYear?: string;
      registrationGstin?: string;
      openingCreditLedger?: { igst?: number; cgst?: number; sgst?: number; utgst?: number; cess?: number };
    }
  ) {
    const { profile, parties, invoices, expenses, challans, journals, accounts } = await this.loadWorkspaceInputs(
      businessId,
      params?.registrationGstin
    );
    const activeAccounts = accounts.length > 0 ? accounts : generateDefaultAccounts();

    if (returnType === 'GSTR1') {
      return buildGstr1Report({
        profile,
        invoices,
        parties,
        filter: { period: params?.period, dateFrom: params?.dateFrom, dateTo: params?.dateTo },
      });
    }
    if (returnType === 'GSTR3B') {
      const dateFrom = params?.dateFrom || (params?.period ? `${params.period}-01` : undefined);
      const dateTo = params?.dateTo;
      const periodChallans = challans.filter((c) => {
        if (params?.registrationGstin && c.registrationGstin && c.registrationGstin.toUpperCase() !== params.registrationGstin.toUpperCase()) {
          return false;
        }
        if (params?.dateFrom && params?.dateTo) {
          return c.challanDate >= params.dateFrom && c.challanDate <= params.dateTo;
        }
        return !params?.period || c.period === params.period;
      });
      const report = buildGstr3bReport({
        profile,
        invoices,
        expenses,
        parties,
        filter: { period: params?.period, dateFrom: params?.dateFrom, dateTo: params?.dateTo },
        openingCreditLedger: params?.openingCreditLedger,
        challansPaid: {
          igst: periodChallans.reduce((s, c) => s + c.igstAmount, 0),
          cgst: periodChallans.reduce((s, c) => s + c.cgstAmount, 0),
          sgst: periodChallans.reduce((s, c) => s + c.sgstAmount, 0),
          utgst: periodChallans.reduce((s, c) => s + c.utgstAmount, 0),
          cess: periodChallans.reduce((s, c) => s + c.cessAmount, 0),
        },
      });
      const booksReconciliation = reconcileGstLedgersWithJournals({
        accounts: activeAccounts,
        journalEntries: journals,
        outputSummary: {
          cgst: report.table31.outwardTaxableOtherThanZeroNil.cgst + report.table31.inwardReverseCharge.cgst,
          sgst: report.table31.outwardTaxableOtherThanZeroNil.sgst + report.table31.inwardReverseCharge.sgst,
          utgst: report.table31.outwardTaxableOtherThanZeroNil.utgst + report.table31.inwardReverseCharge.utgst,
          igst: report.table31.outwardTaxableOtherThanZeroNil.igst + report.table31.outwardZeroRated.igst + report.table31.inwardReverseCharge.igst,
          cess: report.table31.outwardTaxableOtherThanZeroNil.cess + report.table31.outwardZeroRated.cess + report.table31.inwardReverseCharge.cess,
        },
        inputSummary: report.table4.netItcAvailable,
        dateFrom: dateFrom || report.dateFrom,
        dateTo: dateTo || report.dateTo,
      });
      return {
        ...report,
        booksReconciliation,
      };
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
    if (returnType === 'GSTR9C') {
      return buildGstr9cReport({
        profile,
        invoices,
        expenses,
        parties,
        accounts: activeAccounts,
        journalEntries: journals,
        financialYear: params?.financialYear,
        challansTotalPaid: challans.reduce((s, c) => s + c.totalAmount, 0),
      });
    }
    return buildGstr9Report({
      profile,
      invoices,
      expenses,
      parties,
      accounts: activeAccounts,
      journalEntries: journals,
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
      registrationGstin?: string;
      status?: 'draft' | 'reviewed' | 'locked';
    },
    actorId?: string
  ) {
    const existingAll = await this.store.listReturnPeriods(businessId);
    const existing = existingAll.find(
      (r) => (payload.id && r.id === payload.id) || (r.returnType === payload.returnType && r.periodKey === payload.periodKey)
    );
    if (existing?.status === 'locked' && payload.status !== 'draft') {
      throw new GstComplianceError(`Return period ${payload.periodKey} is locked.`, 'RETURN_PERIOD_LOCKED', 423);
    }

    const preview = await this.previewReturn(businessId, payload.returnType, {
      period: /^\d{4}-\d{2}$/.test(payload.periodKey) ? payload.periodKey : undefined,
      dateFrom: payload.dateFrom,
      dateTo: payload.dateTo,
      financialYear: payload.financialYear,
      registrationGstin: payload.registrationGstin,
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
    const saved = await this.store.saveReturnPeriod(businessId, rec, actorId);
    await this.recordAudit({
      businessId,
      userId: actorId,
      action: 'gst_return_draft_saved',
      entityType: 'gst_return_period',
      entityId: saved.id,
      details: { returnType: saved.returnType, periodKey: saved.periodKey, status: saved.status },
    });
    return saved;
  }

  public async transitionReturnStatus(
    businessId: string,
    periodId: string,
    status: 'draft' | 'reviewed' | 'locked',
    actorId?: string
  ) {
    const existingAll = await this.store.listReturnPeriods(businessId);
    const existing = existingAll.find((r) => r.id === periodId);
    if (!existing) throw new GstComplianceError('Return period draft not found.', 'NOT_FOUND', 404);
    if (existing.status === 'locked' && status === 'reviewed') {
      throw new GstComplianceError('Locked period must be reopened to draft before editing.', 'LOCKED_TRANSITION', 400);
    }
    const updated = await this.store.saveReturnPeriod(
      businessId,
      {
        ...existing,
        status,
        updatedAt: new Date().toISOString(),
      },
      actorId
    );
    await this.recordAudit({
      businessId,
      userId: actorId,
      action: 'gst_return_status_changed',
      entityType: 'gst_return_period',
      entityId: updated.id,
      details: { fromStatus: existing.status, toStatus: status },
    });
    return updated;
  }

  public async exportReturnArtifact(
    businessId: string,
    returnType: 'GSTR1' | 'GSTR3B' | 'GSTR4' | 'GSTR9' | 'GSTR9C',
    format: 'json' | 'xlsx' | 'csv' | 'pdf',
    params?: { period?: string; dateFrom?: string; dateTo?: string; financialYear?: string; registrationGstin?: string },
    actorId?: string
  ): Promise<{ fileName: string; mimeType: string; content: Buffer | string }> {
    const report: any = await this.previewReturn(businessId, returnType, params);
    const periodTag = params?.period || params?.financialYear || report.financialPeriod || report.financialYear || 'period';
    const fileName = `${returnType}_${periodTag}_OfflinePrep.${format}`;
    let mimeType = 'application/json';
    let content: Buffer | string;

    if (format === 'json') {
      const payload =
        returnType === 'GSTR1'
          ? buildGstr1OfflineJson(report)
          : returnType === 'GSTR3B'
            ? buildGstr3bOfflineJson(report)
            : report;
      content = JSON.stringify(payload, null, 2);
      mimeType = 'application/json; charset=utf-8';
    } else if (format === 'xlsx') {
      if (returnType === 'GSTR1') content = buildGstr1WorkbookBuffer(report);
      else if (returnType === 'GSTR3B') content = buildGstr3bWorkbookBuffer(report);
      else if (returnType === 'GSTR4') content = buildGstr4WorkbookBuffer(report);
      else if (returnType === 'GSTR9') content = buildGstr9WorkbookBuffer(report);
      else {
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([report.reconciliation || report]), 'GSTR9C_Recon');
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([report.itcSummary || {}]), 'ITC_Reconciliation');
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([{ CertifiedAudit: false, Disclaimer: report.disclaimer }]), 'Disclaimer');
        const out = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
        content = Buffer.isBuffer(out) ? out : Buffer.from(out);
      }
      mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    } else if (format === 'pdf') {
      const sections =
        returnType === 'GSTR1'
          ? [
              {
                title: 'GSTR-1 Summary Totals',
                headers: ['Docs', 'Taxable', 'IGST', 'CGST', 'SGST+UTGST', 'Cess'],
                rows: [[
                  report.totals.documentCount,
                  report.totals.totalTaxableValue,
                  report.totals.totalIgst,
                  report.totals.totalCgst,
                  round2((report.totals.totalSgst || 0) + (report.totals.totalUtgst || 0)),
                  report.totals.totalCess,
                ]],
              },
              {
                title: 'Table 4 B2B Supplies',
                headers: ['GSTIN', 'Invoice', 'Date', 'Taxable', 'Total Tax'],
                rows: (report.b2b || []).slice(0, 40).map((r: any) => [r.ctin, r.invoiceNumber, r.invoiceDate, r.taxableValue, round2((r.igst || 0) + (r.cgst || 0) + (r.sgst || 0) + (r.utgst || 0))]),
              },
              {
                title: 'Table 12 HSN Summary',
                headers: ['HSN/SAC', 'Qty', 'Taxable', 'IGST', 'CGST', 'SGST/UT'],
                rows: (report.hsn || []).slice(0, 40).map((h: any) => [h.hsnSacCode, h.totalQty, h.taxableValue, h.igst, h.cgst, round2((h.sgst || 0) + (h.utgst || 0))]),
              },
            ]
          : returnType === 'GSTR3B'
            ? [
                {
                  title: 'Table 3.1 Outward & RCM Supplies',
                  headers: ['Nature of Supply', 'Taxable', 'IGST', 'CGST', 'SGST/UT', 'Cess'],
                  rows: [
                    ['3.1(a) Outward Taxable', report.table31.outwardTaxableOtherThanZeroNil.taxableValue, report.table31.outwardTaxableOtherThanZeroNil.igst, report.table31.outwardTaxableOtherThanZeroNil.cgst, round2(report.table31.outwardTaxableOtherThanZeroNil.sgst + report.table31.outwardTaxableOtherThanZeroNil.utgst), report.table31.outwardTaxableOtherThanZeroNil.cess],
                    ['3.1(b) Zero Rated', report.table31.outwardZeroRated.taxableValue, report.table31.outwardZeroRated.igst, 0, 0, report.table31.outwardZeroRated.cess],
                    ['3.1(c) Nil/Exempt', report.table31.outwardNilExempt.taxableValue, 0, 0, 0, 0],
                    ['3.1(d) Inward RCM', report.table31.inwardReverseCharge.taxableValue, report.table31.inwardReverseCharge.igst, report.table31.inwardReverseCharge.cgst, round2(report.table31.inwardReverseCharge.sgst + report.table31.inwardReverseCharge.utgst), report.table31.inwardReverseCharge.cess],
                  ],
                },
                {
                  title: 'Table 4 Net ITC & Table 6 Cash Payable',
                  headers: ['Item', 'IGST', 'CGST', 'SGST', 'UTGST', 'Cess'],
                  rows: [
                    ['Net ITC Available', report.table4.netItcAvailable.igst, report.table4.netItcAvailable.cgst, report.table4.netItcAvailable.sgst, report.table4.netItcAvailable.utgst, report.table4.netItcAvailable.cess],
                    ['Net Cash Payable', report.table6.netTaxPayableBeforeCash.igst, report.table6.netTaxPayableBeforeCash.cgst, report.table6.netTaxPayableBeforeCash.sgst, report.table6.netTaxPayableBeforeCash.utgst, report.table6.netTaxPayableBeforeCash.cess],
                  ],
                },
              ]
            : returnType === 'GSTR4'
              ? [{
                  title: 'GSTR-4 / CMP-08 Summary',
                  headers: ['Taxable Turnover', 'Rate%', 'Comp Tax', 'RCM Payable', 'Total Payable'],
                  rows: [[report.taxableTurnover, report.ratePercent, report.totalCompositionTax, report.inwardRcmTax, report.totalPayableInCash]],
                }]
              : [{
                  title: `${returnType} Annual Books vs Returns Working Summary`,
                  headers: ['Metric', 'Returns Value', 'Books Value', 'Variance'],
                  rows: [
                    ['Turnover', report.reconciliation?.gstr3bTurnover ?? report.gstr9cBooksVsReturns?.gstr3bTurnover ?? 0, report.reconciliation?.booksTurnover ?? report.gstr9cBooksVsReturns?.booksTurnover ?? 0, report.reconciliation?.turnoverVariance ?? report.gstr9cBooksVsReturns?.turnoverVariance ?? 0],
                    ['Total Tax', report.reconciliation?.gstr3bTotalTax ?? report.gstr9cBooksVsReturns?.gstr3bTotalTax ?? 0, report.reconciliation?.booksTotalTax ?? report.gstr9cBooksVsReturns?.booksTotalTax ?? 0, report.reconciliation?.taxVariance ?? report.gstr9cBooksVsReturns?.taxVariance ?? 0],
                  ],
                }];
      content = generateGstReportPdfBuffer({
        title: `${returnType} Offline Preparation Report`,
        subtitle: `Status: Preparation Draft | Cross-Platform Engine`,
        businessName: report.businessName || 'Business',
        gstin: report.gstin,
        periodLabel: String(periodTag),
        sections,
        disclaimer: report.disclaimer,
      });
      mimeType = 'application/pdf';
    } else {
      const rows =
        returnType === 'GSTR1'
          ? [
              ...report.b2b.map((r: any) => ({ Table: '4_B2B', ...r })),
              ...report.b2cl.map((r: any) => ({ Table: '5_B2CL', ...r })),
              ...report.b2cs.map((r: any) => ({ Table: '7_B2CS', ...r })),
              ...report.cdnr.map((r: any) => ({ Table: '9B_CDNR', ...r })),
              ...report.cdnur.map((r: any) => ({ Table: '9B_CDNUR', ...r })),
              ...report.exp.map((r: any) => ({ Table: '6A_EXP', ...r })),
              ...report.sez.map((r: any) => ({ Table: '6B_SEZ', ...r })),
              ...(report.hsn || []).map((r: any) => ({ Table: '12_HSN', ...r })),
            ]
            : returnType === 'GSTR3B'
              ? [
                  { Section: '3.1(a) Outward Taxable', ...report.table31.outwardTaxableOtherThanZeroNil },
                  { Section: '3.1(b) Outward Zero Rated', ...report.table31.outwardZeroRated },
                  { Section: '3.1(c) Nil & Exempt', ...report.table31.outwardNilExempt },
                  { Section: '3.1(d) Inward RCM', ...report.table31.inwardReverseCharge },
                  { Section: '4(C) Net ITC', ...report.table4.netItcAvailable },
                  { Section: '6 Cash Payable', ...report.table6.netTaxPayableBeforeCash },
                ]
              : returnType === 'GSTR9C'
                ? [report.reconciliation]
                : [report];
      const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{ Period: periodTag, Status: 'No Records' }]);
      content = XLSX.utils.sheet_to_csv(ws);
      mimeType = 'text/csv; charset=utf-8';
    }

    const checksum = crypto.createHash('sha256').update(content).digest('hex');
    await this.store.saveDocumentFile(
      businessId,
      {
        id: `gdoc_${crypto.randomUUID().slice(0, 10)}`,
        businessId,
        docCategory: returnType,
        periodKey: String(periodTag),
        fileName,
        mimeType,
        checksum,
        createdAt: new Date().toISOString(),
        preparationOnly: true,
      },
      actorId
    );
    await this.recordAudit({
      businessId,
      userId: actorId,
      action: 'gst_return_exported',
      entityType: 'gst_document_file',
      entityId: fileName,
      details: { returnType, format, periodTag, checksum },
    });

    return { fileName, mimeType, content };
  }

  public async getGstRegisters(
    businessId: string,
    registerType: GstRegisterType,
    filters?: { dateFrom?: string; dateTo?: string; partyId?: string; registrationGstin?: string }
  ) {
    const { invoices, expenses, parties } = await this.loadWorkspaceInputs(
      businessId,
      filters?.registrationGstin
    );
    const rows = buildGstRegisterRows({
      registerType,
      invoices,
      expenses,
      parties,
      dateFrom: filters?.dateFrom,
      dateTo: filters?.dateTo,
      partyId: filters?.partyId,
    });
    const summary = {
      count: rows.length,
      taxableAmount: round2(rows.reduce((s, r) => s + r.taxableAmount, 0)),
      cgst: round2(rows.reduce((s, r) => s + r.cgst, 0)),
      sgst: round2(rows.reduce((s, r) => s + r.sgst, 0)),
      utgst: round2(rows.reduce((s, r) => s + r.utgst, 0)),
      igst: round2(rows.reduce((s, r) => s + r.igst, 0)),
      cess: round2(rows.reduce((s, r) => s + r.cess, 0)),
      gstTotal: round2(rows.reduce((s, r) => s + r.gstTotal, 0)),
      grandTotal: round2(rows.reduce((s, r) => s + r.grandTotal, 0)),
    };
    return { registerType, rows, summary };
  }

  public async exportGstRegister(
    businessId: string,
    registerType: GstRegisterType,
    format: 'json' | 'xlsx' | 'csv' | 'pdf',
    filters?: { dateFrom?: string; dateTo?: string; partyId?: string; registrationGstin?: string },
    actorId?: string
  ): Promise<{ fileName: string; mimeType: string; content: Buffer | string }> {
    const [{ rows, summary }, { profile }] = await Promise.all([
      this.getGstRegisters(businessId, registerType, filters),
      this.loadWorkspaceInputs(businessId, filters?.registrationGstin),
    ]);
    const periodTag = `${filters?.dateFrom || 'all'}_${filters?.dateTo || 'all'}`;
    const fileName = `GST_Register_${registerType}_${periodTag}.${format}`;
    let mimeType = 'text/csv; charset=utf-8';
    let content: Buffer | string;

    if (format === 'json') {
      content = JSON.stringify({ registerType, summary, rows, preparationOnly: true }, null, 2);
      mimeType = 'application/json; charset=utf-8';
    } else if (format === 'xlsx') {
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows.length ? rows : [{ Message: 'No records' }]), registerType.slice(0, 31));
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([summary]), 'Summary');
      const out = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
      content = Buffer.isBuffer(out) ? out : Buffer.from(out);
      mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    } else if (format === 'pdf') {
      content = generateGstReportPdfBuffer({
        title: `GST Register: ${registerType.toUpperCase()}`,
        businessName: profile.name || 'Business',
        gstin: profile.gstin,
        periodLabel: `${filters?.dateFrom || 'All'} to ${filters?.dateTo || 'All'}`,
        sections: [{
          title: `Records (${summary.count})`,
          headers: ['Date', 'Doc No', 'Party', 'Taxable', 'GST', 'Total'],
          rows: rows.slice(0, 80).map((r) => [r.date, r.invoiceNumber, r.partyName, r.taxableAmount, r.gstTotal, r.grandTotal]),
        }],
      });
      mimeType = 'application/pdf';
    } else {
      const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{ Register: registerType, Status: 'No Records' }]);
      content = XLSX.utils.sheet_to_csv(ws);
      mimeType = 'text/csv; charset=utf-8';
    }

    const checksum = crypto.createHash('sha256').update(content).digest('hex');
    await this.store.saveDocumentFile(
      businessId,
      {
        id: `gdoc_${crypto.randomUUID().slice(0, 10)}`,
        businessId,
        docCategory: 'GST_REGISTER',
        periodKey: periodTag,
        fileName,
        mimeType,
        checksum,
        createdAt: new Date().toISOString(),
        preparationOnly: true,
      },
      actorId
    );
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
    },
    actorId?: string
  ) {
    const buffer = payload.base64Content ? Buffer.from(payload.base64Content, 'base64') : undefined;
    const rawForHash = buffer || payload.textContent || '';
    if (!rawForHash || (typeof rawForHash === 'string' && !rawForHash.trim()) || (Buffer.isBuffer(rawForHash) && rawForHash.length === 0)) {
      throw new GstComplianceError('GSTR-2B upload content cannot be empty.', 'INVALID_GSTR2B_FILE', 400);
    }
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
    await this.store.saveGstr2bBatch(businessId, batch, actorId);
    await this.recordAudit({
      businessId,
      userId: actorId,
      action: 'gstr2b_batch_imported',
      entityType: 'gstr2b_import_batch',
      entityId: batch.id,
      details: { period: batch.period, fileName: batch.fileName, totalRecords: batch.totalRecords, fileChecksum },
    });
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
    patch: {
      status?: Gstr2bMatchStatus;
      decisionNotes?: string;
      itcClaimDecision?: string;
      bookInvoiceId?: string | null;
      bookExpenseId?: string | null;
      manualOverride?: boolean;
    },
    actorId?: string
  ) {
    if (patch.bookInvoiceId || patch.bookExpenseId) {
      const batches = await this.store.listGstr2bBatches(businessId);
      for (const b of batches) {
        const conflict = (b.matches || []).find(
          (m: any) =>
            m.id !== matchId &&
            ((patch.bookInvoiceId && m.bookInvoiceId === patch.bookInvoiceId) ||
              (patch.bookExpenseId && m.bookExpenseId === patch.bookExpenseId))
        );
        if (conflict) {
          throw new GstComplianceError(
            'Selected purchase invoice/expense is already linked to another GSTR-2B record.',
            'DUPLICATE_2B_LINK',
            409
          );
        }
      }
    }
    const updated = await this.store.updateGstr2bMatchDecision(businessId, matchId, patch, actorId);
    await this.recordAudit({
      businessId,
      userId: actorId,
      action: 'gstr2b_match_resolved',
      entityType: 'gstr2b_reconciliation_match',
      entityId: matchId,
      details: patch,
    });
    return updated;
  }

  public async exportGstr2bBatch(
    businessId: string,
    batchId: string,
    format: 'json' | 'xlsx' | 'csv' | 'pdf',
    actorId?: string
  ): Promise<{ fileName: string; mimeType: string; content: Buffer | string }> {
    const [batch, { profile }] = await Promise.all([
      this.getGstr2bBatch(businessId, batchId),
      this.loadWorkspaceInputs(businessId),
    ]);
    const fileName = `GSTR2B_Recon_${batch.period}_${batch.id}.${format}`;
    let mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    let content: Buffer | string;

    if (format === 'json') {
      content = JSON.stringify(batch, null, 2);
      mimeType = 'application/json; charset=utf-8';
    } else if (format === 'xlsx') {
      content = buildGstr2bReconWorkbookBuffer({
        fileName: batch.fileName,
        period: batch.period,
        summary: {
          matched: batch.matchedCount,
          partiallyMatched: batch.partialCount,
          mismatched: batch.mismatchedCount,
          missingInBooks: batch.missingInBooksCount,
          missingIn2b: batch.missingIn2bCount,
          duplicate: batch.duplicateCount,
        },
        matches: batch.matches || [],
      });
    } else if (format === 'pdf') {
      const rows = buildGstr2bReconExportRows(batch.matches || []);
      content = generateGstReportPdfBuffer({
        title: `GSTR-2B vs Books ITC Reconciliation`,
        businessName: profile.name || 'Business',
        gstin: profile.gstin,
        periodLabel: batch.period,
        sections: [{
          title: `Matched: ${batch.matchedCount} | Partial: ${batch.partialCount} | Mismatch: ${batch.mismatchedCount} | Missing Books: ${batch.missingInBooksCount}`,
          headers: ['Status', 'Supplier GSTIN', '2B Inv No', 'Book Doc No', '2B Tax', 'Books Tax'],
          rows: rows.slice(0, 80).map((r) => [r.Status, r['Supplier GSTIN'], r['2B Invoice No'], r['Book Doc No'], r['2B Total Tax'], r['Book Total Tax']]),
        }],
      });
      mimeType = 'application/pdf';
    } else {
      const rows = buildGstr2bReconExportRows(batch.matches || []);
      content = XLSX.utils.sheet_to_csv(XLSX.utils.json_to_sheet(rows.length ? rows : [{ Period: batch.period, Status: 'Empty' }]));
      mimeType = 'text/csv; charset=utf-8';
    }

    const checksum = crypto.createHash('sha256').update(content).digest('hex');
    await this.store.saveDocumentFile(
      businessId,
      {
        id: `gdoc_${crypto.randomUUID().slice(0, 10)}`,
        businessId,
        docCategory: 'GSTR2B_RECON',
        periodKey: batch.period,
        fileName,
        mimeType,
        checksum,
        createdAt: new Date().toISOString(),
        preparationOnly: true,
      },
      actorId
    );
    return { fileName, mimeType, content };
  }

  public async listEwayBills(businessId: string) {
    return this.store.listEwayBills(businessId);
  }

  public async saveEwayBillPrep(
    businessId: string,
    payload: Partial<EwayBillPreparationInput> & {
      invoiceId: string;
      status?: 'draft' | 'ready' | 'exported';
      externalEwbNumber?: string;
      externalEwbDate?: string;
    },
    actorId?: string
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
      externalEwbNumber: payload.externalEwbNumber?.trim() || undefined,
      externalEwbDate: payload.externalEwbDate || undefined,
      validationErrors: validation.errors,
      validationWarnings: validation.warnings,
      offlineJson,
      createdAt: (payload as any).createdAt || now,
      updatedAt: now,
    };
    const saved = await this.store.saveEwayBill(businessId, rec, actorId);
    await this.recordAudit({
      businessId,
      userId: actorId,
      action: payload.id ? 'eway_prep_updated' : 'eway_prep_created',
      entityType: 'eway_bill_preparation',
      entityId: saved.id,
      details: { invoiceNumber: saved.invoiceNumber, status: saved.status, applicable: saved.applicable },
    });
    return saved;
  }

  public async deleteEwayBill(businessId: string, ewbId: string, actorId?: string) {
    const existing = (await this.store.listEwayBills(businessId)).find((e) => e.id === ewbId);
    if (!existing) {
      throw new GstComplianceError('E-Way Bill preparation not found in this business.', 'EWAY_BILL_NOT_FOUND', 404);
    }
    if (this.store.deleteEwayBill) {
      await this.store.deleteEwayBill(businessId, ewbId);
    }
    await this.recordAudit({
      businessId,
      userId: actorId,
      action: 'eway_prep_deleted',
      entityType: 'eway_bill_preparation',
      entityId: ewbId,
    });
    return { deleted: true };
  }

  public async exportEwayBillJson(
    businessId: string,
    ewbId: string,
    format: 'json' | 'pdf' = 'json',
    actorId?: string
  ): Promise<{ fileName: string; mimeType: string; content: Buffer | string }> {
    const [all, { profile }] = await Promise.all([
      this.store.listEwayBills(businessId),
      this.loadWorkspaceInputs(businessId),
    ]);
    const rec = all.find((x) => x.id === ewbId);
    if (!rec) throw new GstComplianceError('E-Way Bill preparation record not found.', 'NOT_FOUND', 404);
    const safeInv = rec.invoiceNumber.replace(/[^a-zA-Z0-9_-]/g, '_');
    const fileName = `EWB_Prep_${safeInv}.${format}`;
    let mimeType = 'application/json; charset=utf-8';
    let content: Buffer | string;

    if (format === 'pdf') {
      content = generateGstReportPdfBuffer({
        title: `Offline E-Way Bill Preparation Slip`,
        subtitle: `Document: ${rec.invoiceNumber} | Consignment Value: INR ${rec.consignmentValue}`,
        businessName: profile.name || 'Business',
        gstin: profile.gstin,
        periodLabel: rec.date,
        disclaimer:
          'OFFLINE PREPARATION SLIP ONLY — DOES NOT CONTAIN A GOVERNMENT E-WAY BILL NUMBER UNLESS USER RECORDED EXTERNAL PORTAL EWB NO.',
        sections: [{
          title: 'Part-A & Part-B Consignment Details',
          headers: ['Field', 'Prepared Value'],
          rows: [
            ['Applicability', rec.applicabilityReason],
            ['Transport Mode', rec.transMode],
            ['Vehicle No / Type', `${rec.vehicleNo || 'Not provided'} (${rec.vehicleType})`],
            ['Transporter ID / Name', `${rec.transporterId || '-'} / ${rec.transporterName || '-'}`],
            ['From PIN / Place', `${rec.fromPinCode || '-'} (${rec.fromPlace || '-'})`],
            ['To PIN / Place', `${rec.toPinCode || '-'} (${rec.toPlace || '-'})`],
            ['Distance (Km)', rec.approxDistanceKm],
            ['User-Recorded Portal EWB No', rec.externalEwbNumber || 'Not generated (Offline preparation)'],
          ],
        }],
      });
      mimeType = 'application/pdf';
    } else {
      content = JSON.stringify(rec.offlineJson, null, 2);
    }

    const checksum = crypto.createHash('sha256').update(content).digest('hex');
    await this.store.saveDocumentFile(
      businessId,
      {
        id: `gdoc_${crypto.randomUUID().slice(0, 10)}`,
        businessId,
        docCategory: 'EWAY_BILL',
        periodKey: rec.date.slice(0, 7),
        fileName,
        mimeType,
        checksum,
        createdAt: new Date().toISOString(),
        preparationOnly: true,
      },
      actorId
    );
    return { fileName, mimeType, content };
  }

  public async getGstDashboard(
    businessId: string,
    params?: { period?: string; dateFrom?: string; dateTo?: string; registrationGstin?: string }
  ) {
    const [gstr1, gstr3b, luts, challans, ewayBills, batches, periods, registrations] = await Promise.all([
      this.previewReturn(businessId, 'GSTR1', params),
      this.previewReturn(businessId, 'GSTR3B', params),
      this.store.listLuts(businessId),
      this.store.listChallans(businessId),
      this.store.listEwayBills(businessId),
      this.store.listGstr2bBatches(businessId),
      this.store.listReturnPeriods(businessId),
      this.listRegistrations(businessId),
    ]);
    return {
      preparationOnly: true,
      governmentVerified: false,
      registrations,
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
        booksReconciliation: (gstr3b as any).booksReconciliation,
      },
      counts: {
        registrations: registrations.filter((r) => r.isActive).length,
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
