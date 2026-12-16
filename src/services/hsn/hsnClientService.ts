import { supabase } from '../../lib/supabase';
import { getCachedBusinessId } from '../../lib/db';

export interface HsnSearchItem {
  code: string;
  codeType: 'HSN' | 'SAC';
  chapter: string;
  heading: string | null;
  subheading: string | null;
  tariffItem: string | null;
  description: string | null;
  parentCode: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  isActive: boolean;
  source: string;
  datasetVersion: string;
}

export interface HsnValidationResponse {
  valid: boolean;
  code: string;
  codeType?: 'HSN' | 'SAC';
  classification?: 'goods' | 'service';
  description?: string | null;
  chapter?: string;
  chapterDescription?: string | null;
  heading?: string | null;
  subheading?: string | null;
  tariffItem?: string | null;
  datasetVersion?: string;
  errorCode?: string;
  error?: string;
}

export interface PaginatedHsnSearchResponse {
  results: HsnSearchItem[];
  count: number;
  total: number;
  limit: number;
  offset: number;
  datasetVersion: string;
  fullTariffLoaded: boolean;
}

async function authHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  try {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (session?.access_token) {
      headers['Authorization'] = `Bearer ${session.access_token}`;
      const bizId = getCachedBusinessId(session.user?.id);
      if (bizId) {
        headers['x-business-id'] = bizId;
      }
    }
  } catch {
    // ignore if unauthenticated
  }
  return headers;
}

export async function validateHsnViaBackend(
  code: string,
  asOfDate?: string
): Promise<HsnValidationResponse> {
  const clean = (code || '').trim();
  if (!clean) {
    return {
      valid: false,
      code: '',
      error: 'HSN code is required for goods. Please select an exact HSN code.',
    };
  }
  const res = await fetch('/api/hsn/validate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: clean, asOfDate }),
  });
  return res.json();
}

export async function validateSacViaBackend(
  code: string,
  asOfDate?: string
): Promise<HsnValidationResponse> {
  const clean = (code || '').trim();
  if (!clean) {
    return {
      valid: false,
      code: '',
      error: 'SAC code is required for services. Please select an exact SAC code.',
    };
  }
  const res = await fetch('/api/sac/validate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: clean, asOfDate }),
  });
  return res.json();
}

export async function searchHsnViaBackend(params: {
  q?: string;
  chapter?: string;
  heading?: string;
  type?: 'HSN' | 'SAC';
  limit?: number;
  offset?: number;
}): Promise<PaginatedHsnSearchResponse> {
  const search = new URLSearchParams();
  if (params.q) search.set('q', params.q);
  if (params.chapter) search.set('chapter', params.chapter);
  if (params.heading) search.set('heading', params.heading);
  if (params.limit) search.set('limit', String(params.limit));
  if (params.offset !== undefined) search.set('offset', String(params.offset));

  const endpoint = params.type === 'SAC' ? '/api/sac/search' : '/api/hsn/search';
  const res = await fetch(`${endpoint}?${search.toString()}`);
  if (!res.ok) {
    throw new Error(`Failed to search ${params.type === 'SAC' ? 'SAC' : 'HSN'} master registry.`);
  }
  return res.json();
}

export async function searchSacViaBackend(params: {
  q?: string;
  limit?: number;
  offset?: number;
}): Promise<PaginatedHsnSearchResponse> {
  return searchHsnViaBackend({ ...params, type: 'SAC' });
}

export async function validateProductViaBackend(product: any): Promise<{ valid: boolean; error?: string }> {
  const headers = await authHeaders();
  const isService = product?.itemType === 'service';
  if (!headers['Authorization']) {
    const check = isService
      ? await validateSacViaBackend(product.sacCode || product.hsnCode)
      : await validateHsnViaBackend(product.hsnCode);
    return check.valid
      ? { valid: true }
      : {
          valid: false,
          error:
            check.error ||
            (isService
              ? 'This SAC code does not exist in the SAC master.'
              : 'This HSN code does not exist in the HSN master.'),
        };
  }

  const res = await fetch('/api/products', {
    method: 'POST',
    headers,
    body: JSON.stringify(product),
  });
  const data = await res.json();
  if (!res.ok) {
    return {
      valid: false,
      error: data.error || 'Classification validation failed on backend.',
    };
  }
  return { valid: true };
}

export async function validateDocumentViaBackend(
  kind: 'sales' | 'purchase' | 'quotation' | 'return',
  invoice: any,
  gstContext?: {
    sellerState?: string;
    sellerGstin?: string | null;
    buyerState?: string;
    buyerGstin?: string | null;
    isComposition?: boolean;
    roundOffMode?: 'item' | 'total';
  }
): Promise<{ valid: boolean; error?: string; authoritativeInvoice?: any }> {
  const headers = await authHeaders();
  if (!headers['Authorization']) {
    for (const line of invoice.items || []) {
      const isService = line.itemType === 'service' || (Boolean(line.sacCode) && !line.hsnCode);
      const check = isService
        ? await validateSacViaBackend(line.sacCode || line.hsnCode, invoice.date)
        : await validateHsnViaBackend(line.hsnCode, invoice.date);
      if (!check.valid) {
        return {
          valid: false,
          error: `Line item "${line.name}": ${check.error || 'Invalid HSN/SAC code.'}`,
        };
      }
    }
    return { valid: true };
  }

  const endpoint =
    kind === 'purchase'
      ? '/api/purchases'
      : kind === 'quotation'
      ? '/api/quotations'
      : kind === 'return'
      ? '/api/returns'
      : '/api/invoices';

  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      ...invoice,
      sellerState: invoice.sellerState || gstContext?.sellerState,
      sellerGstin: invoice.sellerGstin ?? gstContext?.sellerGstin,
      buyerState: invoice.buyerState || gstContext?.buyerState,
      buyerGstin: invoice.buyerGstin ?? gstContext?.buyerGstin,
      isComposition: invoice.isComposition ?? gstContext?.isComposition,
      roundOffMode: invoice.roundOffMode || gstContext?.roundOffMode || 'total',
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    return {
      valid: false,
      error: data.error || 'HSN/SAC validation failed on backend.',
    };
  }
  return { valid: true, authoritativeInvoice: data.invoice };
}
