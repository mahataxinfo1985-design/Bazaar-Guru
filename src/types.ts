import { GstRegime, CompositionCategory, GstSupplyCategory } from './services/gst/gstConstants';

export interface InventoryConfig {
  defaultValuationMethod: 'weighted_average' | 'fifo';
  allowNegativeStock: boolean;
  lowStockAlertThreshold?: number;
  enableBatches?: boolean;
}

export interface BusinessProfile {
  id?: string;
  name: string;
  legalName?: string;
  gstin: string;
  gstRegime?: GstRegime;
  registrationType?: string;
  isComposition?: boolean;
  compositionCategory?: CompositionCategory;
  compositionRate?: number;
  defaultGstRate?: number;
  taxInclusiveDefault?: boolean;
  roundOffTaxMode?: 'item' | 'total';
  ewayBillThreshold?: number;
  qrmpOpted?: boolean;
  address: string;
  state: string;
  stateCode?: string;
  phone: string;
  email: string;
  logoUrl?: string;
  signatureUrl?: string;
  bankName: string;
  bankAccount: string;
  bankIFSC: string;
  bankBranch: string;
  termsTemplate?: string;
  upiId?: string;
  inventoryConfig?: InventoryConfig;
}

export type PartyType = 'customer' | 'supplier';

export interface Party {
  id: string;
  name: string;
  phone: string;
  email?: string;
  gstin?: string;
  billingAddress: string;
  shippingAddress?: string;
  state: string;
  outstandingBalance: number;
  currentBalance?: number;
  balance?: number;
  openingBalance?: number;
  openingBalanceType?: 'debit' | 'credit';
  type: PartyType;
  version?: number;
}

import { Product } from './types/inventory';
export * from './types/accounting';
export * from './types/inventory';

export interface Item extends Partial<Product> {
  id: string;
  name: string;
  itemType?: Product['itemType'];
  hsnCode: string;
  sacCode?: string;
  classificationDescription?: string | null;
  supplyCategory?: GstSupplyCategory;
  uqc?: string;
  unit: string;
  unitPrice: number;
  mrp?: number;
  gstRate: number; // e.g. 18 for 18%
  cess?: number;
  cessType?: 'percentage' | 'fixed_per_unit';
  cessFixedPerUnit?: number;
  taxInclusive?: boolean;
  stockQty: number; // Current quantity in stock
  version?: number;
}

export type LineEntryMode = 'rate' | 'line_total';

export interface InvoiceItem {
  id: string;
  itemId?: string;
  warehouseId?: string;
  name: string;
  itemType?: 'goods' | 'service' | string;
  hsnCode: string;
  sacCode?: string;
  classificationDescription?: string | null;
  supplyCategory?: GstSupplyCategory;
  taxInclusive?: boolean;
  qty: number;
  unit: string;
  uqc?: string;
  entryMode?: LineEntryMode;
  enteredLineTotal?: number;
  unitPrice: number;
  mrp?: number;
  discount: number; // percent or raw
  discountType: 'percentage' | 'fixed';
  taxableValue: number;
  gstRate: number; // e.g., 18
  cgst: number;
  sgst: number;
  utgst?: number;
  igst: number;
  cess?: number;
  cessRate?: number;
  cessAmount?: number;
  cessType?: 'percentage' | 'fixed_per_unit';
  cessFixedPerUnit?: number;
  itcEligibility?: 'eligible' | 'ineligible' | 'partial';
  total: number;
  batchNumber?: string;
  expiryDate?: string;
  manufacturingDate?: string;
}

export type InvoiceType = 
  | 'Tax Invoice' 
  | 'Non-GST Invoice' 
  | 'Proforma Invoice' 
  | 'Credit Note' 
  | 'Debit Note' 
  | 'Sales Debit Note'
  | 'Purchase Credit Note'
  | 'Bill of Supply'
  | 'Export Invoice'
  | 'SEZ Invoice'
  | 'Purchase Invoice'
  | 'Purchase Return'
  | 'Delivery Challan'
  | 'Reverse Charge'
  | 'Import Invoice'
  | 'Purchase Order';

export type PaymentMode = 
  | 'Cash' 
  | 'UPI' 
  | 'Card' 
  | 'NEFT' 
  | 'RTGS' 
  | 'IMPS' 
  | 'Cheque' 
  | 'Credit' 
  | 'Bank Transfer' 
  | 'cash' 
  | 'bank' 
  | 'bank_transfer' 
  | 'cheque' 
  | 'other';

export type PaymentStatus = 'Paid' | 'Partial' | 'Unpaid' | 'Overdue';

export type InvoiceStatus = 'Draft' | 'Active' | 'Cancelled';

export interface AuditLog {
  timestamp: string;
  action: string;
  user: string;
  reason?: string;
}

export type ExpenseCategory = 
  | 'Rent' | 'Salary' | 'Electricity' | 'Internet' | 'Travel' 
  | 'Food' | 'Office Supplies' | 'Marketing' | 'Maintenance' | 'Others';

export interface Expense {
  id: string;
  businessId?: string;
  date: string;
  category: ExpenseCategory;
  amount: number;
  paymentMode: string;
  vendorName: string;
  description?: string;
  receiptUrl?: string;
  gstAmount?: number;
  gstRate?: number;
  cgst?: number;
  sgst?: number;
  utgst?: number;
  igst?: number;
  cess?: number;
  placeOfSupplyCode?: string;
  placeOfSupply?: string;
  vendorState?: string;
  taxableAmount?: number;
  hsnSacCode?: string;
  itcEligibility?: 'eligible' | 'ineligible' | 'partial';
  reverseChargeApplicable?: boolean;
  vendorGstin?: string;
  createdAt: string;
}

export type InvoiceMode = 'non_inventory' | 'inventory_linked';

export interface Invoice {
  id: string;
  invoiceNumber: string;
  referenceNumber?: string;
  poNumber?: string;
  type: InvoiceType;
  invoiceMode?: InvoiceMode;
  warehouseId?: string;
  warehouseName?: string;
  date: string; // YYYY-MM-DD
  dueDate: string; // YYYY-MM-DD
  partyId: string; // references Party.id
  partyType: PartyType;
  items: InvoiceItem[];
  subtotal: number;
  discount: number; // total discount
  invoiceDiscount?: number;
  taxableAmount: number;
  cgst: number;
  sgst: number;
  utgst?: number;
  igst: number;
  cess: number;
  roundOff: number;
  grandTotal: number;
  amountInWords: string;
  paymentMode: PaymentMode;
  amountReceived: number;
  balanceDue: number;
  paymentStatus: PaymentStatus;
  notes?: string;
  terms?: string;
  status: InvoiceStatus;
  cancelReason?: string;
  deleted?: boolean; // soft-delete flag — invoice is hidden from list but not removed
  createdAt: string;
  updatedAt: string;
  auditTrail: AuditLog[];
  autoStockAddition?: boolean; // relevant for PurchaseInvoices
  
  // Phase 1 & Offline GST Compliance fields
  billOfEntryNumber?: string;
  portDetails?: string;
  reverseChargeApplicable?: boolean;
  isReverseCharge?: boolean;
  isComposition?: boolean;
  supplyCategory?: GstSupplyCategory;
  sellerGstinSnapshot?: string;
  sellerStateCodeSnapshot?: string;
  placeOfSupplyCode?: string;
  placeOfSupplyState?: string;
  placeOfSupply?: string;
  supplyType?: 'INTRA' | 'INTER';
  taxInclusive?: boolean;
  taxInclusiveSnapshot?: boolean;
  exportType?: 'with_payment' | 'without_payment';
  shippingBillNo?: string;
  shippingBillNumber?: string;
  shippingBillDate?: string;
  portCode?: string;
  destinationCountry?: string;
  currencyCode?: string;
  fxRate?: number;
  exchangeRate?: number;
  lutId?: string | null;
  lutNumber?: string;
  itcEligibility?: 'eligible' | 'ineligible' | 'partial';
  rcmPaymentVoucherId?: string;
  rcmSelfInvoiceNumber?: string;
  originalInvoiceId?: string;
  originalInvoiceNumber?: string;
  originalInvoiceDate?: string;
  returnReason?: string;
  sellerSnapshot?: Record<string, any>;
  buyerSnapshot?: Record<string, any>;
  calculationMetadata?: Record<string, any>;
  deliveryDate?: string;
  expectedReturnDate?: string;
  challanStatus?: string;

  // Phase 6 hierarchy & immutable billing snapshots
  parentPartyIdSnapshot?: string | null;
  branchId?: string | null;
  branchNameSnapshot?: string;
  gstRegistrationId?: string | null;
  billedGstinSnapshot?: string;
  billedAddressSnapshot?: string;
  billedStateSnapshot?: string;
  financialYear?: string;
  version?: number;
}

export interface FinancialSummary {
  totalSales: number;
  totalPurchases: number;
  totalPaidSales: number;
  totalUnpaidSales: number;
  totalPaidPurchases: number;
  totalUnpaidPurchases: number;
  gstCollected: number;
  gstPaid: number;
}

export type Purchase = Invoice;

export * from './types/sync';
export * from './types/workspace';

