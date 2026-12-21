import * as FileSystem from 'expo-file-system/legacy';
import { File, Directory, Paths } from 'expo-file-system';
import { Platform } from 'react-native';
import type { InvoiceMode, InvoiceType, LineEntryMode } from '@shared-types';

export interface LocalInvoiceDraft {
  draftId: string;
  businessId: string;
  idempotencyKey: string;
  type: InvoiceType;
  invoiceMode?: InvoiceMode;
  warehouseId?: string;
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
    entryMode?: LineEntryMode;
    enteredLineTotal?: number;
    rate: number;
    gstRate: number;
  }>;
  updatedAt: string;
  isUnconfirmedLocalDraft: true;
}

const memoryDrafts = new Map<string, LocalInvoiceDraft[]>();

function getWebDraftStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // ignore storage blocks
  }
  return null;
}

function draftFileName(businessId: string): string {
  const safeBiz = businessId.replace(/[^a-zA-Z0-9_-]/g, '');
  return `bg_unconfirmed_drafts_${safeBiz}.json`;
}

function draftFilePath(businessId: string): string {
  const dir = FileSystem.documentDirectory || FileSystem.cacheDirectory || '';
  return `${dir}${draftFileName(businessId)}`;
}

async function persistDraftsJson(businessId: string, list: LocalInvoiceDraft[]): Promise<void> {
  const raw = JSON.stringify(list);
  const name = draftFileName(businessId);
  try {
    const dir = new Directory(Paths.document);
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
    const file = new File(dir, name);
    file.create({ intermediates: true, overwrite: true });
    await file.write(raw);
    return;
  } catch {
    // legacy fallback
  }
  const dir = FileSystem.documentDirectory || FileSystem.cacheDirectory;
  if (!dir) return;
  await FileSystem.makeDirectoryAsync(dir, { intermediates: true }).catch(() => {});
  await FileSystem.writeAsStringAsync(`${dir}${name}`, raw);
}

export async function loadUnconfirmedDrafts(businessId: string): Promise<LocalInvoiceDraft[]> {
  if (!businessId) return [];
  if (Platform.OS === 'web') {
    const store = getWebDraftStorage();
    if (store) {
      try {
        const raw = store.getItem(draftFileName(businessId));
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    }
    return memoryDrafts.get(businessId) || [];
  }
  try {
    try {
      const modernFile = new File(Paths.document, draftFileName(businessId));
      if (modernFile.exists) {
        const parsed = JSON.parse(await modernFile.text());
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // fall through to legacy path check
    }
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
    const store = getWebDraftStorage();
    if (store) {
      try {
        store.setItem(draftFileName(draft.businessId), JSON.stringify(next));
        return next;
      } catch {
        // fallback below
      }
    }
    memoryDrafts.set(draft.businessId, next);
    return next;
  }
  await persistDraftsJson(draft.businessId, next);
  return next;
}

export async function removeUnconfirmedDraft(businessId: string, draftId: string): Promise<LocalInvoiceDraft[]> {
  const existing = await loadUnconfirmedDrafts(businessId);
  const next = existing.filter((d) => d.draftId !== draftId);
  if (Platform.OS === 'web') {
    const store = getWebDraftStorage();
    if (store) {
      try {
        store.setItem(draftFileName(businessId), JSON.stringify(next));
        return next;
      } catch {
        // ignore
      }
    }
    memoryDrafts.set(businessId, next);
    return next;
  }
  await persistDraftsJson(businessId, next);
  return next;
}

export async function clearDraftsForBusiness(businessId: string): Promise<void> {
  if (!businessId) return;
  if (Platform.OS === 'web') {
    memoryDrafts.delete(businessId);
    const store = getWebDraftStorage();
    if (store) {
      try {
        store.removeItem(draftFileName(businessId));
      } catch {
        // ignore
      }
    }
    return;
  }
  try {
    const modernFile = new File(Paths.document, draftFileName(businessId));
    if (modernFile.exists) modernFile.delete();
  } catch {
    // ignore
  }
  await FileSystem.deleteAsync(draftFilePath(businessId), { idempotent: true }).catch(() => {});
}
