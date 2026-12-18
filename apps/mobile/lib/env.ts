export type MobileAppEnv = 'development' | 'staging' | 'production';

const DEV_DEFAULT_API_URL = 'https://bazaar-guru.onrender.com';
const DEV_DEFAULT_SUPABASE_URL = 'https://lftbzabnaxvnhbamyhot.supabase.co';
// Public publishable anon key (safe for client bundles; RLS enforces row isolation).
const DEV_DEFAULT_SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImxmdGJ6YWJuYXh2bmhiYW15aG90Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTUzMzMwMDcsImV4cCI6MjExMDkwOTAwN30.5UwIac8Qb9u1ZMUcj3Y0zzFQVSxKZiU_LG3o53EQNe8';

const PRODUCTION_API_URL = 'https://bazaar-guru.onrender.com';

export function resolveMobileEnvironment(
  envSource: Record<string, string | undefined> = process.env
): {
  appEnv: MobileAppEnv;
  apiUrl: string;
  supabaseUrl: string;
  supabaseAnonKey: string;
} {
  const rawEnv = String(envSource.EXPO_PUBLIC_ENV || 'development').toLowerCase();
  const appEnv: MobileAppEnv =
    rawEnv === 'production' || rawEnv === 'staging' ? rawEnv : 'development';

  const apiUrl = (envSource.EXPO_PUBLIC_API_URL || '').trim();
  const supabaseUrl = (envSource.EXPO_PUBLIC_SUPABASE_URL || '').trim();
  const supabaseAnonKey = (envSource.EXPO_PUBLIC_SUPABASE_ANON_KEY || '').trim();

  if (appEnv === 'staging') {
    if (!apiUrl || !supabaseUrl || !supabaseAnonKey) {
      throw new Error(
        'Staging mobile build requires explicit EXPO_PUBLIC_API_URL, EXPO_PUBLIC_SUPABASE_URL, and EXPO_PUBLIC_SUPABASE_ANON_KEY.'
      );
    }
    if (apiUrl.replace(/\/+$/, '') === PRODUCTION_API_URL) {
      throw new Error(
        'Staging mobile build cannot target the production API URL. Configure a staging API URL.'
      );
    }
  }

  if (appEnv === 'production') {
    if (!apiUrl || !supabaseUrl || !supabaseAnonKey) {
      throw new Error(
        'Production mobile build requires explicit EXPO_PUBLIC_API_URL, EXPO_PUBLIC_SUPABASE_URL, and EXPO_PUBLIC_SUPABASE_ANON_KEY.'
      );
    }
    if (apiUrl.includes('localhost') || apiUrl.includes('127.0.0.1') || apiUrl.includes('staging')) {
      throw new Error(
        'Production mobile build cannot target localhost or staging endpoints.'
      );
    }
  }

  return {
    appEnv,
    apiUrl: apiUrl || DEV_DEFAULT_API_URL,
    supabaseUrl: supabaseUrl || DEV_DEFAULT_SUPABASE_URL,
    supabaseAnonKey: supabaseAnonKey || DEV_DEFAULT_SUPABASE_ANON_KEY,
  };
}

export const MOBILE_ENV = resolveMobileEnvironment();
