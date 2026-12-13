import { createClient } from '@supabase/supabase-js';

// Client-safe public Supabase configuration for Bazaar-Guru browser authentication and RLS queries
const DEFAULT_SUPABASE_URL = 'https://lftbzabnaxvnhbamyhot.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImxmdGJ6YWJuYXh2bmhiYW15aG90Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTUzMzMwMDcsImV4cCI6MjExMDkwOTAwN30.5UwIac8Qb9u1ZMUcj3Y0zzFQVSxKZiU_LG3o53EQNe8';

const supabaseUrl =
  (import.meta as any).env?.VITE_SUPABASE_URL ||
  process.env.VITE_SUPABASE_URL ||
  process.env.SUPABASE_URL ||
  DEFAULT_SUPABASE_URL;

const supabaseAnonKey =
  (import.meta as any).env?.VITE_SUPABASE_ANON_KEY ||
  (import.meta as any).env?.VITE_SUPABASE_PUBLISHABLE_KEY ||
  process.env.VITE_SUPABASE_ANON_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  DEFAULT_SUPABASE_ANON_KEY;

/**
 * Client-side Supabase client for browser authentication and authorized queries
 */
export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    storage: typeof window !== 'undefined' ? window.localStorage : undefined,
  },
});
