import { createBazaarApiClient } from '@api-client';
export type { TeamOverviewPayload } from '@api-client';
import { supabase } from './supabase';
import { useAppStore } from '../store/useAppStore';

export const API_BASE_URL =
  process.env.EXPO_PUBLIC_API_URL || 'https://bazaar-guru.onrender.com';

export const mobileApi = createBazaarApiClient({
  baseUrl: API_BASE_URL,
  getAccessToken: async () => {
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? null;
  },
  getBusinessId: () => useAppStore.getState().activeBusinessId,
});
