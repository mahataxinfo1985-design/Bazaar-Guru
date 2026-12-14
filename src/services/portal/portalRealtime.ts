import { supabase } from '../../lib/supabase';

/**
 * Business-scoped Supabase Realtime subscription helper for Phase 7.
 * Strictly scopes Postgres changes to `business_id = eq.<businessId>` and
 * always removes prior channels cleanly when switching businesses or signing out.
 */
export function subscribeToBusinessPortalUpdates(
  businessId: string,
  onChange: () => void
): () => void {
  if (!businessId) return () => {};

  const channelName = `portal-biz-${businessId}`;
  const channel = supabase
    .channel(channelName)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'document_requests', filter: `business_id=eq.${businessId}` },
      () => onChange()
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'client_documents', filter: `business_id=eq.${businessId}` },
      () => onChange()
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'portal_tasks', filter: `business_id=eq.${businessId}` },
      () => onChange()
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'portal_comments', filter: `business_id=eq.${businessId}` },
      () => onChange()
    )
    .subscribe();

  return () => {
    supabase.removeChannel(channel);
  };
}
