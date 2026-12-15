import { Router } from 'express';
import { PasswordResetError, PasswordResetService } from '../services/passwordResetService';

export function createAuthRouter(options?: { passwordResetService?: PasswordResetService }) {
  const router = Router();
  const service = options?.passwordResetService || new PasswordResetService();

  router.post('/forgot-password/send-otp', async (req, res) => {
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

  router.post('/forgot-password/verify-otp', async (req, res) => {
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

  router.post('/forgot-password/reset-password', async (req, res) => {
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
