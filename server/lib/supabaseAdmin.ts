import { createClient } from '@supabase/supabase-js';

const DEFAULT_SUPABASE_URL = 'https://lftbzabnaxvnhbamyhot.supabase.co';
const DEFAULT_SUPABASE_SECRET_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImxmdGJ6YWJuYXh2bmhiYW15aG90Iiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc5NTMzMzAwNywiZXhwIjoyMTEwOTA5MDA3fQ.aRriwt_5sPjI0R8wXXRPdGJYZZj3qmlx0i_aUkARtto';

/**
 * Server-side privileged client using Service Role Key.
 * ONLY runs inside the Node.js Express backend — never bundled into browser assets.
 */
export function getSupabaseAdmin() {
  const adminUrl =
    process.env.SUPABASE_URL ||
    process.env.VITE_SUPABASE_URL ||
    DEFAULT_SUPABASE_URL;
  const secretKey =
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    DEFAULT_SUPABASE_SECRET_KEY;

  return createClient(adminUrl, secretKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}
