// Business Settings Service for Bazaar-Guru
import { BusinessProfile } from '../../types';
import { CompleteBusinessSettings, DEFAULT_COMPLETE_SETTINGS } from '../../types/settings';
import { idbGetAll, idbPut } from '../storage/idb';
import { getNumberingConfig, saveNumberingConfig } from './numberingService';
import { supabase } from '../../lib/supabase';
import { upsertProfile } from '../../lib/db';

const SETTINGS_STORAGE_KEY = 'bazaar_guru_complete_settings_v1';

function mergeWithDefaults(parsed: any): CompleteBusinessSettings {
  return {
    ...DEFAULT_COMPLETE_SETTINGS,
    ...parsed,
    identity: { ...DEFAULT_COMPLETE_SETTINGS.identity, ...(parsed?.identity || {}) },
    contact: { ...DEFAULT_COMPLETE_SETTINGS.contact, ...(parsed?.contact || {}) },
    branding: { ...DEFAULT_COMPLETE_SETTINGS.branding, ...(parsed?.branding || {}) },
    primaryBank: { ...DEFAULT_COMPLETE_SETTINGS.primaryBank, ...(parsed?.primaryBank || {}) },
    secondaryBank: { ...DEFAULT_COMPLETE_SETTINGS.secondaryBank, ...(parsed?.secondaryBank || {}) },
    financialYear: { ...DEFAULT_COMPLETE_SETTINGS.financialYear, ...(parsed?.financialYear || {}) },
    regional: { ...DEFAULT_COMPLETE_SETTINGS.regional, ...(parsed?.regional || {}) },
    invoiceDefaults: { ...DEFAULT_COMPLETE_SETTINGS.invoiceDefaults, ...(parsed?.invoiceDefaults || {}) },
    invoiceAppearance: { ...DEFAULT_COMPLETE_SETTINGS.invoiceAppearance, ...(parsed?.invoiceAppearance || {}) },
    documentDefaults: { ...DEFAULT_COMPLETE_SETTINGS.documentDefaults, ...(parsed?.documentDefaults || {}) },
    printExport: { ...DEFAULT_COMPLETE_SETTINGS.printExport, ...(parsed?.printExport || {}) },
    taxGst: { ...DEFAULT_COMPLETE_SETTINGS.taxGst, ...(parsed?.taxGst || {}) },
    inventory: { ...DEFAULT_COMPLETE_SETTINGS.inventory, ...(parsed?.inventory || {}) },
    paymentsBanking: { ...DEFAULT_COMPLETE_SETTINGS.paymentsBanking, ...(parsed?.paymentsBanking || {}) },
    notifications: { ...DEFAULT_COMPLETE_SETTINGS.notifications, ...(parsed?.notifications || {}) },
    security: { ...DEFAULT_COMPLETE_SETTINGS.security, ...(parsed?.security || {}) },
    team: Array.isArray(parsed?.team) ? parsed.team : DEFAULT_COMPLETE_SETTINGS.team,
  };
}

/**
 * Loads the complete settings object, reconciling with IDB, localStorage, and the active BusinessProfile.
 */
export async function loadCompleteSettings(baseProfile: BusinessProfile): Promise<CompleteBusinessSettings> {
  let settings: CompleteBusinessSettings = { ...DEFAULT_COMPLETE_SETTINGS };
  let loadedFromIdb = false;

  // 1. Prefer IDB 'profile'.completeSettings (not constrained by 5MB localStorage quota & cloud-hydrated)
  try {
    const profiles = await idbGetAll('profile');
    const primary: any = profiles.find((p: any) => p.id === 'primary_profile') || profiles[0];
    if (primary?.completeSettings && typeof primary.completeSettings === 'object') {
      settings = mergeWithDefaults(primary.completeSettings);
      loadedFromIdb = true;
    }
  } catch (e) {
    console.warn('Error loading complete settings from IDB', e);
  }

  // 2. Fallback to localStorage if not found in IDB
  if (!loadedFromIdb) {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(SETTINGS_STORAGE_KEY) : null;
      if (raw) {
        const parsed = JSON.parse(raw);
        settings = mergeWithDefaults(parsed);
      }
    } catch (e) {
      console.warn('Failed to parse stored complete settings, using defaults', e);
    }
  }

  // Load latest numbering sequences from IDB store
  try {
    const numberingConfig = await getNumberingConfig();
    if (numberingConfig && numberingConfig.sequences) {
      settings.numbering = numberingConfig;
    }
  } catch (e) {
    console.warn('Error reading numbering config', e);
  }

  // Reconcile with current BusinessProfile
  if (baseProfile) {
    if (baseProfile.name) {
      settings.identity.tradeName = baseProfile.name;
      settings.identity.legalName = baseProfile.name;
    }
    if (baseProfile.gstin) {
      settings.identity.gstin = baseProfile.gstin;
      if (baseProfile.gstin.length >= 12) {
        settings.identity.pan = baseProfile.gstin.substring(2, 12);
      }
    }
    if (baseProfile.address) settings.contact.address = baseProfile.address;
    if (baseProfile.state) settings.contact.state = baseProfile.state;
    if (baseProfile.phone) settings.contact.phone = baseProfile.phone;
    if (baseProfile.email) settings.contact.email = baseProfile.email;
    if ('logoUrl' in baseProfile) settings.branding.logoUrl = baseProfile.logoUrl || '';
    if ('signatureUrl' in baseProfile) settings.branding.signatureUrl = baseProfile.signatureUrl || '';
    if (baseProfile.bankName) settings.primaryBank.bankName = baseProfile.bankName;
    if (baseProfile.bankAccount) settings.primaryBank.bankAccount = baseProfile.bankAccount;
    if (baseProfile.bankIFSC) settings.primaryBank.bankIFSC = baseProfile.bankIFSC;
    if (baseProfile.bankBranch) settings.primaryBank.bankBranch = baseProfile.bankBranch;
    if (baseProfile.upiId) settings.primaryBank.upiId = baseProfile.upiId;
    if (baseProfile.termsTemplate) settings.invoiceDefaults.termsConditions = baseProfile.termsTemplate;
    if (baseProfile.inventoryConfig) {
      settings.inventory = {
        ...settings.inventory,
        ...baseProfile.inventoryConfig
      };
    }
  }

  return settings;
}

/**
 * Saves complete settings, updates IDB numbering_sequences, persists to Supabase (if online),
 * and produces the synchronized BusinessProfile for backward compatibility.
 */
export async function saveCompleteSettings(settings: CompleteBusinessSettings): Promise<BusinessProfile> {
  const updatedSettings: CompleteBusinessSettings = {
    ...settings,
    updatedAt: new Date().toISOString()
  };

  // 1. Save best-effort to localStorage
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(updatedSettings));
    }
  } catch (e) {
    console.warn('Error saving settings to localStorage', e);
  }

  // 2. Save numbering sequences into IDB
  try {
    await saveNumberingConfig(updatedSettings.numbering);
  } catch (e) {
    console.warn('Error persisting numbering sequences to IDB', e);
  }

  // 3. Construct synchronized BusinessProfile
  const updatedProfile: BusinessProfile = {
    name: updatedSettings.identity.tradeName || updatedSettings.identity.legalName,
    gstin: updatedSettings.identity.gstin,
    address: updatedSettings.contact.address,
    state: updatedSettings.contact.state,
    phone: updatedSettings.contact.phone,
    email: updatedSettings.contact.email,
    logoUrl: updatedSettings.branding.logoUrl || '',
    signatureUrl: updatedSettings.branding.signatureUrl || '',
    bankName: updatedSettings.primaryBank.bankName,
    bankAccount: updatedSettings.primaryBank.bankAccount,
    bankIFSC: updatedSettings.primaryBank.bankIFSC,
    bankBranch: updatedSettings.primaryBank.bankBranch,
    upiId: updatedSettings.primaryBank.upiId,
    termsTemplate: updatedSettings.invoiceDefaults.termsConditions,
    registrationType: updatedSettings.taxGst?.registrationType,
    isComposition: updatedSettings.taxGst?.registrationType === 'composition',
    defaultGstRate: updatedSettings.taxGst?.defaultGstRate ?? 18,
    roundOffTaxMode: updatedSettings.taxGst?.roundOffTaxMode ?? 'total',
    taxInclusiveDefault: updatedSettings.taxGst?.priceTaxMode === 'inclusive',
    ewayBillThreshold: updatedSettings.taxGst?.ewayBillThreshold ?? 50000,
    inventoryConfig: {
      defaultValuationMethod: updatedSettings.inventory.defaultValuationMethod,
      allowNegativeStock: updatedSettings.inventory.allowNegativeStock,
      lowStockAlertThreshold: updatedSettings.inventory.lowStockAlertThreshold,
      enableBatches: updatedSettings.inventory.enableBatches
    }
  };

  // 4. Update profile AND completeSettings in IDB
  try {
    await idbPut('profile', {
      ...updatedProfile,
      id: 'primary_profile',
      completeSettings: updatedSettings,
    } as any);
  } catch (e) {
    console.warn('Error updating profile in IDB', e);
  }

  // 5. Cloud sync to Supabase if session active
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.user) {
      await upsertProfile(updatedProfile, session.user.id);
    }
  } catch (cloudErr) {
    console.info('Supabase cloud settings sync skipped or offline:', cloudErr);
  }

  return updatedProfile;
}

// ==========================================
// CSV Data Exporters (Section J3)
// ==========================================

function downloadCSVFile(csvContent: string, fileName: string) {
  const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', fileName);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportInvoicesToCSV(): Promise<{ count: number; filename: string }> {
  const invoices = await idbGetAll('invoices');
  const parties = await idbGetAll('parties');
  const partyMap = new Map(parties.map(p => [p.id, p.name]));

  const headers = ['Invoice Number', 'Party Name', 'Party Type', 'Date', 'Due Date', 'Place of Supply', 'Taxable Amount (Rs)', 'CGST', 'SGST', 'IGST', 'Grand Total (Rs)', 'Balance Due (Rs)', 'Status'];
  
  const rows = invoices.map(inv => {
    const partyName = partyMap.get(inv.partyId) || (inv as any).partyName || inv.partyId;
    const placeOfSupply = (inv as any).placeOfSupply || '';
    return [
      `"${inv.invoiceNumber || ''}"`,
      `"${partyName.replace(/"/g, '""')}"`,
      `"${inv.partyType || 'customer'}"`,
      `"${inv.date || ''}"`,
      `"${inv.dueDate || ''}"`,
      `"${placeOfSupply}"`,
      inv.taxableAmount ?? 0,
      inv.cgst ?? 0,
      inv.sgst ?? 0,
      inv.igst ?? 0,
      inv.grandTotal ?? 0,
      inv.balanceDue ?? 0,
      `"${inv.status || 'Active'}"`
    ];
  });

  const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\r\n');
  const filename = `BazaarGuru_Invoices_${new Date().toISOString().split('T')[0]}.csv`;
  downloadCSVFile(csv, filename);
  return { count: invoices.length, filename };
}

export async function exportPartiesToCSV(): Promise<{ count: number; filename: string }> {
  const parties = await idbGetAll('parties');
  const headers = ['Party Name', 'Type', 'GSTIN', 'Phone', 'Email', 'Billing Address', 'State', 'Outstanding Balance (Rs)'];
  
  const rows = parties.map(p => [
    `"${(p.name || '').replace(/"/g, '""')}"`,
    `"${p.type || 'customer'}"`,
    `"${p.gstin || ''}"`,
    `"${p.phone || ''}"`,
    `"${p.email || ''}"`,
    `"${(p.billingAddress || '').replace(/"/g, '""')}"`,
    `"${p.state || ''}"`,
    p.outstandingBalance ?? 0
  ]);

  const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\r\n');
  const filename = `BazaarGuru_Parties_${new Date().toISOString().split('T')[0]}.csv`;
  downloadCSVFile(csv, filename);
  return { count: parties.length, filename };
}

export async function exportInventoryToCSV(): Promise<{ count: number; filename: string }> {
  const items = await idbGetAll('items');
  const headers = ['Item Name', 'HSN Code', 'Unit', 'Tax Rate (%)', 'Selling Price (Rs)', 'Current Stock Qty', 'Total Asset Value (Rs)'];
  
  const rows = items.map(item => {
    const price = item.unitPrice ?? 0;
    const valuation = (item.stockQty || 0) * price;
    return [
      `"${(item.name || '').replace(/"/g, '""')}"`,
      `"${item.hsnCode || ''}"`,
      `"${item.unit || 'PCS'}"`,
      item.gstRate ?? 18,
      price,
      item.stockQty ?? 0,
      valuation.toFixed(2)
    ];
  });

  const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\r\n');
  const filename = `BazaarGuru_Inventory_${new Date().toISOString().split('T')[0]}.csv`;
  downloadCSVFile(csv, filename);
  return { count: items.length, filename };
}

export async function exportAccountsToCSV(): Promise<{ count: number; filename: string }> {
  const accounts = await idbGetAll('accounts');
  const headers = ['Account Code', 'Account Name', 'Type', 'Subtype', 'Current Balance (Rs)', 'Status'];
  
  const rows = accounts.map(acc => [
    `"${acc.code || ''}"`,
    `"${(acc.name || '').replace(/"/g, '""')}"`,
    `"${acc.type || ''}"`,
    `"${acc.subtype || ''}"`,
    acc.currentBalance ?? 0,
    acc.isActive ? '"Active"' : '"Inactive"'
  ]);

  const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\r\n');
  const filename = `BazaarGuru_ChartOfAccounts_${new Date().toISOString().split('T')[0]}.csv`;
  downloadCSVFile(csv, filename);
  return { count: accounts.length, filename };
}
