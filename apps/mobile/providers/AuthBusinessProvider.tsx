import React, { createContext, useContext, useEffect, useState } from 'react';
import * as WebBrowser from 'expo-web-browser';
import * as Linking from 'expo-linking';
import NetInfo from '@react-native-community/netinfo';
import { QueryClient, useQueryClient } from '@tanstack/react-query';
import { Session, User } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import { API_BASE_URL, mobileApi } from '../lib/api';
import { useAppStore } from '../store/useAppStore';
import { hasPermission } from '@permissions';
import type { ActionPermission, BusinessRole, ResourceScope } from '@shared-types';
import {
  authenticateWithBiometrics,
  getBiometricPreference,
  setBiometricPreference,
} from '../services/biometrics';
import {
  registerDeviceForPushNotifications,
  unregisterDevicePushToken,
} from '../services/pushNotifications';

WebBrowser.maybeCompleteAuthSession();

export interface UserBusinessEntry {
  businessId: string;
  name: string;
  role: BusinessRole;
  isOwner: boolean;
  isActiveContext: boolean;
}

interface AuthBusinessContextValue {
  session: Session | null;
  user: User | null;
  authLoading: boolean;
  businesses: UserBusinessEntry[];
  activeBusinessId: string | null;
  activeBusinessName: string | null;
  activeBusinessRole: BusinessRole | null;
  businessError: string | null;
  isOnline: boolean;
  biometricEnabled: boolean;
  isLocked: boolean;
  unlockWithBiometrics: () => Promise<boolean>;
  toggleBiometrics: (enabled: boolean) => Promise<void>;
  refreshBusinesses: () => Promise<void>;
  selectBusiness: (businessId: string) => Promise<void>;
  createBusiness: (name: string) => Promise<void>;
  can: (action: ActionPermission, resource: ResourceScope) => boolean;
  signInWithEmail: (email: string, password: string) => Promise<void>;
  signUpWithEmail: (email: string, password: string, fullName: string, inviteToken?: string | null) => Promise<string | null>;
  signInWithGoogle: () => Promise<void>;
  sendPasswordReset: (email: string) => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthBusinessContext = createContext<AuthBusinessContextValue | null>(null);

export const mobileQueryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 2,
      staleTime: 15_000,
    },
  },
});

export function AuthBusinessProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const [session, setSession] = useState<Session | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [businesses, setBusinesses] = useState<UserBusinessEntry[]>([]);
  const [businessError, setBusinessError] = useState<string | null>(null);
  const [pushToken, setPushToken] = useState<string | null>(null);

  const {
    activeBusinessId,
    activeBusinessName,
    activeBusinessRole,
    isOnline,
    biometricEnabled,
    isLocked,
    setActiveBusiness,
    setOnline,
    setBiometricEnabled,
    setLocked,
    resetOnSignOut,
  } = useAppStore();

  // Monitor network connectivity cleanly
  useEffect(() => {
    const unsub = NetInfo.addEventListener((state) => {
      setOnline(Boolean(state.isConnected ?? true));
    });
    return () => unsub();
  }, [setOnline]);

  // Restore Supabase session from SecureStore + check biometric preference
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const [{ data }, bioPref] = await Promise.all([
          supabase.auth.getSession(),
          getBiometricPreference(),
        ]);
        if (!mounted) return;
        setBiometricEnabled(bioPref);
        if (data.session && bioPref) {
          setLocked(true);
        }
        setSession(data.session ?? null);
      } finally {
        if (mounted) setAuthLoading(false);
      }
    })();

    const { data: sub } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!mounted) return;
      setSession(nextSession ?? null);
      if (!nextSession) {
        setBusinesses([]);
        resetOnSignOut();
        queryClient.clear();
      }
    });

    return () => {
      mounted = false;
      sub.subscription.unsubscribe();
    };
  }, [queryClient, resetOnSignOut, setBiometricEnabled, setLocked]);

  const refreshBusinesses = async () => {
    if (!session?.user) return;
    setBusinessError(null);
    try {
      const res = await mobileApi.listBusinesses();
      const list = res.businesses || [];
      setBusinesses(list);
      if (list.length === 0) {
        setActiveBusiness({ businessId: null, name: null, role: null });
        return;
      }
      const chosen =
        list.find((b) => b.businessId === activeBusinessId) ||
        list.find((b) => b.isActiveContext) ||
        list[0];
      setActiveBusiness({
        businessId: chosen.businessId,
        name: chosen.name,
        role: chosen.role,
      });
    } catch (err: any) {
      setBusinessError(err?.message || 'Unable to verify authorized business membership.');
    }
  };

  useEffect(() => {
    if (session?.user) {
      refreshBusinesses();
    }
  }, [session?.user?.id]);

  // Register push token cleanly per active business + tear down on business switch / signout
  useEffect(() => {
    if (!session?.user || !activeBusinessId) return;
    let active = true;
    registerDeviceForPushNotifications(activeBusinessId)
      .then((tok) => {
        if (active && tok) setPushToken(tok);
      })
      .catch(() => {
        // Never allow push token setup failure to crash the workspace
      });
    return () => {
      active = false;
    };
  }, [session?.user?.id, activeBusinessId]);

  // Business-scoped Supabase Realtime subscription across core & portal tables
  useEffect(() => {
    if (!session?.user || !activeBusinessId) return;
    const channelName = `bg-mobile-sync-${activeBusinessId}`;
    const filter = `business_id=eq.${activeBusinessId}`;

    const invalidateAll = () => {
      queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
      queryClient.invalidateQueries({ queryKey: ['team', activeBusinessId] });
      queryClient.invalidateQueries({ queryKey: ['portal-staff', activeBusinessId] });
      queryClient.invalidateQueries({ queryKey: ['accounting-hierarchy', activeBusinessId] });
      queryClient.invalidateQueries({ queryKey: ['operations', activeBusinessId] });
      queryClient.invalidateQueries({ queryKey: ['backup-history', activeBusinessId] });
    };

    const channel = supabase
      .channel(channelName)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'invoices', filter }, invalidateAll)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'parties', filter }, invalidateAll)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'items', filter }, invalidateAll)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'stock_movements', filter }, invalidateAll)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'warehouses', filter }, invalidateAll)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'product_batches', filter }, invalidateAll)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'stock_transfers', filter }, invalidateAll)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'payment_vouchers', filter }, invalidateAll)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'cheque_records', filter }, invalidateAll)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'fund_transfers', filter }, invalidateAll)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'bank_reconciliations', filter }, invalidateAll)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'accounting_periods', filter }, invalidateAll)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'journal_entries', filter }, invalidateAll)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'backup_history', filter }, invalidateAll)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'expenses', filter }, invalidateAll)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'business_members', filter }, () => {
        refreshBusinesses();
        invalidateAll();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'business_invitations', filter }, invalidateAll)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'document_requests', filter }, invalidateAll)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'portal_tasks', filter }, invalidateAll)
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [session?.user?.id, activeBusinessId, queryClient]);

  const selectBusiness = async (businessId: string) => {
    const res = await mobileApi.switchBusiness(businessId);
    setActiveBusiness({
      businessId: res.business.businessId,
      name: res.business.name,
      role: res.business.role,
    });
    await refreshBusinesses();
    queryClient.invalidateQueries();
  };

  const createBusiness = async (name: string) => {
    const res = await mobileApi.createBusiness(name);
    setActiveBusiness({
      businessId: res.business.businessId,
      name: res.business.name,
      role: res.business.role,
    });
    await refreshBusinesses();
    queryClient.invalidateQueries();
  };

  const can = (action: ActionPermission, resource: ResourceScope): boolean => {
    if (!activeBusinessRole) return false;
    return hasPermission(activeBusinessRole, action, resource);
  };

  const signInWithEmail = async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({
      email: email.trim().toLowerCase(),
      password,
    });
    if (error) throw error;
  };

  const signUpWithEmail = async (
    email: string,
    password: string,
    fullName: string,
    inviteToken?: string | null
  ): Promise<string | null> => {
    const { data, error } = await supabase.auth.signUp({
      email: email.trim().toLowerCase(),
      password,
      options: {
        data: {
          full_name: fullName.trim(),
          name: fullName.trim(),
          ...(inviteToken ? { invite_token: inviteToken } : {}),
        },
      },
    });
    if (error) throw error;
    if (!data.session) {
      return 'Account created! Please check your email to confirm your address before signing in.';
    }
    return null;
  };

  const applyOAuthCallbackUrl = async (rawUrl: string): Promise<boolean> => {
    try {
      const parsed = new URL(rawUrl);
      const errDesc = parsed.searchParams.get('error_description') || parsed.searchParams.get('error');
      if (errDesc) {
        throw new Error(decodeURIComponent(errDesc.replace(/\+/g, ' ')));
      }
      const code = parsed.searchParams.get('code');
      if (code) {
        const { error: exErr } = await supabase.auth.exchangeCodeForSession(code);
        if (exErr) throw exErr;
        return true;
      }
      const hash = parsed.hash ? parsed.hash.replace(/^#/, '') : '';
      if (hash) {
        const hashParams = new URLSearchParams(hash);
        const access_token = hashParams.get('access_token');
        const refresh_token = hashParams.get('refresh_token');
        if (access_token && refresh_token) {
          const { error: sessErr } = await supabase.auth.setSession({
            access_token,
            refresh_token,
          });
          if (sessErr) throw sessErr;
          return true;
        }
      }
      return false;
    } catch (err) {
      throw err;
    }
  };

  const signInWithGoogle = async () => {
    const appRedirectTo = Linking.createURL('auth/callback');
    const isWebRedirect = appRedirectTo.startsWith('http://') || appRedirectTo.startsWith('https://');
    const relayBase = API_BASE_URL.startsWith('https://')
      ? API_BASE_URL.replace(/\/+$/, '')
      : 'https://bazaar-guru.onrender.com';

    // Use the verified HTTPS Site URL relay on native so Expo Go works regardless of LAN IP or tunnel URL
    const oauthRedirectTo = isWebRedirect ? appRedirectTo : relayBase;

    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: oauthRedirectTo,
        skipBrowserRedirect: true,
        queryParams: {
          access_type: 'offline',
          prompt: 'select_account',
        },
      },
    });
    if (error) throw error;
    if (!data?.url) throw new Error('Unable to initialize Google sign-in URL.');

    const authEntryUrl = isWebRedirect
      ? data.url
      : `${relayBase}/api/mobile/oauth-start?return_to=${encodeURIComponent(appRedirectTo)}&auth_url=${encodeURIComponent(data.url)}`;

    const res = await WebBrowser.openAuthSessionAsync(authEntryUrl, appRedirectTo);
    if (res.type === 'success' && res.url) {
      const ok = await applyOAuthCallbackUrl(res.url);
      if (!ok) {
        const { data: postSess } = await supabase.auth.getSession();
        if (!postSess.session) {
          throw new Error('Google completed without an auth token. Please try again.');
        }
      }
      return;
    }

    if (res.type === 'dismiss' || res.type === 'cancel') {
      // Android / MIUI custom tabs sometimes deliver the deep link asynchronously via Linking slightly after dismiss
      for (let attempt = 0; attempt < 5; attempt++) {
        const { data: currentSess } = await supabase.auth.getSession();
        if (currentSess.session) return;
        await new Promise((r) => setTimeout(r, 400));
      }
      throw new Error(
        `Google sign-in closed before completing. If using Chrome Custom Tabs, ensure you complete sign-in without tapping Close.`
      );
    }
  };

  const sendPasswordReset = async (email: string) => {
    const redirectTo = Linking.createURL('auth/reset-password');
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim().toLowerCase(), {
      redirectTo,
    });
    if (error) throw error;
  };

  const unlockWithBiometrics = async (): Promise<boolean> => {
    const res = await authenticateWithBiometrics();
    if (res.success) {
      setLocked(false);
      return true;
    }
    return false;
  };

  const toggleBiometrics = async (enabled: boolean) => {
    await setBiometricPreference(enabled);
    setBiometricEnabled(enabled);
  };

  const signOut = async () => {
    await unregisterDevicePushToken(pushToken);
    setPushToken(null);
    await supabase.auth.signOut();
    setBusinesses([]);
    resetOnSignOut();
    queryClient.clear();
  };

  return (
    <AuthBusinessContext.Provider
      value={{
        session,
        user: session?.user ?? null,
        authLoading,
        businesses,
        activeBusinessId,
        activeBusinessName,
        activeBusinessRole,
        businessError,
        isOnline,
        biometricEnabled,
        isLocked,
        unlockWithBiometrics,
        toggleBiometrics,
        refreshBusinesses,
        selectBusiness,
        createBusiness,
        can,
        signInWithEmail,
        signUpWithEmail,
        signInWithGoogle,
        sendPasswordReset,
        signOut,
      }}
    >
      {children}
    </AuthBusinessContext.Provider>
  );
}

export function useAuthBusiness() {
  const ctx = useContext(AuthBusinessContext);
  if (!ctx) throw new Error('useAuthBusiness must be used inside AuthBusinessProvider');
  return ctx;
}
