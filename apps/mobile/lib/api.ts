import { createBazaarApiClient } from '@api-client';
export type { TeamOverviewPayload } from '@api-client';
import { MOBILE_ENV } from './env';
import { supabase } from './supabase';
import { useAppStore } from '../store/useAppStore';

export const API_BASE_URL = MOBILE_ENV.apiUrl;

export const mobileApi = createBazaarApiClient({
  baseUrl: API_BASE_URL,
  getAccessToken: async () => {
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? null;
  },
  getBusinessId: () => useAppStore.getState().activeBusinessId,
});
