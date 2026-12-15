import { create } from 'zustand';
import type { BusinessRole } from '@shared-types';

interface AppTransientState {
  activeBusinessId: string | null;
  activeBusinessName: string | null;
  activeBusinessRole: BusinessRole | null;
  isOnline: boolean;
  biometricEnabled: boolean;
  isLocked: boolean;
  drawerOpen: boolean;
  lastSyncedAt: string | null;
  setActiveBusiness: (biz: {
    businessId: string | null;
    name: string | null;
    role: BusinessRole | null;
  }) => void;
  setOnline: (online: boolean) => void;
  setBiometricEnabled: (enabled: boolean) => void;
  setLocked: (locked: boolean) => void;
  setDrawerOpen: (open: boolean) => void;
  setLastSyncedAt: (iso: string) => void;
  resetOnSignOut: () => void;
}

export const useAppStore = create<AppTransientState>((set) => ({
  activeBusinessId: null,
  activeBusinessName: null,
  activeBusinessRole: null,
  isOnline: true,
  biometricEnabled: false,
  isLocked: false,
  drawerOpen: false,
  lastSyncedAt: null,
  setActiveBusiness: (biz) =>
    set({
      activeBusinessId: biz.businessId,
      activeBusinessName: biz.name,
      activeBusinessRole: biz.role,
    }),
  setOnline: (isOnline) => set({ isOnline }),
  setBiometricEnabled: (biometricEnabled) => set({ biometricEnabled }),
  setLocked: (isLocked) => set({ isLocked }),
  setDrawerOpen: (drawerOpen) => set({ drawerOpen }),
  setLastSyncedAt: (lastSyncedAt) => set({ lastSyncedAt }),
  resetOnSignOut: () =>
    set({
      activeBusinessId: null,
      activeBusinessName: null,
      activeBusinessRole: null,
      isLocked: false,
      drawerOpen: false,
      lastSyncedAt: null,
    }),
}));
