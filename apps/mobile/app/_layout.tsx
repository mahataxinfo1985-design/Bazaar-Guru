import React, { useEffect } from 'react';
import { Stack, useRouter, useSegments } from 'expo-router';
import * as Linking from 'expo-linking';
import * as Notifications from 'expo-notifications';
import * as WebBrowser from 'expo-web-browser';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { supabase } from '../lib/supabase';
import {
  AuthBusinessProvider,
  mobileQueryClient,
  useAuthBusiness,
} from '../providers/AuthBusinessProvider';
import { LeftNavigationDrawer } from '../components/LeftNavigationDrawer';
import { BiometricLockOverlay } from '../components/ui';
import { useAppStore } from '../store/useAppStore';
import { BG_COLORS } from '../theme/tokens';

WebBrowser.maybeCompleteAuthSession();

function RootNavigationGate() {
  const { session, authLoading, isLocked, unlockWithBiometrics, signOut } = useAuthBusiness();
  const workspaceConfirmed = useAppStore((s) => s.workspaceConfirmed);
  const segments = useSegments();
  const router = useRouter();

  // Deep links (`bazaarguru://invite?token=...`, `bazaarguru://auth/callback`, `exp://.../--/auth/callback`)
  useEffect(() => {
    const handleUrl = async (url: string | null) => {
      if (!url) return;
      try {
        const parsed = new URL(url);
        const token =
          parsed.searchParams.get('invite') || parsed.searchParams.get('token');
        if (token) {
          router.push({ pathname: '/invite', params: { token } });
          return;
        }
        if (url.includes('auth/callback') || parsed.searchParams.get('code') || parsed.hash.includes('access_token')) {
          const code = parsed.searchParams.get('code');
          if (code) {
            await supabase.auth.exchangeCodeForSession(code).catch(() => {});
            return;
          }
          const hash = parsed.hash ? parsed.hash.replace(/^#/, '') : '';
          if (hash) {
            const hp = new URLSearchParams(hash);
            const access_token = hp.get('access_token');
            const refresh_token = hp.get('refresh_token');
            if (access_token && refresh_token) {
              await supabase.auth.setSession({ access_token, refresh_token }).catch(() => {});
            }
          }
        }
      } catch {
        // ignore invalid deep links safely
      }
    };

    Linking.getInitialURL().then((u) => { void handleUrl(u); });
    const sub = Linking.addEventListener('url', (ev) => { void handleUrl(ev.url); });
    return () => sub.remove();
  }, [router]);

  // Notification tap handler (navigates safely; guarded against Expo Go runtime differences)
  useEffect(() => {
    try {
      const sub = Notifications.addNotificationResponseReceivedListener((resp) => {
        const data: any = resp?.notification?.request?.content?.data || {};
        if (!session) return;
        if (data.eventType === 'portal_activity') {
          router.push('/screens/client-collaboration');
        } else if (data.eventType === 'team_invite') {
          router.push('/screens/team-members');
        } else if (data.eventType === 'low_stock') {
          router.push('/(tabs)/inventory');
        } else {
          router.push('/(tabs)/dashboard');
        }
      });
      return () => sub.remove();
    } catch {
      return undefined;
    }
  }, [router, session]);

  useEffect(() => {
    if (authLoading) return;
    const inAuthGroup = segments[0] === '(auth)';
    const onInviteScreen = segments[0] === 'invite';
    const onWorkspaceSelect = segments[0] === 'workspace-select';
    if (!session && !inAuthGroup && !onInviteScreen) {
      router.replace('/(auth)/landing');
    } else if (session && inAuthGroup) {
      router.replace(workspaceConfirmed ? '/(tabs)/dashboard' : '/workspace-select');
    } else if (session && !workspaceConfirmed && !onWorkspaceSelect && !onInviteScreen) {
      router.replace('/workspace-select');
    }
  }, [session, authLoading, workspaceConfirmed, segments, router]);

  return (
    <>
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: BG_COLORS.white },
          headerTintColor: BG_COLORS.navy,
          headerTitleAlign: 'center',
          headerTitleStyle: { fontWeight: '700', fontSize: 16 },
          contentStyle: { backgroundColor: BG_COLORS.background },
        }}
      >
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="(auth)" options={{ headerShown: false }} />
        <Stack.Screen name="workspace-select" options={{ title: 'Select Workspace', headerBackVisible: false }} />
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="invite" options={{ title: 'Team Invitation' }} />
        <Stack.Screen name="screens/create-invoice" options={{ title: 'New Document' }} />
        <Stack.Screen name="screens/invoice-detail" options={{ title: 'Invoice Details & PDF' }} />
        <Stack.Screen name="screens/party-detail" options={{ title: 'Customer Hierarchy & Ledger' }} />
        <Stack.Screen name="screens/payments-expenses" options={{ title: 'Payments & Expenses' }} />
        <Stack.Screen name="screens/banking-hub" options={{ title: 'Advanced Banking Hub' }} />
        <Stack.Screen name="screens/inventory-ops" options={{ title: 'Godowns, Transfers & Batches' }} />
        <Stack.Screen name="screens/accounting-reports" options={{ title: 'Accounting & Reports' }} />
        <Stack.Screen name="screens/accounting-ops" options={{ title: 'Journals & Financial Periods' }} />
        <Stack.Screen name="screens/team-members" options={{ title: 'Team Members' }} />
        <Stack.Screen name="screens/client-collaboration" options={{ title: 'Client Collaboration' }} />
        <Stack.Screen name="screens/settings" options={{ title: 'Business Settings' }} />
        <Stack.Screen name="screens/backup-manager" options={{ title: 'Backup & Restore Centre' }} />
      </Stack>

      <LeftNavigationDrawer />

      <BiometricLockOverlay
        visible={Boolean(session && isLocked)}
        onUnlock={unlockWithBiometrics}
        onSignOut={signOut}
      />
    </>
  );
}

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <QueryClientProvider client={mobileQueryClient}>
          <AuthBusinessProvider>
            <RootNavigationGate />
          </AuthBusinessProvider>
        </QueryClientProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
