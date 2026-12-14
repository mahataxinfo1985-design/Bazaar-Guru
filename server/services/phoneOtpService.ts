import crypto from 'crypto';

export interface SmsDeliveryResult {
  ok: boolean;
  configured: boolean;
  provider: string;
  messageId?: string;
  error?: string;
  retryable?: boolean;
}

export interface SmsProvider {
  readonly name: string;
  isConfigured(): boolean;
  sendOtpSms(phoneE164: string, message: string): Promise<SmsDeliveryResult>;
}

/**
 * Strict E.164 normalization & validation.
 * Supports explicit `+country...` or 10-digit Indian mobile numbers defaulting to `+91`.
 */
export function normalizePhoneE164(raw: string, defaultCountryPrefix = '+91'): string | null {
  if (!raw || typeof raw !== 'string') return null;
  let cleaned = raw.replace(/[\s\-().]/g, '').trim();
  if (!cleaned) return null;

  if (cleaned.startsWith('00')) {
    cleaned = '+' + cleaned.slice(2);
  }
  if (!cleaned.startsWith('+')) {
    // Strip leading single zero on local 11-digit numbers like 09876543210
    if (/^0[6-9]\d{9}$/.test(cleaned)) {
      cleaned = cleaned.slice(1);
    }
    if (/^[6-9]\d{9}$/.test(cleaned)) {
      cleaned = `${defaultCountryPrefix}${cleaned}`;
    } else if (/^91[6-9]\d{9}$/.test(cleaned)) {
      cleaned = `+${cleaned}`;
    } else {
      return null;
    }
  }

  return /^\+[1-9]\d{6,14}$/.test(cleaned) ? cleaned : null;
}

export function maskPhone(phoneE164: string): string {
  if (phoneE164.length <= 6) return '***';
  return `${phoneE164.slice(0, 3)}******${phoneE164.slice(-4)}`;
}

export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '***';
  const visible = local.length <= 2 ? local[0] : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

/**
 * Production Twilio REST SMS provider (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`).
 */
export class TwilioSmsProvider implements SmsProvider {
  public readonly name = 'twilio';

  constructor(
    private readonly accountSid = (process.env.TWILIO_ACCOUNT_SID || '').trim(),
    private readonly authToken = (process.env.TWILIO_AUTH_TOKEN || '').trim(),
    private readonly fromNumber = (process.env.TWILIO_FROM_NUMBER || '').trim()
  ) {}

  public isConfigured(): boolean {
    return Boolean(this.accountSid && this.authToken && this.fromNumber);
  }

  public async sendOtpSms(phoneE164: string, message: string): Promise<SmsDeliveryResult> {
    if (!this.isConfigured()) {
      return {
        ok: false,
        configured: false,
        provider: this.name,
        error:
          'SMS OTP delivery is not configured. Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_FROM_NUMBER on the server.',
        retryable: false,
      };
    }

    try {
      const credentials = Buffer.from(`${this.accountSid}:${this.authToken}`).toString('base64');
      const form = new URLSearchParams({
        To: phoneE164,
        From: this.fromNumber,
        Body: message,
      });

      const res = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(this.accountSid)}/Messages.json`,
        {
          method: 'POST',
          headers: {
            Authorization: `Basic ${credentials}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: form.toString(),
        }
      );

      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          ok: false,
          configured: true,
          provider: this.name,
          error: json?.message || `Twilio returned HTTP ${res.status}`,
          retryable: res.status === 429 || res.status >= 500,
        };
      }

      return {
        ok: true,
        configured: true,
        provider: this.name,
        messageId: json?.sid ? String(json.sid) : undefined,
      };
    } catch (err: any) {
      return {
        ok: false,
        configured: true,
        provider: this.name,
        error: err?.message || 'Failed to contact SMS provider.',
        retryable: true,
      };
    }
  }
}

export class UnconfiguredSmsProvider implements SmsProvider {
  public readonly name = 'unconfigured';

  public isConfigured(): boolean {
    return false;
  }

  public async sendOtpSms(_phoneE164: string, _message: string): Promise<SmsDeliveryResult> {
    return {
      ok: false,
      configured: false,
      provider: this.name,
      error:
        'SMS OTP provider is not configured on this server. Configure TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_FROM_NUMBER (or enable Supabase Phone Auth).',
      retryable: false,
    };
  }
}

export function getDefaultSmsProvider(): SmsProvider {
  const twilio = new TwilioSmsProvider();
  if (twilio.isConfigured()) return twilio;
  return new UnconfiguredSmsProvider();
}

export interface PhoneOtpChallengeRecord {
  id: string;
  invitationId: string;
  phoneE164: string;
  otpHash: string;
  otpSalt: string;
  expiresAt: string;
  attempts: number;
  maxAttempts: number;
  consumedAt?: string | null;
  verifiedBy?: string | null;
  verifiedAt?: string | null;
  createdAt: string;
}

export function hashOtpValue(otp: string, salt: string, invitationId: string): string {
  return crypto
    .createHash('sha256')
    .update(`${salt}:${otp}:${invitationId}`)
    .digest('hex');
}

export function timingSafeHashEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function generateNumericOtp(): string {
  return String(crypto.randomInt(100000, 1000000));
}
