import { BusinessProfile, Invoice, Party } from '../../types';
import { round2 } from '../../utils/decimal';
import { resolveGstState } from './gstConstants';

export type EwbTransMode = 'Road' | 'Rail' | 'Air' | 'Ship';

export interface EwayBillPreparationInput {
  id?: string;
  invoice: Invoice;
  profile: Partial<BusinessProfile>;
  party?: Partial<Party>;
  thresholdAmount?: number;
  transMode: EwbTransMode;
  vehicleType?: 'Regular' | 'ODC';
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
}

export interface EwayBillValidationResult {
  applicable: boolean;
  applicabilityReason: string;
  valid: boolean;
  errors: string[];
  warnings: string[];
}

const VEHICLE_NO_REGEX = /^[A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{4}$/;
const PIN_REGEX = /^[1-9][0-9]{5}$/;
const TRANSIN_OR_GSTIN_REGEX = /^[0-9]{2}[A-Z0-9]{10,13}$/;

const TRANS_MODE_CODE: Record<EwbTransMode, string> = {
  Road: '1',
  Rail: '2',
  Air: '3',
  Ship: '4',
};

/**
 * Validates whether an E-Way Bill document is required and complete for offline NIC JSON preparation.
 * Strictly zero NIC/GSTN API calls; prepares offline JSON for user upload only.
 */
export function validateEwayBillPreparation(input: EwayBillPreparationInput): EwayBillValidationResult {
  const threshold = input.thresholdAmount ?? input.profile.ewayBillThreshold ?? 50000;
  const consignmentValue = round2(input.invoice.grandTotal || 0);
  const isExemptOrNonGst =
    input.invoice.supplyCategory === 'exempt' ||
    input.invoice.supplyCategory === 'nil_rated' ||
    input.invoice.supplyCategory === 'non_gst' ||
    input.invoice.type === 'Non-GST Invoice';
  const hasGoods = (input.invoice.items || []).some((i) => i.itemType !== 'service');

  let applicable = consignmentValue >= threshold && hasGoods && !isExemptOrNonGst;
  let applicabilityReason = applicable
    ? `Consignment value ₹${consignmentValue.toFixed(2)} meets ₹${threshold} E-Way Bill threshold for goods movement.`
    : !hasGoods
      ? 'Service-only document: E-Way Bill generally not applicable.'
      : isExemptOrNonGst
        ? 'Exempt/Nil/Non-GST supply: generally exempt from E-Way Bill.'
        : `Consignment value ₹${consignmentValue.toFixed(2)} is below ₹${threshold} threshold (optional unless notified goods).`;

  const errors: string[] = [];
  const warnings: string[] = [];

  if (!PIN_REGEX.test(String(input.fromPinCode || '').trim())) {
    errors.push('Valid 6-digit From PIN code is required.');
  }
  if (!PIN_REGEX.test(String(input.toPinCode || '').trim())) {
    errors.push('Valid 6-digit To PIN code is required.');
  }
  if (!Number(input.approxDistanceKm) || Number(input.approxDistanceKm) <= 0) {
    errors.push('Approximate transport distance (in km) must be greater than zero.');
  }
  if (input.transMode === 'Road') {
    const cleanVeh = String(input.vehicleNo || '').replace(/[\s-]/g, '').toUpperCase();
    const hasTransDoc = Boolean(String(input.transDocNo || '').trim() && String(input.transporterId || '').trim());
    if (!cleanVeh && !hasTransDoc) {
      errors.push('For Road transport, provide Vehicle Number OR Transporter ID + LR/Transporter Document Number.');
    } else if (cleanVeh && !VEHICLE_NO_REGEX.test(cleanVeh)) {
      errors.push(`Vehicle number '${input.vehicleNo}' does not match Indian registration format (e.g. MH12AB1234).`);
    }
  } else if (!String(input.transDocNo || '').trim()) {
    errors.push(`Transport Document Number is required for ${input.transMode} mode.`);
  }

  if (input.transporterId && !TRANSIN_OR_GSTIN_REGEX.test(String(input.transporterId).trim().toUpperCase())) {
    warnings.push('Transporter ID / GSTIN should be a 15-character TRANSIN or GSTIN.');
  }

  const missingHsn = (input.invoice.items || []).filter((i) => i.itemType !== 'service' && !i.hsnCode);
  if (missingHsn.length > 0) {
    errors.push(`Missing HSN code on ${missingHsn.length} goods line item(s) required for E-Way Bill.`);
  }

  return {
    applicable,
    applicabilityReason,
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

/**
 * Generates NIC Offline E-Way Bill JSON payload (version 1.0.0621).
 * Never assigns a fake 12-digit EWB number or claims NIC portal generation.
 */
export function buildEwayBillOfflineJson(input: EwayBillPreparationInput) {
  const fromState = resolveGstState(input.profile.state, input.profile.gstin);
  const toState = resolveGstState(
    input.invoice.placeOfSupplyCode || input.invoice.placeOfSupply || input.party?.state,
    input.party?.gstin
  ) || fromState;
  const fromStateCode = Number(fromState?.code || 27);
  const toStateCode = Number(toState?.code || fromStateCode);
  const isPurchase = (input.invoice.type as string) === 'Purchase' || input.invoice.type === 'Purchase Invoice';
  const cleanVeh = String(input.vehicleNo || '').replace(/[\s-]/g, '').toUpperCase();

  return {
    version: '1.0.0621',
    preparationOnly: true,
    governmentVerified: false,
    portalStatus: 'OFFLINE_PREPARATION_READY_FOR_NIC_UPLOAD',
    billLists: [
      {
        userGstin: String(input.profile.gstin || '').trim().toUpperCase(),
        supplyType: isPurchase ? 'I' : 'O',
        subSupplyType: input.invoice.type === 'Export Invoice' ? 3 : 1,
        docType: input.invoice.type === 'Delivery Challan' ? 'CHL' : 'INV',
        docNo: input.invoice.invoiceNumber,
        docDate: input.invoice.date.split('-').reverse().join('/'),
        fromGstin: isPurchase
          ? String(input.party?.gstin || 'URP').trim().toUpperCase()
          : String(input.profile.gstin || 'URP').trim().toUpperCase(),
        fromTrdName: isPurchase ? (input.party?.name || '') : (input.profile.name || ''),
        fromAddr1: isPurchase ? (input.party?.billingAddress || '') : (input.profile.address || ''),
        fromPlace: input.fromPlace || fromState?.name || '',
        fromPincode: Number(input.fromPinCode || 0),
        fromStateCode: isPurchase ? toStateCode : fromStateCode,
        actualFromStateCode: isPurchase ? toStateCode : fromStateCode,
        toGstin: isPurchase
          ? String(input.profile.gstin || 'URP').trim().toUpperCase()
          : String(input.party?.gstin || 'URP').trim().toUpperCase(),
        toTrdName: isPurchase ? (input.profile.name || '') : (input.party?.name || 'Customer'),
        toAddr1: isPurchase ? (input.profile.address || '') : (input.party?.billingAddress || ''),
        toPlace: input.toPlace || toState?.name || '',
        toPincode: Number(input.toPinCode || 0),
        toStateCode: isPurchase ? fromStateCode : toStateCode,
        actualToStateCode: isPurchase ? fromStateCode : toStateCode,
        transactionType: 1,
        totalValue: round2(input.invoice.taxableAmount || 0),
        cgstValue: round2(input.invoice.cgst || 0),
        sgstValue: round2((input.invoice.sgst || 0) + (input.invoice.utgst || 0)),
        igstValue: round2(input.invoice.igst || 0),
        cessValue: round2(input.invoice.cess || 0),
        totInvValue: round2(input.invoice.grandTotal || 0),
        transMode: TRANS_MODE_CODE[input.transMode] || '1',
        transDistance: Math.round(Number(input.approxDistanceKm || 0)),
        transporterName: input.transporterName || '',
        transporterId: String(input.transporterId || '').trim().toUpperCase(),
        transDocNo: input.transDocNo || '',
        transDocDate: input.transDocDate ? input.transDocDate.split('-').reverse().join('/') : '',
        vehicleNo: cleanVeh,
        vehicleType: input.vehicleType === 'ODC' ? 'O' : 'R',
        itemList: (input.invoice.items || []).map((item, idx) => ({
          itemNo: idx + 1,
          productName: item.name,
          productDesc: item.classificationDescription || item.name,
          hsnCode: Number(String(item.hsnCode || item.sacCode || '0').replace(/\D/g, '')) || 0,
          quantity: Number(item.qty || 0),
          qtyUnit: String(item.uqc || item.unit || 'NOS').toUpperCase(),
          taxableAmount: round2(item.taxableValue || 0),
          cgstRate: Number(item.cgst || 0) > 0 ? round2((item.gstRate || 0) / 2) : 0,
          sgstRate: Number(item.sgst || 0) + Number(item.utgst || 0) > 0 ? round2((item.gstRate || 0) / 2) : 0,
          igstRate: Number(item.igst || 0) > 0 ? Number(item.gstRate || 0) : 0,
          cessRate: Number(item.cessRate || 0),
        })),
      },
    ],
  };
}
