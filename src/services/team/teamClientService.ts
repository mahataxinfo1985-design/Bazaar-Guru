import { supabase } from '../../lib/supabase';
import { getCachedBusinessId } from '../../lib/db';
import { BusinessRole } from '../../types/workspace';

export interface UserBusinessSummaryClient {
  businessId: string;
  name: string;
  tradeName?: string;
  gstin?: string;
  state?: string;
  role: BusinessRole;
  isOwner: boolean;
  isActiveContext: boolean;
}

export interface TeamMemberDTO {
  id: string;
  businessId: string;
  userId: string;
  name?: string;
  email?: string;
  phone?: string;
  role: BusinessRole;
  isActive: boolean;
  invitedBy?: string;
  revokedAt?: string;
  revokedBy?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface BusinessInvitationDTO {
  id: string;
  businessId: string;
  invitedBy: string;
  invitedName?: string;
  invitedEmail?: string;
  invitedPhone?: string;
  invitationMethod: 'email' | 'phone';
  assignedRole: BusinessRole;
  status: 'pending' | 'accepted' | 'expired' | 'revoked' | 'declined';
  deliveryStatus: 'pending' | 'sent' | 'delivery_failed' | 'skipped_unconfigured';
  deliveryProvider?: string;
  deliveryError?: string;
  deliveryAttempts: number;
  lastSentAt?: string;
  expiresAt: string;
  acceptedAt?: string;
  acceptedBy?: string;
  revokedAt?: string;
  declinedAt?: string;
  createdAt: string;
}

export interface DeliveryOutcomeDTO {
  ok: boolean;
  configured: boolean;
  provider: string;
  messageId?: string;
  error?: string;
  retryable?: boolean;
}

export interface TeamOverviewResponse {
  members: TeamMemberDTO[];
  invitations: BusinessInvitationDTO[];
  assignableRoles: BusinessRole[];
}

export interface PublicInvitationPreviewDTO {
  valid: boolean;
  status: 'pending' | 'accepted' | 'expired' | 'revoked' | 'declined';
  businessName: string;
  assignedRole: BusinessRole;
  invitationMethod: 'email' | 'phone';
  maskedContact: string;
  expiresAt: string;
}

async function getAuthHeaders(businessIdOverride?: string): Promise<Record<string, string>> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) {
    throw new Error('Authentication session is missing or expired.');
  }
  const bizId = businessIdOverride || getCachedBusinessId(session.user?.id);
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${session.access_token}`,
    ...(bizId ? { 'x-business-id': bizId } : {}),
  };
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json?.error || `Request failed with HTTP ${res.status}`);
  }
  return json as T;
}

// ---------------------------------------------------------------------------
// Phase 2: Multi-Business Directory & Switching
// ---------------------------------------------------------------------------

export async function listUserBusinesses(): Promise<UserBusinessSummaryClient[]> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/businesses', { headers });
  const data = await parseJsonOrThrow<{ businesses: UserBusinessSummaryClient[] }>(res);
  return data.businesses || [];
}

export async function createUserBusiness(name: string): Promise<UserBusinessSummaryClient> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/businesses', {
    method: 'POST',
    headers,
    body: JSON.stringify({ name }),
  });
  const data = await parseJsonOrThrow<{ business: UserBusinessSummaryClient }>(res);
  return data.business;
}

export async function switchUserBusiness(businessId: string): Promise<UserBusinessSummaryClient> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/businesses/switch', {
    method: 'POST',
    headers,
    body: JSON.stringify({ businessId }),
  });
  const data = await parseJsonOrThrow<{ business: UserBusinessSummaryClient }>(res);
  return data.business;
}

// ---------------------------------------------------------------------------
// Phase 3: Team Members & Invitations
// ---------------------------------------------------------------------------

export async function fetchTeamOverview(businessId: string): Promise<TeamOverviewResponse> {
  const headers = await getAuthHeaders(businessId);
  const res = await fetch(`/api/businesses/${encodeURIComponent(businessId)}/team`, { headers });
  return parseJsonOrThrow<TeamOverviewResponse>(res);
}

export async function createBusinessInvitation(
  businessId: string,
  payload: {
    invitationMethod?: 'email';
    email: string;
    invitedName: string;
    assignedRole: BusinessRole;
  }
): Promise<{ invitation: BusinessInvitationDTO; delivery: DeliveryOutcomeDTO }> {
  const headers = await getAuthHeaders(businessId);
  const res = await fetch(`/api/businesses/${encodeURIComponent(businessId)}/invitations`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      ...payload,
      invitationMethod: 'email',
    }),
  });
  return parseJsonOrThrow<{ invitation: BusinessInvitationDTO; delivery: DeliveryOutcomeDTO }>(res);
}

export async function resendBusinessInvitation(
  businessId: string,
  invitationId: string
): Promise<{ invitation: BusinessInvitationDTO; delivery: DeliveryOutcomeDTO }> {
  const headers = await getAuthHeaders(businessId);
  const res = await fetch(
    `/api/businesses/${encodeURIComponent(businessId)}/invitations/${encodeURIComponent(invitationId)}/resend`,
    { method: 'POST', headers }
  );
  return parseJsonOrThrow<{ invitation: BusinessInvitationDTO; delivery: DeliveryOutcomeDTO }>(res);
}

export async function revokeBusinessInvitation(
  businessId: string,
  invitationId: string
): Promise<BusinessInvitationDTO> {
  const headers = await getAuthHeaders(businessId);
  const res = await fetch(
    `/api/businesses/${encodeURIComponent(businessId)}/invitations/${encodeURIComponent(invitationId)}`,
    { method: 'DELETE', headers }
  );
  const data = await parseJsonOrThrow<{ invitation: BusinessInvitationDTO }>(res);
  return data.invitation;
}

export async function changeTeamMemberRole(
  businessId: string,
  memberId: string,
  role: BusinessRole
): Promise<TeamMemberDTO> {
  const headers = await getAuthHeaders(businessId);
  const res = await fetch(
    `/api/businesses/${encodeURIComponent(businessId)}/members/${encodeURIComponent(memberId)}/role`,
    {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ role }),
    }
  );
  const data = await parseJsonOrThrow<{ member: TeamMemberDTO }>(res);
  return data.member;
}

export async function revokeTeamMemberAccess(
  businessId: string,
  memberId: string
): Promise<TeamMemberDTO> {
  const headers = await getAuthHeaders(businessId);
  const res = await fetch(
    `/api/businesses/${encodeURIComponent(businessId)}/members/${encodeURIComponent(memberId)}`,
    { method: 'DELETE', headers }
  );
  const data = await parseJsonOrThrow<{ member: TeamMemberDTO }>(res);
  return data.member;
}

// ---------------------------------------------------------------------------
// Phase 3: Recipient Acceptance & Phone OTP
// ---------------------------------------------------------------------------

export async function previewInvitationToken(rawToken: string): Promise<PublicInvitationPreviewDTO> {
  const res = await fetch(`/api/invitations/${encodeURIComponent(rawToken)}/preview`);
  return parseJsonOrThrow<PublicInvitationPreviewDTO>(res);
}

export async function sendInvitationPhoneOtp(rawToken: string): Promise<{ sent: boolean; maskedPhone: string; expiresAt: string }> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/invitations/${encodeURIComponent(rawToken)}/phone-otp/send`, {
    method: 'POST',
    headers,
  });
  return parseJsonOrThrow(res);
}

export async function verifyInvitationPhoneOtp(rawToken: string, code: string): Promise<{ verified: boolean; phoneE164: string }> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/invitations/${encodeURIComponent(rawToken)}/phone-otp/verify`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ code }),
  });
  return parseJsonOrThrow(res);
}

export async function acceptInvitationToken(
  rawToken: string
): Promise<{ success: boolean; businessId: string; businessName: string; role: BusinessRole }> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/invitations/${encodeURIComponent(rawToken)}/accept`, {
    method: 'POST',
    headers,
  });
  return parseJsonOrThrow(res);
}

export async function declineInvitationToken(rawToken: string): Promise<void> {
  const res = await fetch(`/api/invitations/${encodeURIComponent(rawToken)}/decline`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
  await parseJsonOrThrow(res);
}
