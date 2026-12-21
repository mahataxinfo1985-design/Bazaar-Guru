import { create } from 'zustand';
import { Platform } from 'react-native';
import type { BusinessRole } from '@shared-types';

const WEB_INVITE_KEY = 'bg_mob_pending_invite_token';

function readInitialWebInviteToken(): string | null {
  if (Platform.OS !== 'web') return null;
  try {
    const val = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(WEB_INVITE_KEY) : null;
    return val && val.trim() ? val.trim() : null;
  } catch {
    return null;
  }
}

function writeWebInviteToken(token: string | null) {
  if (Platform.OS !== 'web') return;
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (token && token.trim()) sessionStorage.setItem(WEB_INVITE_KEY, token.trim());
    else sessionStorage.removeItem(WEB_INVITE_KEY);
  } catch {
    // ignore storage access blocks
  }
}

interface AppTransientState {
  activeBusinessId: string | null;
  activeBusinessName: string | null;
  activeBusinessRole: BusinessRole | null;
  workspaceConfirmed: boolean;
  isOnline: boolean;
  biometricEnabled: boolean;
  isLocked: boolean;
  drawerOpen: boolean;
  lastSyncedAt: string | null;
  pendingInviteToken: string | null;
  setActiveBusiness: (biz: {
    businessId: string | null;
    name: string | null;
    role: BusinessRole | null;
  }) => void;
  setWorkspaceConfirmed: (confirmed: boolean) => void;
  setOnline: (online: boolean) => void;
  setBiometricEnabled: (enabled: boolean) => void;
  setLocked: (locked: boolean) => void;
  setDrawerOpen: (open: boolean) => void;
  setLastSyncedAt: (iso: string) => void;
  setPendingInviteToken: (token: string | null) => void;
  resetOnSignOut: () => void;
}

export const useAppStore = create<AppTransientState>((set) => ({
  activeBusinessId: null,
  activeBusinessName: null,
  activeBusinessRole: null,
  workspaceConfirmed: false,
  isOnline: true,
  biometricEnabled: false,
  isLocked: false,
  drawerOpen: false,
  lastSyncedAt: null,
  pendingInviteToken: readInitialWebInviteToken(),
  setActiveBusiness: (biz) =>
    set({
      activeBusinessId: biz.businessId,
      activeBusinessName: biz.name,
      activeBusinessRole: biz.role,
    }),
  setWorkspaceConfirmed: (workspaceConfirmed) => set({ workspaceConfirmed }),
  setOnline: (isOnline) => set({ isOnline }),
  setBiometricEnabled: (biometricEnabled) => set({ biometricEnabled }),
  setLocked: (isLocked) => set({ isLocked }),
  setDrawerOpen: (drawerOpen) => set({ drawerOpen }),
  setLastSyncedAt: (lastSyncedAt) => set({ lastSyncedAt }),
  setPendingInviteToken: (pendingInviteToken) => {
    writeWebInviteToken(pendingInviteToken);
    set({ pendingInviteToken });
  },
  resetOnSignOut: () => {
    set({
      activeBusinessId: null,
      activeBusinessName: null,
      activeBusinessRole: null,
      workspaceConfirmed: false,
      isLocked: false,
      drawerOpen: false,
      lastSyncedAt: null,
    });
  },
}));
