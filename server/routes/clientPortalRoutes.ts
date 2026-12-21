import { Router, Response } from 'express';
import {
  AuthenticatedRequest,
  MembershipResolver,
  TokenVerifier,
  createAuthMiddleware,
  requireAuthentication,
  requirePermission,
} from '../auth/authMiddleware';
import {
  ClientPortalError,
  ClientPortalService,
  ClientPortalStore,
  PortalStorageAdapter,
} from '../services/clientPortalService';
import { EmailProvider } from '../services/emailProvider';

function handlePortalError(res: Response, err: any) {
  if (err instanceof ClientPortalError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  return res.status(500).json({
    error: err?.message || 'Client collaboration operation failed.',
    code: 'PORTAL_INTERNAL_ERROR',
  });
}

/**
 * Staff-side Collaboration Router (`/api/staff/clients/*`):
 * Protected by internal `business_members` + optional `staff_client_assignments`.
 */
export function createStaffClientRouter(options?: {
  tokenVerifier?: TokenVerifier;
  membershipResolver?: MembershipResolver;
  portalStore?: ClientPortalStore;
  portalStorage?: PortalStorageAdapter;
  emailProvider?: EmailProvider;
}) {
  const router = Router();
  const requireStaffAuth = createAuthMiddleware(options?.tokenVerifier, options?.membershipResolver);
  const service = new ClientPortalService(
    options?.portalStore,
    options?.portalStorage,
    options?.emailProvider
  );

  router.get(
    '/overview',
    requireStaffAuth,
    requirePermission('view', 'documents'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const overview = await service.getStaffCollaborationOverview(
          req.businessId!,
          req.userId!,
          req.businessRole!
        );
        return res.status(200).json(overview);
      } catch (err) {
        return handlePortalError(res, err);
      }
    }
  );

  router.post(
    '/access',
    requireStaffAuth,
    requirePermission('manage_users', 'team'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const granted = await service.grantClientAccess({
          businessId: req.businessId!,
          grantedBy: req.userId!,
          userId: req.body?.userId ? String(req.body.userId) : undefined,
          clientEmail: String(req.body?.clientEmail || ''),
          clientName: String(req.body?.clientName || ''),
          accessRole: req.body?.accessRole || 'client_uploader',
          partyId: req.body?.partyId || null,
        });
        return res.status(201).json({ access: granted });
      } catch (err) {
        return handlePortalError(res, err);
      }
    }
  );

  router.delete(
    '/access/:accessId',
    requireStaffAuth,
    requirePermission('manage_users', 'team'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const revoked = await service.revokeClientAccess(
          req.businessId!,
          req.params.accessId,
          req.userId!
        );
        return res.status(200).json({ access: revoked });
      } catch (err) {
        return handlePortalError(res, err);
      }
    }
  );

  router.post(
    '/assignments',
    requireStaffAuth,
    requirePermission('manage_users', 'team'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const assignment = await service.assignStaffToClientBusiness({
          businessId: req.businessId!,
          assignedBy: req.userId!,
          userId: String(req.body?.userId || ''),
          staffEmail: req.body?.staffEmail,
          staffName: req.body?.staffName,
          assignmentRole: req.body?.assignmentRole || 'preparer',
        });
        return res.status(201).json({ assignment });
      } catch (err) {
        return handlePortalError(res, err);
      }
    }
  );

  router.delete(
    '/assignments/:assignmentId',
    requireStaffAuth,
    requirePermission('manage_users', 'team'),
    async (req: AuthenticatedRequest, res) => {
      try {
        await service.unassignStaff(req.businessId!, req.params.assignmentId);
        return res.status(200).json({ success: true });
      } catch (err) {
        return handlePortalError(res, err);
      }
    }
  );

  router.post(
    '/requests',
    requireStaffAuth,
    requirePermission('create', 'documents'),
    async (req: AuthenticatedRequest, res) => {
      try {
        await service.assertStaffAssignmentAllowed(req.businessId!, req.userId!, req.businessRole!);
        const request = await service.createDocumentRequest({
          businessId: req.businessId!,
          requestedBy: req.userId!,
          title: String(req.body?.title || ''),
          description: req.body?.description,
          category: req.body?.category,
          periodLabel: req.body?.periodLabel,
          dueDate: req.body?.dueDate || null,
        });
        return res.status(201).json({ request });
      } catch (err) {
        return handlePortalError(res, err);
      }
    }
  );

  router.patch(
    '/requests/:requestId/review',
    requireStaffAuth,
    requirePermission('edit', 'documents'),
    async (req: AuthenticatedRequest, res) => {
      try {
        await service.assertStaffAssignmentAllowed(req.businessId!, req.userId!, req.businessRole!);
        const request = await service.reviewDocumentRequest({
          businessId: req.businessId!,
          requestId: req.params.requestId,
          reviewerId: req.userId!,
          status: req.body?.status,
          reviewNotes: req.body?.reviewNotes,
        });
        return res.status(200).json({ request });
      } catch (err) {
        return handlePortalError(res, err);
      }
    }
  );

  router.post(
    '/documents',
    requireStaffAuth,
    requirePermission('create', 'documents'),
    async (req: AuthenticatedRequest, res) => {
      try {
        await service.assertStaffAssignmentAllowed(req.businessId!, req.userId!, req.businessRole!);
        const document = await service.uploadPortalDocument({
          businessId: req.businessId!,
          uploadedBy: req.userId!,
          uploaderRole: 'staff',
          requestId: req.body?.requestId || null,
          fileName: String(req.body?.fileName || ''),
          mimeType: String(req.body?.mimeType || ''),
          contentBase64: String(req.body?.contentBase64 || ''),
        });
        return res.status(201).json({ document });
      } catch (err) {
        return handlePortalError(res, err);
      }
    }
  );

  router.get(
    '/documents/:docId/signed-url',
    requireStaffAuth,
    requirePermission('view', 'documents'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const result = await service.getSignedDocumentDownloadUrl({
          businessId: req.businessId!,
          docId: req.params.docId,
          actorUserId: req.userId!,
          actorType: 'staff',
          staffRole: req.businessRole!,
        });
        return res.status(200).json(result);
      } catch (err) {
        return handlePortalError(res, err);
      }
    }
  );

  router.post(
    '/tasks',
    requireStaffAuth,
    requirePermission('create', 'documents'),
    async (req: AuthenticatedRequest, res) => {
      try {
        await service.assertStaffAssignmentAllowed(req.businessId!, req.userId!, req.businessRole!);
        const task = await service.createTask({
          businessId: req.businessId!,
          createdBy: req.userId!,
          title: String(req.body?.title || ''),
          description: req.body?.description,
          dueDate: req.body?.dueDate || null,
          assignedToUserId: req.body?.assignedToUserId || null,
          isInternalOnly: Boolean(req.body?.isInternalOnly),
        });
        return res.status(201).json({ task });
      } catch (err) {
        return handlePortalError(res, err);
      }
    }
  );

  router.patch(
    '/tasks/:taskId',
    requireStaffAuth,
    requirePermission('edit', 'documents'),
    async (req: AuthenticatedRequest, res) => {
      try {
        await service.assertStaffAssignmentAllowed(req.businessId!, req.userId!, req.businessRole!);
        const task = await service.updateTaskStatus({
          businessId: req.businessId!,
          taskId: req.params.taskId,
          status: req.body?.status,
        });
        return res.status(200).json({ task });
      } catch (err) {
        return handlePortalError(res, err);
      }
    }
  );

  router.post(
    '/comments',
    requireStaffAuth,
    requirePermission('create', 'documents'),
    async (req: AuthenticatedRequest, res) => {
      try {
        await service.assertStaffAssignmentAllowed(req.businessId!, req.userId!, req.businessRole!);
        const comment = await service.addComment({
          businessId: req.businessId!,
          entityType: req.body?.entityType,
          entityId: String(req.body?.entityId || ''),
          authorUserId: req.userId!,
          authorType: 'staff',
          visibility: req.body?.visibility === 'internal_only' ? 'internal_only' : 'client_visible',
          body: String(req.body?.body || ''),
        });
        return res.status(201).json({ comment });
      } catch (err) {
        return handlePortalError(res, err);
      }
    }
  );

  return router;
}

/**
 * External Client Portal Router (`/api/portal/*`):
 * Protected strictly by JWT auth (`requireAuthentication`) + active `client_business_access` checks.
 * Clients NEVER touch internal staff `business_members` routes, internal notes, or ledgers.
 */
export function createExternalClientPortalRouter(options?: {
  tokenVerifier?: TokenVerifier;
  portalStore?: ClientPortalStore;
  portalStorage?: PortalStorageAdapter;
  emailProvider?: EmailProvider;
}) {
  const router = Router();
  const requireJwt = requireAuthentication(options?.tokenVerifier);
  const service = new ClientPortalService(
    options?.portalStore,
    options?.portalStorage,
    options?.emailProvider
  );

  router.get('/businesses', requireJwt, async (req: AuthenticatedRequest, res) => {
    try {
      const businesses = await service.listClientBusinesses(req.userId!);
      return res.status(200).json({ businesses });
    } catch (err) {
      return handlePortalError(res, err);
    }
  });

  router.get('/:businessId/workspace', requireJwt, async (req: AuthenticatedRequest, res) => {
    try {
      const workspace = await service.getClientPortalWorkspace(req.userId!, req.params.businessId);
      return res.status(200).json(workspace);
    } catch (err) {
      return handlePortalError(res, err);
    }
  });

  router.post('/:businessId/documents', requireJwt, async (req: AuthenticatedRequest, res) => {
    try {
      const document = await service.uploadPortalDocument({
        businessId: req.params.businessId,
        uploadedBy: req.userId!,
        uploaderRole: 'client',
        requestId: req.body?.requestId || null,
        fileName: String(req.body?.fileName || ''),
        mimeType: String(req.body?.mimeType || ''),
        contentBase64: String(req.body?.contentBase64 || ''),
      });
      return res.status(201).json({ document });
    } catch (err) {
      return handlePortalError(res, err);
    }
  });

  router.get('/:businessId/documents/:docId/signed-url', requireJwt, async (req: AuthenticatedRequest, res) => {
    try {
      const result = await service.getSignedDocumentDownloadUrl({
        businessId: req.params.businessId,
        docId: req.params.docId,
        actorUserId: req.userId!,
        actorType: 'client',
      });
      return res.status(200).json(result);
    } catch (err) {
      return handlePortalError(res, err);
    }
  });

  router.post('/:businessId/comments', requireJwt, async (req: AuthenticatedRequest, res) => {
    try {
      const comment = await service.addComment({
        businessId: req.params.businessId,
        entityType: req.body?.entityType,
        entityId: String(req.body?.entityId || ''),
        authorUserId: req.userId!,
        authorType: 'client',
        visibility: req.body?.visibility,
        body: String(req.body?.body || ''),
      });
      return res.status(201).json({ comment });
    } catch (err) {
      return handlePortalError(res, err);
    }
  });

  router.post('/:businessId/notifications/:notifId/read', requireJwt, async (req: AuthenticatedRequest, res) => {
    try {
      await service.assertActiveClient(req.userId!, req.params.businessId);
      const updated = await service.markNotificationRead(req.userId!, req.params.notifId, req.params.businessId);
      return res.status(200).json({ notification: updated });
    } catch (err) {
      return handlePortalError(res, err);
    }
  });

  return router;
}
