import { createClient } from '@supabase/supabase-js';

/**
 * Server-side privileged client using Service Role Key.
 * ONLY runs inside the Node.js Express backend — never bundled into browser assets.
 * Requires SUPABASE_URL (or VITE_SUPABASE_URL) and SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY) in environment.
 */
export function getSupabaseAdmin() {
  const adminUrl =
    process.env.SUPABASE_URL ||
    process.env.VITE_SUPABASE_URL;
  const secretKey =
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!adminUrl || !secretKey) {
    throw new Error(
      'Supabase server credentials (SUPABASE_URL and SUPABASE_SECRET_KEY) are not configured in environment.'
    );
  }

  return createClient(adminUrl, secretKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}
