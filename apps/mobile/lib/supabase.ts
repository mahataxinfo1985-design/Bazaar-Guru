import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { createClient } from '@supabase/supabase-js';

const DEFAULT_SUPABASE_URL = 'https://lftbzabnaxvnhbamyhot.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImxmdGJ6YWJuYXh2bmhiYW15aG90Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTUzMzMwMDcsImV4cCI6MjExMDkwOTAwN30.5UwIac8Qb9u1ZMUcj3Y0zzFQVSxKZiU_LG3o53EQNe8';

export const SUPABASE_URL =
  process.env.EXPO_PUBLIC_SUPABASE_URL || DEFAULT_SUPABASE_URL;
export const SUPABASE_ANON_KEY =
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || DEFAULT_SUPABASE_ANON_KEY;

// SecureStore enforces a ~2048-byte limit per key on some Android/iOS builds,
// so we chunk large Supabase session JSON securely across SecureStore entries.
const CHUNK_SIZE = 1800;
const webMemoryFallback = new Map<string, string>();

const ExpoSecureStoreAdapter = {
  async getItem(key: string): Promise<string | null> {
    if (Platform.OS === 'web') {
      return webMemoryFallback.get(key) ?? null;
    }
    const countRaw = await SecureStore.getItemAsync(`${key}_chunks`);
    if (!countRaw) {
      return SecureStore.getItemAsync(key);
    }
    const count = Number(countRaw);
    if (!Number.isFinite(count) || count <= 0) return null;
    let joined = '';
    for (let i = 0; i < count; i++) {
      const part = await SecureStore.getItemAsync(`${key}_${i}`);
      if (part === null) return null;
      joined += part;
    }
    return joined;
  },

  async setItem(key: string, value: string): Promise<void> {
    if (Platform.OS === 'web') {
      webMemoryFallback.set(key, value);
      return;
    }
    await this.removeItem(key);
    if (value.length <= CHUNK_SIZE) {
      await SecureStore.setItemAsync(key, value);
      return;
    }
    const chunks = Math.ceil(value.length / CHUNK_SIZE);
    await SecureStore.setItemAsync(`${key}_chunks`, String(chunks));
    for (let i = 0; i < chunks; i++) {
      const slice = value.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
      await SecureStore.setItemAsync(`${key}_${i}`, slice);
    }
  },

  async removeItem(key: string): Promise<void> {
    if (Platform.OS === 'web') {
      webMemoryFallback.delete(key);
      return;
    }
    const countRaw = await SecureStore.getItemAsync(`${key}_chunks`);
    if (countRaw) {
      const count = Number(countRaw);
      if (Number.isFinite(count) && count > 0) {
        for (let i = 0; i < count; i++) {
          await SecureStore.deleteItemAsync(`${key}_${i}`);
        }
      }
      await SecureStore.deleteItemAsync(`${key}_chunks`);
    }
    await SecureStore.deleteItemAsync(key);
  },
};

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    storage: ExpoSecureStoreAdapter,
    flowType: 'pkce',
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  },
});

const inflightOAuthExchanges = new Map<string, Promise<boolean>>();

/**
 * Guarantees a single-use PKCE `code` (or implicit `#access_token`) callback URL is exchanged
 * only once even when both Chrome Custom Tabs and React Native Linking emit the URL simultaneously.
 */
export async function redeemOAuthCallbackUrl(rawUrl: string): Promise<boolean> {
  const parsed = new URL(rawUrl);
  const errDesc =
    parsed.searchParams.get('error_description') || parsed.searchParams.get('error');
  if (errDesc) {
    throw new Error(decodeURIComponent(errDesc.replace(/\+/g, ' ')));
  }

  const code = parsed.searchParams.get('code');
  if (code) {
    const existing = inflightOAuthExchanges.get(code);
    if (existing) return existing;

    const job = (async () => {
      const { error } = await supabase.auth.exchangeCodeForSession(code);
      if (error) {
        const { data: post } = await supabase.auth.getSession();
        if (post.session) return true;
        throw error;
      }
      return true;
    })();

    inflightOAuthExchanges.set(code, job);
    try {
      return await job;
    } finally {
      setTimeout(() => inflightOAuthExchanges.delete(code), 30_000);
    }
  }

  const hash = parsed.hash ? parsed.hash.replace(/^#/, '') : '';
  if (hash) {
    const hp = new URLSearchParams(hash);
    const access_token = hp.get('access_token');
    const refresh_token = hp.get('refresh_token');
    if (access_token && refresh_token) {
      const { error } = await supabase.auth.setSession({ access_token, refresh_token });
      if (error) throw error;
      return true;
    }
  }

  return false;
}
