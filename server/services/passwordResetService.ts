import crypto from 'crypto';
import { getSupabaseAdmin } from '../lib/supabaseAdmin';
import { EmailProvider, getDefaultEmailProvider } from './emailProvider';

export class PasswordResetError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly statusCode: number = 400
  ) {
    super(message);
    this.name = 'PasswordResetError';
  }
}

export interface PasswordResetOtpRecord {
  email: string;
  userId: string;
  otpHash: string;
  otpExpiresAt: string;
  attempts: number;
  resetTokenHash?: string | null;
  resetTokenExpiresAt?: string | null;
  consumedAt?: string | null;
}

export interface PasswordResetStore {
  findUserByEmail(email: string): Promise<{ id: string; email: string } | null>;
  updateUserPassword(userId: string, newPassword: string): Promise<void>;
  saveOtp(record: PasswordResetOtpRecord): Promise<void>;
  getOtp(email: string): Promise<PasswordResetOtpRecord | null>;
  updateOtp(email: string, patch: Partial<PasswordResetOtpRecord>): Promise<void>;
}

const MAX_OTP_ATTEMPTS = 5;
const OTP_TTL_MS = 10 * 60 * 1000;
const RESET_TOKEN_TTL_MS = 10 * 60 * 1000;

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function normalizeEmail(raw: string): string {
  return String(raw || '').trim().toLowerCase();
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function renderPasswordResetOtpEmail(email: string, otp: string) {
  const subject = 'Bazaar-Guru Password Reset Verification Code';
  const text = [
    'Bazaar-Guru — Password Reset Verification',
    '==========================================',
    '',
    `Hello,`,
    '',
    `Use this 6-digit verification code to reset your Bazaar-Guru account password (${email}):`,
    '',
    `    ${otp}`,
    '',
    'This code expires in 10 minutes. If you did not request a password reset, you can safely ignore this email.',
  ].join('\n');

  const html = `
<!doctype html>
<html>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#FFF8EC;margin:0;padding:24px;color:#12263A;">
  <div style="max-width:520px;margin:0 auto;background:#FFFFFF;border:1px solid #E8DFCF;border-radius:14px;overflow:hidden;">
    <div style="background:#14689F;color:#FFFFFF;padding:18px 22px;">
      <div style="font-size:18px;font-weight:800;">Bazaar-Guru</div>
      <div style="font-size:12px;opacity:0.9;margin-top:2px;">GST Billing, Inventory &amp; Business Accounting</div>
    </div>
    <div style="padding:22px;">
      <h2 style="margin:0 0 10px;font-size:17px;color:#12263A;">Password Reset Verification Code</h2>
      <p style="margin:0 0 16px;font-size:13.5px;line-height:1.5;color:#3E5368;">
        Enter the following 6-digit code in the Bazaar-Guru app to verify your email and choose a new password:
      </p>
      <div style="background:#FFF8EC;border:2px dashed #E0771A;border-radius:10px;padding:14px;text-align:center;margin:16px 0;">
        <span style="font-size:28px;font-weight:900;letter-spacing:8px;color:#12263A;font-family:monospace;">${otp}</span>
      </div>
      <p style="margin:0;font-size:12px;color:#64748B;">
        Valid for <strong>10 minutes</strong>. Do not share this code with anyone.
      </p>
    </div>
  </div>
</body>
</html>`.trim();

  return { subject, html, text };
}

/**
 * In-memory OTP store used in automated tests AND as a graceful fallback
 * if password_reset_otps table has not yet been applied in remote PostgreSQL.
 */
export class InMemoryPasswordResetStore implements PasswordResetStore {
  public users = new Map<string, { id: string; email: string; password: string }>();
  public otps = new Map<string, PasswordResetOtpRecord>();

  async findUserByEmail(email: string) {
    const clean = normalizeEmail(email);
    const u = this.users.get(clean);
    return u ? { id: u.id, email: u.email } : null;
  }

  async updateUserPassword(userId: string, newPassword: string) {
    for (const [email, u] of this.users.entries()) {
      if (u.id === userId) {
        this.users.set(email, { ...u, password: newPassword });
        return;
      }
    }
    throw new PasswordResetError('User record not found.', 'USER_NOT_FOUND', 404);
  }

  async saveOtp(record: PasswordResetOtpRecord) {
    this.otps.set(normalizeEmail(record.email), { ...record });
  }

  async getOtp(email: string) {
    return this.otps.get(normalizeEmail(email)) ?? null;
  }

  async updateOtp(email: string, patch: Partial<PasswordResetOtpRecord>) {
    const cur = this.otps.get(normalizeEmail(email));
    if (!cur) return;
    this.otps.set(normalizeEmail(email), { ...cur, ...patch });
  }
}

export class SupabasePasswordResetStore implements PasswordResetStore {
  private readonly memoryFallback = new InMemoryPasswordResetStore();

  async findUserByEmail(email: string): Promise<{ id: string; email: string } | null> {
    const clean = normalizeEmail(email);
    const admin = getSupabaseAdmin();

    // Fast path: check profiles table first (case-insensitive)
    const { data: prof } = await admin
      .from('profiles')
      .select('id, email')
      .ilike('email', clean)
      .limit(1)
      .maybeSingle();

    if (prof?.id) {
      return { id: String(prof.id), email: clean };
    }

    // Fallback: paginate Supabase Auth Admin users
    for (let page = 1; page <= 10; page++) {
      const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
      const usersList = (data?.users || []) as Array<{ id?: string; email?: string | null }>;
      if (error || !usersList.length) break;
      const match = usersList.find((u) => normalizeEmail(u.email || '') === clean);
      if (match?.id) {
        return { id: match.id, email: normalizeEmail(match.email || clean) };
      }
      if (usersList.length < 200) break;
    }
    return null;
  }

  async updateUserPassword(userId: string, newPassword: string): Promise<void> {
    const admin = getSupabaseAdmin();
    const { error } = await admin.auth.admin.updateUserById(userId, {
      password: newPassword,
      email_confirm: true,
    });
    if (error) {
      throw new PasswordResetError(
        error.message || 'Unable to update account password.',
        'PASSWORD_UPDATE_FAILED',
        500
      );
    }
  }

  async saveOtp(record: PasswordResetOtpRecord): Promise<void> {
    const clean = normalizeEmail(record.email);
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('password_reset_otps').upsert(
      {
        email: clean,
        user_id: record.userId,
        otp_hash: record.otpHash,
        otp_expires_at: record.otpExpiresAt,
        attempts: record.attempts,
        reset_token_hash: null,
        reset_token_expires_at: null,
        consumed_at: null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'email' }
    );
    if (error) {
      await this.memoryFallback.saveOtp(record);
    }
  }

  async getOtp(email: string): Promise<PasswordResetOtpRecord | null> {
    const clean = normalizeEmail(email);
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('password_reset_otps')
      .select('*')
      .eq('email', clean)
      .maybeSingle();
    if (error) {
      return this.memoryFallback.getOtp(clean);
    }
    if (!data) return null;
    return {
      email: data.email,
      userId: data.user_id,
      otpHash: data.otp_hash,
      otpExpiresAt: data.otp_expires_at,
      attempts: Number(data.attempts || 0),
      resetTokenHash: data.reset_token_hash,
      resetTokenExpiresAt: data.reset_token_expires_at,
      consumedAt: data.consumed_at,
    };
  }

  async updateOtp(email: string, patch: Partial<PasswordResetOtpRecord>): Promise<void> {
    const clean = normalizeEmail(email);
    const admin = getSupabaseAdmin();
    const dbPatch: Record<string, any> = { updated_at: new Date().toISOString() };
    if (patch.attempts !== undefined) dbPatch.attempts = patch.attempts;
    if (patch.resetTokenHash !== undefined) dbPatch.reset_token_hash = patch.resetTokenHash;
    if (patch.resetTokenExpiresAt !== undefined)
      dbPatch.reset_token_expires_at = patch.resetTokenExpiresAt;
    if (patch.consumedAt !== undefined) dbPatch.consumed_at = patch.consumedAt;

    const { error } = await admin
      .from('password_reset_otps')
      .update(dbPatch)
      .eq('email', clean);
    if (error) {
      await this.memoryFallback.updateOtp(clean, patch);
    }
  }
}

export class PasswordResetService {
  constructor(
    private readonly store: PasswordResetStore = new SupabasePasswordResetStore(),
    private readonly emailProvider: EmailProvider = getDefaultEmailProvider()
  ) {}

  public async sendOtp(rawEmail: string) {
    const email = normalizeEmail(rawEmail);
    if (!isValidEmail(email)) {
      throw new PasswordResetError('Enter a valid email address.', 'INVALID_EMAIL', 400);
    }

    const user = await this.store.findUserByEmail(email);
    if (!user) {
      throw new PasswordResetError(
        'No registered account was found with that email address.',
        'USER_NOT_FOUND',
        404
      );
    }

    const otp = String(crypto.randomInt(100000, 1000000));
    const otpHash = sha256(`${email}:${otp}`);
    const expiresAt = new Date(Date.now() + OTP_TTL_MS).toISOString();

    await this.store.saveOtp({
      email,
      userId: user.id,
      otpHash,
      otpExpiresAt: expiresAt,
      attempts: 0,
      resetTokenHash: null,
      resetTokenExpiresAt: null,
      consumedAt: null,
    });

    const content = renderPasswordResetOtpEmail(email, otp);
    const delivery = this.emailProvider.sendEmail
      ? await this.emailProvider.sendEmail({
          toEmail: email,
          subject: content.subject,
          html: content.html,
          text: content.text,
        })
      : {
          ok: false,
          configured: false,
          provider: this.emailProvider.name,
          error: 'Email delivery provider does not support OTP emails.',
        };

    if (!delivery.ok) {
      throw new PasswordResetError(
        delivery.error || 'Failed to send verification OTP email.',
        'OTP_EMAIL_FAILED',
        delivery.configured ? 502 : 503
      );
    }

    return {
      sent: true,
      email,
      expiresInSeconds: Math.round(OTP_TTL_MS / 1000),
    };
  }

  public async verifyOtp(rawEmail: string, rawOtp: string) {
    const email = normalizeEmail(rawEmail);
    const otp = String(rawOtp || '').trim();
    if (!isValidEmail(email) || !/^\d{6}$/.test(otp)) {
      throw new PasswordResetError('Enter a valid 6-digit OTP code.', 'INVALID_OTP_FORMAT', 400);
    }

    const record = await this.store.getOtp(email);
    if (!record || record.consumedAt) {
      throw new PasswordResetError(
        'No active verification code found. Please request a new OTP.',
        'OTP_NOT_FOUND',
        400
      );
    }

    if (Date.now() > new Date(record.otpExpiresAt).getTime()) {
      throw new PasswordResetError(
        'Verification code has expired. Please request a new OTP.',
        'OTP_EXPIRED',
        400
      );
    }

    if (record.attempts >= MAX_OTP_ATTEMPTS) {
      throw new PasswordResetError(
        'Too many incorrect attempts. Please request a new OTP code.',
        'OTP_ATTEMPTS_EXCEEDED',
        429
      );
    }

    const expectedHash = sha256(`${email}:${otp}`);
    const a = Buffer.from(expectedHash, 'hex');
    const b = Buffer.from(record.otpHash, 'hex');
    const matched = a.length === b.length && crypto.timingSafeEqual(a, b);

    if (!matched) {
      await this.store.updateOtp(email, { attempts: record.attempts + 1 });
      throw new PasswordResetError(
        'Invalid verification code. Please check the 6-digit OTP sent to your email.',
        'OTP_MISMATCH',
        400
      );
    }

    const resetToken = crypto.randomBytes(24).toString('hex');
    const resetTokenHash = sha256(`${email}:${resetToken}`);
    const resetTokenExpiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS).toISOString();

    await this.store.updateOtp(email, {
      resetTokenHash,
      resetTokenExpiresAt,
    });

    return { verified: true, email, resetToken };
  }

  public async resetPassword(rawEmail: string, rawResetToken: string, newPassword: string) {
    const email = normalizeEmail(rawEmail);
    const resetToken = String(rawResetToken || '').trim();
    const pwd = String(newPassword || '');

    if (!isValidEmail(email) || !resetToken) {
      throw new PasswordResetError('Missing email or OTP verification token.', 'INVALID_REQUEST', 400);
    }
    if (pwd.length < 8) {
      throw new PasswordResetError(
        'Password must be at least 8 characters long.',
        'WEAK_PASSWORD',
        400
      );
    }

    const record = await this.store.getOtp(email);
    if (!record || record.consumedAt || !record.resetTokenHash || !record.resetTokenExpiresAt) {
      throw new PasswordResetError(
        'Please verify your email OTP before setting a new password.',
        'OTP_NOT_VERIFIED',
        400
      );
    }

    if (Date.now() > new Date(record.resetTokenExpiresAt).getTime()) {
      throw new PasswordResetError(
        'Reset session expired. Please verify a fresh OTP code.',
        'RESET_TOKEN_EXPIRED',
        400
      );
    }

    const providedHash = sha256(`${email}:${resetToken}`);
    const a = Buffer.from(providedHash, 'hex');
    const b = Buffer.from(record.resetTokenHash, 'hex');
    const matched = a.length === b.length && crypto.timingSafeEqual(a, b);
    if (!matched) {
      throw new PasswordResetError('Invalid password reset session token.', 'INVALID_RESET_TOKEN', 403);
    }

    await this.store.updateUserPassword(record.userId, pwd);
    await this.store.updateOtp(email, {
      consumedAt: new Date().toISOString(),
      resetTokenHash: null,
      resetTokenExpiresAt: null,
    });

    return {
      success: true,
      message: 'Password updated successfully. Please sign in with your new password.',
    };
  }
}
