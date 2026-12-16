export interface GstStateDefinition {
  code: string;
  name: string;
  isUnionTerritory: boolean;
  isUtgstTerritory: boolean;
  isOtherTerritory?: boolean;
  aliases?: string[];
}

/**
 * Complete canonical Indian GST State & Union Territory Code Master.
 * UTGST applies instead of SGST in Union Territories without a Legislature:
 *   04 Chandigarh
 *   26 Dadra and Nagar Haveli and Daman and Diu
 *   31 Lakshadweep
 *   35 Andaman and Nicobar Islands
 *   38 Ladakh
 * Delhi (07), Jammu & Kashmir (01), and Puducherry (34) have legislatures and levy SGST.
 */
export const GST_STATE_CODES: readonly GstStateDefinition[] = [
  { code: '01', name: 'Jammu and Kashmir', isUnionTerritory: true, isUtgstTerritory: false, aliases: ['jammu & kashmir', 'j&k', 'jk'] },
  { code: '02', name: 'Himachal Pradesh', isUnionTerritory: false, isUtgstTerritory: false, aliases: ['hp'] },
  { code: '03', name: 'Punjab', isUnionTerritory: false, isUtgstTerritory: false, aliases: ['pb'] },
  { code: '04', name: 'Chandigarh', isUnionTerritory: true, isUtgstTerritory: true, aliases: ['ch'] },
  { code: '05', name: 'Uttarakhand', isUnionTerritory: false, isUtgstTerritory: false, aliases: ['uttaranchal', 'uk', 'ua'] },
  { code: '06', name: 'Haryana', isUnionTerritory: false, isUtgstTerritory: false, aliases: ['hr'] },
  { code: '07', name: 'Delhi', isUnionTerritory: true, isUtgstTerritory: false, aliases: ['new delhi', 'nct of delhi', 'dl'] },
  { code: '08', name: 'Rajasthan', isUnionTerritory: false, isUtgstTerritory: false, aliases: ['rj'] },
  { code: '09', name: 'Uttar Pradesh', isUnionTerritory: false, isUtgstTerritory: false, aliases: ['up'] },
  { code: '10', name: 'Bihar', isUnionTerritory: false, isUtgstTerritory: false, aliases: ['br'] },
  { code: '11', name: 'Sikkim', isUnionTerritory: false, isUtgstTerritory: false, aliases: ['sk'] },
  { code: '12', name: 'Arunachal Pradesh', isUnionTerritory: false, isUtgstTerritory: false, aliases: ['ar'] },
  { code: '13', name: 'Nagaland', isUnionTerritory: false, isUtgstTerritory: false, aliases: ['nl'] },
  { code: '14', name: 'Manipur', isUnionTerritory: false, isUtgstTerritory: false, aliases: ['mn'] },
  { code: '15', name: 'Mizoram', isUnionTerritory: false, isUtgstTerritory: false, aliases: ['mz'] },
  { code: '16', name: 'Tripura', isUnionTerritory: false, isUtgstTerritory: false, aliases: ['tr'] },
  { code: '17', name: 'Meghalaya', isUnionTerritory: false, isUtgstTerritory: false, aliases: ['ml'] },
  { code: '18', name: 'Assam', isUnionTerritory: false, isUtgstTerritory: false, aliases: ['as'] },
  { code: '19', name: 'West Bengal', isUnionTerritory: false, isUtgstTerritory: false, aliases: ['wb'] },
  { code: '20', name: 'Jharkhand', isUnionTerritory: false, isUtgstTerritory: false, aliases: ['jh'] },
  { code: '21', name: 'Odisha', isUnionTerritory: false, isUtgstTerritory: false, aliases: ['orissa', 'od', 'or'] },
  { code: '22', name: 'Chhattisgarh', isUnionTerritory: false, isUtgstTerritory: false, aliases: ['cg'] },
  { code: '23', name: 'Madhya Pradesh', isUnionTerritory: false, isUtgstTerritory: false, aliases: ['mp'] },
  { code: '24', name: 'Gujarat', isUnionTerritory: false, isUtgstTerritory: false, aliases: ['gj'] },
  { code: '26', name: 'Dadra and Nagar Haveli and Daman and Diu', isUnionTerritory: true, isUtgstTerritory: true, aliases: ['daman and diu', 'dadra and nagar haveli', 'dadra & nagar haveli and daman & diu', 'dnhdd', 'dd'] },
  { code: '27', name: 'Maharashtra', isUnionTerritory: false, isUtgstTerritory: false, aliases: ['mh'] },
  { code: '29', name: 'Karnataka', isUnionTerritory: false, isUtgstTerritory: false, aliases: ['ka'] },
  { code: '30', name: 'Goa', isUnionTerritory: false, isUtgstTerritory: false, aliases: ['ga'] },
  { code: '31', name: 'Lakshadweep', isUnionTerritory: true, isUtgstTerritory: true, aliases: ['ld'] },
  { code: '32', name: 'Kerala', isUnionTerritory: false, isUtgstTerritory: false, aliases: ['kl'] },
  { code: '33', name: 'Tamil Nadu', isUnionTerritory: false, isUtgstTerritory: false, aliases: ['tn'] },
  { code: '34', name: 'Puducherry', isUnionTerritory: true, isUtgstTerritory: false, aliases: ['pondicherry', 'py'] },
  { code: '35', name: 'Andaman and Nicobar Islands', isUnionTerritory: true, isUtgstTerritory: true, aliases: ['andaman & nicobar islands', 'andaman and nicobar', 'an'] },
  { code: '36', name: 'Telangana', isUnionTerritory: false, isUtgstTerritory: false, aliases: ['ts', 'tg'] },
  { code: '37', name: 'Andhra Pradesh', isUnionTerritory: false, isUtgstTerritory: false, aliases: ['ap'] },
  { code: '38', name: 'Ladakh', isUnionTerritory: true, isUtgstTerritory: true, aliases: ['la'] },
  { code: '97', name: 'Other Territory', isUnionTerritory: false, isUtgstTerritory: false, isOtherTerritory: true, aliases: ['other'] },
] as const;

export const GST_STATE_CODE_MAP: Readonly<Record<string, GstStateDefinition>> = Object.fromEntries(
  GST_STATE_CODES.map((s) => [s.code, s])
);

const STATE_BY_KEY = new Map<string, GstStateDefinition>();
for (const st of GST_STATE_CODES) {
  STATE_BY_KEY.set(st.code, st);
  STATE_BY_KEY.set(st.name.toLowerCase(), st);
  for (const al of st.aliases || []) {
    STATE_BY_KEY.set(al.toLowerCase(), st);
  }
}

/**
 * Resolves any state code ("27"), formatted label ("27 - Maharashtra"), GSTIN ("27ABCDE1234F1Z5"),
 * state name, or standard abbreviation into canonical GstStateDefinition.
 */
export function resolveGstState(
  stateOrCodeOrGstin?: string | null,
  fallbackGstin?: string | null
): GstStateDefinition | null {
  const tryLookup = (raw?: string | null): GstStateDefinition | null => {
    const clean = String(raw || '').trim();
    if (!clean) return null;

    // Leading 2-digit prefix (e.g. "27", "27-Maharashtra", "27AAAAA0000A1Z5")
    const prefixMatch = clean.match(/^(\d{2})(?:[^0-9A-Za-z]|$|[A-Z]{5})/);
    if (prefixMatch && GST_STATE_CODE_MAP[prefixMatch[1]]) {
      return GST_STATE_CODE_MAP[prefixMatch[1]];
    }

    const exact = STATE_BY_KEY.get(clean.toLowerCase());
    if (exact) return exact;

    const normalized = clean
      .toLowerCase()
      .replace(/&/g, 'and')
      .replace(/\s+/g, ' ')
      .trim();
    return STATE_BY_KEY.get(normalized) || null;
  };

  if (fallbackGstin && fallbackGstin.trim().length >= 2) {
    const code = fallbackGstin.trim().slice(0, 2);
    if (GST_STATE_CODE_MAP[code] && !stateOrCodeOrGstin?.trim()) {
      return GST_STATE_CODE_MAP[code];
    }
  }

  return tryLookup(stateOrCodeOrGstin) || tryLookup(fallbackGstin);
}

export type GstSupplyCategory =
  | 'taxable'
  | 'nil_rated'
  | 'exempt'
  | 'non_gst'
  | 'zero_rated_export'
  | 'sez_supply';

export interface GstSupplyCategoryMeta {
  code: GstSupplyCategory;
  label: string;
  shortLabel: string;
  description: string;
  allowsTaxRate: boolean;
  isZeroRated: boolean;
}

export const GST_SUPPLY_CATEGORIES: readonly GstSupplyCategoryMeta[] = [
  {
    code: 'taxable',
    label: 'Taxable Supply',
    shortLabel: 'Taxable',
    description: 'Standard GST taxable supply attracting CGST+SGST/UTGST or IGST + optional Cess.',
    allowsTaxRate: true,
    isZeroRated: false,
  },
  {
    code: 'nil_rated',
    label: 'Nil-Rated (0%)',
    shortLabel: 'Nil-Rated',
    description: 'Goods/services subject to 0% tariff schedule rate (non-tax-bearing).',
    allowsTaxRate: false,
    isZeroRated: false,
  },
  {
    code: 'exempt',
    label: 'Exempt Supply',
    shortLabel: 'Exempt',
    description: 'Supplies exempt from GST under Sec 11 CGST Act / Sec 6 IGST Act.',
    allowsTaxRate: false,
    isZeroRated: false,
  },
  {
    code: 'non_gst',
    label: 'Non-GST Supply',
    shortLabel: 'Non-GST',
    description: 'Supplies outside the purview of GST legislation (e.g. petrol, alcohol).',
    allowsTaxRate: false,
    isZeroRated: false,
  },
  {
    code: 'zero_rated_export',
    label: 'Export (Zero-Rated)',
    shortLabel: 'Export',
    description: 'Export outside India (with IGST payment or under LUT without payment).',
    allowsTaxRate: true,
    isZeroRated: true,
  },
  {
    code: 'sez_supply',
    label: 'SEZ Supply',
    shortLabel: 'SEZ',
    description: 'Supply to SEZ unit or developer (with IGST payment or under LUT without payment).',
    allowsTaxRate: true,
    isZeroRated: true,
  },
] as const;

export const ALLOWED_GST_RATES: readonly number[] = [0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 12, 18, 28];

export interface GstUqcDefinition {
  code: string;
  description: string;
}

export const GST_UQC_CODES: readonly GstUqcDefinition[] = [
  { code: 'PCS', description: 'PIECES' },
  { code: 'NOS', description: 'NUMBERS' },
  { code: 'KGS', description: 'KILOGRAMS' },
  { code: 'GMS', description: 'GRAMS' },
  { code: 'MTR', description: 'METERS' },
  { code: 'LTR', description: 'LITRES' },
  { code: 'BOX', description: 'BOX' },
  { code: 'BAG', description: 'BAGS' },
  { code: 'SET', description: 'SETS' },
  { code: 'PAC', description: 'PACKS' },
  { code: 'PAR', description: 'PAIRS' },
  { code: 'ROL', description: 'ROLLS' },
  { code: 'SQF', description: 'SQUARE FEET' },
  { code: 'SQM', description: 'SQUARE METERS' },
  { code: 'UNT', description: 'UNITS' },
  { code: 'HRS', description: 'HOURS' },
  { code: 'BTL', description: 'BOTTLES' },
  { code: 'CTN', description: 'CARTONS' },
  { code: 'TON', description: 'TONNES' },
  { code: 'OTH', description: 'OTHERS' },
];

export type GstRegime = 'regular' | 'composition' | 'sez_unit' | 'sez_developer' | 'unregistered';
export type CompositionCategory = 'trader_1pct' | 'manufacturer_1pct' | 'restaurant_5pct' | 'service_6pct';

export const COMPOSITION_CATEGORY_RATES: Readonly<Record<CompositionCategory, { label: string; rate: number }>> = {
  trader_1pct: { label: 'Trader (1% total: 0.5% CGST + 0.5% SGST)', rate: 1 },
  manufacturer_1pct: { label: 'Manufacturer (1% total: 0.5% CGST + 0.5% SGST)', rate: 1 },
  restaurant_5pct: { label: 'Restaurant (5% total: 2.5% CGST + 2.5% SGST)', rate: 5 },
  service_6pct: { label: 'Service Provider Sec 10(2A) (6% total: 3% CGST + 3% SGST)', rate: 6 },
};
