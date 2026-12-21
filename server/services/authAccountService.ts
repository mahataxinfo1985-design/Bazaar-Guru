import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';
import { getSupabaseAdmin } from '../lib/supabaseAdmin';
import {
  EMAIL_REGEX,
  isEmailIdentifier,
  isValidUsername,
  normalizeAuthEmail,
  normalizeUsername,
} from '../../packages/validation/index';
import type { UserBusinessSummary } from '../routes/businessRoutes';
import { normalizeBusinessRole } from '../../src/services/auth/rbacService';

export class AuthAccountError extends Error {
  public readonly code: string;
  public readonly statusCode: number;
  public readonly details?: Record<string, any>;

  constructor(
    message: string,
    code: string,
    statusCode = 400,
    details?: Record<string, any>
  ) {
    super(message);
    this.name = 'AuthAccountError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export interface AuthSessionTokens {
  access_token: string;
  refresh_token: string;
  expires_at?: number;
  expires_in?: number;
  token_type?: string;
}

export interface PendingInviteSummary {
  id: string;
  businessId: string;
  businessName: string;
  assignedRole: string;
  expiresAt: string;
}

export interface EnsureWorkspaceResult {
  status: 'ready' | 'pending_invitation' | 'requires_selection';
  created: boolean;
  businesses: UserBusinessSummary[];
  activeBusinessId: string | null;
  role: string | null;
  pendingInvitations: PendingInviteSummary[];
  username?: string | null;
}

export interface AuthAccountStore {
  findProfileByUsername(username: string): Promise<{ id: string; email: string | null; username: string } | null>;
  findAuthEmailByUserId(userId: string): Promise<string | null>;
  isUsernameTaken(username: string, excludeUserId?: string): Promise<boolean>;
  signInWithPassword(
    email: string,
    password: string
  ): Promise<{ session: AuthSessionTokens; user: { id: string; email?: string | null } }>;
  getProfile(userId: string): Promise<{
    id: string;
    name?: string | null;
    email?: string | null;
    username?: string | null;
    activeBusinessId?: string | null;
  } | null>;
  upsertProfile(input: {
    id: string;
    name?: string | null;
    email?: string | null;
    username?: string | null;
    activeBusinessId?: string | null;
  }): Promise<void>;
  listUserMemberships(userId: string): Promise<UserBusinessSummary[]>;
  listPendingInvitationsForEmail(email: string): Promise<PendingInviteSummary[]>;
  hasPendingClientAccess(userId: string, email: string): Promise<boolean>;
  hasPendingInviteByRawToken?(rawToken: string): Promise<boolean>;
  createBusinessWithOwner(params: {
    userId: string;
    email?: string | null;
    businessName: string;
  }): Promise<UserBusinessSummary>;
  setActiveBusiness(userId: string, businessId: string): Promise<void>;
}

/**
 * In-memory AuthAccountStore used by automated unit and contract tests.
 * Never persists real secrets or plain-text user passwords on disk.
 */
export class InMemoryAuthAccountStore implements AuthAccountStore {
  public users = new Map<
    string,
    { id: string; email: string; password: string; emailConfirmed: boolean; fullName?: string }
  >();
  public profiles = new Map<
    string,
    { id: string; name?: string | null; email?: string | null; username?: string | null; activeBusinessId?: string | null }
  >();
  public memberships = new Map<string, UserBusinessSummary[]>();
  public pendingInvitations: Array<PendingInviteSummary & { invitedEmail: string; tokenHash?: string }> = [];
  public pendingClientAccessEmails = new Set<string>();
  private bizSeq = 1;

  public async findProfileByUsername(username: string) {
    const clean = normalizeUsername(username);
    for (const p of this.profiles.values()) {
      if (p.username && normalizeUsername(p.username) === clean) {
        return { id: p.id, email: p.email || null, username: p.username };
      }
    }
    return null;
  }

  public async findAuthEmailByUserId(userId: string): Promise<string | null> {
    const u = this.users.get(userId);
    return u ? normalizeAuthEmail(u.email) : null;
  }

  public async isUsernameTaken(username: string, excludeUserId?: string): Promise<boolean> {
    const clean = normalizeUsername(username);
    for (const p of this.profiles.values()) {
      if (p.id !== excludeUserId && p.username && normalizeUsername(p.username) === clean) {
        return true;
      }
    }
    return false;
  }

  public async signInWithPassword(email: string, password: string) {
    const clean = normalizeAuthEmail(email);
    const match = Array.from(this.users.values()).find((u) => normalizeAuthEmail(u.email) === clean);
    if (!match || match.password !== password) {
      throw new AuthAccountError('Invalid email or password.', 'INVALID_CREDENTIALS', 401);
    }
    if (!match.emailConfirmed) {
      throw new AuthAccountError(
        'Email address not confirmed. Please check your inbox or resend the verification email.',
        'EMAIL_NOT_CONFIRMED',
        403,
        { emailConfirmed: false, canResend: true }
      );
    }
    return {
      session: {
        access_token: `mock-access-${match.id}`,
        refresh_token: `mock-refresh-${match.id}`,
        expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        token_type: 'bearer',
      },
      user: { id: match.id, email: match.email },
    };
  }

  public async getProfile(userId: string) {
    return this.profiles.get(userId) || null;
  }

  public async upsertProfile(input: {
    id: string;
    name?: string | null;
    email?: string | null;
    username?: string | null;
    activeBusinessId?: string | null;
  }) {
    const existing = this.profiles.get(input.id);
    this.profiles.set(input.id, {
      id: input.id,
      name: input.name !== undefined ? input.name : existing?.name || 'Workspace User',
      email: input.email !== undefined ? input.email : existing?.email || null,
      username: input.username !== undefined ? input.username : existing?.username || null,
      activeBusinessId:
        input.activeBusinessId !== undefined ? input.activeBusinessId : existing?.activeBusinessId || null,
    });
  }

  public async listUserMemberships(userId: string): Promise<UserBusinessSummary[]> {
    return (this.memberships.get(userId) || []).map((m) => ({ ...m }));
  }

  public async listPendingInvitationsForEmail(email: string): Promise<PendingInviteSummary[]> {
    const clean = normalizeAuthEmail(email);
    const now = Date.now();
    return this.pendingInvitations
      .filter((i) => normalizeAuthEmail(i.invitedEmail) === clean && new Date(i.expiresAt).getTime() > now)
      .map(({ invitedEmail: _e, tokenHash: _t, ...rest }) => rest);
  }

  public async hasPendingClientAccess(_userId: string, email: string): Promise<boolean> {
    return this.pendingClientAccessEmails.has(normalizeAuthEmail(email));
  }

  public async hasPendingInviteByRawToken(rawToken: string): Promise<boolean> {
    const hash = crypto.createHash('sha256').update(String(rawToken || '').trim(), 'utf8').digest('hex');
    return this.pendingInvitations.some((i) => i.tokenHash === hash);
  }

  public async createBusinessWithOwner(params: {
    userId: string;
    email?: string | null;
    businessName: string;
  }): Promise<UserBusinessSummary> {
    const bizId = `biz-${this.bizSeq++}`;
    const summary: UserBusinessSummary = {
      businessId: bizId,
      name: params.businessName.trim() || 'My Business',
      role: 'owner',
      isOwner: true,
      isActiveContext: true,
    };
    const prev = this.memberships.get(params.userId) || [];
    this.memberships.set(
      params.userId,
      prev.map((m) => ({ ...m, isActiveContext: false })).concat([summary])
    );
    await this.upsertProfile({ id: params.userId, email: params.email || null, activeBusinessId: bizId });
    return summary;
  }

  public async setActiveBusiness(userId: string, businessId: string) {
    await this.upsertProfile({ id: userId, activeBusinessId: businessId });
    const prev = this.memberships.get(userId) || [];
    this.memberships.set(
      userId,
      prev.map((m) => ({ ...m, isActiveContext: m.businessId === businessId }))
    );
  }
}

export class SupabaseAuthAccountStore implements AuthAccountStore {
  private createPublicAuthClient() {
    const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
    const anonKey =
      process.env.SUPABASE_ANON_KEY ||
      process.env.VITE_SUPABASE_ANON_KEY ||
      process.env.VITE_SUPABASE_PUBLISHABLE_KEY;

    if (!url || !anonKey) {
      throw new AuthAccountError(
        'Public Supabase Auth configuration is unavailable on the server.',
        'AUTH_CONFIG_MISSING',
        500
      );
    }

    return createClient(url, anonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
  }

  public async findProfileByUsername(username: string) {
    const clean = normalizeUsername(username);
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('profiles')
      .select('id, email, username')
      .ilike('username', clean)
      .limit(1)
      .maybeSingle();

    if (error || !data?.id) return null;
    return {
      id: String(data.id),
      email: data.email ? normalizeAuthEmail(data.email) : null,
      username: String(data.username || clean),
    };
  }

  public async findAuthEmailByUserId(userId: string): Promise<string | null> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.auth.admin.getUserById(userId);
    if (error || !data?.user?.email) return null;
    return normalizeAuthEmail(data.user.email);
  }

  public async isUsernameTaken(username: string, excludeUserId?: string): Promise<boolean> {
    const clean = normalizeUsername(username);
    const admin = getSupabaseAdmin();
    let query = admin.from('profiles').select('id').ilike('username', clean).limit(1);
    if (excludeUserId) {
      query = query.neq('id', excludeUserId);
    }
    const { data, error } = await query.maybeSingle();
    if (error) {
      // If username column is not yet migrated in an older environment, never block registration
      return false;
    }
    return Boolean(data?.id);
  }

  public async signInWithPassword(email: string, password: string) {
    const client = this.createPublicAuthClient();
    const { data, error } = await client.auth.signInWithPassword({
      email: normalizeAuthEmail(email),
      password,
    });
    if (error || !data.session || !data.user) {
      const msg = String(error?.message || 'Invalid credentials.');
      if (/email not confirmed/i.test(msg)) {
        throw new AuthAccountError(
          'Email address not confirmed. Please check your inbox or resend the confirmation email.',
          'EMAIL_NOT_CONFIRMED',
          403,
          { emailConfirmed: false, canResend: true }
        );
      }
      throw new AuthAccountError('Invalid username or password.', 'INVALID_CREDENTIALS', 401);
    }
    return {
      session: {
        access_token: data.session.access_token,
        refresh_token: data.session.refresh_token,
        expires_at: data.session.expires_at,
        expires_in: data.session.expires_in,
        token_type: data.session.token_type,
      },
      user: {
        id: data.user.id,
        email: data.user.email,
      },
    };
  }

  public async getProfile(userId: string) {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('profiles')
      .select('id, name, email, username, active_business_id')
      .eq('id', userId)
      .maybeSingle();

    if (error) {
      // Fallback if username column isn't migrated yet
      const { data: legacy } = await admin
        .from('profiles')
        .select('id, name, email, active_business_id')
        .eq('id', userId)
        .maybeSingle();
      if (!legacy) return null;
      return {
        id: String(legacy.id),
        name: legacy.name || null,
        email: legacy.email || null,
        username: null,
        activeBusinessId: legacy.active_business_id ? String(legacy.active_business_id) : null,
      };
    }

    if (!data) return null;
    return {
      id: String(data.id),
      name: data.name || null,
      email: data.email || null,
      username: data.username || null,
      activeBusinessId: data.active_business_id ? String(data.active_business_id) : null,
    };
  }

  public async upsertProfile(input: {
    id: string;
    name?: string | null;
    email?: string | null;
    username?: string | null;
    activeBusinessId?: string | null;
  }) {
    const admin = getSupabaseAdmin();
    const payload: Record<string, any> = {
      id: input.id,
      updated_at: new Date().toISOString(),
    };
    if (input.name !== undefined) payload.name = input.name || 'Workspace User';
    if (input.email !== undefined) payload.email = input.email ? normalizeAuthEmail(input.email) : null;
    if (input.username !== undefined) payload.username = input.username ? normalizeUsername(input.username) : null;
    if (input.activeBusinessId !== undefined) payload.active_business_id = input.activeBusinessId;

    const { error } = await admin.from('profiles').upsert(payload, { onConflict: 'id' });
    if (error && 'username' in payload && /username/i.test(error.message || '')) {
      delete payload.username;
      await admin.from('profiles').upsert(payload, { onConflict: 'id' });
    } else if (error) {
      throw new AuthAccountError(error.message, 'PROFILE_SYNC_ERROR', 500);
    }
  }

  public async listUserMemberships(userId: string): Promise<UserBusinessSummary[]> {
    const admin = getSupabaseAdmin();
    const [{ data: prof }, { data: memberships, error: memErr }] = await Promise.all([
      admin.from('profiles').select('active_business_id').eq('id', userId).maybeSingle(),
      admin
        .from('business_members')
        .select('business_id, role, is_active, revoked_at')
        .eq('user_id', userId)
        .eq('is_active', true),
    ]);
    if (memErr) throw new AuthAccountError(memErr.message, 'MEMBERSHIP_QUERY_ERROR', 500);

    const activeRows = (memberships || []).filter((m: any) => m.is_active && !m.revoked_at);
    if (activeRows.length === 0) return [];

    const bizIds = activeRows.map((m: any) => m.business_id);
    const { data: businesses, error: bizErr } = await admin
      .from('businesses')
      .select('id, owner_id, name, trade_name, gstin, state')
      .in('id', bizIds);
    if (bizErr) throw new AuthAccountError(bizErr.message, 'BUSINESS_QUERY_ERROR', 500);

    const bizMap = new Map<string, any>((businesses || []).map((b: any) => [String(b.id), b]));
    const activeCtxId = prof?.active_business_id ? String(prof.active_business_id) : null;

    return activeRows
      .map((m: any) => {
        const biz = bizMap.get(String(m.business_id));
        const role = normalizeBusinessRole(m.role);
        if (!biz || !role) return null;
        return {
          businessId: String(biz.id),
          name: String(biz.name || biz.trade_name || 'Business Workspace'),
          tradeName: biz.trade_name || undefined,
          gstin: biz.gstin || undefined,
          state: biz.state || undefined,
          role,
          isOwner: String(biz.owner_id) === userId || role === 'owner',
          isActiveContext: activeCtxId === String(biz.id),
        } as UserBusinessSummary;
      })
      .filter((x: UserBusinessSummary | null): x is UserBusinessSummary => Boolean(x));
  }

  public async listPendingInvitationsForEmail(email: string): Promise<PendingInviteSummary[]> {
    const clean = normalizeAuthEmail(email);
    if (!clean) return [];
    const admin = getSupabaseAdmin();
    const nowIso = new Date().toISOString();
    const { data: invs, error } = await admin
      .from('business_invitations')
      .select('id, business_id, assigned_role, expires_at')
      .eq('invitation_method', 'email')
      .ilike('invited_email', clean)
      .eq('status', 'pending')
      .gt('expires_at', nowIso);

    if (error || !invs?.length) return [];
    const bizIds = Array.from(new Set(invs.map((i: any) => String(i.business_id))));
    const { data: bizRows } = await admin.from('businesses').select('id, name, trade_name').in('id', bizIds);
    const bizMap = new Map<string, string>(
      (bizRows || []).map((b: any) => [String(b.id), String(b.trade_name || b.name || 'Business Workspace')])
    );
    return invs.map((i: any) => ({
      id: String(i.id),
      businessId: String(i.business_id),
      businessName: bizMap.get(String(i.business_id)) || 'Business Workspace',
      assignedRole: String(i.assigned_role || 'viewer'),
      expiresAt: String(i.expires_at),
    }));
  }

  public async hasPendingClientAccess(userId: string, email: string): Promise<boolean> {
    const clean = normalizeAuthEmail(email);
    if (!clean) return false;
    const admin = getSupabaseAdmin();
    const { data } = await admin
      .from('client_business_access')
      .select('id')
      .ilike('client_email', clean)
      .in('access_status', ['active', 'pending'])
      .limit(1);
    if (data && data.length > 0) return true;
    const { data: byUser } = await admin
      .from('client_business_access')
      .select('id')
      .eq('user_id', userId)
      .in('access_status', ['active', 'pending'])
      .limit(1);
    return Boolean(byUser && byUser.length > 0);
  }

  public async hasPendingInviteByRawToken(rawToken: string): Promise<boolean> {
    const clean = String(rawToken || '').trim();
    if (!clean) return false;
    const tokenHash = crypto.createHash('sha256').update(clean, 'utf8').digest('hex');
    const admin = getSupabaseAdmin();
    const { data } = await admin
      .from('business_invitations')
      .select('id')
      .eq('token_hash', tokenHash)
      .eq('status', 'pending')
      .gt('expires_at', new Date().toISOString())
      .limit(1);
    return Boolean(data && data.length > 0);
  }

  public async createBusinessWithOwner(params: {
    userId: string;
    email?: string | null;
    businessName: string;
  }): Promise<UserBusinessSummary> {
    const admin = getSupabaseAdmin();
    const cleanName = params.businessName.trim() || 'My Business';
    const { data: createdBiz, error: createErr } = await admin
      .from('businesses')
      .insert({
        owner_id: params.userId,
        name: cleanName,
        trade_name: cleanName,
        email: params.email ? normalizeAuthEmail(params.email) : null,
      })
      .select('id, owner_id, name, trade_name, gstin, state')
      .single();

    if (createErr || !createdBiz?.id) {
      throw new AuthAccountError(createErr?.message || 'Failed to provision business.', 'BUSINESS_CREATE_ERROR', 500);
    }

    const { error: memErr } = await admin.from('business_members').insert({
      business_id: createdBiz.id,
      user_id: params.userId,
      role: 'owner',
      is_active: true,
    });
    if (memErr) {
      throw new AuthAccountError(memErr.message, 'MEMBERSHIP_CREATE_ERROR', 500);
    }

    await this.upsertProfile({
      id: params.userId,
      email: params.email || null,
      activeBusinessId: String(createdBiz.id),
    });

    return {
      businessId: String(createdBiz.id),
      name: String(createdBiz.name),
      tradeName: createdBiz.trade_name || undefined,
      gstin: createdBiz.gstin || undefined,
      state: createdBiz.state || undefined,
      role: 'owner',
      isOwner: true,
      isActiveContext: true,
    };
  }

  public async setActiveBusiness(userId: string, businessId: string) {
    await this.upsertProfile({ id: userId, activeBusinessId: businessId });
  }
}

export class AuthAccountService {
  private readonly store: AuthAccountStore;
  private readonly inflightEnsure = new Map<string, Promise<EnsureWorkspaceResult>>();

  constructor(store?: AuthAccountStore) {
    this.store = store || new SupabaseAuthAccountStore();
  }

  public async checkUsernameAvailability(rawUsername: string) {
    const normalized = normalizeUsername(rawUsername);
    if (!isValidUsername(normalized)) {
      return {
        username: normalized,
        valid: false,
        available: false,
        error: 'Username must be 3–32 characters using lowercase letters, numbers, dots, underscores, or hyphens.',
      };
    }
    const taken = await this.store.isUsernameTaken(normalized);
    return {
      username: normalized,
      valid: true,
      available: !taken,
    };
  }

  public async loginWithIdentifier(rawIdentifier: string, password: string) {
    const raw = String(rawIdentifier || '').trim();
    if (!raw || !password) {
      throw new AuthAccountError('Email/username and password are required.', 'MISSING_CREDENTIALS', 400);
    }

    let resolvedEmail: string;
    if (isEmailIdentifier(raw)) {
      resolvedEmail = normalizeAuthEmail(raw);
      if (!EMAIL_REGEX.test(resolvedEmail)) {
        throw new AuthAccountError('Please enter a valid email address.', 'INVALID_EMAIL', 400);
      }
    } else {
      const normalizedUser = normalizeUsername(raw);
      if (!isValidUsername(normalizedUser)) {
        // Return same generic 401 so invalid username syntax doesn't probe
        throw new AuthAccountError('Invalid username or password.', 'INVALID_CREDENTIALS', 401);
      }
      const profile = await this.store.findProfileByUsername(normalizedUser);
      if (!profile) {
        throw new AuthAccountError('Invalid username or password.', 'INVALID_CREDENTIALS', 401);
      }
      const fallbackEmail =
        profile.email || (await this.store.findAuthEmailByUserId(profile.id));
      if (!fallbackEmail) {
        throw new AuthAccountError('Invalid username or password.', 'INVALID_CREDENTIALS', 401);
      }
      resolvedEmail = normalizeAuthEmail(fallbackEmail);
    }

    return this.store.signInWithPassword(resolvedEmail, password);
  }

  /**
   * Race-safe, idempotent workspace provisioning guard executed after login/signup.
   * Deduplicates concurrent calls per userId, honors pending invitations/client access
   * (never creating a stray empty business for invited employees), and repairs missing
   * owner workspaces for regular signups when the DB trigger raced or lagged.
   */
  public async ensureWorkspace(params: {
    userId: string;
    userEmail?: string | null;
    fullName?: string | null;
    businessName?: string | null;
    username?: string | null;
    inviteToken?: string | null;
  }): Promise<EnsureWorkspaceResult> {
    const existingFlight = this.inflightEnsure.get(params.userId);
    if (existingFlight) {
      return existingFlight;
    }

    const job = this.executeEnsureWorkspace(params).finally(() => {
      this.inflightEnsure.delete(params.userId);
    });
    this.inflightEnsure.set(params.userId, job);
    return job;
  }

  private async executeEnsureWorkspace(params: {
    userId: string;
    userEmail?: string | null;
    fullName?: string | null;
    businessName?: string | null;
    username?: string | null;
    inviteToken?: string | null;
  }): Promise<EnsureWorkspaceResult> {
    const cleanEmail = params.userEmail ? normalizeAuthEmail(params.userEmail) : null;
    const profile = await this.store.getProfile(params.userId);

    // Sync optional valid unclaimed username & normalized email onto profile
    let resolvedUsername = profile?.username || null;
    const reqUsername = params.username ? normalizeUsername(params.username) : '';
    if (!resolvedUsername && reqUsername && isValidUsername(reqUsername)) {
      const taken = await this.store.isUsernameTaken(reqUsername, params.userId);
      if (!taken) {
        resolvedUsername = reqUsername;
      }
    }

    if (!profile || (cleanEmail && !profile.email) || (resolvedUsername && profile?.username !== resolvedUsername)) {
      await this.store.upsertProfile({
        id: params.userId,
        name: profile?.name || params.fullName || (cleanEmail ? cleanEmail.split('@')[0] : 'Workspace User'),
        email: cleanEmail || profile?.email || null,
        username: resolvedUsername,
        activeBusinessId: profile?.activeBusinessId,
      });
    }

    const memberships = await this.store.listUserMemberships(params.userId);
    if (memberships.length > 0) {
      const active =
        memberships.find((m) => m.isActiveContext) ||
        (memberships.length === 1 ? memberships[0] : null);

      if (active) {
        if (!active.isActiveContext) {
          await this.store.setActiveBusiness(params.userId, active.businessId);
          active.isActiveContext = true;
        }
        return {
          status: 'ready',
          created: false,
          businesses: memberships,
          activeBusinessId: active.businessId,
          role: active.role,
          pendingInvitations: cleanEmail
            ? await this.store.listPendingInvitationsForEmail(cleanEmail)
            : [],
          username: resolvedUsername,
        };
      }

      return {
        status: 'requires_selection',
        created: false,
        businesses: memberships,
        activeBusinessId: null,
        role: null,
        pendingInvitations: cleanEmail
          ? await this.store.listPendingInvitationsForEmail(cleanEmail)
          : [],
        username: resolvedUsername,
      };
    }

    // User currently has 0 active business memberships: check invitations & client portal grants FIRST!
    const pendingInvites = cleanEmail
      ? await this.store.listPendingInvitationsForEmail(cleanEmail)
      : [];
    const hasTokenInvite = params.inviteToken && this.store.hasPendingInviteByRawToken
      ? await this.store.hasPendingInviteByRawToken(params.inviteToken)
      : Boolean(params.inviteToken?.trim());
    const hasClientAccess = cleanEmail
      ? await this.store.hasPendingClientAccess(params.userId, cleanEmail)
      : false;

    if (pendingInvites.length > 0 || hasTokenInvite || hasClientAccess) {
      return {
        status: 'pending_invitation',
        created: false,
        businesses: [],
        activeBusinessId: null,
        role: null,
        pendingInvitations: pendingInvites,
        username: resolvedUsername,
      };
    }

    // Standalone new user without any workspace or invitation -> provision ONE owner business safely
    const fallbackName =
      params.businessName?.trim() ||
      params.fullName?.trim() ||
      (cleanEmail ? `${cleanEmail.split('@')[0]}'s Business` : 'My Business');

    const created = await this.store.createBusinessWithOwner({
      userId: params.userId,
      email: cleanEmail,
      businessName: fallbackName,
    });

    return {
      status: 'ready',
      created: true,
      businesses: [created],
      activeBusinessId: created.businessId,
      role: created.role,
      pendingInvitations: [],
      username: resolvedUsername,
    };
  }
}
