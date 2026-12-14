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
}

/**
 * Resolves configurable public application base URL without hardcoding localhost in production.
 */
export function resolveAppBaseUrl(requestOrigin?: string): string {
  const configured = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (configured) return configured;
  if (requestOrigin && /^https?:\/\//i.test(requestOrigin)) {
    return requestOrigin.replace(/\/+$/, '');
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

  const subject = `Invitation to join ${payload.businessName} on Bazaar-Guru (${roleLabel})`;

  const text = [
    greeting,
    '',
    `${payload.inviterIdentity} has invited you to collaborate on "${payload.businessName}" in Bazaar-Guru as "${roleLabel}".`,
    '',
    `Accept your invitation using this single-use link:`,
    payload.acceptUrl,
    '',
    `This invitation expires at: ${expiryDate}.`,
    `Note: You must sign in or register using ${payload.toEmail} to accept this invitation.`,
    '',
    'If you did not expect this invitation, you can safely ignore or decline it.',
  ].join('\n');

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; background: #FFFBF3; border: 1px solid #E8DFCF; border-radius: 12px; color: #12263A;">
      <h2 style="margin: 0 0 12px; color: #12263A;">Join ${escapeHtml(payload.businessName)} on Bazaar-Guru</h2>
      <p style="font-size: 14px; line-height: 1.5; color: #3E5368;">${escapeHtml(greeting)}</p>
      <p style="font-size: 14px; line-height: 1.5; color: #12263A;">
        <strong>${escapeHtml(payload.inviterIdentity)}</strong> invited you to collaborate on
        <strong>${escapeHtml(payload.businessName)}</strong> with the role
        <span style="display:inline-block;padding:2px 8px;border-radius:6px;background:#EAF5FD;color:#1F86CC;font-weight:700;">${escapeHtml(roleLabel)}</span>.
      </p>
      <div style="margin: 24px 0;">
        <a href="${escapeHtml(payload.acceptUrl)}" style="display:inline-block;padding:12px 20px;background:#E0771A;color:#FFFFFF;text-decoration:none;font-weight:600;border-radius:8px;font-size:14px;">
          Accept Invitation
        </a>
      </div>
      <p style="font-size: 12px; color: #3E5368; line-height: 1.5;">
        Sign in or create an account using <strong>${escapeHtml(payload.toEmail)}</strong> to join.<br/>
        Expires: <strong>${escapeHtml(expiryDate)}</strong> (single-use link).
      </p>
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
 * Production Resend HTTP Email Provider (`RESEND_API_KEY` + `EMAIL_FROM`).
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
    if (!this.isConfigured()) {
      return {
        ok: false,
        configured: false,
        provider: this.name,
        error: 'Email delivery provider is not configured. Set RESEND_API_KEY and EMAIL_FROM on the server.',
        retryable: false,
      };
    }

    const { subject, html, text } = renderInvitationEmailTemplate(payload);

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
          subject,
          html,
          text,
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
    return {
      ok: false,
      configured: false,
      provider: this.name,
      error:
        'Email invitation delivery is not configured on this server. Configure RESEND_API_KEY and EMAIL_FROM in environment variables.',
      retryable: false,
    };
  }
}

export function getDefaultEmailProvider(): EmailProvider {
  const resend = new ResendEmailProvider();
  if (resend.isConfigured()) return resend;
  return new UnconfiguredEmailProvider();
}
