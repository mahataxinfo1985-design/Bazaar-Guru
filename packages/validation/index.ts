export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
export const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;

export function isValidEmail(email: string): boolean {
  return EMAIL_REGEX.test(String(email || '').trim().toLowerCase());
}

export function isValidGstin(gstin: string): boolean {
  const clean = String(gstin || '').trim().toUpperCase();
  if (!clean) return true;
  return GSTIN_REGEX.test(clean);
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
