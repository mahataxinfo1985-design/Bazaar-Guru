import { supabase } from '../../lib/supabase';

export interface HsnSearchItem {
  code: string;
  codeType: 'HSN' | 'SAC';
  chapter: string;
  heading: string | null;
  subheading: string | null;
  tariffItem: string | null;
  description: string;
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
  description?: string;
  chapter?: string;
  chapterDescription?: string;
  heading?: string | null;
  subheading?: string | null;
  tariffItem?: string | null;
  datasetVersion?: string;
  errorCode?: string;
  error?: string;
}

async function authHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.access_token) {
      headers['Authorization'] = `Bearer ${session.access_token}`;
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
      error: 'This HSN code does not exist in the HSN master. Please enter a valid HSN code.',
    };
  }
  const params = asOfDate ? `?date=${encodeURIComponent(asOfDate)}` : '';
  const res = await fetch(`/api/hsn/validate/${encodeURIComponent(clean)}${params}`);
  const data = await res.json();
  return data;
}

export async function searchHsnViaBackend(params: {
  q?: string;
  chapter?: string;
  heading?: string;
  type?: 'HSN' | 'SAC';
  limit?: number;
}): Promise<{ results: HsnSearchItem[]; datasetVersion: string; fullTariffLoaded: boolean }> {
  const search = new URLSearchParams();
  if (params.q) search.set('q', params.q);
  if (params.chapter) search.set('chapter', params.chapter);
  if (params.heading) search.set('heading', params.heading);
  if (params.type) search.set('type', params.type);
  if (params.limit) search.set('limit', String(params.limit));

  const res = await fetch(`/api/hsn/search?${search.toString()}`);
  if (!res.ok) {
    throw new Error('Failed to search HSN master registry.');
  }
  return res.json();
}

export async function validateProductViaBackend(product: any): Promise<{ valid: boolean; error?: string }> {
  const headers = await authHeaders();
  if (!headers['Authorization']) {
    // When running in offline/local preview session, verify at minimum against /api/hsn/validate
    const check = await validateHsnViaBackend(product.hsnCode);
    return check.valid
      ? { valid: true }
      : { valid: false, error: check.error || 'This HSN code does not exist in the HSN master. Please enter a valid HSN code.' };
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
      error: data.error || 'This HSN code does not exist in the HSN master. Please enter a valid HSN code.',
    };
  }
  return { valid: true };
}

export async function validateDocumentViaBackend(
  kind: 'sales' | 'purchase',
  invoice: any
): Promise<{ valid: boolean; error?: string }> {
  const headers = await authHeaders();
  if (!headers['Authorization']) {
    for (const line of invoice.items || []) {
      const check = await validateHsnViaBackend(line.hsnCode, invoice.date);
      if (!check.valid) {
        return {
          valid: false,
          error: `Line item "${line.name}": ${check.error || 'Invalid HSN code.'}`,
        };
      }
    }
    return { valid: true };
  }

  const endpoint = kind === 'purchase' ? '/api/purchases' : '/api/invoices';
  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(invoice),
  });
  const data = await res.json();
  if (!res.ok) {
    return {
      valid: false,
      error: data.error || 'HSN validation failed on backend.',
    };
  }
  return { valid: true };
}
