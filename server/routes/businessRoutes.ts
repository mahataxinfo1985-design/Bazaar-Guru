import { Router } from 'express';
import {
  requireAuthentication,
  AuthenticatedRequest,
  TokenVerifier,
} from '../auth/authMiddleware';
import { getSupabaseAdmin } from '../lib/supabaseAdmin';
import { BusinessRole } from '../../src/types/workspace';
import { normalizeBusinessRole } from '../../src/services/auth/rbacService';

export interface UserBusinessSummary {
  businessId: string;
  name: string;
  tradeName?: string;
  gstin?: string;
  state?: string;
  role: BusinessRole;
  isOwner: boolean;
  isActiveContext: boolean;
}

export interface BusinessDirectoryStore {
  listUserBusinesses(userId: string): Promise<UserBusinessSummary[]>;
  createBusiness(userId: string, userEmail: string | undefined, name: string): Promise<UserBusinessSummary>;
  switchActiveBusiness(userId: string, businessId: string): Promise<UserBusinessSummary | null>;
  transferOwnership?(
    businessId: string,
    currentOwnerId: string,
    newOwnerUserId: string
  ): Promise<{ businessId: string; newOwnerUserId: string }>;
}

export class SupabaseBusinessStore implements BusinessDirectoryStore {
  public async listUserBusinesses(userId: string): Promise<UserBusinessSummary[]> {
    const admin = getSupabaseAdmin();
    const [{ data: profile }, { data: memberships, error: memErr }] = await Promise.all([
      admin.from('profiles').select('active_business_id').eq('id', userId).maybeSingle(),
      admin
        .from('business_members')
        .select('business_id, role, is_active, revoked_at')
        .eq('user_id', userId)
        .eq('is_active', true),
    ]);

    if (memErr) throw new Error(memErr.message);

    const activeRows = (memberships || []).filter((m: any) => m.is_active && !m.revoked_at);
    if (activeRows.length === 0) return [];

    const bizIds = activeRows.map((m: any) => m.business_id);
    const { data: businesses, error: bizErr } = await admin
      .from('businesses')
      .select('id, owner_id, name, trade_name, gstin, state')
      .in('id', bizIds);

    if (bizErr) throw new Error(bizErr.message);

    const bizMap = new Map<string, any>((businesses || []).map((b: any) => [String(b.id), b]));
    const activeCtxId = profile?.active_business_id ? String(profile.active_business_id) : null;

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

  public async createBusiness(
    userId: string,
    userEmail: string | undefined,
    name: string
  ): Promise<UserBusinessSummary> {
    const admin = getSupabaseAdmin();
    const { data: createdBiz, error: createErr } = await admin
      .from('businesses')
      .insert({
        owner_id: userId,
        name: name.trim(),
        trade_name: name.trim(),
        email: userEmail || null,
      })
      .select('id, owner_id, name, trade_name, gstin, state')
      .single();

    if (createErr || !createdBiz?.id) {
      throw new Error(createErr?.message || 'Failed to create business record.');
    }

    const { error: memErr } = await admin.from('business_members').insert({
      business_id: createdBiz.id,
      user_id: userId,
      role: 'owner',
      is_active: true,
    });
    if (memErr) {
      throw new Error(memErr.message);
    }

    await admin
      .from('profiles')
      .upsert(
        {
          id: userId,
          active_business_id: createdBiz.id,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'id' }
      );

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

  public async switchActiveBusiness(
    userId: string,
    businessId: string
  ): Promise<UserBusinessSummary | null> {
    const admin = getSupabaseAdmin();
    const { data: member, error: memErr } = await admin
      .from('business_members')
      .select('business_id, role, is_active, revoked_at')
      .eq('business_id', businessId)
      .eq('user_id', userId)
      .maybeSingle();

    if (memErr) throw new Error(memErr.message);
    if (!member || !member.is_active || member.revoked_at) return null;

    const role = normalizeBusinessRole(member.role);
    if (!role) return null;

    const { data: biz, error: bizErr } = await admin
      .from('businesses')
      .select('id, owner_id, name, trade_name, gstin, state')
      .eq('id', businessId)
      .maybeSingle();

    if (bizErr || !biz) return null;

    const { error: profErr } = await admin
      .from('profiles')
      .upsert(
        {
          id: userId,
          active_business_id: businessId,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'id' }
      );
    if (profErr) throw new Error(profErr.message);

    return {
      businessId: String(biz.id),
      name: String(biz.name || biz.trade_name || 'Business Workspace'),
      tradeName: biz.trade_name || undefined,
      gstin: biz.gstin || undefined,
      state: biz.state || undefined,
      role,
      isOwner: String(biz.owner_id) === userId || role === 'owner',
      isActiveContext: true,
    };
  }

  public async transferOwnership(
    businessId: string,
    currentOwnerId: string,
    newOwnerUserId: string
  ): Promise<{ businessId: string; newOwnerUserId: string }> {
    const admin = getSupabaseAdmin();
    const { data: biz, error: bizErr } = await admin
      .from('businesses')
      .select('id, owner_id')
      .eq('id', businessId)
      .maybeSingle();
    if (bizErr || !biz) throw new Error('BUSINESS_NOT_FOUND');
    if (String(biz.owner_id) !== currentOwnerId) {
      throw new Error('PERMISSION_DENIED: Only the current business owner can transfer ownership.');
    }
    const { data: targetMem, error: memErr } = await admin
      .from('business_members')
      .select('id, is_active, revoked_at')
      .eq('business_id', businessId)
      .eq('user_id', newOwnerUserId)
      .maybeSingle();
    if (memErr || !targetMem || !targetMem.is_active || targetMem.revoked_at) {
      throw new Error('TARGET_NOT_ACTIVE_MEMBER: New owner must already hold an active membership.');
    }

    await admin.from('businesses').update({ owner_id: newOwnerUserId }).eq('id', businessId);
    await admin
      .from('business_members')
      .update({ role: 'admin' })
      .eq('business_id', businessId)
      .eq('user_id', currentOwnerId);
    await admin
      .from('business_members')
      .update({ role: 'owner' })
      .eq('business_id', businessId)
      .eq('user_id', newOwnerUserId);

    return { businessId, newOwnerUserId };
  }
}

/**
 * Multi-business listing, intentional creation, and verified context switching routes.
 */
export function createBusinessRouter(options?: {
  tokenVerifier?: TokenVerifier;
  businessStore?: BusinessDirectoryStore;
}) {
  const router = Router();
  const requireAuthOnly = requireAuthentication(options?.tokenVerifier);
  const store = options?.businessStore || new SupabaseBusinessStore();

  // GET /api/businesses — list all businesses where user holds active membership
  router.get('/', requireAuthOnly, async (req: AuthenticatedRequest, res) => {
    try {
      const businesses = await store.listUserBusinesses(req.userId!);
      return res.status(200).json({ businesses });
    } catch (err: any) {
      return res.status(500).json({
        error: err?.message || 'Failed to list businesses.',
        code: 'BUSINESS_LIST_FAILED',
      });
    }
  });

  // POST /api/businesses — explicit user-initiated business creation
  router.post('/', requireAuthOnly, async (req: AuthenticatedRequest, res) => {
    try {
      const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      if (!rawName || rawName.length < 2 || rawName.length > 120) {
        return res.status(400).json({
          error: 'Business name must be between 2 and 120 characters.',
          code: 'INVALID_BUSINESS_NAME',
        });
      }
      const created = await store.createBusiness(req.userId!, req.userEmail, rawName);
      return res.status(201).json({ success: true, business: created });
    } catch (err: any) {
      return res.status(500).json({
        error: err?.message || 'Failed to create business workspace.',
        code: 'BUSINESS_CREATE_FAILED',
      });
    }
  });

  // POST /api/businesses/switch — switch profiles.active_business_id ONLY if user has active membership
  router.post('/switch', requireAuthOnly, async (req: AuthenticatedRequest, res) => {
    try {
      const targetId = typeof req.body?.businessId === 'string' ? req.body.businessId.trim() : '';
      if (!targetId) {
        return res.status(400).json({
          error: 'Target businessId is required.',
          code: 'MISSING_BUSINESS_ID',
        });
      }

      const switched = await store.switchActiveBusiness(req.userId!, targetId);
      if (!switched) {
        return res.status(403).json({
          error: 'Access denied: you do not hold an active membership for this business.',
          code: 'TENANT_FORBIDDEN',
        });
      }

      return res.status(200).json({ success: true, business: switched });
    } catch (err: any) {
      return res.status(500).json({
        error: err?.message || 'Failed to switch active business.',
        code: 'BUSINESS_SWITCH_FAILED',
      });
    }
  });

  // POST /api/businesses/:businessId/transfer-ownership — current owner transfers ownership to an active member
  router.post('/:businessId/transfer-ownership', requireAuthOnly, async (req: AuthenticatedRequest, res) => {
    try {
      const targetUserId = typeof req.body?.newOwnerUserId === 'string' ? req.body.newOwnerUserId.trim() : '';
      if (!targetUserId) {
        return res.status(400).json({
          error: 'newOwnerUserId is required.',
          code: 'MISSING_TARGET_USER',
        });
      }
      if (!store.transferOwnership) {
        return res.status(501).json({ error: 'Ownership transfer not supported on this store.', code: 'NOT_IMPLEMENTED' });
      }
      const outcome = await store.transferOwnership(req.params.businessId, req.userId!, targetUserId);
      return res.status(200).json({ success: true, ...outcome });
    } catch (err: any) {
      const msg = String(err?.message || 'Ownership transfer failed.');
      const status = msg.includes('PERMISSION_DENIED') ? 403 : msg.includes('TARGET_NOT_ACTIVE_MEMBER') ? 409 : 500;
      return res.status(status).json({ error: msg, code: 'OWNERSHIP_TRANSFER_FAILED' });
    }
  });

  return router;
}
