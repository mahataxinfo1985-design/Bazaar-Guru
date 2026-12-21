import { GST_STATE_CODE_MAP, GST_STATE_CODES } from '../../src/services/gst/gstConstants';

export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const USERNAME_REGEX = /^[a-z0-9][a-z0-9._-]{2,31}$/;
export const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
export const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;

/**
 * Normalizes an email address consistently across Web, Mobile, Express & SQL.
 */
export function normalizeAuthEmail(raw: string | undefined | null): string {
  return String(raw || '').trim().toLowerCase();
}

/**
 * Normalizes a login username (strips optional leading '@', trims whitespace, lowercases).
 */
export function normalizeUsername(raw: string | undefined | null): string {
  return String(raw || '').trim().replace(/^@+/, '').toLowerCase();
}

export function isValidUsername(raw: string | undefined | null): boolean {
  const clean = normalizeUsername(raw);
  return Boolean(clean) && USERNAME_REGEX.test(clean);
}

export function isEmailIdentifier(raw: string | undefined | null): boolean {
  const trimmed = String(raw || '').trim();
  return !trimmed.startsWith('@') && trimmed.includes('@');
}

const GSTIN_CHARSET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/**
 * Computes the official 15th-character GSTIN Mod-36 Luhn-weighted check digit
 * across the first 14 characters per GSTN specification.
 */
export function computeGstinCheckDigit(gstin14: string): string | null {
  const clean = String(gstin14 || '').trim().toUpperCase().slice(0, 14);
  if (clean.length !== 14) return null;

  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const codePoint = GSTIN_CHARSET.indexOf(clean[i]);
    if (codePoint < 0) return null;
    const factor = i % 2 === 0 ? 1 : 2;
    const product = codePoint * factor;
    const quotient = Math.floor(product / 36);
    const remainder = product % 36;
    sum += quotient + remainder;
  }

  const checkCodePoint = (36 - (sum % 36)) % 36;
  return GSTIN_CHARSET[checkCodePoint] || null;
}

export interface GstinValidationDetails {
  valid: boolean;
  isEmpty: boolean;
  gstin: string;
  stateCode?: string;
  stateName?: string;
  isUtgstTerritory?: boolean;
  pan?: string;
  expectedCheckDigit?: string;
  isFormatValid: boolean;
  checksumValid: boolean;
  checksumWarning?: string;
  validationStatus: 'empty' | 'format_and_checksum_validated' | 'format_only_checksum_mismatch' | 'invalid';
  governmentVerified: false; // Honest boundary: zero external GSTN portal lookup
  error?: string;
}

/**
 * Authoritative offline GSTIN validator:
 *  - Format regex check (15 chars)
 *  - State code prefix validation (all 37 Indian states/UTs + 97 Other Territory)
 *  - 15th-character Mod-36 check-digit verification
 *  - Never claims external government portal verification
 */
export function validateGstinDetails(
  rawGstin: string,
  options?: { required?: boolean; strictChecksum?: boolean }
): GstinValidationDetails {
  const gstin = String(rawGstin || '').trim().toUpperCase();
  if (!gstin) {
    if (options?.required) {
      return {
        valid: false,
        isEmpty: true,
        gstin: '',
        isFormatValid: false,
        checksumValid: false,
        validationStatus: 'invalid',
        governmentVerified: false,
        error: 'GSTIN is required.',
      };
    }
    return {
      valid: true,
      isEmpty: true,
      gstin: '',
      isFormatValid: false,
      checksumValid: false,
      validationStatus: 'empty',
      governmentVerified: false,
    };
  }

  if (!GSTIN_REGEX.test(gstin)) {
    return {
      valid: false,
      isEmpty: false,
      gstin,
      isFormatValid: false,
      checksumValid: false,
      validationStatus: 'invalid',
      governmentVerified: false,
      error: 'Invalid 15-character GSTIN format (expected e.g. 27GAXPS1531K1ZX).',
    };
  }

  const stateCode = gstin.slice(0, 2);
  const stateDef = GST_STATE_CODE_MAP[stateCode];
  if (!stateDef) {
    return {
      valid: false,
      isEmpty: false,
      gstin,
      stateCode,
      isFormatValid: false,
      checksumValid: false,
      validationStatus: 'invalid',
      governmentVerified: false,
      error: `Invalid GST state code prefix '${stateCode}'.`,
    };
  }

  const expectedCheck = computeGstinCheckDigit(gstin.slice(0, 14)) || undefined;
  const checksumValid = Boolean(expectedCheck && expectedCheck === gstin[14]);
  const checksumWarning = !checksumValid
    ? `GSTIN check digit '${gstin[14]}' differs from computed Mod-36 digit '${expectedCheck}'.`
    : undefined;

  if (!checksumValid && options?.strictChecksum) {
    return {
      valid: false,
      isEmpty: false,
      gstin,
      stateCode,
      stateName: stateDef.name,
      isUtgstTerritory: stateDef.isUtgstTerritory,
      pan: gstin.slice(2, 12),
      expectedCheckDigit: expectedCheck,
      isFormatValid: true,
      checksumValid: false,
      checksumWarning,
      validationStatus: 'invalid',
      governmentVerified: false,
      error: checksumWarning,
    };
  }

  return {
    valid: true,
    isEmpty: false,
    gstin,
    stateCode,
    stateName: stateDef.name,
    isUtgstTerritory: stateDef.isUtgstTerritory,
    pan: gstin.slice(2, 12),
    expectedCheckDigit: expectedCheck,
    isFormatValid: true,
    checksumValid,
    checksumWarning,
    validationStatus: checksumValid ? 'format_and_checksum_validated' : 'format_only_checksum_mismatch',
    governmentVerified: false,
  };
}

export function validateGstinStrict(rawGstin: string, required = true): GstinValidationDetails {
  return validateGstinDetails(rawGstin, { required, strictChecksum: true });
}

export function isValidEmail(email: string): boolean {
  return EMAIL_REGEX.test(String(email || '').trim().toLowerCase());
}

export function isValidGstin(gstin: string, options?: { required?: boolean; strictChecksum?: boolean }): boolean {
  return validateGstinDetails(gstin, options).valid;
}

export function listIndianGstStates() {
  return GST_STATE_CODES;
}

export function validateTeamInviteInput(input: {
  invitedName: string;
  email: string;
  role: string;
}): string | null {
  if (!input.invitedName?.trim()) return 'Full Name is required.';
  if (!isValidEmail(input.email)) return 'Please enter a valid email address.';
  if (!input.role || input.role === 'owner') {
    return 'Select a valid team role (owner cannot be assigned via invitation).';
  }
  return null;
}

export function validateInvoiceDraftInput(input: {
  partyId: string;
  itemsCount: number;
}): string | null {
  if (!input.partyId?.trim()) return 'Please select a customer or supplier.';
  if (input.itemsCount <= 0) return 'Add at least one line item before saving.';
  return null;
}
