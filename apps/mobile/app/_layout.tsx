import React, { useEffect } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { type ErrorBoundaryProps, Stack, useRouter, useSegments } from 'expo-router';
import * as Linking from 'expo-linking';
import * as Notifications from 'expo-notifications';
import * as WebBrowser from 'expo-web-browser';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { redeemOAuthCallbackUrl, supabase } from '../lib/supabase';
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
  const { session, authLoading, isLocked, biometricError, unlockWithBiometrics, signOut } = useAuthBusiness();
  const workspaceConfirmed = useAppStore((s) => s.workspaceConfirmed);
  const pendingInviteToken = useAppStore((s) => s.pendingInviteToken);
  const setPendingInviteToken = useAppStore((s) => s.setPendingInviteToken);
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
          setPendingInviteToken(token);
          router.push({ pathname: '/invite', params: { token } });
          return;
        }
        if (url.includes('auth/callback') || parsed.searchParams.get('code') || parsed.hash.includes('access_token')) {
          await redeemOAuthCallbackUrl(url).catch(() => {});
          return;
        }
      } catch {
        // ignore invalid deep links safely
      }
    };

    Linking.getInitialURL().then((u) => { void handleUrl(u); });
    const sub = Linking.addEventListener('url', (ev) => { void handleUrl(ev.url); });
    return () => sub.remove();
  }, [router, setPendingInviteToken]);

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
      if (pendingInviteToken) {
        const tok = pendingInviteToken;
        setPendingInviteToken(null);
        router.replace({ pathname: '/invite', params: { token: tok } });
      } else {
        router.replace(workspaceConfirmed ? '/(tabs)/dashboard' : '/workspace-select');
      }
    } else if (session && !workspaceConfirmed && !onWorkspaceSelect && !onInviteScreen && !pendingInviteToken) {
      router.replace('/workspace-select');
    }
  }, [session, authLoading, workspaceConfirmed, pendingInviteToken, setPendingInviteToken, segments, router]);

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
        <Stack.Screen name="screens/payments-expenses" options={{ title: 'Payments & Bank Transfers' }} />
        <Stack.Screen name="screens/expenses" options={{ title: 'Expenses & ITC' }} />
        <Stack.Screen name="screens/gst-workbench" options={{ title: 'GST Compliance Workbench' }} />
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
        error={biometricError}
        onUnlock={unlockWithBiometrics}
        onSignOut={signOut}
      />
    </>
  );
}

export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: BG_COLORS.background,
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        gap: 14,
      }}
    >
      <Text style={{ fontSize: 18, fontWeight: '800', color: BG_COLORS.navy, textAlign: 'center' }}>
        Something went wrong
      </Text>
      <Text style={{ fontSize: 13, color: BG_COLORS.muted, textAlign: 'center' }} numberOfLines={4}>
        {error?.message || 'An unexpected application error occurred.'}
      </Text>
      <TouchableOpacity
        onPress={retry}
        accessibilityRole="button"
        accessibilityLabel="Retry loading screen"
        style={{
          minHeight: 44,
          paddingHorizontal: 20,
          paddingVertical: 11,
          borderRadius: 10,
          backgroundColor: BG_COLORS.orange,
          justifyContent: 'center',
        }}
      >
        <Text style={{ color: BG_COLORS.white, fontWeight: '700', fontSize: 14 }}>Try Again</Text>
      </TouchableOpacity>
    </View>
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
