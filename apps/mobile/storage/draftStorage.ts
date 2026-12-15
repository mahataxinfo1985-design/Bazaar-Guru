import * as FileSystem from 'expo-file-system/legacy';
import { Platform } from 'react-native';
import type { InvoiceType } from '@shared-types';

export interface LocalInvoiceDraft {
  draftId: string;
  businessId: string;
  idempotencyKey: string;
  type: InvoiceType;
  partyId: string;
  partyName: string;
  date: string;
  paymentMode: 'Cash' | 'Bank Transfer' | 'UPI' | 'Cheque' | 'Credit';
  notes: string;
  items: Array<{
    itemId: string;
    name: string;
    itemType: 'goods' | 'service';
    hsnCode: string;
    sacCode?: string;
    qty: number;
    unit: string;
    rate: number;
    gstRate: number;
  }>;
  updatedAt: string;
  isUnconfirmedLocalDraft: true;
}

const memoryDrafts = new Map<string, LocalInvoiceDraft[]>();

function draftFilePath(businessId: string): string {
  const safeBiz = businessId.replace(/[^a-zA-Z0-9_-]/g, '');
  return `${FileSystem.documentDirectory}bg_unconfirmed_drafts_${safeBiz}.json`;
}

export async function loadUnconfirmedDrafts(businessId: string): Promise<LocalInvoiceDraft[]> {
  if (!businessId) return [];
  if (Platform.OS === 'web') {
    return memoryDrafts.get(businessId) || [];
  }
  try {
    const uri = draftFilePath(businessId);
    const info = await FileSystem.getInfoAsync(uri);
    if (!info.exists) return [];
    const raw = await FileSystem.readAsStringAsync(uri);
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function saveUnconfirmedDraft(draft: LocalInvoiceDraft): Promise<LocalInvoiceDraft[]> {
  const existing = await loadUnconfirmedDrafts(draft.businessId);
  const next = [draft, ...existing.filter((d) => d.draftId !== draft.draftId)];
  if (Platform.OS === 'web') {
    memoryDrafts.set(draft.businessId, next);
    return next;
  }
  await FileSystem.writeAsStringAsync(draftFilePath(draft.businessId), JSON.stringify(next));
  return next;
}

export async function removeUnconfirmedDraft(businessId: string, draftId: string): Promise<LocalInvoiceDraft[]> {
  const existing = await loadUnconfirmedDrafts(businessId);
  const next = existing.filter((d) => d.draftId !== draftId);
  if (Platform.OS === 'web') {
    memoryDrafts.set(businessId, next);
    return next;
  }
  await FileSystem.writeAsStringAsync(draftFilePath(businessId), JSON.stringify(next));
  return next;
}
