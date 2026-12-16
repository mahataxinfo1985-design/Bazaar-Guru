import { getSupabaseAdmin } from '../lib/supabaseAdmin';

export type DocSequenceCode =
  | 'INV'
  | 'QUO'
  | 'SO'
  | 'DC'
  | 'PO'
  | 'GRN'
  | 'PB'
  | 'CN'
  | 'DN'
  | 'REC'
  | 'PAY'
  | 'EXP'
  | 'JRN'
  | 'BOS'
  | 'EXP_INV'
  | 'RCM';

export interface SequenceRuleRecord {
  id: string;
  businessId: string;
  docType: DocSequenceCode;
  financialYear: string;
  prefix: string;
  suffix: string;
  separator: string;
  padding: number;
  currentNumber: number;
}

export interface IdempotencyRecord {
  businessId: string;
  userId: string;
  idempotencyKey: string;
  operation: string;
  responseStatus: number;
  responseBody: any;
}

export class ConcurrencyError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(message: string, code: string, statusCode = 409) {
    super(message);
    this.name = 'ConcurrencyError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function computeIndianFY(dateStr?: string): string {
  const d = dateStr ? new Date(dateStr) : new Date();
  const safe = Number.isNaN(d.getTime()) ? new Date() : d;
  const yr = safe.getFullYear();
  const mo = safe.getMonth() + 1;
  const fyStart = mo >= 4 ? yr : yr - 1;
  return `${fyStart}-${String(fyStart + 1).slice(-2)}`;
}

export function formatSequenceNumber(rule: SequenceRuleRecord, seqNum: number): string {
  const padded = String(seqNum).padStart(rule.padding || 4, '0');
  const suffixPart = rule.suffix ? `${rule.separator}${rule.suffix}` : '';
  return `${rule.prefix}${rule.separator}${padded}${rule.separator}${rule.financialYear}${suffixPart}`;
}

export function computeObjectDiff(
  before: Record<string, any> | null | undefined,
  after: Record<string, any> | null | undefined
): Record<string, { before: any; after: any }> {
  const diff: Record<string, { before: any; after: any }> = {};
  const b = before || {};
  const a = after || {};
  const keys = new Set([...Object.keys(b), ...Object.keys(a)]);
  for (const key of keys) {
    if (key === 'updatedAt' || key === 'updated_at') continue;
    const bv = b[key];
    const av = a[key];
    if (JSON.stringify(bv) !== JSON.stringify(av)) {
      diff[key] = { before: bv ?? null, after: av ?? null };
    }
  }
  return diff;
}

export interface ConcurrencyStore {
  allocateNextSequence(
    businessId: string,
    docType: DocSequenceCode,
    dateStr?: string
  ): Promise<{ formattedNumber: string; sequenceNumber: number; financialYear: string }>;
  listSequences(businessId: string): Promise<SequenceRuleRecord[]>;
  updateSequenceRule(
    businessId: string,
    docType: DocSequenceCode,
    financialYear: string,
    patch: Partial<Pick<SequenceRuleRecord, 'prefix' | 'suffix' | 'separator' | 'padding' | 'currentNumber'>>
  ): Promise<SequenceRuleRecord>;
  getIdempotencyRecord(businessId: string, key: string): Promise<IdempotencyRecord | null>;
  saveIdempotencyRecord(record: IdempotencyRecord): Promise<void>;
}

export class SupabaseConcurrencyStore implements ConcurrencyStore {
  public async allocateNextSequence(
    businessId: string,
    docType: DocSequenceCode,
    dateStr?: string
  ) {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.rpc('next_document_number', {
      p_business_id: businessId,
      p_doc_type: docType,
      p_date: (dateStr || new Date().toISOString().slice(0, 10)).slice(0, 10),
    });
    if (error || !data) {
      throw new Error(error?.message || 'Failed to allocate atomic document number.');
    }
    const row = Array.isArray(data) ? data[0] : data;
    return {
      formattedNumber: String(row.formatted_number),
      sequenceNumber: Number(row.sequence_number),
      financialYear: String(row.financial_year),
    };
  }

  public async listSequences(businessId: string): Promise<SequenceRuleRecord[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('document_number_sequences')
      .select('*')
      .eq('business_id', businessId)
      .order('financial_year', { ascending: false });
    if (error) throw new Error(error.message);
    return (data || []).map((r: any) => ({
      id: String(r.id),
      businessId: String(r.business_id),
      docType: r.doc_type as DocSequenceCode,
      financialYear: String(r.financial_year),
      prefix: String(r.prefix),
      suffix: String(r.suffix || ''),
      separator: String(r.separator || '-'),
      padding: Number(r.padding || 4),
      currentNumber: Number(r.current_number || 0),
    }));
  }

  public async updateSequenceRule(
    businessId: string,
    docType: DocSequenceCode,
    financialYear: string,
    patch: Partial<Pick<SequenceRuleRecord, 'prefix' | 'suffix' | 'separator' | 'padding' | 'currentNumber'>>
  ): Promise<SequenceRuleRecord> {
    const admin = getSupabaseAdmin();
    const { data: existing } = await admin
      .from('document_number_sequences')
      .select('*')
      .eq('business_id', businessId)
      .eq('doc_type', docType)
      .eq('financial_year', financialYear)
      .maybeSingle();

    if (
      existing &&
      patch.currentNumber !== undefined &&
      patch.currentNumber < Number(existing.current_number || 0)
    ) {
      throw new ConcurrencyError(
        `Cannot rewind sequence counter below current number (${existing.current_number}) because assigned numbers must never be reused.`,
        'SEQUENCE_REWIND_FORBIDDEN',
        409
      );
    }

    const row = {
      business_id: businessId,
      doc_type: docType,
      financial_year: financialYear,
      prefix: patch.prefix ?? existing?.prefix ?? docType,
      suffix: patch.suffix ?? existing?.suffix ?? '',
      separator: patch.separator ?? existing?.separator ?? '-',
      padding: patch.padding ?? existing?.padding ?? 4,
      current_number: patch.currentNumber ?? existing?.current_number ?? 0,
      updated_at: new Date().toISOString(),
    };

    const { data, error } = await admin
      .from('document_number_sequences')
      .upsert(row, { onConflict: 'business_id,doc_type,financial_year' })
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return {
      id: String(data.id),
      businessId: String(data.business_id),
      docType: data.doc_type as DocSequenceCode,
      financialYear: String(data.financial_year),
      prefix: String(data.prefix),
      suffix: String(data.suffix || ''),
      separator: String(data.separator || '-'),
      padding: Number(data.padding || 4),
      currentNumber: Number(data.current_number || 0),
    };
  }

  public async getIdempotencyRecord(businessId: string, key: string): Promise<IdempotencyRecord | null> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('idempotency_keys')
      .select('*')
      .eq('business_id', businessId)
      .eq('idempotency_key', key)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return null;
    return {
      businessId: String(data.business_id),
      userId: String(data.user_id),
      idempotencyKey: String(data.idempotency_key),
      operation: String(data.operation),
      responseStatus: Number(data.response_status),
      responseBody: data.response_body,
    };
  }

  public async saveIdempotencyRecord(record: IdempotencyRecord): Promise<void> {
    const admin = getSupabaseAdmin();
    await admin.from('idempotency_keys').insert({
      business_id: record.businessId,
      user_id: record.userId,
      idempotency_key: record.idempotencyKey,
      operation: record.operation,
      response_status: record.responseStatus,
      response_body: record.responseBody,
    });
  }
}

export class ConcurrencyService {
  constructor(private readonly store: ConcurrencyStore = new SupabaseConcurrencyStore()) {}

  public async allocateNextNumber(
    businessId: string,
    docType: DocSequenceCode,
    dateStr?: string
  ) {
    return this.store.allocateNextSequence(businessId, docType, dateStr);
  }

  public async listSequences(businessId: string) {
    return this.store.listSequences(businessId);
  }

  public async updateSequenceRule(
    businessId: string,
    docType: DocSequenceCode,
    financialYear: string,
    patch: Partial<Pick<SequenceRuleRecord, 'prefix' | 'suffix' | 'separator' | 'padding' | 'currentNumber'>>
  ) {
    if (patch.padding !== undefined && (patch.padding < 1 || patch.padding > 10)) {
      throw new ConcurrencyError('Sequence padding must be between 1 and 10 digits.', 'INVALID_PADDING', 400);
    }
    return this.store.updateSequenceRule(businessId, docType, financialYear, patch);
  }

  public assertExpectedVersion(expectedVersion: number | undefined, actualVersion: number | undefined) {
    if (expectedVersion === undefined || actualVersion === undefined) return;
    if (Number(expectedVersion) !== Number(actualVersion)) {
      throw new ConcurrencyError(
        `Record was modified concurrently by another team member (expected v${expectedVersion}, current v${actualVersion}). Refresh before retrying.`,
        'CONFLICT_STALE_VERSION',
        409
      );
    }
  }

  public async runIdempotent<T>(params: {
    businessId: string;
    userId: string;
    idempotencyKey?: string;
    operation: string;
    execute: () => Promise<{ status: number; body: T }>;
  }): Promise<{ status: number; body: T; replayed: boolean }> {
    const key = params.idempotencyKey?.trim();
    if (!key) {
      const fresh = await params.execute();
      return { ...fresh, replayed: false };
    }

    const existing = await this.store.getIdempotencyRecord(params.businessId, key);
    if (existing) {
      if (existing.operation !== params.operation) {
        throw new ConcurrencyError(
          `Idempotency key '${key}' was already used for '${existing.operation}'.`,
          'IDEMPOTENCY_OPERATION_MISMATCH',
          409
        );
      }
      return {
        status: existing.responseStatus,
        body: existing.responseBody as T,
        replayed: true,
      };
    }

    const result = await params.execute();
    if (result.status >= 200 && result.status < 300) {
      await this.store.saveIdempotencyRecord({
        businessId: params.businessId,
        userId: params.userId,
        idempotencyKey: key,
        operation: params.operation,
        responseStatus: result.status,
        responseBody: result.body,
      });
    }
    return { ...result, replayed: false };
  }
}
