import { BusinessRole } from '../../src/types/workspace';
import { ROLE_METADATA } from '../../src/services/auth/rbacService';

export interface InvitationEmailPayload {
  toEmail: string;
  recipientName?: string;
  businessName: string;
  inviterIdentity: string;
  assignedRole: BusinessRole;
  acceptUrl: string;
  expiresAt: string;
}

export interface RawEmailPayload {
  toEmail: string;
  recipientName?: string;
  subject: string;
  html: string;
  text: string;
}

export interface EmailDeliveryResult {
  ok: boolean;
  configured: boolean;
  provider: string;
  messageId?: string;
  error?: string;
  retryable?: boolean;
}

export interface EmailProvider {
  readonly name: string;
  isConfigured(): boolean;
  sendInvitationEmail(payload: InvitationEmailPayload): Promise<EmailDeliveryResult>;
  sendEmail?(payload: RawEmailPayload): Promise<EmailDeliveryResult>;
}

function isLocalhostUrl(url: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:|\/|$)/i.test(url);
}

/**
 * Resolves configurable public application base URL (`APP_BASE_URL` / `APP_URL`)
 * without leaking localhost into production invitation links when live host/origin is present.
 */
export function resolveAppBaseUrl(requestOrigin?: string): string {
  const configured = (process.env.APP_BASE_URL || process.env.APP_URL || '')
    .trim()
    .replace(/\/+$/, '');
  const reqOrigin = (requestOrigin || '').trim().replace(/\/+$/, '');

  // If a real non-localhost public URL is explicitly configured, always use it.
  if (configured && !isLocalhostUrl(configured)) return configured;

  // Prefer live public request origin/host (e.g. https://bazaar-guru.onrender.com) over a localhost env fallback.
  if (reqOrigin && /^https?:\/\//i.test(reqOrigin) && !isLocalhostUrl(reqOrigin)) {
    return reqOrigin;
  }

  if (configured) return configured;
  if (reqOrigin && /^https?:\/\//i.test(reqOrigin)) {
    return reqOrigin;
  }
  return '';
}

export function buildInvitationAcceptUrl(rawToken: string, baseUrl: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const encoded = encodeURIComponent(rawToken);
  return cleanBase ? `${cleanBase}/?invite=${encoded}` : `/?invite=${encoded}`;
}

export function renderInvitationEmailTemplate(payload: InvitationEmailPayload): {
  subject: string;
  html: string;
  text: string;
} {
  const roleLabel = ROLE_METADATA[payload.assignedRole]?.label || payload.assignedRole;
  const expiryDate = new Date(payload.expiresAt).toUTCString();
  const greeting = payload.recipientName ? `Hi ${payload.recipientName},` : 'Hello,';

  const subject = `${payload.businessName} invited you to join Bazaar-Guru as ${roleLabel}`;

  const text = [
    'Bazaar-Guru — Team Invitation',
    '================================',
    '',
    greeting,
    '',
    `${payload.inviterIdentity} has invited you to join "${payload.businessName}" on Bazaar-Guru with the role "${roleLabel}".`,
    '',
    'How to accept:',
    `1. Open your personal invitation link: ${payload.acceptUrl}`,
    `2. Sign in or create a Bazaar-Guru account using your invited email address (${payload.toEmail}).`,
    '3. Click "Accept Invitation" to access the business workspace.',
    '',
    `This single-use link expires on: ${expiryDate}.`,
    'If you did not expect this invitation, you can safely ignore this email.',
  ].join('\n');

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 580px; margin: 0 auto; padding: 28px; background: #FFF8EC; border: 1px solid #E8DFCF; border-radius: 14px; color: #12263A;">
      <div style="padding: 18px 22px; background: #FFFFFF; border: 1px solid #E8DFCF; border-radius: 12px;">
        <div style="display:flex; align-items:center; gap:8px; margin-bottom:14px;">
          <span style="display:inline-block; padding:4px 10px; border-radius:6px; background:#E0771A; color:#FFFFFF; font-weight:700; font-size:12px;">Bazaar-Guru</span>
          <span style="font-size:12px; color:#3E5368; font-weight:600;">Team Access Invitation</span>
        </div>
        <h2 style="margin: 0 0 10px; font-size: 20px; color: #12263A;">
          Join ${escapeHtml(payload.businessName)} on Bazaar-Guru
        </h2>
        <p style="font-size: 14px; line-height: 1.6; color: #3E5368; margin: 0 0 12px;">
          ${escapeHtml(greeting)}
        </p>
        <p style="font-size: 14px; line-height: 1.6; color: #12263A; margin: 0 0 18px;">
          <strong>${escapeHtml(payload.inviterIdentity)}</strong> invited you to collaborate on
          <strong>${escapeHtml(payload.businessName)}</strong> as
          <span style="display:inline-block;padding:2px 9px;border-radius:6px;background:#EAF5FD;color:#1F86CC;font-weight:700;">${escapeHtml(roleLabel)}</span>.
        </p>
        <div style="margin: 22px 0;">
          <a href="${escapeHtml(payload.acceptUrl)}" style="display:inline-block;padding:12px 22px;background:#E0771A;color:#FFFFFF;text-decoration:none;font-weight:700;border-radius:8px;font-size:14px;">
            Accept Invitation
          </a>
        </div>
        <div style="background:#FFFBF3; border:1px solid #E8DFCF; border-radius:8px; padding:12px 14px; font-size:12px; color:#3E5368; line-height:1.6;">
          <strong>How to join:</strong><br/>
          1. Click the button above or open <a href="${escapeHtml(payload.acceptUrl)}" style="color:#1F86CC;">the invitation link</a>.<br/>
          2. Sign in or register using <strong>${escapeHtml(payload.toEmail)}</strong>.<br/>
          3. Confirm to join <strong>${escapeHtml(payload.businessName)}</strong>.<br/><br/>
          <strong>Expires:</strong> ${escapeHtml(expiryDate)} (single-use invitation).
        </div>
      </div>
    </div>
  `.trim();

  return { subject, html, text };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Official Brevo Transactional Email API Provider (`BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME`).
 */
export class BrevoEmailProvider implements EmailProvider {
  public readonly name = 'brevo';

  constructor(
    private readonly apiKey = (process.env.BREVO_API_KEY || '').trim(),
    private readonly senderEmail = (process.env.BREVO_SENDER_EMAIL || '').trim(),
    private readonly senderName = (process.env.BREVO_SENDER_NAME || 'Bazaar-Guru').trim()
  ) {}

  public isConfigured(): boolean {
    return Boolean(this.apiKey && this.senderEmail);
  }

  public async sendInvitationEmail(payload: InvitationEmailPayload): Promise<EmailDeliveryResult> {
    const { subject, html, text } = renderInvitationEmailTemplate(payload);
    return this.sendEmail({
      toEmail: payload.toEmail,
      recipientName: payload.recipientName,
      subject,
      html,
      text,
    });
  }

  public async sendEmail(payload: RawEmailPayload): Promise<EmailDeliveryResult> {
    if (!this.isConfigured()) {
      return {
        ok: false,
        configured: false,
        provider: this.name,
        error:
          'Brevo email delivery is not configured on this server. Set BREVO_API_KEY and BREVO_SENDER_EMAIL.',
        retryable: false,
      };
    }

    try {
      const response = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'api-key': this.apiKey,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          sender: {
            name: this.senderName || 'Bazaar-Guru',
            email: this.senderEmail,
          },
          to: [
            {
              email: payload.toEmail,
              ...(payload.recipientName ? { name: payload.recipientName } : {}),
            },
          ],
          subject: payload.subject,
          htmlContent: payload.html,
          textContent: payload.text,
        }),
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const retryable = response.status === 429 || response.status >= 500;
        return {
          ok: false,
          configured: true,
          provider: this.name,
          error:
            data?.message ||
            data?.code ||
            `Brevo email service returned HTTP ${response.status}`,
          retryable,
        };
      }

      return {
        ok: true,
        configured: true,
        provider: this.name,
        messageId: data?.messageId ? String(data.messageId) : undefined,
      };
    } catch (err: any) {
      return {
        ok: false,
        configured: true,
        provider: this.name,
        error: err?.message || 'Network failure contacting Brevo email service.',
        retryable: true,
      };
    }
  }
}

/**
 * Legacy Resend HTTP Email Provider kept for backward compatibility if BREVO_API_KEY is absent.
 */
export class ResendEmailProvider implements EmailProvider {
  public readonly name = 'resend';

  constructor(
    private readonly apiKey = (process.env.RESEND_API_KEY || '').trim(),
    private readonly fromAddress = (process.env.EMAIL_FROM || '').trim()
  ) {}

  public isConfigured(): boolean {
    return Boolean(this.apiKey && this.fromAddress);
  }

  public async sendInvitationEmail(payload: InvitationEmailPayload): Promise<EmailDeliveryResult> {
    const { subject, html, text } = renderInvitationEmailTemplate(payload);
    return this.sendEmail({
      toEmail: payload.toEmail,
      recipientName: payload.recipientName,
      subject,
      html,
      text,
    });
  }

  public async sendEmail(payload: RawEmailPayload): Promise<EmailDeliveryResult> {
    if (!this.isConfigured()) {
      return {
        ok: false,
        configured: false,
        provider: this.name,
        error: 'Email delivery provider is not configured on the server.',
        retryable: false,
      };
    }

    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: this.fromAddress,
          to: [payload.toEmail],
          subject: payload.subject,
          html: payload.html,
          text: payload.text,
        }),
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const retryable = response.status === 429 || response.status >= 500;
        return {
          ok: false,
          configured: true,
          provider: this.name,
          error: data?.message || data?.error || `Email provider returned HTTP ${response.status}`,
          retryable,
        };
      }

      return {
        ok: true,
        configured: true,
        provider: this.name,
        messageId: data?.id ? String(data.id) : undefined,
      };
    } catch (err: any) {
      return {
        ok: false,
        configured: true,
        provider: this.name,
        error: err?.message || 'Network failure contacting email delivery provider.',
        retryable: true,
      };
    }
  }
}

/**
 * Unconfigured explicit-error fallback provider (NEVER pretends an email was sent).
 */
export class UnconfiguredEmailProvider implements EmailProvider {
  public readonly name = 'unconfigured';

  public isConfigured(): boolean {
    return false;
  }

  public async sendInvitationEmail(_payload: InvitationEmailPayload): Promise<EmailDeliveryResult> {
    return this.sendEmail({ toEmail: '', subject: '', html: '', text: '' });
  }

  public async sendEmail(_payload: RawEmailPayload): Promise<EmailDeliveryResult> {
    return {
      ok: false,
      configured: false,
      provider: this.name,
      error:
        'Email delivery is not configured on this server. Configure BREVO_API_KEY and BREVO_SENDER_EMAIL in server environment variables.',
      retryable: false,
    };
  }
}

export function getDefaultEmailProvider(): EmailProvider {
  const brevo = new BrevoEmailProvider();
  if (brevo.isConfigured()) return brevo;
  const resend = new ResendEmailProvider();
  if (resend.isConfigured()) return resend;
  return new UnconfiguredEmailProvider();
}
