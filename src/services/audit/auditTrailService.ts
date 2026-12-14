import { BusinessAuditEvent } from '../../types/workspace';
import { idbGetAll, idbPut } from '../storage/idb';
import { supabase } from '../../lib/supabase';
import { getCachedBusinessId } from '../../lib/db';

/**
 * Logs an immutable audit event.
 * - Persists to IndexedDB cache for offline/unit-test parity.
 * - When an authenticated cloud session + active business exist, dispatches to
 *   `POST /api/audit-events` where the server overwrites `user_id` & `business_id` authoritatively.
 */
export async function logAuditEvent(
  event: Omit<BusinessAuditEvent, 'id' | 'timestamp'>
): Promise<BusinessAuditEvent> {
  const auditEvent: BusinessAuditEvent = {
    ...event,
    id: `audit_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    timestamp: new Date().toISOString()
  };

  await idbPut('audit_events', auditEvent);

  if (typeof window !== 'undefined') {
    logServerAuditEvent(event).catch(() => {
      // Non-blocking fallback when backend/schema is unavailable
    });
  }

  return auditEvent;
}

/**
 * Sends an append-only audit event to the authenticated Express backend.
 * The server rejects unauthenticated calls and ignores any client-forged userId.
 */
export async function logServerAuditEvent(
  event: Omit<BusinessAuditEvent, 'id' | 'timestamp'>
): Promise<boolean> {
  const { data: { session } } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
  const bizId = getCachedBusinessId(session?.user?.id) || event.businessId;
  if (!session?.access_token || !bizId) return false;

  const res = await fetch('/api/audit-events', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
      'x-business-id': bizId,
    },
    body: JSON.stringify({
      action: event.action,
      entityType: event.entityType,
      entityId: event.entityId,
      details: {
        userName: event.userName,
        entityNumber: event.entityNumber,
        beforeSnapshot: event.beforeSnapshot,
        afterSnapshot: event.afterSnapshot,
        diff: event.diff,
        reason: event.reason,
      },
    }),
  });
  return res.ok;
}

/**
 * Fetches authoritative audit trail from Postgres via Express (owner/admin/accountant only),
 * returning empty array if unauthenticated or unauthorized by role.
 */
export async function fetchServerAuditTrail(filter?: {
  entityType?: string;
  entityId?: string;
  limit?: number;
}): Promise<BusinessAuditEvent[]> {
  const { data: { session } } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
  const bizId = getCachedBusinessId(session?.user?.id);
  if (!session?.access_token || !bizId) return [];

  const params = new URLSearchParams();
  if (filter?.entityType) params.set('entityType', filter.entityType);
  if (filter?.entityId) params.set('entityId', filter.entityId);
  if (filter?.limit) params.set('limit', String(filter.limit));

  const res = await fetch(`/api/audit-events?${params.toString()}`, {
    headers: {
      Authorization: `Bearer ${session.access_token}`,
      'x-business-id': bizId,
    },
  });
  if (!res.ok) return [];
  const json = await res.json().catch(() => ({}));
  return (json.events || []).map((row: any) => ({
    id: row.id,
    businessId: row.business_id,
    timestamp: row.timestamp,
    userId: row.user_id,
    userName: row.details?.userName || row.user_id || 'Member',
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id,
    entityNumber: row.details?.entityNumber,
    beforeSnapshot: row.details?.beforeSnapshot,
    afterSnapshot: row.details?.afterSnapshot,
    diff: row.details?.diff,
    reason: row.details?.reason,
  }));
}

/**
 * Retrieves audit events with optional filtering by entity, user, or date range.
 */
export async function getAuditTrail(filter?: {
  entityType?: string;
  entityId?: string;
  userId?: string;
  startDate?: string;
  endDate?: string;
}): Promise<BusinessAuditEvent[]> {
  let events = await idbGetAll('audit_events');

  if (filter?.entityType) {
    events = events.filter(e => e.entityType === filter.entityType);
  }
  if (filter?.entityId) {
    events = events.filter(e => e.entityId === filter.entityId);
  }
  if (filter?.userId) {
    events = events.filter(e => e.userId === filter.userId);
  }
  if (filter?.startDate) {
    events = events.filter(e => e.timestamp >= filter.startDate!);
  }
  if (filter?.endDate) {
    events = events.filter(e => e.timestamp <= filter.endDate!);
  }

  return events.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
}
