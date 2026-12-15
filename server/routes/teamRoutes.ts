import { Router, Request, Response, NextFunction } from 'express';
import {
  AuthenticatedRequest,
  MembershipResolver,
  TokenVerifier,
  createAuthMiddleware,
  requireAuthentication,
  requirePermission,
} from '../auth/authMiddleware';
import { EmailProvider } from '../services/emailProvider';
import { SmsProvider } from '../services/phoneOtpService';
import { TeamService, TeamServiceError, TeamStore } from '../services/teamService';

/**
 * Simple sliding-window in-memory rate limiter for token lookup endpoints
 * to mitigate token enumeration and brute-force abuse.
 */
function createRateLimiter(maxRequests: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip || 'unknown';
    const now = Date.now();
    const recent = (hits.get(key) || []).filter((ts) => now - ts < windowMs);
    if (recent.length >= maxRequests) {
      return res.status(429).json({
        error: 'Too many requests. Please slow down and try again shortly.',
        code: 'RATE_LIMITED',
      });
    }
    recent.push(now);
    hits.set(key, recent);
    return next();
  };
}

function handleTeamError(res: Response, err: any) {
  if (err instanceof TeamServiceError) {
    return res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
    });
  }
  return res.status(500).json({
    error: err?.message || 'Team collaboration operation failed.',
    code: 'TEAM_INTERNAL_ERROR',
  });
}

function getPublicOrigin(req: AuthenticatedRequest): string | undefined {
  const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  if (originHeader && /^https?:\/\//i.test(originHeader) && !/^https?:\/\/(localhost|127\.0\.0\.1)/i.test(originHeader)) {
    return originHeader;
  }
  const forwardedHost =
    (typeof req.headers['x-forwarded-host'] === 'string' && req.headers['x-forwarded-host'].split(',')[0].trim()) ||
    req.get('host');
  if (forwardedHost) {
    const forwardedProto =
      (typeof req.headers['x-forwarded-proto'] === 'string' && req.headers['x-forwarded-proto'].split(',')[0].trim()) ||
      req.protocol ||
      'https';
    return `${forwardedProto}://${forwardedHost}`;
  }
  return originHeader || undefined;
}

function verifyRouteBusinessMatch(req: AuthenticatedRequest, res: Response): boolean {
  const paramBizId = req.params.businessId;
  if (!paramBizId || paramBizId !== req.businessId) {
    res.status(403).json({
      error: 'Cross-business path mismatch: path businessId must match verified tenant context.',
      code: 'TENANT_FORBIDDEN',
    });
    return false;
  }
  return true;
}

/**
 * Public / Recipient Invitation Routes (`/api/invitations/*`)
 */
export function createPublicInvitationRouter(options?: {
  tokenVerifier?: TokenVerifier;
  teamService?: TeamService;
  teamStore?: TeamStore;
  emailProvider?: EmailProvider;
  smsProvider?: SmsProvider;
}) {
  const router = Router();
  const requireAuthOnly = requireAuthentication(options?.tokenVerifier);
  const service =
    options?.teamService ||
    new TeamService(options?.teamStore, options?.emailProvider, options?.smsProvider);
  const tokenLimiter = createRateLimiter(30, 60_000);

  // GET /api/invitations/:token/preview — minimal masked preview (rate-limited)
  router.get('/:token/preview', tokenLimiter, async (req, res) => {
    try {
      const preview = await service.previewByRawToken(req.params.token);
      return res.status(200).json(preview);
    } catch (err) {
      return handleTeamError(res, err);
    }
  });

  // POST /api/invitations/:token/phone-otp/send
  router.post('/:token/phone-otp/send', tokenLimiter, requireAuthOnly, async (_req, res) => {
    try {
      const result = await service.sendPhoneOtpForInvitation(_req.params.token);
      return res.status(200).json(result);
    } catch (err) {
      return handleTeamError(res, err);
    }
  });

  // POST /api/invitations/:token/phone-otp/verify
  router.post('/:token/phone-otp/verify', tokenLimiter, requireAuthOnly, async (req: AuthenticatedRequest, res) => {
    try {
      const result = await service.verifyPhoneOtpForInvitation(
        req.params.token,
        String(req.body?.code || ''),
        req.userId!
      );
      return res.status(200).json(result);
    } catch (err) {
      return handleTeamError(res, err);
    }
  });

  // POST /api/invitations/:token/accept — recipient joins workspace atomically
  router.post('/:token/accept', tokenLimiter, requireAuthOnly, async (req: AuthenticatedRequest, res) => {
    try {
      const result = await service.acceptInvitation({
        rawToken: req.params.token,
        userId: req.userId!,
        userEmail: req.userEmail,
        userPhone: (req as any).userPhone,
      });
      return res.status(200).json({ success: true, ...result });
    } catch (err) {
      return handleTeamError(res, err);
    }
  });

  // POST /api/invitations/:token/decline
  router.post('/:token/decline', tokenLimiter, async (req: AuthenticatedRequest, res) => {
    try {
      const declined = await service.declineInvitation(req.params.token, req.userId);
      return res.status(200).json({ success: true, invitation: declined });
    } catch (err) {
      return handleTeamError(res, err);
    }
  });

  return router;
}

/**
 * Business-Scoped Team Management Routes (`/api/businesses/:businessId/*`)
 * Note: Mounted under `/api/businesses` after validating both header/body and URL `:businessId`.
 */
export function createBusinessTeamRouter(options?: {
  tokenVerifier?: TokenVerifier;
  membershipResolver?: MembershipResolver;
  teamService?: TeamService;
  teamStore?: TeamStore;
  emailProvider?: EmailProvider;
  smsProvider?: SmsProvider;
}) {
  const router = Router();
  const service =
    options?.teamService ||
    new TeamService(options?.teamStore, options?.emailProvider, options?.smsProvider);

  // Inject path :businessId cleanly when caller didn't duplicate header, while STILL verifying membership
  const attachParamBusinessId = (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
    if (!req.headers['x-business-id'] && req.params.businessId) {
      req.headers['x-business-id'] = req.params.businessId;
    }
    next();
  };
  const requireBusinessAuth = createAuthMiddleware(options?.tokenVerifier, options?.membershipResolver);
  const inviteLimiter = createRateLimiter(20, 60_000);

  // GET /api/businesses/:businessId/team
  router.get(
    '/:businessId/team',
    attachParamBusinessId,
    requireBusinessAuth,
    requirePermission('view', 'team'),
    async (req: AuthenticatedRequest, res) => {
      if (!verifyRouteBusinessMatch(req, res)) return;
      try {
        const overview = await service.getTeamOverview(req.businessId!, req.businessRole!);
        return res.status(200).json(overview);
      } catch (err) {
        return handleTeamError(res, err);
      }
    }
  );

  // GET /api/businesses/:businessId/invitations
  router.get(
    '/:businessId/invitations',
    attachParamBusinessId,
    requireBusinessAuth,
    requirePermission('view', 'team'),
    async (req: AuthenticatedRequest, res) => {
      if (!verifyRouteBusinessMatch(req, res)) return;
      try {
        const overview = await service.getTeamOverview(req.businessId!, req.businessRole!);
        return res.status(200).json({ invitations: overview.invitations });
      } catch (err) {
        return handleTeamError(res, err);
      }
    }
  );

  // POST /api/businesses/:businessId/invitations
  router.post(
    '/:businessId/invitations',
    inviteLimiter,
    attachParamBusinessId,
    requireBusinessAuth,
    requirePermission('manage_users', 'team'),
    async (req: AuthenticatedRequest, res) => {
      if (!verifyRouteBusinessMatch(req, res)) return;
      try {
        const { invitationMethod, email, assignedRole, invitedName } = req.body || {};
        if (invitationMethod && invitationMethod !== 'email') {
          return res.status(400).json({
            error: 'Team member invitations are email-only. Phone/SMS invitations are disabled.',
            code: 'EMAIL_ONLY_POLICY',
          });
        }
        const origin = getPublicOrigin(req);

        const result = await service.createAndSendInvitation({
          businessId: req.businessId!,
          actorUserId: req.userId!,
          actorEmail: req.userEmail,
          actorRole: req.businessRole!,
          invitedName,
          invitationMethod: 'email',
          invitedEmail: email,
          assignedRole,
          requestOrigin: origin,
        });

        return res.status(201).json({
          success: true,
          invitation: result.invitation,
          delivery: result.delivery,
        });
      } catch (err) {
        return handleTeamError(res, err);
      }
    }
  );

  // POST /api/businesses/:businessId/invitations/:invitationId/resend
  router.post(
    '/:businessId/invitations/:invitationId/resend',
    inviteLimiter,
    attachParamBusinessId,
    requireBusinessAuth,
    requirePermission('manage_users', 'team'),
    async (req: AuthenticatedRequest, res) => {
      if (!verifyRouteBusinessMatch(req, res)) return;
      try {
        const origin = getPublicOrigin(req);

        const result = await service.resendInvitation({
          businessId: req.businessId!,
          invitationId: req.params.invitationId,
          actorUserId: req.userId!,
          actorEmail: req.userEmail,
          requestOrigin: origin,
        });
        return res.status(200).json({
          success: true,
          invitation: result.invitation,
          delivery: result.delivery,
        });
      } catch (err) {
        return handleTeamError(res, err);
      }
    }
  );

  // DELETE /api/businesses/:businessId/invitations/:invitationId
  router.delete(
    '/:businessId/invitations/:invitationId',
    attachParamBusinessId,
    requireBusinessAuth,
    requirePermission('manage_users', 'team'),
    async (req: AuthenticatedRequest, res) => {
      if (!verifyRouteBusinessMatch(req, res)) return;
      try {
        const revoked = await service.revokeInvitation(
          req.businessId!,
          req.params.invitationId,
          req.userId!
        );
        return res.status(200).json({ success: true, invitation: revoked });
      } catch (err) {
        return handleTeamError(res, err);
      }
    }
  );

  // PATCH /api/businesses/:businessId/members/:memberId/role
  router.patch(
    '/:businessId/members/:memberId/role',
    attachParamBusinessId,
    requireBusinessAuth,
    requirePermission('manage_users', 'team'),
    async (req: AuthenticatedRequest, res) => {
      if (!verifyRouteBusinessMatch(req, res)) return;
      try {
        const updated = await service.changeMemberRole({
          businessId: req.businessId!,
          memberId: req.params.memberId,
          newRole: req.body?.role,
          actorUserId: req.userId!,
          actorRole: req.businessRole!,
        });
        return res.status(200).json({ success: true, member: updated });
      } catch (err) {
        return handleTeamError(res, err);
      }
    }
  );

  // DELETE /api/businesses/:businessId/members/:memberId
  router.delete(
    '/:businessId/members/:memberId',
    attachParamBusinessId,
    requireBusinessAuth,
    requirePermission('manage_users', 'team'),
    async (req: AuthenticatedRequest, res) => {
      if (!verifyRouteBusinessMatch(req, res)) return;
      try {
        const revoked = await service.revokeMembership({
          businessId: req.businessId!,
          memberId: req.params.memberId,
          actorUserId: req.userId!,
          actorRole: req.businessRole!,
        });
        return res.status(200).json({ success: true, member: revoked });
      } catch (err) {
        return handleTeamError(res, err);
      }
    }
  );

  return router;
}
