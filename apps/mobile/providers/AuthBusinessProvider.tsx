import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AppState, AppStateStatus } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import * as Linking from 'expo-linking';
import NetInfo from '@react-native-community/netinfo';
import { QueryClient, useQueryClient } from '@tanstack/react-query';
import { Session, User } from '@supabase/supabase-js';
import { redeemOAuthCallbackUrl, supabase } from '../lib/supabase';
import { API_BASE_URL, mobileApi } from '../lib/api';
import { useAppStore } from '../store/useAppStore';
import { hasPermission } from '@permissions';
import {
  EMAIL_REGEX,
  isEmailIdentifier,
  isValidUsername,
  normalizeAuthEmail,
  normalizeUsername,
} from '@validation';
import type { ActionPermission, BusinessRole, ResourceScope } from '@shared-types';
import { clearDraftsForBusiness } from '../storage/draftStorage';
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

export interface PendingInviteNotice {
  id: string;
  businessId: string;
  businessName: string;
  assignedRole: string;
  expiresAt: string;
}

interface AuthBusinessContextValue {
  session: Session | null;
  user: User | null;
  authLoading: boolean;
  businesses: UserBusinessEntry[];
  pendingInvitations: PendingInviteNotice[];
  activeBusinessId: string | null;
  activeBusinessName: string | null;
  activeBusinessRole: BusinessRole | null;
  businessError: string | null;
  isOnline: boolean;
  biometricEnabled: boolean;
  isLocked: boolean;
  biometricError: string | null;
  unlockWithBiometrics: () => Promise<boolean>;
  toggleBiometrics: (enabled: boolean) => Promise<void>;
  refreshBusinesses: () => Promise<void>;
  selectBusiness: (businessId: string) => Promise<void>;
  createBusiness: (name: string) => Promise<void>;
  can: (action: ActionPermission, resource: ResourceScope) => boolean;
  signInWithEmail: (identifier: string, password: string) => Promise<void>;
  signUpWithEmail: (
    email: string,
    password: string,
    fullName: string,
    inviteToken?: string | null,
    username?: string | null
  ) => Promise<{ confirmationRequired: boolean; message: string | null; email: string }>;
  resendConfirmationEmail: (email: string) => Promise<void>;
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
  const [pendingInvitations, setPendingInvitations] = useState<PendingInviteNotice[]>([]);
  const [businessError, setBusinessError] = useState<string | null>(null);
  const [pushToken, setPushToken] = useState<string | null>(null);
  const [biometricError, setBiometricError] = useState<string | null>(null);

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

  const activeBusinessIdRef = useRef<string | null>(activeBusinessId);
  activeBusinessIdRef.current = activeBusinessId;
  const sessionRef = useRef<Session | null>(session);
  sessionRef.current = session;
  const biometricEnabledRef = useRef<boolean>(biometricEnabled);
  biometricEnabledRef.current = biometricEnabled;
  const appStateRef = useRef<AppStateStatus>((AppState.currentState as AppStateStatus) || 'active');
  const lastBackgroundAtRef = useRef<number | null>(null);
  const refreshFlightRef = useRef<{ userId: string; promise: Promise<void> } | null>(null);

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

    const { data: sub } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (!mounted) return;
      setSession(nextSession ?? null);
      if (event === 'SIGNED_OUT' || !nextSession) {
        setBusinesses([]);
        setPendingInvitations([]);
        resetOnSignOut();
        queryClient.clear();
      }
    });

    return () => {
      mounted = false;
      sub.subscription.unsubscribe();
    };
  }, [queryClient, resetOnSignOut, setBiometricEnabled, setLocked]);

  // Foreground/background lifecycle: re-lock biometrics on resume after backgrounding & revalidate session
  useEffect(() => {
    const handleAppState = async (nextState: AppStateStatus) => {
      const prevState = appStateRef.current;
      appStateRef.current = nextState;

      if (nextState === 'background' || nextState === 'inactive') {
        lastBackgroundAtRef.current = Date.now();
        return;
      }

      if (nextState === 'active' && (prevState === 'background' || prevState === 'inactive')) {
        const bgDuration = lastBackgroundAtRef.current ? Date.now() - lastBackgroundAtRef.current : 0;
        lastBackgroundAtRef.current = null;
        if (sessionRef.current && biometricEnabledRef.current && bgDuration >= 5_000) {
          setBiometricError(null);
          setLocked(true);
        }
        if (sessionRef.current) {
          try {
            const { data, error } = await supabase.auth.getSession();
            if (error || !data.session) {
              setSession(null);
              return;
            }
            const expMs = (data.session.expires_at ?? 0) * 1000;
            if (expMs > 0 && expMs - Date.now() < 120_000) {
              const refreshed = await supabase.auth.refreshSession();
              if (refreshed.error || !refreshed.data.session) {
                setSession(null);
              }
            }
          } catch {
            // Keep session on transient offline resume; next online call re-verifies
          }
        }
      }
    };

    const sub = AppState.addEventListener('change', (nextState) => {
      void handleAppState(nextState);
    });
    return () => sub.remove();
  }, [setLocked]);

  const refreshBusinesses = useCallback(async () => {
    const activeUser = sessionRef.current?.user;
    if (!activeUser) return;
    if (refreshFlightRef.current?.userId === activeUser.id) {
      return refreshFlightRef.current.promise;
    }

    const job = (async () => {
      setBusinessError(null);
      try {
        const res = await mobileApi.listBusinesses();
        let list = res.businesses || [];

        if (list.length === 0) {
          const ensured = await mobileApi.ensureWorkspace({
            fullName: activeUser.user_metadata?.full_name || activeUser.user_metadata?.name,
            businessName: activeUser.user_metadata?.business_name,
            username: activeUser.user_metadata?.username,
            inviteToken: useAppStore.getState().pendingInviteToken,
          }).catch(() => null);

          if (ensured) {
            setPendingInvitations(ensured.pendingInvitations || []);
            if (ensured.businesses && ensured.businesses.length > 0) {
              list = ensured.businesses;
            }
          }
        } else {
          setPendingInvitations([]);
        }

        setBusinesses(list);
        if (list.length === 0) {
          setActiveBusiness({ businessId: null, name: null, role: null });
          return;
        }
        const chosen =
          list.find((b) => b.businessId === activeBusinessIdRef.current) ||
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
    })().finally(() => {
      if (refreshFlightRef.current?.userId === activeUser.id) {
        refreshFlightRef.current = null;
      }
    });

    refreshFlightRef.current = { userId: activeUser.id, promise: job };
    return job;
  }, [setActiveBusiness]);

  useEffect(() => {
    if (session?.user) {
      void refreshBusinesses();
    }
  }, [session?.user?.id, refreshBusinesses]);

  // Register push token cleanly per active business + tear down on business switch / signout
  useEffect(() => {
    if (!session?.user || !activeBusinessId) return;
    let active = true;
    let registeredTok: string | null = null;
    registerDeviceForPushNotifications(activeBusinessId)
      .then((tok) => {
        if (active && tok) {
          registeredTok = tok;
          setPushToken(tok);
        } else if (!active && tok) {
          void unregisterDevicePushToken(tok);
        }
      })
      .catch(() => {
        // Never allow push token setup failure to crash the workspace
      });
    return () => {
      active = false;
      if (registeredTok) {
        void unregisterDevicePushToken(registeredTok);
      }
    };
  }, [session?.user?.id, activeBusinessId]);

  // Business-scoped Supabase Realtime subscription across core & portal tables (debounced 300ms)
  useEffect(() => {
    if (!session?.user || !activeBusinessId) return;
    const channelName = `bg-mobile-sync-${activeBusinessId}`;
    const filter = `business_id=eq.${activeBusinessId}`;

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const invalidateAll = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
        queryClient.invalidateQueries({ queryKey: ['team', activeBusinessId] });
        queryClient.invalidateQueries({ queryKey: ['portal-staff', activeBusinessId] });
        queryClient.invalidateQueries({ queryKey: ['accounting-hierarchy', activeBusinessId] });
        queryClient.invalidateQueries({ queryKey: ['operations', activeBusinessId] });
        queryClient.invalidateQueries({ queryKey: ['backup-history', activeBusinessId] });
      }, 300);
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
        void refreshBusinesses();
        invalidateAll();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'business_invitations', filter }, invalidateAll)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'document_requests', filter }, invalidateAll)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'portal_tasks', filter }, invalidateAll)
      .subscribe();

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      supabase.removeChannel(channel);
    };
  }, [session?.user?.id, activeBusinessId, queryClient, refreshBusinesses]);

  const selectBusiness = async (businessId: string) => {
    const res = await mobileApi.switchBusiness(businessId);
    // Clear cached data from any previously active business so no stale context can leak
    queryClient.removeQueries({
      predicate: (query) =>
        Array.isArray(query.queryKey) &&
        query.queryKey.length > 1 &&
        query.queryKey[1] !== businessId,
    });
    setActiveBusiness({
      businessId: res.business.businessId,
      name: res.business.name,
      role: res.business.role,
    });
    await refreshBusinesses();
    await queryClient.invalidateQueries({ queryKey: ['bootstrap', businessId] });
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

  const signInWithEmail = async (identifier: string, password: string) => {
    const raw = identifier.trim();
    if (!raw || !password) {
      throw new Error('Enter both your email/username and password.');
    }

    if (isEmailIdentifier(raw)) {
      const cleanEmail = normalizeAuthEmail(raw);
      if (!EMAIL_REGEX.test(cleanEmail)) {
        throw new Error('Please enter a valid email address.');
      }
      const { error } = await supabase.auth.signInWithPassword({
        email: cleanEmail,
        password,
      });
      if (error) {
        if (/email not confirmed/i.test(error.message || '')) {
          const tagged: any = new Error(
            `Email address ${cleanEmail} is not confirmed yet. Check your inbox or resend the confirmation email.`
          );
          tagged.code = 'EMAIL_NOT_CONFIRMED';
          tagged.email = cleanEmail;
          throw tagged;
        }
        throw error;
      }
      return;
    }

    const cleanUser = normalizeUsername(raw);
    if (!isValidUsername(cleanUser)) {
      throw new Error('Invalid username or password.');
    }
    const res = await mobileApi.loginWithIdentifier(cleanUser, password);
    const { error: sessErr } = await supabase.auth.setSession({
      access_token: res.session.access_token,
      refresh_token: res.session.refresh_token,
    });
    if (sessErr) throw sessErr;
  };

  const signUpWithEmail = async (
    email: string,
    password: string,
    fullName: string,
    inviteToken?: string | null,
    username?: string | null
  ): Promise<{ confirmationRequired: boolean; message: string | null; email: string }> => {
    const cleanEmail = normalizeAuthEmail(email);
    if (!EMAIL_REGEX.test(cleanEmail)) {
      throw new Error('Please enter a valid email address.');
    }

    const cleanUsername = username?.trim() ? normalizeUsername(username) : '';
    if (cleanUsername) {
      if (!isValidUsername(cleanUsername)) {
        throw new Error('Username must be 3–32 characters using lowercase letters, numbers, dots, underscores, or hyphens.');
      }
      const avail = await mobileApi.checkUsernameAvailability(cleanUsername).catch(() => null);
      if (avail && !avail.available) {
        throw new Error('That username is already taken. Choose another or leave username blank.');
      }
    }

    const { data, error } = await supabase.auth.signUp({
      email: cleanEmail,
      password,
      options: {
        emailRedirectTo: Linking.createURL('auth/callback'),
        data: {
          full_name: fullName.trim(),
          name: fullName.trim(),
          ...(cleanUsername ? { username: cleanUsername } : {}),
          ...(inviteToken ? { invite_token: inviteToken } : {}),
        },
      },
    });
    if (error) throw error;

    if (data?.user && Array.isArray((data.user as any).identities) && (data.user as any).identities.length === 0) {
      throw new Error(`An account with ${cleanEmail} already exists. Please sign in or use Forgot Password.`);
    }

    if (!data.session) {
      return {
        confirmationRequired: true,
        email: cleanEmail,
        message: `Account created for ${cleanEmail}! Check your inbox to verify your email address before signing in.`,
      };
    }

    return {
      confirmationRequired: false,
      email: cleanEmail,
      message: null,
    };
  };

  const resendConfirmationEmail = async (email: string) => {
    const cleanEmail = normalizeAuthEmail(email);
    if (!EMAIL_REGEX.test(cleanEmail)) {
      throw new Error('Enter a valid email address to resend verification.');
    }
    const { error } = await supabase.auth.resend({
      type: 'signup',
      email: cleanEmail,
      options: {
        emailRedirectTo: Linking.createURL('auth/callback'),
      },
    });
    if (error) throw error;
  };

  const applyOAuthCallbackUrl = async (rawUrl: string): Promise<boolean> => {
    return redeemOAuthCallbackUrl(rawUrl);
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
    await mobileApi.sendPasswordResetOtp(email.trim().toLowerCase());
  };

  const unlockWithBiometrics = async (): Promise<boolean> => {
    setBiometricError(null);
    const res = await authenticateWithBiometrics();
    if (!res.success) {
      if (res.notEnrolled) {
        // Device lock/biometrics were disabled at OS level; auto-clear preference so user is not deadlocked,
        // while still revalidating the Supabase session below.
        await setBiometricPreference(false).catch(() => {});
        setBiometricEnabled(false);
      } else {
        setBiometricError(res.error || 'Authentication failed or cancelled. Please try again.');
        return false;
      }
    }
    try {
      const { data, error } = await supabase.auth.getSession();
      if (error || !data.session) {
        setSession(null);
        setLocked(false);
        setBiometricError('Session expired. Please sign in again.');
        return false;
      }
      const expMs = (data.session.expires_at ?? 0) * 1000;
      if (expMs > 0 && expMs - Date.now() < 60_000) {
        const refreshed = await supabase.auth.refreshSession().catch(() => null);
        if (refreshed?.error) {
          setSession(null);
          setLocked(false);
          setBiometricError('Session expired. Please sign in again.');
          return false;
        }
      }
    } catch {
      // Offline resume still requires valid local session; sessionRef was verified on mount
    }
    setLocked(false);
    return true;
  };

  const toggleBiometrics = async (enabled: boolean) => {
    await setBiometricPreference(enabled);
    setBiometricEnabled(enabled);
  };

  const signOut = async () => {
    const bizIds = Array.from(
      new Set([activeBusinessId, ...businesses.map((b) => b.businessId)].filter(Boolean) as string[])
    );
    await unregisterDevicePushToken(pushToken).catch(() => {});
    setPushToken(null);
    try {
      await supabase.auth.signOut();
    } catch {
      // Clear local credentials cleanly even if network/signout fails
      await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
    }
    for (const id of bizIds) {
      await clearDraftsForBusiness(id).catch(() => {});
    }
    setBusinesses([]);
    setPendingInvitations([]);
    setBiometricError(null);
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
        pendingInvitations,
        activeBusinessId,
        activeBusinessName,
        activeBusinessRole,
        businessError,
        isOnline,
        biometricEnabled,
        isLocked,
        biometricError,
        unlockWithBiometrics,
        toggleBiometrics,
        refreshBusinesses,
        selectBusiness,
        createBusiness,
        can,
        signInWithEmail,
        signUpWithEmail,
        resendConfirmationEmail,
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
