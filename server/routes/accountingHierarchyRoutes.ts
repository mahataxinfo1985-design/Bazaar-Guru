import { Router, Response } from 'express';
import {
  AuthenticatedRequest,
  MembershipResolver,
  TokenVerifier,
  createAuthMiddleware,
  requirePermission,
} from '../auth/authMiddleware';
import { getSupabaseAdmin } from '../lib/supabaseAdmin';
import { hasPermission } from '../../src/services/auth/rbacService';
import { Invoice } from '../../src/types';
import { JournalEntry, PaymentVoucher } from '../../src/types/accounting';
import { CustomerBranch, CustomerGroup, CustomerGroupMember, HierarchicalParty } from '../../src/types/hierarchy';
import {
  LedgerScopeMode,
  buildHierarchicalLedger,
  computeHierarchicalAgeingReport,
  computeHierarchicalOutstanding,
  verifyHierarchicalCreditLimit,
} from '../../src/services/accounting/hierarchicalLedger';

export interface AccountingHierarchyStore {
  listParties(businessId: string): Promise<HierarchicalParty[]>;
  listBranches(businessId: string): Promise<CustomerBranch[]>;
  listGroups(businessId: string): Promise<CustomerGroup[]>;
  listGroupMembers(businessId: string): Promise<CustomerGroupMember[]>;
  listInvoices(businessId: string): Promise<Invoice[]>;
  listPaymentVouchers(businessId: string): Promise<PaymentVoucher[]>;
  listJournalEntries(businessId: string): Promise<JournalEntry[]>;
  postInvoiceWithCreditLock?(
    businessId: string,
    invoice: Invoice
  ): Promise<{ ok: true; invoice: Invoice } | { ok: false; reason: string; code: string }>;
}

export class SupabaseAccountingHierarchyStore implements AccountingHierarchyStore {
  public async listParties(businessId: string): Promise<HierarchicalParty[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.from('parties').select('*').eq('business_id', businessId);
    if (error) throw new Error(error.message);
    return (data || []).map((r: any) => ({
      id: String(r.id),
      businessId: String(r.business_id),
      parentPartyId: r.parent_party_id ? String(r.parent_party_id) : null,
      name: String(r.name || ''),
      legalName: r.legal_name ? String(r.legal_name) : undefined,
      displayName: r.display_name ? String(r.display_name) : undefined,
      type: r.type === 'supplier' ? 'supplier' : 'customer',
      phone: String(r.phone || ''),
      billingAddress: String(r.billing_address || ''),
      state: String(r.state || 'Maharashtra'),
      gstin: r.gstin ? String(r.gstin) : undefined,
      pan: r.pan ? String(r.pan) : undefined,
      registrationType: r.registration_type || undefined,
      dualRole: Boolean(r.dual_role),
      outstandingBalance: Number(r.outstanding_balance ?? 0),
      openingBalance: r.opening_balance !== undefined ? Number(r.opening_balance) : undefined,
      openingBalanceType: r.opening_balance_type === 'credit' ? 'credit' : 'debit',
      creditLimit: r.credit_limit !== null && r.credit_limit !== undefined ? Number(r.credit_limit) : undefined,
      creditPeriodDays: r.credit_period_days !== null && r.credit_period_days !== undefined ? Number(r.credit_period_days) : undefined,
      creditPolicy: r.credit_policy || 'child_independent',
      status: r.status || 'active',
      isActive: r.status !== 'inactive',
    }));
  }

  public async listBranches(businessId: string): Promise<CustomerBranch[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.from('customer_branches').select('*').eq('business_id', businessId);
    if (error) throw new Error(error.message);
    return (data || []).map((r: any) => ({
      id: String(r.id),
      businessId: String(r.business_id),
      partyId: String(r.party_id),
      branchName: String(r.branch_name),
      branchCode: r.branch_code || undefined,
      address: String(r.address || ''),
      state: String(r.state || ''),
      pincode: r.pincode || undefined,
      creditLimit: r.credit_limit !== null && r.credit_limit !== undefined ? Number(r.credit_limit) : undefined,
      isDefault: Boolean(r.is_default),
      isActive: r.is_active !== false,
    }));
  }

  public async listGroups(businessId: string): Promise<CustomerGroup[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.from('customer_groups').select('*').eq('business_id', businessId);
    if (error) throw new Error(error.message);
    return (data || []).map((r: any) => ({
      id: String(r.id),
      businessId: String(r.business_id),
      name: String(r.name),
      status: r.status === 'inactive' ? 'inactive' : 'active',
    }));
  }

  public async listGroupMembers(businessId: string): Promise<CustomerGroupMember[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.from('customer_group_members').select('*').eq('business_id', businessId);
    if (error) throw new Error(error.message);
    return (data || []).map((r: any) => ({
      id: String(r.id),
      businessId: String(r.business_id),
      groupId: String(r.group_id),
      partyId: String(r.party_id),
    }));
  }

  public async listInvoices(businessId: string): Promise<Invoice[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.from('invoices').select('*, invoice_items(*)').eq('business_id', businessId);
    if (error) throw new Error(error.message);
    return (data || []).map((r: any) => ({
      id: String(r.id),
      invoiceNumber: String(r.invoice_number),
      type: r.type,
      date: String(r.date),
      dueDate: String(r.due_date || r.date),
      partyId: String(r.party_id || ''),
      partyType: r.party_type || 'customer',
      originalInvoiceId: r.original_invoice_id ? String(r.original_invoice_id) : undefined,
      invoiceMode: r.invoice_mode === 'inventory_linked' ? 'inventory_linked' : r.invoice_mode === 'non_inventory' ? 'non_inventory' : undefined,
      warehouseId: r.warehouse_id ? String(r.warehouse_id) : undefined,
      warehouseName: r.warehouse_name ? String(r.warehouse_name) : undefined,
      items: Array.isArray(r.invoice_items) && r.invoice_items.length > 0
        ? r.invoice_items.map((it: any) => ({
            id: String(it.id),
            itemId: it.item_id || it.id,
            name: String(it.name || ''),
            hsn: String(it.hsn || ''),
            type: it.type || 'goods',
            quantity: Number(it.quantity ?? 0),
            unit: String(it.unit || 'PCS'),
            rate: Number(it.rate ?? 0),
            discount: Number(it.discount ?? 0),
            gstRate: Number(it.gst_rate ?? 0),
            taxableValue: Number(it.taxable_value ?? 0),
            cgstAmount: Number(it.cgst_amount ?? 0),
            sgstAmount: Number(it.sgst_amount ?? 0),
            igstAmount: Number(it.igst_amount ?? 0),
            total: Number(it.total ?? 0),
            taxInclusive: Boolean(it.tax_inclusive),
            entryMode: it.entry_mode || undefined,
            enteredLineTotal: it.entered_line_total !== null && it.entered_line_total !== undefined ? Number(it.entered_line_total) : undefined,
          }))
        : Array.isArray(r.items)
        ? r.items
        : [],
      subtotal: Number(r.subtotal ?? 0),
      discount: Number(r.discount ?? 0),
      taxableAmount: Number(r.taxable_amount ?? 0),
      cgst: Number(r.cgst ?? 0),
      sgst: Number(r.sgst ?? 0),
      igst: Number(r.igst ?? 0),
      cess: Number(r.cess ?? 0),
      roundOff: Number(r.round_off ?? 0),
      grandTotal: Number(r.grand_total ?? 0),
      amountInWords: String(r.amount_in_words || ''),
      paymentMode: r.payment_mode || 'Cash',
      amountReceived: Number(r.amount_received ?? 0),
      balanceDue: Number(r.balance_due ?? 0),
      paymentStatus: r.payment_status || 'Unpaid',
      status: r.status || 'Active',
      deleted: Boolean(r.deleted),
      createdAt: String(r.created_at || ''),
      updatedAt: String(r.updated_at || ''),
      auditTrail: [],
      parentPartyIdSnapshot: r.parent_party_id_snapshot || null,
      branchId: r.branch_id || null,
      gstRegistrationId: r.gst_registration_id || null,
      billedGstinSnapshot: r.billed_gstin_snapshot || undefined,
      billedAddressSnapshot: r.billed_address_snapshot || undefined,
      billedStateSnapshot: r.billed_state_snapshot || undefined,
      financialYear: r.financial_year || undefined,
    }));
  }

  public async listPaymentVouchers(businessId: string): Promise<PaymentVoucher[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.from('payment_vouchers').select('*, payment_allocations(*)').eq('business_id', businessId);
    if (error) throw new Error(error.message);
    return (data || []).map((r: any) => ({
      id: String(r.id),
      businessId: String(r.business_id),
      voucherNumber: String(r.voucher_number),
      type: r.type,
      partyId: r.party_id ? String(r.party_id) : undefined,
      partyName: r.party_name || undefined,
      branchId: r.branch_id || null,
      gstRegistrationId: r.gst_registration_id || null,
      parentPartyIdSnapshot: r.parent_party_id_snapshot || null,
      date: String(r.date),
      paymentMode: r.payment_mode || 'Cash',
      amount: Number(r.amount ?? 0),
      referenceNumber: r.reference_number || undefined,
      notes: r.notes || undefined,
      allocations: Array.isArray(r.payment_allocations)
        ? r.payment_allocations.map((a: any) => ({
            id: String(a.id),
            invoiceId: String(a.invoice_id),
            invoiceNumber: String(a.invoice_number || ''),
            amount: Number(a.amount ?? 0),
          }))
        : [],
      status: r.status || 'completed',
      createdAt: String(r.created_at || ''),
    }));
  }

  public async listJournalEntries(businessId: string): Promise<JournalEntry[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.from('journal_entries').select('*').eq('business_id', businessId);
    if (error) throw new Error(error.message);
    return (data || []).map((r: any) => ({
      id: String(r.id),
      businessId: String(r.business_id),
      entryNumber: String(r.entry_number || ''),
      date: String(r.date),
      sourceType: r.source_type || 'manual',
      sourceId: r.source_id || undefined,
      partyId: r.party_id || undefined,
      branchId: r.branch_id || null,
      status: r.status || 'posted',
      lines: Array.isArray(r.lines) ? r.lines : [],
      createdAt: String(r.created_at || ''),
    }));
  }
}

function handleError(res: Response, err: any) {
  const msg = String(err?.message || 'Hierarchical accounting operation failed.');
  if (msg.includes('PARTY_NOT_FOUND')) {
    return res.status(404).json({ error: msg, code: 'PARTY_NOT_FOUND' });
  }
  if (msg.includes('BRANCH_ID_REQUIRED')) {
    return res.status(400).json({ error: msg, code: 'BRANCH_ID_REQUIRED' });
  }
  if (msg.includes('BRANCH_PARTY_MISMATCH')) {
    return res.status(403).json({ error: msg, code: 'BRANCH_PARTY_MISMATCH' });
  }
  return res.status(500).json({ error: msg, code: 'HIERARCHICAL_ACCOUNTING_ERROR' });
}

export function createAccountingHierarchyRouter(options?: {
  tokenVerifier?: TokenVerifier;
  membershipResolver?: MembershipResolver;
  accountingStore?: AccountingHierarchyStore;
}) {
  const router = Router();
  const requireAuth = createAuthMiddleware(options?.tokenVerifier, options?.membershipResolver);
  const store: AccountingHierarchyStore =
    options?.accountingStore || new SupabaseAccountingHierarchyStore();

  router.get(
    '/ledger/:partyId',
    requireAuth,
    (req: AuthenticatedRequest, res, next) => {
      const ok =
        hasPermission(req.businessRole, 'view', 'accounting') ||
        hasPermission(req.businessRole, 'view', 'reports');
      if (!ok) {
        return res.status(403).json({
          error: `Unauthorized: Role '${req.businessRole}' cannot view party ledger.`,
          code: 'PERMISSION_DENIED',
        });
      }
      return next();
    },
    async (req: AuthenticatedRequest, res) => {
      try {
        const bizId = req.businessId!;
        const rawScope =
          typeof req.query.scope === 'string'
            ? req.query.scope
            : typeof req.query.mode === 'string'
              ? req.query.mode
              : 'entity';
        const scope = (
          rawScope === 'child_only'
            ? 'entity'
            : rawScope === 'branch_only'
              ? 'branch'
              : rawScope
        ) as LedgerScopeMode;
        const branchId = typeof req.query.branchId === 'string' ? req.query.branchId : undefined;
        const financialYear = typeof req.query.fy === 'string' ? req.query.fy : undefined;
        const asOfDate = typeof req.query.asOfDate === 'string' ? req.query.asOfDate : undefined;

        const [parties, branches, invoices, vouchers, journalEntries] = await Promise.all([
          store.listParties(bizId),
          store.listBranches(bizId),
          store.listInvoices(bizId),
          store.listPaymentVouchers(bizId),
          store.listJournalEntries(bizId),
        ]);

        if (!parties.some((p) => p.id === req.params.partyId)) {
          return res.status(404).json({
            error: 'Party not found in this business.',
            code: 'PARTY_NOT_FOUND',
          });
        }

        if (scope === 'branch') {
          if (!branchId) {
            return res.status(400).json({
              error: 'branchId is required for branch ledger scope.',
              code: 'BRANCH_ID_REQUIRED',
            });
          }
          const br = branches.find((b) => b.id === branchId);
          if (!br || br.partyId !== req.params.partyId) {
            return res.status(403).json({
              error: 'BRANCH_PARTY_MISMATCH: Selected branch does not belong to this customer.',
              code: 'BRANCH_PARTY_MISMATCH',
            });
          }
        }

        const ledger = buildHierarchicalLedger({
          filter: {
            scope,
            partyId: req.params.partyId,
            branchId,
            financialYear,
            asOfDate,
          },
          parties,
          branches,
          invoices,
          vouchers,
          journalEntries,
        });

        return res.status(200).json({ ledger });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.get(
    '/outstanding/:partyId',
    requireAuth,
    (req: AuthenticatedRequest, res, next) => {
      const ok =
        hasPermission(req.businessRole, 'view', 'accounting') ||
        hasPermission(req.businessRole, 'view', 'reports');
      if (!ok) {
        return res.status(403).json({
          error: `Unauthorized: Role '${req.businessRole}' cannot view party outstanding.`,
          code: 'PERMISSION_DENIED',
        });
      }
      return next();
    },
    async (req: AuthenticatedRequest, res) => {
      try {
        const bizId = req.businessId!;
        const financialYear = typeof req.query.fy === 'string' ? req.query.fy : undefined;
        const asOfDate = typeof req.query.asOfDate === 'string' ? req.query.asOfDate : undefined;

        const [parties, branches, invoices, vouchers, journalEntries] = await Promise.all([
          store.listParties(bizId),
          store.listBranches(bizId),
          store.listInvoices(bizId),
          store.listPaymentVouchers(bizId),
          store.listJournalEntries(bizId),
        ]);

        if (!parties.some((p) => p.id === req.params.partyId)) {
          return res.status(404).json({
            error: 'Party not found in this business.',
            code: 'PARTY_NOT_FOUND',
          });
        }

        const summary = computeHierarchicalOutstanding({
          partyId: req.params.partyId,
          parties,
          branches,
          invoices,
          vouchers,
          journalEntries,
          financialYear,
          asOfDate,
        });

        return res.status(200).json({ summary });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.get(
    '/ageing',
    requireAuth,
    requirePermission('view', 'reports'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const bizId = req.businessId!;
        const groupBy = (typeof req.query.groupBy === 'string' ? req.query.groupBy : 'party') as
          | 'party'
          | 'parent_consolidated'
          | 'branch'
          | 'customer_group';
        const asOfDate =
          typeof req.query.asOfDate === 'string' && req.query.asOfDate
            ? req.query.asOfDate
            : new Date().toISOString().slice(0, 10);
        const financialYear = typeof req.query.fy === 'string' ? req.query.fy : undefined;
        const groupId = typeof req.query.groupId === 'string' ? req.query.groupId : undefined;

        const [parties, branches, groups, groupMembers, invoices] = await Promise.all([
          store.listParties(bizId),
          store.listBranches(bizId),
          store.listGroups(bizId),
          store.listGroupMembers(bizId),
          store.listInvoices(bizId),
        ]);

        const rows = computeHierarchicalAgeingReport({
          groupBy,
          asOfDate,
          parties,
          branches,
          groups,
          groupMembers,
          invoices,
          financialYear,
          groupId,
        });

        return res.status(200).json({ asOfDate, groupBy, rows });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/credit-check',
    requireAuth,
    requirePermission('create', 'sales'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const bizId = req.businessId!;
        const partyId = String(req.body?.partyId || '').trim();
        const branchId = req.body?.branchId ? String(req.body.branchId).trim() : null;
        const proposedInvoiceAmount = Number(req.body?.amount ?? 0);

        if (!partyId) {
          return res.status(400).json({ error: 'partyId is required.', code: 'MISSING_PARTY_ID' });
        }

        const [parties, branches, invoices, vouchers, journalEntries] = await Promise.all([
          store.listParties(bizId),
          store.listBranches(bizId),
          store.listInvoices(bizId),
          store.listPaymentVouchers(bizId),
          store.listJournalEntries(bizId),
        ]);

        if (!parties.some((p) => p.id === partyId)) {
          return res.status(404).json({
            error: 'Party not found in this business.',
            code: 'PARTY_NOT_FOUND',
          });
        }

        if (branchId && !branches.some((b) => b.id === branchId && b.partyId === partyId)) {
          return res.status(403).json({
            error: 'BRANCH_PARTY_MISMATCH: Selected branch does not belong to this customer.',
            code: 'BRANCH_PARTY_MISMATCH',
          });
        }

        const result = verifyHierarchicalCreditLimit({
          partyId,
          branchId,
          proposedInvoiceAmount,
          parties,
          branches,
          invoices,
          vouchers,
          journalEntries,
        });

        return res.status(result.allowed ? 200 : 409).json(result);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/invoices',
    requireAuth,
    requirePermission('create', 'sales'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const bizId = req.businessId!;
        const invoice = req.body?.invoice as Invoice | undefined;
        if (!invoice || !invoice.partyId) {
          return res.status(400).json({ error: 'Valid invoice with partyId is required.', code: 'INVALID_INVOICE' });
        }
        if (store.postInvoiceWithCreditLock) {
          const outcome = await store.postInvoiceWithCreditLock(bizId, invoice);
          if (outcome.ok === false) {
            return res.status(409).json({ error: outcome.reason, code: outcome.code });
          }
          return res.status(201).json({ invoice: outcome.invoice });
        }
        return res.status(501).json({
          error: 'Atomic hierarchical invoice store handler not configured on this route instance.',
          code: 'NOT_IMPLEMENTED',
        });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  return router;
}
