import { Router, Request, Response, NextFunction } from 'express';
import {
  AuthenticatedRequest,
  TokenVerifier,
  requireAuthentication,
} from '../auth/authMiddleware';
import {
  AuthAccountError,
  AuthAccountService,
  AuthAccountStore,
} from '../services/authAccountService';
import { PasswordResetError, PasswordResetService } from '../services/passwordResetService';

function createAuthRateLimiter(maxRequests: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip || 'unknown';
    const now = Date.now();
    const recent = (hits.get(key) || []).filter((ts) => now - ts < windowMs);
    if (recent.length >= maxRequests) {
      return res.status(429).json({
        error: 'Too many authentication attempts. Please wait a moment and try again.',
        code: 'RATE_LIMITED',
      });
    }
    recent.push(now);
    hits.set(key, recent);
    return next();
  };
}

export function createAuthRouter(options?: {
  passwordResetService?: PasswordResetService;
  authAccountService?: AuthAccountService;
  authAccountStore?: AuthAccountStore;
  tokenVerifier?: TokenVerifier;
}) {
  const router = Router();
  const service = options?.passwordResetService || new PasswordResetService();
  const accountService =
    options?.authAccountService || new AuthAccountService(options?.authAccountStore);
  const requireAuthOnly = requireAuthentication(options?.tokenVerifier);
  const authLimiter = createAuthRateLimiter(40, 60_000);

  // POST /api/auth/login — Sign in via normalized email OR username (delegates credential check to Supabase Auth)
  router.post('/login', authLimiter, async (req, res) => {
    try {
      const result = await accountService.loginWithIdentifier(
        String(req.body?.identifier ?? req.body?.email ?? ''),
        String(req.body?.password ?? '')
      );
      return res.status(200).json(result);
    } catch (err: any) {
      const status = err instanceof AuthAccountError ? err.statusCode : 500;
      return res.status(status).json({
        error: err?.message || 'Sign in failed.',
        code: err?.code || 'AUTH_LOGIN_ERROR',
        ...(err instanceof AuthAccountError && err.details ? err.details : {}),
      });
    }
  });

  // GET /api/auth/check-username?username=... — Check normalized username syntax & availability
  router.get('/check-username', authLimiter, async (req, res) => {
    try {
      const status = await accountService.checkUsernameAvailability(String(req.query?.username || ''));
      return res.status(200).json(status);
    } catch (err: any) {
      return res.status(500).json({
        error: err?.message || 'Unable to verify username availability.',
        code: 'USERNAME_CHECK_ERROR',
      });
    }
  });

  // POST /api/auth/ensure-workspace — Race-safe post-login/signup provisioning & invite guard
  router.post('/ensure-workspace', requireAuthOnly, async (req: AuthenticatedRequest, res) => {
    try {
      const ensured = await accountService.ensureWorkspace({
        userId: req.userId!,
        userEmail: req.userEmail,
        fullName: typeof req.body?.fullName === 'string' ? req.body.fullName : undefined,
        businessName: typeof req.body?.businessName === 'string' ? req.body.businessName : undefined,
        username: typeof req.body?.username === 'string' ? req.body.username : undefined,
        inviteToken: typeof req.body?.inviteToken === 'string' ? req.body.inviteToken : undefined,
      });
      return res.status(200).json(ensured);
    } catch (err: any) {
      const status = err instanceof AuthAccountError ? err.statusCode : 500;
      return res.status(status).json({
        error: err?.message || 'Unable to verify user workspace.',
        code: err?.code || 'WORKSPACE_ENSURE_ERROR',
      });
    }
  });

  router.post('/forgot-password/send-otp', authLimiter, async (req, res) => {
    try {
      const result = await service.sendOtp(req.body?.email || '');
      return res.status(200).json(result);
    } catch (err: any) {
      const status = err instanceof PasswordResetError ? err.statusCode : 500;
      return res.status(status).json({
        error: err?.message || 'Unable to send OTP.',
        code: err?.code || 'OTP_SEND_ERROR',
      });
    }
  });

  router.post('/forgot-password/verify-otp', authLimiter, async (req, res) => {
    try {
      const result = await service.verifyOtp(req.body?.email || '', req.body?.otp || '');
      return res.status(200).json(result);
    } catch (err: any) {
      const status = err instanceof PasswordResetError ? err.statusCode : 500;
      return res.status(status).json({
        error: err?.message || 'Unable to verify OTP.',
        code: err?.code || 'OTP_VERIFY_ERROR',
      });
    }
  });

  router.post('/forgot-password/reset-password', authLimiter, async (req, res) => {
    try {
      const result = await service.resetPassword(
        req.body?.email || '',
        req.body?.resetToken || '',
        req.body?.newPassword || ''
      );
      return res.status(200).json(result);
    } catch (err: any) {
      const status = err instanceof PasswordResetError ? err.statusCode : 500;
      return res.status(status).json({
        error: err?.message || 'Unable to update password.',
        code: err?.code || 'PASSWORD_RESET_ERROR',
      });
    }
  });

  return router;
}
