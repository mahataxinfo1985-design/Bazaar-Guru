import { ALLOWED_GST_RATES, GstSupplyCategory } from './gstConstants';

export interface GstRateRecord {
  id: string;
  businessId?: string | null;
  rateCode: string;
  rateName: string;
  gstRate: number;
  cgstRate: number;
  sgstRate: number;
  utgstRate: number;
  igstRate: number;
  cessRate: number;
  cessFixedPerUnit: number;
  supplyCategory: GstSupplyCategory;
  applicableCodeType: 'HSN' | 'SAC' | 'BOTH';
  applicableHsnSac?: string | null;
  effectiveFrom: string; // YYYY-MM-DD
  effectiveTo?: string | null;
  isActive: boolean;
  isSystem: boolean;
  notes?: string | null;
}

export interface GstRateHistoryEntry {
  id: string;
  rateMasterId: string;
  gstRate: number;
  cessRate: number;
  cessFixedPerUnit: number;
  supplyCategory: GstSupplyCategory;
  effectiveFrom: string;
  effectiveTo?: string | null;
  changeReason?: string | null;
  recordedAt: string;
}

export const SYSTEM_DEFAULT_GST_RATES: readonly GstRateRecord[] = [
  {
    id: 'gst_sys_0',
    businessId: null,
    rateCode: 'GST_0',
    rateName: '0% Nil / Exempt / Zero',
    gstRate: 0,
    cgstRate: 0,
    sgstRate: 0,
    utgstRate: 0,
    igstRate: 0,
    cessRate: 0,
    cessFixedPerUnit: 0,
    supplyCategory: 'taxable',
    applicableCodeType: 'BOTH',
    effectiveFrom: '2017-07-01',
    effectiveTo: null,
    isActive: true,
    isSystem: true,
    notes: 'Zero-rate / Exempt / Nil / Export LUT schedule',
  },
  {
    id: 'gst_sys_01',
    businessId: null,
    rateCode: 'GST_0_1',
    rateName: '0.1% Merchant Export',
    gstRate: 0.1,
    cgstRate: 0.05,
    sgstRate: 0.05,
    utgstRate: 0.05,
    igstRate: 0.1,
    cessRate: 0,
    cessFixedPerUnit: 0,
    supplyCategory: 'taxable',
    applicableCodeType: 'HSN',
    effectiveFrom: '2017-10-23',
    effectiveTo: null,
    isActive: true,
    isSystem: true,
    notes: 'Concessional 0.1% supply to merchant exporters',
  },
  {
    id: 'gst_sys_025',
    businessId: null,
    rateCode: 'GST_025',
    rateName: '0.25% Rough Diamonds',
    gstRate: 0.25,
    cgstRate: 0.125,
    sgstRate: 0.125,
    utgstRate: 0.125,
    igstRate: 0.25,
    cessRate: 0,
    cessFixedPerUnit: 0,
    supplyCategory: 'taxable',
    applicableCodeType: 'HSN',
    effectiveFrom: '2017-07-01',
    effectiveTo: null,
    isActive: true,
    isSystem: true,
    notes: 'Precious & semi-precious rough stones',
  },
  {
    id: 'gst_sys_1',
    businessId: null,
    rateCode: 'GST_1',
    rateName: '1% Composition / Special',
    gstRate: 1,
    cgstRate: 0.5,
    sgstRate: 0.5,
    utgstRate: 0.5,
    igstRate: 1,
    cessRate: 0,
    cessFixedPerUnit: 0,
    supplyCategory: 'taxable',
    applicableCodeType: 'BOTH',
    effectiveFrom: '2017-07-01',
    effectiveTo: null,
    isActive: true,
    isSystem: true,
    notes: 'Composition traders/manufacturers or notified schedules',
  },
  {
    id: 'gst_sys_15',
    businessId: null,
    rateCode: 'GST_1_5',
    rateName: '1.5% Cut Diamonds',
    gstRate: 1.5,
    cgstRate: 0.75,
    sgstRate: 0.75,
    utgstRate: 0.75,
    igstRate: 1.5,
    cessRate: 0,
    cessFixedPerUnit: 0,
    supplyCategory: 'taxable',
    applicableCodeType: 'HSN',
    effectiveFrom: '2022-07-18',
    effectiveTo: null,
    isActive: true,
    isSystem: true,
    notes: 'Cut and polished diamonds',
  },
  {
    id: 'gst_sys_3',
    businessId: null,
    rateCode: 'GST_3',
    rateName: '3% Gold / Bullion',
    gstRate: 3,
    cgstRate: 1.5,
    sgstRate: 1.5,
    utgstRate: 1.5,
    igstRate: 3,
    cessRate: 0,
    cessFixedPerUnit: 0,
    supplyCategory: 'taxable',
    applicableCodeType: 'HSN',
    effectiveFrom: '2017-07-01',
    effectiveTo: null,
    isActive: true,
    isSystem: true,
    notes: 'Precious metals, gold, silver, and jewellery',
  },
  {
    id: 'gst_sys_5',
    businessId: null,
    rateCode: 'GST_5',
    rateName: '5% Essential Goods/Svc',
    gstRate: 5,
    cgstRate: 2.5,
    sgstRate: 2.5,
    utgstRate: 2.5,
    igstRate: 5,
    cessRate: 0,
    cessFixedPerUnit: 0,
    supplyCategory: 'taxable',
    applicableCodeType: 'BOTH',
    effectiveFrom: '2017-07-01',
    effectiveTo: null,
    isActive: true,
    isSystem: true,
    notes: 'Essential commodities and transport services',
  },
  {
    id: 'gst_sys_6',
    businessId: null,
    rateCode: 'GST_6',
    rateName: '6% Notified Schedule',
    gstRate: 6,
    cgstRate: 3,
    sgstRate: 3,
    utgstRate: 3,
    igstRate: 6,
    cessRate: 0,
    cessFixedPerUnit: 0,
    supplyCategory: 'taxable',
    applicableCodeType: 'BOTH',
    effectiveFrom: '2022-04-01',
    effectiveTo: null,
    isActive: true,
    isSystem: true,
    notes: 'Special 6% GST rate schedule',
  },
  {
    id: 'gst_sys_12',
    businessId: null,
    rateCode: 'GST_12',
    rateName: '12% Standard Low',
    gstRate: 12,
    cgstRate: 6,
    sgstRate: 6,
    utgstRate: 6,
    igstRate: 12,
    cessRate: 0,
    cessFixedPerUnit: 0,
    supplyCategory: 'taxable',
    applicableCodeType: 'BOTH',
    effectiveFrom: '2017-07-01',
    effectiveTo: null,
    isActive: true,
    isSystem: true,
    notes: 'Standard 12% goods & services',
  },
  {
    id: 'gst_sys_18',
    businessId: null,
    rateCode: 'GST_18',
    rateName: '18% Standard General',
    gstRate: 18,
    cgstRate: 9,
    sgstRate: 9,
    utgstRate: 9,
    igstRate: 18,
    cessRate: 0,
    cessFixedPerUnit: 0,
    supplyCategory: 'taxable',
    applicableCodeType: 'BOTH',
    effectiveFrom: '2017-07-01',
    effectiveTo: null,
    isActive: true,
    isSystem: true,
    notes: 'General industrial goods & commercial services',
  },
  {
    id: 'gst_sys_28',
    businessId: null,
    rateCode: 'GST_28',
    rateName: '28% Luxury / De-merit',
    gstRate: 28,
    cgstRate: 14,
    sgstRate: 14,
    utgstRate: 14,
    igstRate: 28,
    cessRate: 0,
    cessFixedPerUnit: 0,
    supplyCategory: 'taxable',
    applicableCodeType: 'BOTH',
    effectiveFrom: '2017-07-01',
    effectiveTo: null,
    isActive: true,
    isSystem: true,
    notes: 'Automobiles, luxury goods, and demerit commodities',
  },
];

export function isValidGstSlabRate(rate: number): boolean {
  return ALLOWED_GST_RATES.includes(Number(rate));
}

export function listEffectiveGstRates(params?: {
  customRates?: GstRateRecord[];
  asOfDate?: string;
  includeInactive?: boolean;
  codeType?: 'HSN' | 'SAC';
}): GstRateRecord[] {
  const targetDate = (params?.asOfDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const pool = [...SYSTEM_DEFAULT_GST_RATES, ...(params?.customRates || [])];

  return pool
    .filter((r) => {
      if (!params?.includeInactive && !r.isActive) return false;
      if (r.effectiveFrom && targetDate < r.effectiveFrom) return false;
      if (r.effectiveTo && targetDate > r.effectiveTo) return false;
      if (params?.codeType && r.applicableCodeType !== 'BOTH' && r.applicableCodeType !== params.codeType) {
        return false;
      }
      return true;
    })
    .sort((a, b) => a.gstRate - b.gstRate || a.rateCode.localeCompare(b.rateCode));
}

/**
 * Resolves the effective GST & Cess rate for a given HSN/SAC code on a specific invoice date.
 * Business overrides take precedence over system slabs without overwriting historical invoices.
 */
export function resolveEffectiveRateForCode(params: {
  hsnOrSacCode?: string | null;
  codeType?: 'HSN' | 'SAC';
  asOfDate?: string;
  customRates?: GstRateRecord[];
  fallbackRate?: number;
}): {
  gstRate: number;
  cessRate: number;
  cessFixedPerUnit: number;
  supplyCategory: GstSupplyCategory;
  matchedRuleId?: string;
  matchedRuleName?: string;
} {
  const targetDate = (params.asOfDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const cleanCode = String(params.hsnOrSacCode || '').trim();
  const active = listEffectiveGstRates({
    customRates: params.customRates,
    asOfDate: targetDate,
    codeType: params.codeType,
  });

  if (cleanCode) {
    // Prefer exact HSN/SAC match from business override first, then longest prefix match
    const customMatch = active
      .filter((r) => r.businessId && r.applicableHsnSac && cleanCode.startsWith(r.applicableHsnSac.trim()))
      .sort((a, b) => (b.applicableHsnSac?.length || 0) - (a.applicableHsnSac?.length || 0))[0];

    if (customMatch) {
      return {
        gstRate: customMatch.gstRate,
        cessRate: customMatch.cessRate,
        cessFixedPerUnit: customMatch.cessFixedPerUnit,
        supplyCategory: customMatch.supplyCategory,
        matchedRuleId: customMatch.id,
        matchedRuleName: customMatch.rateName,
      };
    }

    const globalMatch = active
      .filter((r) => !r.businessId && r.applicableHsnSac && cleanCode.startsWith(r.applicableHsnSac.trim()))
      .sort((a, b) => (b.applicableHsnSac?.length || 0) - (a.applicableHsnSac?.length || 0))[0];

    if (globalMatch) {
      return {
        gstRate: globalMatch.gstRate,
        cessRate: globalMatch.cessRate,
        cessFixedPerUnit: globalMatch.cessFixedPerUnit,
        supplyCategory: globalMatch.supplyCategory,
        matchedRuleId: globalMatch.id,
        matchedRuleName: globalMatch.rateName,
      };
    }
  }

  const fb = Number(params.fallbackRate ?? 18);
  return {
    gstRate: isValidGstSlabRate(fb) ? fb : 18,
    cessRate: 0,
    cessFixedPerUnit: 0,
    supplyCategory: 'taxable',
  };
}
