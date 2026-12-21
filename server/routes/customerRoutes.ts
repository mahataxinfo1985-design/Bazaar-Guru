import { Router, Response } from 'express';
import {
  AuthenticatedRequest,
  MembershipResolver,
  TokenVerifier,
  createAuthMiddleware,
  requirePermission,
} from '../auth/authMiddleware';
import {
  CustomerHierarchyError,
  CustomerHierarchyService,
  CustomerHierarchyStore,
  validateGstinFormat,
} from '../services/customerHierarchyService';

function handleCustomerError(res: Response, err: any) {
  if (err instanceof CustomerHierarchyError) {
    return res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
      details: err.details,
    });
  }
  const msg = String(err?.message || 'Customer hierarchy operation failed.');
  if (msg.includes('HIERARCHY_') || msg.includes('DUPLICATE_')) {
    return res.status(409).json({ error: msg, code: 'HIERARCHY_CONSTRAINT_VIOLATION' });
  }
  return res.status(500).json({ error: msg, code: 'CUSTOMER_INTERNAL_ERROR' });
}

export function createCustomerRouter(options?: {
  tokenVerifier?: TokenVerifier;
  membershipResolver?: MembershipResolver;
  customerStore?: CustomerHierarchyStore;
}) {
  const router = Router();
  const requireAuth = createAuthMiddleware(options?.tokenVerifier, options?.membershipResolver);
  const service = new CustomerHierarchyService(options?.customerStore);

  // =========================================================================
  // Static & Group Routes (declared BEFORE /:id to prevent path capture)
  // =========================================================================

  router.post(
    '/validate-gstin',
    requireAuth,
    requirePermission('view', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const result = validateGstinFormat(String(req.body?.gstin || ''));
        return res.status(result.valid ? 200 : 400).json(result);
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  router.get(
    '/migration-preview',
    requireAuth,
    requirePermission('view', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const preview = await service.previewLegacyMigration(req.businessId!);
        return res.status(200).json({ preview });
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  router.get(
    '/duplicates-report',
    requireAuth,
    requirePermission('view', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const report = await service.getDuplicateAndNameLinkedReport(req.businessId!);
        return res.status(200).json({ report });
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  router.get(
    '/export',
    requireAuth,
    requirePermission('export', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const exported = await service.exportCustomersHierarchy(req.businessId!);
        return res.status(200).json(exported);
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  router.post(
    '/import',
    requireAuth,
    requirePermission('create', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const rows = Array.isArray(req.body?.customers) ? req.body.customers : req.body;
        const result = await service.importCustomersHierarchy(req.businessId!, rows);
        return res.status(201).json(result);
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  // ---- Customer Groups ----

  router.get(
    '/groups',
    requireAuth,
    requirePermission('view', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const groups = await service.listGroups(req.businessId!);
        return res.status(200).json({ groups });
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  router.post(
    '/groups',
    requireAuth,
    requirePermission('create', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const group = await service.createGroup(req.businessId!, req.body || {});
        return res.status(201).json({ group });
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  router.patch(
    '/groups/:groupId',
    requireAuth,
    requirePermission('edit', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const group = await service.updateGroup(req.businessId!, req.params.groupId, req.body || {});
        return res.status(200).json({ group });
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  router.post(
    '/groups/:groupId/members',
    requireAuth,
    requirePermission('edit', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const partyId = String(req.body?.partyId || '').trim();
        if (!partyId) {
          return res.status(400).json({ error: 'partyId is required.', code: 'MISSING_PARTY_ID' });
        }
        const member = await service.assignCustomerToGroup(
          req.businessId!,
          req.params.groupId,
          partyId
        );
        return res.status(201).json({ member });
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  router.delete(
    '/groups/:groupId/members/:partyId',
    requireAuth,
    requirePermission('edit', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        await service.removeCustomerFromGroup(
          req.businessId!,
          req.params.groupId,
          req.params.partyId
        );
        return res.status(200).json({ success: true });
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  // =========================================================================
  // Core Customers & Hierarchy CRUD
  // =========================================================================

  router.get(
    '/',
    requireAuth,
    requirePermission('view', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const typeParam = typeof req.query.type === 'string' ? req.query.type : 'all';
        const statusParam = typeof req.query.status === 'string' ? req.query.status : 'all';
        const groupId = typeof req.query.groupId === 'string' ? req.query.groupId : undefined;
        const parentPartyId =
          typeof req.query.parentPartyId === 'string' ? req.query.parentPartyId : undefined;

        const data = await service.listCustomers(req.businessId!, {
          type: typeParam as any,
          status: statusParam as any,
          groupId,
          parentPartyId,
        });
        return res.status(200).json(data);
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  router.post(
    '/',
    requireAuth,
    requirePermission('create', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const customer = await service.createCustomer(req.businessId!, req.body || {});
        return res.status(201).json({ customer });
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  router.get(
    '/:id/workspace',
    requireAuth,
    requirePermission('view', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const scopeParam = typeof req.query.scope === 'string' ? req.query.scope : undefined;
        const branchId = typeof req.query.branchId === 'string' && req.query.branchId.trim()
          ? req.query.branchId.trim()
          : undefined;
        const gstRegistrationId =
          typeof req.query.gstRegistrationId === 'string' && req.query.gstRegistrationId.trim()
            ? req.query.gstRegistrationId.trim()
            : undefined;
        const financialYear = typeof req.query.fy === 'string' ? req.query.fy : undefined;
        const asOfDate = typeof req.query.asOfDate === 'string' ? req.query.asOfDate : undefined;

        const workspace = await service.getCustomerWorkspace(req.businessId!, req.params.id, {
          scope:
            scopeParam === 'parent_consolidated' || scopeParam === 'branch' || scopeParam === 'entity'
              ? scopeParam
              : undefined,
          branchId,
          gstRegistrationId,
          financialYear,
          asOfDate,
        });
        return res.status(200).json(workspace);
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  router.get(
    '/:id',
    requireAuth,
    requirePermission('view', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const detail = await service.getCustomerDetail(req.businessId!, req.params.id);
        return res.status(200).json(detail);
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  router.patch(
    '/:id',
    requireAuth,
    requirePermission('edit', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const customer = await service.updateCustomer(req.businessId!, req.params.id, req.body || {});
        return res.status(200).json({ customer });
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  router.delete(
    '/:id',
    requireAuth,
    requirePermission('delete_draft', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const mode = req.query.mode === 'delete' ? 'delete' : 'deactivate';
        const result = await service.deleteOrDeactivateCustomer(req.businessId!, req.params.id, mode);
        return res.status(200).json(result);
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  // ---- Parent / Child Relationships ----

  router.get(
    '/:id/children',
    requireAuth,
    requirePermission('view', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const children = await service.listChildCustomers(req.businessId!, req.params.id);
        return res.status(200).json({ children });
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  router.put(
    '/:id/parent',
    requireAuth,
    requirePermission('edit', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const parentPartyId = req.body?.parentPartyId;
        const customer = parentPartyId
          ? await service.assignParentCustomer(req.businessId!, req.params.id, String(parentPartyId))
          : await service.removeParentRelationship(req.businessId!, req.params.id);
        return res.status(200).json({ customer });
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  router.delete(
    '/:id/parent',
    requireAuth,
    requirePermission('edit', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const customer = await service.removeParentRelationship(req.businessId!, req.params.id);
        return res.status(200).json({ customer });
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  // ---- Branches ----

  router.get(
    '/:id/branches',
    requireAuth,
    requirePermission('view', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const branches = await service.listBranches(req.businessId!, req.params.id);
        return res.status(200).json({ branches });
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  router.post(
    '/:id/branches',
    requireAuth,
    requirePermission('edit', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const branch = await service.createBranch(req.businessId!, req.params.id, req.body || {});
        return res.status(201).json({ branch });
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  router.patch(
    '/:id/branches/:branchId',
    requireAuth,
    requirePermission('edit', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const branch = await service.updateBranch(
          req.businessId!,
          req.params.id,
          req.params.branchId,
          req.body || {}
        );
        return res.status(200).json({ branch });
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  router.delete(
    '/:id/branches/:branchId',
    requireAuth,
    requirePermission('edit', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const result = await service.archiveBranch(
          req.businessId!,
          req.params.id,
          req.params.branchId
        );
        return res.status(200).json(result);
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  // ---- GST Registrations ----

  router.get(
    '/:id/gst-registrations',
    requireAuth,
    requirePermission('view', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const gstRegistrations = await service.listGstRegistrations(req.businessId!, req.params.id);
        return res.status(200).json({ gstRegistrations });
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  router.post(
    '/:id/gst-registrations',
    requireAuth,
    requirePermission('edit', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const gstRegistration = await service.addGstRegistration(
          req.businessId!,
          req.params.id,
          req.body || {}
        );
        return res.status(201).json({ gstRegistration });
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  router.patch(
    '/:id/gst-registrations/:regId',
    requireAuth,
    requirePermission('edit', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const gstRegistration = await service.updateGstRegistration(
          req.businessId!,
          req.params.id,
          req.params.regId,
          req.body || {}
        );
        return res.status(200).json({ gstRegistration });
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  router.delete(
    '/:id/gst-registrations/:regId',
    requireAuth,
    requirePermission('edit', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const gstRegistration = await service.deactivateGstRegistration(
          req.businessId!,
          req.params.id,
          req.params.regId
        );
        return res.status(200).json({ gstRegistration });
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  // ---- Contacts ----

  router.get(
    '/:id/contacts',
    requireAuth,
    requirePermission('view', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const contacts = await service.listContacts(req.businessId!, req.params.id);
        return res.status(200).json({ contacts });
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  router.post(
    '/:id/contacts',
    requireAuth,
    requirePermission('edit', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const contact = await service.addContact(req.businessId!, req.params.id, req.body || {});
        return res.status(201).json({ contact });
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  router.patch(
    '/:id/contacts/:contactId',
    requireAuth,
    requirePermission('edit', 'customers'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const contact = await service.updateContact(
          req.businessId!,
          req.params.id,
          req.params.contactId,
          req.body || {}
        );
        return res.status(200).json({ contact });
      } catch (err) {
        return handleCustomerError(res, err);
      }
    }
  );

  return router;
}
