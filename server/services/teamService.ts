import crypto from 'crypto';
import { getSupabaseAdmin } from '../lib/supabaseAdmin';
import { BusinessRole } from '../../src/types/workspace';
import { canManageRole, normalizeBusinessRole } from '../../src/services/auth/rbacService';
import {
  EmailDeliveryResult,
  EmailProvider,
  buildInvitationAcceptUrl,
  getDefaultEmailProvider,
  resolveAppBaseUrl,
} from './emailProvider';
import {
  PhoneOtpChallengeRecord,
  SmsDeliveryResult,
  SmsProvider,
  generateNumericOtp,
  getDefaultSmsProvider,
  hashOtpValue,
  maskEmail,
  maskPhone,
  normalizePhoneE164,
  timingSafeHashEquals,
} from './phoneOtpService';

export type InvitationMethod = 'email' | 'phone';
export type InvitationStatus = 'pending' | 'accepted' | 'expired' | 'revoked' | 'declined';
export type DeliveryStatus = 'pending' | 'sent' | 'delivery_failed' | 'skipped_unconfigured';

export interface BusinessInvitationRecord {
  id: string;
  businessId: string;
  businessName?: string;
  invitedBy: string;
  invitedByEmail?: string;
  invitedName?: string;
  invitedEmail?: string;
  invitedPhone?: string;
  invitationMethod: InvitationMethod;
  assignedRole: BusinessRole;
  tokenHash: string;
  status: InvitationStatus;
  deliveryStatus: DeliveryStatus;
  deliveryProvider?: string;
  deliveryError?: string;
  deliveryAttempts: number;
  lastSentAt?: string;
  expiresAt: string;
  acceptedAt?: string;
  acceptedBy?: string;
  revokedAt?: string;
  revokedBy?: string;
  declinedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface BusinessMemberRecord {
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

export interface PublicInvitationPreview {
  valid: boolean;
  status: InvitationStatus;
  businessName: string;
  assignedRole: BusinessRole;
  invitationMethod: InvitationMethod;
  maskedContact: string;
  expiresAt: string;
}

export type SanitizedInvitation = Omit<BusinessInvitationRecord, 'tokenHash'>;

export function sanitizeInvitation(inv: BusinessInvitationRecord): SanitizedInvitation {
  const { tokenHash: _stripped, ...rest } = inv;
  return rest;
}

export function generateSecureInvitationToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashInvitationToken(rawToken: string): string {
  return crypto.createHash('sha256').update(String(rawToken || '')).digest('hex');
}

export function getInvitationExpiryHours(): number {
  const raw = Number(process.env.INVITATION_EXPIRY_HOURS || 72);
  if (!Number.isFinite(raw) || raw < 1) return 72;
  return Math.min(Math.floor(raw), 720);
}

export class TeamServiceError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'TeamServiceError';
  }
}

export interface TeamStore {
  getBusinessSummary(businessId: string): Promise<{ id: string; name: string; ownerId: string } | null>;
  listMembers(businessId: string): Promise<BusinessMemberRecord[]>;
  getMemberById(businessId: string, memberId: string): Promise<BusinessMemberRecord | null>;
  updateMemberRole(
    businessId: string,
    memberId: string,
    newRole: BusinessRole,
    actorId: string
  ): Promise<BusinessMemberRecord>;
  revokeMember(businessId: string, memberId: string, actorId: string): Promise<BusinessMemberRecord>;

  listInvitations(businessId: string): Promise<BusinessInvitationRecord[]>;
  getInvitationById(businessId: string, invitationId: string): Promise<BusinessInvitationRecord | null>;
  getInvitationByTokenHash(tokenHash: string): Promise<BusinessInvitationRecord | null>;
  findPendingDuplicate(
    businessId: string,
    method: InvitationMethod,
    target: string
  ): Promise<BusinessInvitationRecord | null>;
  createInvitation(input: {
    businessId: string;
    invitedBy: string;
    invitedName?: string;
    invitedEmail?: string;
    invitedPhone?: string;
    invitationMethod: InvitationMethod;
    assignedRole: BusinessRole;
    tokenHash: string;
    expiresAt: string;
  }): Promise<BusinessInvitationRecord>;
  updateInvitationDelivery(
    invitationId: string,
    update: {
      deliveryStatus: DeliveryStatus;
      deliveryProvider?: string;
      deliveryError?: string | null;
      deliveryAttempts: number;
      lastSentAt?: string;
    }
  ): Promise<BusinessInvitationRecord>;
  rotateInvitationToken(
    invitationId: string,
    newTokenHash: string,
    newExpiresAt: string
  ): Promise<BusinessInvitationRecord>;
  markInvitationStatus(
    invitationId: string,
    status: InvitationStatus,
    extra?: { revokedBy?: string }
  ): Promise<BusinessInvitationRecord>;

  acceptInvitationAtomically(params: {
    tokenHash: string;
    userId: string;
    userEmail?: string;
    verifiedPhone?: string;
  }): Promise<{ businessId: string; assignedRole: BusinessRole; invitationId: string }>;

  // Phone OTP persistence
  createPhoneChallenge(challenge: Omit<PhoneOtpChallengeRecord, 'id' | 'createdAt'>): Promise<PhoneOtpChallengeRecord>;
  listRecentPhoneChallenges(invitationId: string, sinceIso: string): Promise<PhoneOtpChallengeRecord[]>;
  getLatestActivePhoneChallenge(invitationId: string): Promise<PhoneOtpChallengeRecord | null>;
  updatePhoneChallenge(
    challengeId: string,
    patch: Partial<Pick<PhoneOtpChallengeRecord, 'attempts' | 'consumedAt' | 'verifiedBy' | 'verifiedAt'>>
  ): Promise<void>;
  hasVerifiedPhoneChallenge(invitationId: string, userId: string, phoneE164: string): Promise<boolean>;

  recordAuditEvent(input: {
    businessId: string;
    userId: string;
    action: string;
    entityType: string;
    entityId: string;
    details?: Record<string, any>;
  }): Promise<void>;
}

/**
 * Production Supabase PostgreSQL TeamStore.
 */
export class SupabaseTeamStore implements TeamStore {
  public async getBusinessSummary(businessId: string) {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('businesses')
      .select('id, name, trade_name, owner_id')
      .eq('id', businessId)
      .maybeSingle();
    if (error) throw new TeamServiceError(500, 'DB_ERROR', error.message);
    if (!data) return null;
    return {
      id: String(data.id),
      name: String(data.trade_name || data.name || 'Business Workspace'),
      ownerId: String(data.owner_id),
    };
  }

  public async listMembers(businessId: string): Promise<BusinessMemberRecord[]> {
    const admin = getSupabaseAdmin();
    const { data: rows, error } = await admin
      .from('business_members')
      .select('id, business_id, user_id, role, is_active, invited_by, revoked_at, revoked_by, created_at, updated_at')
      .eq('business_id', businessId)
      .order('created_at', { ascending: true });

    if (error) throw new TeamServiceError(500, 'DB_ERROR', error.message);

    const userIds = Array.from(new Set((rows || []).map((r: any) => String(r.user_id))));
    const profileMap = new Map<string, { name?: string; email?: string; phone?: string }>();
    if (userIds.length > 0) {
      const { data: profs } = await admin
        .from('profiles')
        .select('id, name, email, phone')
        .in('id', userIds);
      for (const p of profs || []) {
        profileMap.set(String(p.id), { name: p.name, email: p.email, phone: p.phone });
      }
    }

    return (rows || []).map((r: any) => {
      const prof = profileMap.get(String(r.user_id));
      return {
        id: String(r.id),
        businessId: String(r.business_id),
        userId: String(r.user_id),
        name: prof?.name,
        email: prof?.email,
        phone: prof?.phone,
        role: normalizeBusinessRole(r.role) || 'viewer',
        isActive: Boolean(r.is_active) && !r.revoked_at,
        invitedBy: r.invited_by || undefined,
        revokedAt: r.revoked_at || undefined,
        revokedBy: r.revoked_by || undefined,
        createdAt: r.created_at,
        updatedAt: r.updated_at || undefined,
      };
    });
  }

  public async getMemberById(businessId: string, memberId: string): Promise<BusinessMemberRecord | null> {
    const members = await this.listMembers(businessId);
    return members.find((m) => m.id === memberId) || null;
  }

  public async updateMemberRole(
    businessId: string,
    memberId: string,
    newRole: BusinessRole,
    _actorId: string
  ): Promise<BusinessMemberRecord> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('business_members')
      .update({ role: newRole, updated_at: new Date().toISOString() })
      .eq('id', memberId)
      .eq('business_id', businessId)
      .select('id')
      .maybeSingle();

    if (error) {
      if (error.message.includes('LAST_OWNER_PROTECTED')) {
        throw new TeamServiceError(409, 'LAST_OWNER_PROTECTED', 'Business cannot be left without an active owner.');
      }
      throw new TeamServiceError(500, 'DB_ERROR', error.message);
    }
    if (!data) throw new TeamServiceError(404, 'MEMBER_NOT_FOUND', 'Team member not found in this business.');
    const updated = await this.getMemberById(businessId, memberId);
    if (!updated) throw new TeamServiceError(404, 'MEMBER_NOT_FOUND', 'Team member not found.');
    return updated;
  }

  public async revokeMember(
    businessId: string,
    memberId: string,
    actorId: string
  ): Promise<BusinessMemberRecord> {
    const admin = getSupabaseAdmin();
    const now = new Date().toISOString();
    const { data, error } = await admin
      .from('business_members')
      .update({
        is_active: false,
        revoked_at: now,
        revoked_by: actorId,
        updated_at: now,
      })
      .eq('id', memberId)
      .eq('business_id', businessId)
      .select('id, user_id')
      .maybeSingle();

    if (error) {
      if (error.message.includes('LAST_OWNER_PROTECTED')) {
        throw new TeamServiceError(409, 'LAST_OWNER_PROTECTED', 'Business cannot be left without an active owner.');
      }
      throw new TeamServiceError(500, 'DB_ERROR', error.message);
    }
    if (!data) throw new TeamServiceError(404, 'MEMBER_NOT_FOUND', 'Team member not found in this business.');

    // Immediately clear profiles.active_business_id if pointing to revoked business
    await admin
      .from('profiles')
      .update({ active_business_id: null, updated_at: now })
      .eq('id', data.user_id)
      .eq('active_business_id', businessId);

    const updated = await this.getMemberById(businessId, memberId);
    if (!updated) throw new TeamServiceError(404, 'MEMBER_NOT_FOUND', 'Member not found.');
    return updated;
  }

  private mapInv(row: any): BusinessInvitationRecord {
    return {
      id: String(row.id),
      businessId: String(row.business_id),
      businessName: row.businesses?.trade_name || row.businesses?.name || undefined,
      invitedBy: String(row.invited_by),
      invitedName: row.invited_name || undefined,
      invitedEmail: row.invited_email || undefined,
      invitedPhone: row.invited_phone || undefined,
      invitationMethod: row.invitation_method,
      assignedRole: normalizeBusinessRole(row.assigned_role) || 'viewer',
      tokenHash: String(row.token_hash),
      status: row.status,
      deliveryStatus: row.delivery_status || 'pending',
      deliveryProvider: row.delivery_provider || undefined,
      deliveryError: row.delivery_error || undefined,
      deliveryAttempts: Number(row.delivery_attempts || 0),
      lastSentAt: row.last_sent_at || undefined,
      expiresAt: row.expires_at,
      acceptedAt: row.accepted_at || undefined,
      acceptedBy: row.accepted_by || undefined,
      revokedAt: row.revoked_at || undefined,
      revokedBy: row.revoked_by || undefined,
      declinedAt: row.declined_at || undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  public async listInvitations(businessId: string): Promise<BusinessInvitationRecord[]> {
    const admin = getSupabaseAdmin();
    // Auto-expire past-due pending invitations lazily
    await admin
      .from('business_invitations')
      .update({ status: 'expired', updated_at: new Date().toISOString() })
      .eq('business_id', businessId)
      .eq('status', 'pending')
      .lte('expires_at', new Date().toISOString());

    const { data, error } = await admin
      .from('business_invitations')
      .select('*')
      .eq('business_id', businessId)
      .order('created_at', { ascending: false });

    if (error) throw new TeamServiceError(500, 'DB_ERROR', error.message);
    return (data || []).map((r: any) => this.mapInv(r));
  }

  public async getInvitationById(businessId: string, invitationId: string): Promise<BusinessInvitationRecord | null> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('business_invitations')
      .select('*')
      .eq('id', invitationId)
      .eq('business_id', businessId)
      .maybeSingle();
    if (error) throw new TeamServiceError(500, 'DB_ERROR', error.message);
    return data ? this.mapInv(data) : null;
  }

  public async getInvitationByTokenHash(tokenHash: string): Promise<BusinessInvitationRecord | null> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('business_invitations')
      .select('*, businesses(name, trade_name)')
      .eq('token_hash', tokenHash)
      .maybeSingle();
    if (error) throw new TeamServiceError(500, 'DB_ERROR', error.message);
    return data ? this.mapInv(data) : null;
  }

  public async findPendingDuplicate(
    businessId: string,
    method: InvitationMethod,
    target: string
  ): Promise<BusinessInvitationRecord | null> {
    const existing = await this.listInvitations(businessId);
    const now = Date.now();
    return (
      existing.find((inv) => {
        if (inv.status !== 'pending') return false;
        if (new Date(inv.expiresAt).getTime() <= now) return false;
        if (method === 'email') return inv.invitedEmail?.toLowerCase() === target.toLowerCase();
        return inv.invitedPhone === target;
      }) || null
    );
  }

  public async createInvitation(input: {
    businessId: string;
    invitedBy: string;
    invitedName?: string;
    invitedEmail?: string;
    invitedPhone?: string;
    invitationMethod: InvitationMethod;
    assignedRole: BusinessRole;
    tokenHash: string;
    expiresAt: string;
  }): Promise<BusinessInvitationRecord> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('business_invitations')
      .insert({
        business_id: input.businessId,
        invited_by: input.invitedBy,
        invited_name: input.invitedName || null,
        invited_email: input.invitedEmail || null,
        invited_phone: input.invitedPhone || null,
        invitation_method: input.invitationMethod,
        assigned_role: input.assignedRole,
        token_hash: input.tokenHash,
        status: 'pending',
        delivery_status: 'pending',
        expires_at: input.expiresAt,
      })
      .select('*')
      .single();

    if (error || !data) {
      if (error?.code === '23505') {
        throw new TeamServiceError(409, 'DUPLICATE_PENDING_INVITATION', 'A pending invitation already exists for this contact.');
      }
      throw new TeamServiceError(500, 'DB_ERROR', error?.message || 'Failed to create invitation.');
    }
    return this.mapInv(data);
  }

  public async updateInvitationDelivery(
    invitationId: string,
    update: {
      deliveryStatus: DeliveryStatus;
      deliveryProvider?: string;
      deliveryError?: string | null;
      deliveryAttempts: number;
      lastSentAt?: string;
    }
  ): Promise<BusinessInvitationRecord> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('business_invitations')
      .update({
        delivery_status: update.deliveryStatus,
        delivery_provider: update.deliveryProvider || null,
        delivery_error: update.deliveryError || null,
        delivery_attempts: update.deliveryAttempts,
        last_sent_at: update.lastSentAt || null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', invitationId)
      .select('*')
      .single();
    if (error || !data) throw new TeamServiceError(500, 'DB_ERROR', error?.message || 'Failed to update delivery status.');
    return this.mapInv(data);
  }

  public async rotateInvitationToken(
    invitationId: string,
    newTokenHash: string,
    newExpiresAt: string
  ): Promise<BusinessInvitationRecord> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('business_invitations')
      .update({
        token_hash: newTokenHash,
        expires_at: newExpiresAt,
        status: 'pending',
        updated_at: new Date().toISOString(),
      })
      .eq('id', invitationId)
      .select('*')
      .single();
    if (error || !data) throw new TeamServiceError(500, 'DB_ERROR', error?.message || 'Failed to rotate invitation token.');
    return this.mapInv(data);
  }

  public async markInvitationStatus(
    invitationId: string,
    status: InvitationStatus,
    extra?: { revokedBy?: string }
  ): Promise<BusinessInvitationRecord> {
    const admin = getSupabaseAdmin();
    const now = new Date().toISOString();
    const patch: Record<string, any> = { status, updated_at: now };
    if (status === 'revoked') {
      patch.revoked_at = now;
      patch.revoked_by = extra?.revokedBy || null;
    } else if (status === 'declined') {
      patch.declined_at = now;
    }
    const { data, error } = await admin
      .from('business_invitations')
      .update(patch)
      .eq('id', invitationId)
      .select('*')
      .single();
    if (error || !data) throw new TeamServiceError(500, 'DB_ERROR', error?.message || 'Failed to update invitation status.');
    return this.mapInv(data);
  }

  public async acceptInvitationAtomically(params: {
    tokenHash: string;
    userId: string;
    userEmail?: string;
    verifiedPhone?: string;
  }) {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.rpc('accept_business_invitation_atomic', {
      p_token_hash: params.tokenHash,
      p_user_id: params.userId,
      p_user_email: params.userEmail || null,
      p_verified_phone: params.verifiedPhone || null,
    });

    if (error) {
      const msg = error.message || '';
      if (msg.includes('INVITATION_NOT_FOUND')) throw new TeamServiceError(404, 'INVITATION_NOT_FOUND', 'Invitation not found.');
      if (msg.includes('INVITATION_ALREADY_ACCEPTED')) throw new TeamServiceError(409, 'INVITATION_ALREADY_ACCEPTED', 'This invitation has already been accepted.');
      if (msg.includes('INVITATION_REVOKED')) throw new TeamServiceError(410, 'INVITATION_REVOKED', 'This invitation has been revoked.');
      if (msg.includes('INVITATION_DECLINED')) throw new TeamServiceError(410, 'INVITATION_DECLINED', 'This invitation was declined.');
      if (msg.includes('INVITATION_EXPIRED')) throw new TeamServiceError(410, 'INVITATION_EXPIRED', 'This invitation has expired.');
      if (msg.includes('IDENTITY_EMAIL_MISMATCH')) throw new TeamServiceError(403, 'IDENTITY_EMAIL_MISMATCH', 'Signed-in email does not match the invited email address.');
      if (msg.includes('IDENTITY_PHONE_MISMATCH')) throw new TeamServiceError(403, 'IDENTITY_PHONE_MISMATCH', 'Verified phone number does not match the invited phone number.');
      throw new TeamServiceError(500, 'ACCEPT_FAILED', msg || 'Failed to accept invitation.');
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (!row) throw new TeamServiceError(500, 'ACCEPT_FAILED', 'Empty acceptance result.');
    return {
      businessId: String(row.business_id),
      assignedRole: normalizeBusinessRole(row.assigned_role) || 'viewer',
      invitationId: String(row.invitation_id),
    };
  }

  public async createPhoneChallenge(
    challenge: Omit<PhoneOtpChallengeRecord, 'id' | 'createdAt'>
  ): Promise<PhoneOtpChallengeRecord> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('phone_otp_challenges')
      .insert({
        invitation_id: challenge.invitationId,
        phone_e164: challenge.phoneE164,
        otp_hash: challenge.otpHash,
        otp_salt: challenge.otpSalt,
        expires_at: challenge.expiresAt,
        attempts: challenge.attempts,
        max_attempts: challenge.maxAttempts,
      })
      .select('*')
      .single();
    if (error || !data) throw new TeamServiceError(500, 'OTP_CREATE_FAILED', error?.message || 'Failed to store OTP challenge.');
    return {
      id: String(data.id),
      invitationId: String(data.invitation_id),
      phoneE164: String(data.phone_e164),
      otpHash: String(data.otp_hash),
      otpSalt: String(data.otp_salt),
      expiresAt: data.expires_at,
      attempts: Number(data.attempts || 0),
      maxAttempts: Number(data.max_attempts || 5),
      consumedAt: data.consumed_at,
      verifiedBy: data.verified_by,
      verifiedAt: data.verified_at,
      createdAt: data.created_at,
    };
  }

  public async listRecentPhoneChallenges(invitationId: string, sinceIso: string): Promise<PhoneOtpChallengeRecord[]> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('phone_otp_challenges')
      .select('*')
      .eq('invitation_id', invitationId)
      .gte('created_at', sinceIso)
      .order('created_at', { ascending: false });
    if (error) throw new TeamServiceError(500, 'DB_ERROR', error.message);
    return (data || []).map((d: any) => ({
      id: String(d.id),
      invitationId: String(d.invitation_id),
      phoneE164: String(d.phone_e164),
      otpHash: String(d.otp_hash),
      otpSalt: String(d.otp_salt),
      expiresAt: d.expires_at,
      attempts: Number(d.attempts || 0),
      maxAttempts: Number(d.max_attempts || 5),
      consumedAt: d.consumed_at,
      verifiedBy: d.verified_by,
      verifiedAt: d.verified_at,
      createdAt: d.created_at,
    }));
  }

  public async getLatestActivePhoneChallenge(invitationId: string): Promise<PhoneOtpChallengeRecord | null> {
    const list = await this.listRecentPhoneChallenges(invitationId, new Date(Date.now() - 24 * 3600 * 1000).toISOString());
    return list.find((c) => !c.consumedAt) || null;
  }

  public async updatePhoneChallenge(
    challengeId: string,
    patch: Partial<Pick<PhoneOtpChallengeRecord, 'attempts' | 'consumedAt' | 'verifiedBy' | 'verifiedAt'>>
  ): Promise<void> {
    const admin = getSupabaseAdmin();
    const dbPatch: Record<string, any> = {};
    if (patch.attempts !== undefined) dbPatch.attempts = patch.attempts;
    if (patch.consumedAt !== undefined) dbPatch.consumed_at = patch.consumedAt;
    if (patch.verifiedBy !== undefined) dbPatch.verified_by = patch.verifiedBy;
    if (patch.verifiedAt !== undefined) dbPatch.verified_at = patch.verifiedAt;
    const { error } = await admin.from('phone_otp_challenges').update(dbPatch).eq('id', challengeId);
    if (error) throw new TeamServiceError(500, 'DB_ERROR', error.message);
  }

  public async hasVerifiedPhoneChallenge(invitationId: string, userId: string, phoneE164: string): Promise<boolean> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('phone_otp_challenges')
      .select('id, verified_at, expires_at')
      .eq('invitation_id', invitationId)
      .eq('verified_by', userId)
      .eq('phone_e164', phoneE164)
      .not('verified_at', 'is', null)
      .order('verified_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error || !data) return false;
    return true;
  }

  public async recordAuditEvent(input: {
    businessId: string;
    userId: string;
    action: string;
    entityType: string;
    entityId: string;
    details?: Record<string, any>;
  }): Promise<void> {
    try {
      const admin = getSupabaseAdmin();
      await admin.from('audit_events').insert({
        id: `audit_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        business_id: input.businessId,
        user_id: input.userId,
        action: input.action,
        entity_type: input.entityType,
        entity_id: input.entityId,
        details: input.details || {},
        timestamp: new Date().toISOString(),
      });
    } catch {
      // Audit best-effort during schema migration rollout; Phase 4 enforces full transactional audit log
    }
  }
}

/**
 * Core Team & Invitation Workflow Domain Service.
 */
export class TeamService {
  constructor(
    private readonly store: TeamStore = new SupabaseTeamStore(),
    private readonly emailProvider: EmailProvider = getDefaultEmailProvider(),
    private readonly smsProvider: SmsProvider = getDefaultSmsProvider(),
    private readonly otpCooldownMs = 30_000,
    private readonly maxOtpSendsPerWindow = 5
  ) {}

  public async getTeamOverview(businessId: string, actorRole: BusinessRole) {
    const [members, invitations] = await Promise.all([
      this.store.listMembers(businessId),
      this.store.listInvitations(businessId),
    ]);
    const assignableRoles: BusinessRole[] = (
      [
        'admin',
        'accountant',
        'sales_manager',
        'sales_staff',
        'purchase_manager',
        'inventory_manager',
        'cashier',
        'viewer',
      ] as BusinessRole[]
    ).filter((r) => canManageRole(actorRole, r, false));

    return {
      members,
      invitations: invitations.map(sanitizeInvitation),
      assignableRoles,
    };
  }

  public async createAndSendInvitation(params: {
    businessId: string;
    actorUserId: string;
    actorEmail?: string;
    actorRole: BusinessRole;
    invitedName?: string;
    invitationMethod: InvitationMethod;
    invitedEmail?: string;
    invitedPhone?: string;
    assignedRole: BusinessRole;
    requestOrigin?: string;
  }): Promise<{
    invitation: SanitizedInvitation;
    delivery: EmailDeliveryResult | SmsDeliveryResult;
  }> {
    const canonicalRole = normalizeBusinessRole(params.assignedRole);
    if (!canonicalRole || canonicalRole === 'owner') {
      throw new TeamServiceError(400, 'INVALID_ASSIGNED_ROLE', 'Invitations cannot grant owner role or unrecognized roles.');
    }
    if (!canManageRole(params.actorRole, canonicalRole, false)) {
      throw new TeamServiceError(
        403,
        'ROLE_ASSIGNMENT_FORBIDDEN',
        `Role '${params.actorRole}' is not authorized to assign role '${canonicalRole}'.`
      );
    }

    const business = await this.store.getBusinessSummary(params.businessId);
    if (!business) {
      throw new TeamServiceError(404, 'BUSINESS_NOT_FOUND', 'Target business not found.');
    }

    let cleanEmail: string | undefined;
    let cleanPhone: string | undefined;

    if (params.invitationMethod === 'email') {
      const e = String(params.invitedEmail || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) {
        throw new TeamServiceError(400, 'INVALID_EMAIL', 'A valid recipient email address is required.');
      }
      if (params.actorEmail && e === params.actorEmail.trim().toLowerCase()) {
        throw new TeamServiceError(400, 'SELF_INVITE_FORBIDDEN', 'You cannot invite your own email address.');
      }
      cleanEmail = e;
    } else if (params.invitationMethod === 'phone') {
      const normalized = normalizePhoneE164(params.invitedPhone || '');
      if (!normalized) {
        throw new TeamServiceError(400, 'INVALID_PHONE', 'A valid phone number (E.164 or 10-digit Indian mobile) is required.');
      }
      cleanPhone = normalized;
    } else {
      throw new TeamServiceError(400, 'INVALID_METHOD', 'Invitation method must be email or phone.');
    }

    const duplicate = await this.store.findPendingDuplicate(
      params.businessId,
      params.invitationMethod,
      (cleanEmail || cleanPhone)!
    );
    if (duplicate) {
      throw new TeamServiceError(
        409,
        'DUPLICATE_PENDING_INVITATION',
        'A pending invitation already exists for this recipient. Use Resend or Revoke instead.'
      );
    }

    const rawToken = generateSecureInvitationToken();
    const tokenHash = hashInvitationToken(rawToken);
    const expiresAt = new Date(Date.now() + getInvitationExpiryHours() * 3600 * 1000).toISOString();

    const created = await this.store.createInvitation({
      businessId: params.businessId,
      invitedBy: params.actorUserId,
      invitedName: params.invitedName?.trim() || undefined,
      invitedEmail: cleanEmail,
      invitedPhone: cleanPhone,
      invitationMethod: params.invitationMethod,
      assignedRole: canonicalRole,
      tokenHash,
      expiresAt,
    });

    const baseUrl = resolveAppBaseUrl(params.requestOrigin);
    const acceptUrl = buildInvitationAcceptUrl(rawToken, baseUrl);
    const delivery = await this.dispatchInvitationNotification(
      created,
      business.name,
      params.actorEmail || 'Workspace Administrator',
      acceptUrl
    );

    const updated = await this.store.updateInvitationDelivery(created.id, {
      deliveryStatus: delivery.ok
        ? 'sent'
        : delivery.configured
        ? 'delivery_failed'
        : 'skipped_unconfigured',
      deliveryProvider: delivery.provider,
      deliveryError: delivery.error || null,
      deliveryAttempts: 1,
      lastSentAt: delivery.ok ? new Date().toISOString() : undefined,
    });

    await this.store.recordAuditEvent({
      businessId: params.businessId,
      userId: params.actorUserId,
      action: 'INVITATION_CREATED',
      entityType: 'business_invitation',
      entityId: updated.id,
      details: {
        method: updated.invitationMethod,
        assignedRole: updated.assignedRole,
        deliveryStatus: updated.deliveryStatus,
      },
    });

    return {
      invitation: sanitizeInvitation(updated),
      delivery,
    };
  }

  private async dispatchInvitationNotification(
    invitation: BusinessInvitationRecord,
    businessName: string,
    inviterIdentity: string,
    acceptUrl: string
  ): Promise<EmailDeliveryResult | SmsDeliveryResult> {
    if (invitation.invitationMethod === 'email' && invitation.invitedEmail) {
      return this.emailProvider.sendInvitationEmail({
        toEmail: invitation.invitedEmail,
        recipientName: invitation.invitedName,
        businessName,
        inviterIdentity,
        assignedRole: invitation.assignedRole,
        acceptUrl,
        expiresAt: invitation.expiresAt,
      });
    }

    if (invitation.invitationMethod === 'phone' && invitation.invitedPhone) {
      return this.smsProvider.sendOtpSms(
        invitation.invitedPhone,
        `Bazaar-Guru: ${inviterIdentity} invited you to join ${businessName} (${invitation.assignedRole}). Open ${acceptUrl} to verify your phone & join.`
      );
    }

    return {
      ok: false,
      configured: false,
      provider: 'none',
      error: 'Invalid invitation delivery target.',
    };
  }

  public async resendInvitation(params: {
    businessId: string;
    invitationId: string;
    actorUserId: string;
    actorEmail?: string;
    requestOrigin?: string;
  }) {
    const existing = await this.store.getInvitationById(params.businessId, params.invitationId);
    if (!existing) {
      throw new TeamServiceError(404, 'INVITATION_NOT_FOUND', 'Invitation not found.');
    }
    if (existing.status === 'accepted' || existing.status === 'revoked' || existing.status === 'declined') {
      throw new TeamServiceError(
        409,
        'INVITATION_FINALIZED',
        `Cannot resend invitation in '${existing.status}' state.`
      );
    }

    const business = await this.store.getBusinessSummary(params.businessId);
    if (!business) {
      throw new TeamServiceError(404, 'BUSINESS_NOT_FOUND', 'Business not found.');
    }

    // Rotate token so previously sent links become invalid immediately
    const newRawToken = generateSecureInvitationToken();
    const newTokenHash = hashInvitationToken(newRawToken);
    const newExpiresAt = new Date(Date.now() + getInvitationExpiryHours() * 3600 * 1000).toISOString();

    const rotated = await this.store.rotateInvitationToken(existing.id, newTokenHash, newExpiresAt);
    const baseUrl = resolveAppBaseUrl(params.requestOrigin);
    const acceptUrl = buildInvitationAcceptUrl(newRawToken, baseUrl);
    const delivery = await this.dispatchInvitationNotification(
      rotated,
      business.name,
      params.actorEmail || 'Workspace Administrator',
      acceptUrl
    );

    const updated = await this.store.updateInvitationDelivery(rotated.id, {
      deliveryStatus: delivery.ok
        ? 'sent'
        : delivery.configured
        ? 'delivery_failed'
        : 'skipped_unconfigured',
      deliveryProvider: delivery.provider,
      deliveryError: delivery.error || null,
      deliveryAttempts: (existing.deliveryAttempts || 0) + 1,
      lastSentAt: delivery.ok ? new Date().toISOString() : existing.lastSentAt,
    });

    await this.store.recordAuditEvent({
      businessId: params.businessId,
      userId: params.actorUserId,
      action: 'INVITATION_RESENT',
      entityType: 'business_invitation',
      entityId: updated.id,
      details: { deliveryStatus: updated.deliveryStatus, attempts: updated.deliveryAttempts },
    });

    return { invitation: sanitizeInvitation(updated), delivery };
  }

  public async revokeInvitation(businessId: string, invitationId: string, actorUserId: string) {
    const existing = await this.store.getInvitationById(businessId, invitationId);
    if (!existing) {
      throw new TeamServiceError(404, 'INVITATION_NOT_FOUND', 'Invitation not found.');
    }
    if (existing.status === 'accepted') {
      throw new TeamServiceError(409, 'INVITATION_ALREADY_ACCEPTED', 'Accepted invitations cannot be revoked; revoke the member directly.');
    }
    if (existing.status === 'revoked') {
      return sanitizeInvitation(existing);
    }

    const updated = await this.store.markInvitationStatus(existing.id, 'revoked', { revokedBy: actorUserId });
    await this.store.recordAuditEvent({
      businessId,
      userId: actorUserId,
      action: 'INVITATION_REVOKED',
      entityType: 'business_invitation',
      entityId: updated.id,
    });
    return sanitizeInvitation(updated);
  }

  public async previewByRawToken(rawToken: string): Promise<PublicInvitationPreview> {
    if (!rawToken || rawToken.length < 16) {
      throw new TeamServiceError(404, 'INVITATION_NOT_FOUND', 'Invitation link is invalid.');
    }
    const tokenHash = hashInvitationToken(rawToken);
    let inv = await this.store.getInvitationByTokenHash(tokenHash);
    if (!inv) {
      throw new TeamServiceError(404, 'INVITATION_NOT_FOUND', 'Invitation not found or invalidated.');
    }

    if (inv.status === 'pending' && new Date(inv.expiresAt).getTime() <= Date.now()) {
      inv = await this.store.markInvitationStatus(inv.id, 'expired');
    }

    const business = await this.store.getBusinessSummary(inv.businessId);
    if (!business) {
      throw new TeamServiceError(404, 'BUSINESS_NOT_FOUND', 'Associated business no longer exists.');
    }

    return {
      valid: inv.status === 'pending',
      status: inv.status,
      businessName: business.name,
      assignedRole: inv.assignedRole,
      invitationMethod: inv.invitationMethod,
      maskedContact:
        inv.invitationMethod === 'email' && inv.invitedEmail
          ? maskEmail(inv.invitedEmail)
          : inv.invitedPhone
          ? maskPhone(inv.invitedPhone)
          : '***',
      expiresAt: inv.expiresAt,
    };
  }

  public async sendPhoneOtpForInvitation(rawToken: string) {
    const tokenHash = hashInvitationToken(rawToken);
    let inv = await this.store.getInvitationByTokenHash(tokenHash);
    if (!inv) throw new TeamServiceError(404, 'INVITATION_NOT_FOUND', 'Invitation not found.');

    if (inv.status === 'pending' && new Date(inv.expiresAt).getTime() <= Date.now()) {
      inv = await this.store.markInvitationStatus(inv.id, 'expired');
    }
    if (inv.status !== 'pending') {
      throw new TeamServiceError(410, `INVITATION_${inv.status.toUpperCase()}`, `Invitation is ${inv.status}.`);
    }
    if (inv.invitationMethod !== 'phone' || !inv.invitedPhone) {
      throw new TeamServiceError(400, 'NOT_PHONE_INVITATION', 'This invitation uses email verification, not phone OTP.');
    }

    if (!this.smsProvider.isConfigured()) {
      throw new TeamServiceError(
        503,
        'SMS_PROVIDER_NOT_CONFIGURED',
        'SMS OTP delivery is not configured on this server. Configure TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_FROM_NUMBER.'
      );
    }

    const sinceWindow = new Date(Date.now() - 15 * 60 * 1000).toISOString();
    const recent = await this.store.listRecentPhoneChallenges(inv.id, sinceWindow);
    if (recent.length >= this.maxOtpSendsPerWindow) {
      throw new TeamServiceError(429, 'OTP_RATE_LIMITED', 'Too many OTP requests. Please try again later.');
    }
    if (recent.length > 0 && this.otpCooldownMs > 0) {
      const latestMs = new Date(recent[0].createdAt).getTime();
      if (Date.now() - latestMs < this.otpCooldownMs) {
        throw new TeamServiceError(429, 'OTP_COOLDOWN', 'Please wait before requesting another verification code.');
      }
    }

    const otp = generateNumericOtp();
    const salt = crypto.randomBytes(16).toString('hex');
    const otpHash = hashOtpValue(otp, salt, inv.id);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    const business = await this.store.getBusinessSummary(inv.businessId);
    const smsResult = await this.smsProvider.sendOtpSms(
      inv.invitedPhone,
      `Your Bazaar-Guru verification code to join ${business?.name || 'workspace'} is ${otp}. Valid for 10 minutes.`
    );

    if (!smsResult.ok) {
      throw new TeamServiceError(
        smsResult.configured ? 502 : 503,
        smsResult.configured ? 'SMS_DELIVERY_FAILED' : 'SMS_PROVIDER_NOT_CONFIGURED',
        smsResult.error || 'Failed to send verification SMS.'
      );
    }

    await this.store.createPhoneChallenge({
      invitationId: inv.id,
      phoneE164: inv.invitedPhone,
      otpHash,
      otpSalt: salt,
      expiresAt,
      attempts: 0,
      maxAttempts: 5,
    });

    return {
      sent: true,
      maskedPhone: maskPhone(inv.invitedPhone),
      expiresAt,
    };
  }

  public async verifyPhoneOtpForInvitation(rawToken: string, otpCode: string, userId: string) {
    const cleanOtp = String(otpCode || '').trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      throw new TeamServiceError(400, 'INVALID_OTP_FORMAT', 'Verification code must be a 6-digit number.');
    }

    const tokenHash = hashInvitationToken(rawToken);
    const inv = await this.store.getInvitationByTokenHash(tokenHash);
    if (!inv || inv.invitationMethod !== 'phone' || !inv.invitedPhone) {
      throw new TeamServiceError(404, 'INVITATION_NOT_FOUND', 'Phone invitation not found.');
    }
    if (inv.status !== 'pending' || new Date(inv.expiresAt).getTime() <= Date.now()) {
      throw new TeamServiceError(410, 'INVITATION_UNAVAILABLE', 'Invitation is expired or no longer pending.');
    }

    const challenge = await this.store.getLatestActivePhoneChallenge(inv.id);
    if (!challenge || challenge.consumedAt) {
      throw new TeamServiceError(400, 'OTP_NOT_FOUND', 'No active OTP challenge found. Request a new code.');
    }
    if (new Date(challenge.expiresAt).getTime() <= Date.now()) {
      throw new TeamServiceError(410, 'OTP_EXPIRED', 'Verification code has expired. Request a new code.');
    }
    if (challenge.attempts >= challenge.maxAttempts) {
      throw new TeamServiceError(429, 'OTP_LOCKED', 'Maximum verification attempts exceeded. Request a new code.');
    }

    const candidateHash = hashOtpValue(cleanOtp, challenge.otpSalt, inv.id);
    if (!timingSafeHashEquals(candidateHash, challenge.otpHash)) {
      await this.store.updatePhoneChallenge(challenge.id, { attempts: challenge.attempts + 1 });
      throw new TeamServiceError(400, 'OTP_INVALID', 'Incorrect verification code.');
    }

    const now = new Date().toISOString();
    await this.store.updatePhoneChallenge(challenge.id, {
      attempts: challenge.attempts + 1,
      consumedAt: now,
      verifiedBy: userId,
      verifiedAt: now,
    });

    return {
      verified: true,
      phoneE164: challenge.phoneE164,
    };
  }

  public async acceptInvitation(params: {
    rawToken: string;
    userId: string;
    userEmail?: string;
    userPhone?: string;
  }) {
    const tokenHash = hashInvitationToken(params.rawToken);
    const inv = await this.store.getInvitationByTokenHash(tokenHash);
    if (!inv) {
      throw new TeamServiceError(404, 'INVITATION_NOT_FOUND', 'Invitation not found.');
    }

    const business = await this.store.getBusinessSummary(inv.businessId);
    if (!business) {
      throw new TeamServiceError(404, 'BUSINESS_NOT_FOUND', 'Invited business no longer exists.');
    }

    let verifiedPhone: string | undefined;
    if (inv.invitationMethod === 'phone') {
      if (!inv.invitedPhone) {
        throw new TeamServiceError(400, 'INVALID_PHONE_INVITATION', 'Invalid phone invitation configuration.');
      }
      const otpVerified = await this.store.hasVerifiedPhoneChallenge(inv.id, params.userId, inv.invitedPhone);
      const userNormalizedPhone = params.userPhone ? normalizePhoneE164(params.userPhone) : null;
      const authPhoneMatched = Boolean(userNormalizedPhone && userNormalizedPhone === inv.invitedPhone);
      if (!otpVerified && !authPhoneMatched) {
        throw new TeamServiceError(
          403,
          'PHONE_VERIFICATION_REQUIRED',
          'You must verify control of the invited phone number via OTP before accepting.'
        );
      }
      verifiedPhone = inv.invitedPhone;
    }

    const accepted = await this.store.acceptInvitationAtomically({
      tokenHash,
      userId: params.userId,
      userEmail: params.userEmail,
      verifiedPhone,
    });

    await this.store.recordAuditEvent({
      businessId: accepted.businessId,
      userId: params.userId,
      action: 'INVITATION_ACCEPTED',
      entityType: 'business_invitation',
      entityId: accepted.invitationId,
      details: { assignedRole: accepted.assignedRole },
    });

    return {
      businessId: accepted.businessId,
      businessName: business.name,
      role: accepted.assignedRole,
    };
  }

  public async declineInvitation(rawToken: string, actorUserId?: string) {
    const tokenHash = hashInvitationToken(rawToken);
    const inv = await this.store.getInvitationByTokenHash(tokenHash);
    if (!inv) {
      throw new TeamServiceError(404, 'INVITATION_NOT_FOUND', 'Invitation not found.');
    }
    if (inv.status !== 'pending') {
      throw new TeamServiceError(409, 'INVITATION_NOT_PENDING', `Invitation is already ${inv.status}.`);
    }
    const updated = await this.store.markInvitationStatus(inv.id, 'declined');
    if (actorUserId) {
      await this.store.recordAuditEvent({
        businessId: inv.businessId,
        userId: actorUserId,
        action: 'INVITATION_DECLINED',
        entityType: 'business_invitation',
        entityId: inv.id,
      });
    }
    return sanitizeInvitation(updated);
  }

  public async changeMemberRole(params: {
    businessId: string;
    memberId: string;
    newRole: BusinessRole;
    actorUserId: string;
    actorRole: BusinessRole;
  }): Promise<BusinessMemberRecord> {
    const targetRole = normalizeBusinessRole(params.newRole);
    if (!targetRole || targetRole === 'owner') {
      throw new TeamServiceError(400, 'INVALID_TARGET_ROLE', 'Cannot assign owner or unrecognized roles via member role update.');
    }

    const target = await this.store.getMemberById(params.businessId, params.memberId);
    if (!target) {
      throw new TeamServiceError(404, 'MEMBER_NOT_FOUND', 'Member not found in this business.');
    }

    const isSelf = target.userId === params.actorUserId;
    if (isSelf) {
      throw new TeamServiceError(403, 'SELF_ROLE_CHANGE_FORBIDDEN', 'You cannot modify or promote your own role.');
    }

    if (!canManageRole(params.actorRole, target.role, false)) {
      throw new TeamServiceError(
        403,
        'MEMBER_MANAGEMENT_FORBIDDEN',
        `Role '${params.actorRole}' cannot modify a member with role '${target.role}'.`
      );
    }
    if (!canManageRole(params.actorRole, targetRole, false)) {
      throw new TeamServiceError(
        403,
        'ROLE_ASSIGNMENT_FORBIDDEN',
        `Role '${params.actorRole}' cannot assign role '${targetRole}'.`
      );
    }

    // Explicit last-owner guard (also enforced at DB trigger)
    if (target.role === 'owner' && target.isActive) {
      const members = await this.store.listMembers(params.businessId);
      const otherOwners = members.filter((m) => m.id !== target.id && m.role === 'owner' && m.isActive);
      if (otherOwners.length === 0) {
        throw new TeamServiceError(409, 'LAST_OWNER_PROTECTED', 'Business cannot be left without an active owner.');
      }
    }

    const updated = await this.store.updateMemberRole(params.businessId, params.memberId, targetRole, params.actorUserId);
    await this.store.recordAuditEvent({
      businessId: params.businessId,
      userId: params.actorUserId,
      action: 'MEMBER_ROLE_CHANGED',
      entityType: 'business_member',
      entityId: target.id,
      details: { targetUserId: target.userId, fromRole: target.role, toRole: targetRole },
    });
    return updated;
  }

  public async revokeMembership(params: {
    businessId: string;
    memberId: string;
    actorUserId: string;
    actorRole: BusinessRole;
  }): Promise<BusinessMemberRecord> {
    const target = await this.store.getMemberById(params.businessId, params.memberId);
    if (!target) {
      throw new TeamServiceError(404, 'MEMBER_NOT_FOUND', 'Member not found in this business.');
    }

    if (target.userId === params.actorUserId && target.role === 'owner') {
      throw new TeamServiceError(403, 'SELF_OWNER_REVOKE_FORBIDDEN', 'Owners cannot revoke their own owner access via member removal.');
    }
    if (target.userId === params.actorUserId) {
      throw new TeamServiceError(403, 'SELF_REVOKE_FORBIDDEN', 'Users cannot revoke themselves through administrative member removal.');
    }

    if (!canManageRole(params.actorRole, target.role, false)) {
      throw new TeamServiceError(
        403,
        'MEMBER_REVOKE_FORBIDDEN',
        `Role '${params.actorRole}' is not permitted to revoke a member with role '${target.role}'.`
      );
    }

    if (target.role === 'owner' && target.isActive) {
      const members = await this.store.listMembers(params.businessId);
      const otherOwners = members.filter((m) => m.id !== target.id && m.role === 'owner' && m.isActive);
      if (otherOwners.length === 0) {
        throw new TeamServiceError(409, 'LAST_OWNER_PROTECTED', 'The last active owner cannot be removed.');
      }
    }

    const revoked = await this.store.revokeMember(params.businessId, params.memberId, params.actorUserId);
    await this.store.recordAuditEvent({
      businessId: params.businessId,
      userId: params.actorUserId,
      action: 'MEMBER_REVOKED',
      entityType: 'business_member',
      entityId: target.id,
      details: { targetUserId: target.userId, previousRole: target.role },
    });
    return revoked;
  }
}
