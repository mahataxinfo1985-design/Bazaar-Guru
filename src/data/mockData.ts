import { BusinessProfile } from '../types';

export const DEFAULT_BUSINESS_PROFILE: BusinessProfile = {
  name: '',
  gstin: '',
  address: '',
  state: 'Maharashtra',
  phone: '',
  email: '',
  bankName: '',
  bankAccount: '',
  bankIFSC: '',
  bankBranch: '',
  termsTemplate:
    '1. Goods once sold will not be returned or exchanged.\n2. Please mention Invoice Number on payment transfers.\n3. Payment is due within standard terms.',
  upiId: '',
};
