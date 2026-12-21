import { Party, PartyType } from '../types';
import { GSTRegistrationType } from './workspace';

export type PartyHierarchyKind = 'standalone' | 'parent_group' | 'child_entity';
export type PartyCreditPolicy = 'parent_consolidated' | 'child_independent' | 'branch_level' | 'both';
export type PartyStatus = 'active' | 'inactive';
export type GstRegistrationStatus = 'active' | 'inactive' | 'cancelled' | 'historical';

export interface HierarchicalParty extends Party {
  businessId?: string;
  parentPartyId?: string | null;
  legalName?: string;
  displayName?: string;
  partyKind?: PartyHierarchyKind;
  dualRole?: boolean;
  registrationType?: GSTRegistrationType;
  pan?: string;
  creditLimit?: number;
  creditPeriodDays?: number;
  creditPolicy?: PartyCreditPolicy;
  status?: PartyStatus;
  isActive?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface CustomerGroup {
  id: string;
  businessId: string;
  name: string;
  description?: string;
  status: 'active' | 'inactive';
  createdAt?: string;
  updatedAt?: string;
}

export interface CustomerGroupMember {
  id: string;
  businessId: string;
  groupId: string;
  partyId: string;
  createdAt?: string;
}

export interface CustomerBranch {
  id: string;
  businessId: string;
  partyId: string;
  branchName: string;
  branchCode?: string;
  address: string;
  city?: string;
  state: string;
  pincode?: string;
  phone?: string;
  email?: string;
  creditLimit?: number;
  isDefault: boolean;
  isActive: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface PartyGstRegistration {
  id: string;
  businessId: string;
  partyId: string;
  branchId?: string | null;
  gstin: string;
  legalName?: string;
  tradeName?: string;
  registrationType: GSTRegistrationType | 'uin_holder';
  stateCode: string;
  status: GstRegistrationStatus;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
  isPrimary: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface PartyContact {
  id: string;
  businessId: string;
  partyId: string;
  branchId?: string | null;
  contactName: string;
  designation?: string;
  email?: string;
  phone?: string;
  alternatePhone?: string;
  isPrimary: boolean;
  isActive: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface DuplicatePartyGroup {
  matchKey: string;
  matchReason: 'gstin' | 'pan' | 'phone' | 'normalized_name';
  parties: Array<{
    id: string;
    name: string;
    type: 'customer' | 'supplier';
    dualRole: boolean;
    gstin?: string;
    pan?: string;
    phone: string;
    status?: PartyStatus;
  }>;
  suggestedCanonicalPartyId: string;
  suggestedDualRole: boolean;
  requiresUserApproval: true;
  proposedAction: string;
}

export interface NameLinkedRecordIssue {
  recordType: 'invoice' | 'payment_voucher' | 'cheque_record';
  recordId: string;
  referenceNumber: string;
  date: string;
  amount: number;
  recordedPartyId?: string | null;
  recordedPartyName?: string | null;
  issueType: 'missing_or_placeholder_party_id' | 'dangling_party_id' | 'party_name_mismatch';
  suggestedPartyId?: string | null;
  suggestedPartyName?: string | null;
  requiresUserApproval: true;
}

export interface DuplicateAndNameLinkedReport {
  businessId: string;
  generatedAt: string;
  autoMergedCount: 0;
  duplicatePartyGroups: DuplicatePartyGroup[];
  nameLinkedOrUnlinkedRecords: NameLinkedRecordIssue[];
  summary: {
    duplicateGroupCount: number;
    crossRoleDuplicateCount: number;
    unlinkedOrNameLinkedRecordCount: number;
  };
}

export interface HierarchyMigrationPreview {
  existingPartiesCount: number;
  updatedPartiesCount: number;
  newGstRegistrationsCount: number;
  newContactsCount: number;
  duplicateGstins: Array<{ gstin: string; partyIds: string[] }>;
  invalidRelationships: Array<{ partyId: string; reason: string }>;
  branchesAutoCreated: number; // Strictly 0 per Phase 5G rule
  duplicateAndNameLinkedReport?: DuplicateAndNameLinkedReport;
}
