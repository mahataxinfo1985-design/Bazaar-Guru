import React, { createContext, useContext } from 'react';
import { ActionPermission, BusinessRole, ResourceScope } from '../types/workspace';
import { hasPermission } from '../services/auth/rbacService';

export interface PermissionContextValue {
  role: BusinessRole | null;
  businessId: string | null;
  can: (action: ActionPermission, resource: ResourceScope) => boolean;
  canAccessTab: (tabId: string) => boolean;
}

const PermissionContext = createContext<PermissionContextValue>({
  role: null,
  businessId: null,
  can: () => false,
  canAccessTab: () => true,
});

/**
 * Authoritative navigation tab permission matrix aligned with `rbacService.ROLE_PERMISSIONS`.
 */
export function canAccessNavigationTab(
  role: BusinessRole | null | undefined,
  tabId: string
): boolean {
  // When no active business role is bound yet (pre-auth / legacy local preview), fail open only for navigation rendering
  // while actual mutations stay server- and handle-gated.
  if (!role) return true;

  switch (tabId) {
    case 'dashboard':
      return true;
    case 'sales':
      return hasPermission(role, 'view', 'sales');
    case 'sales-create':
      return hasPermission(role, 'create', 'sales');
    case 'purchase':
      return hasPermission(role, 'view', 'purchases');
    case 'purchases-create':
    case 'purchase-create':
      return hasPermission(role, 'create', 'purchases');
    case 'banking':
      return hasPermission(role, 'view', 'banking');
    case 'parties':
      return (
        hasPermission(role, 'view', 'parties') ||
        hasPermission(role, 'view', 'customers') ||
        hasPermission(role, 'view', 'suppliers')
      );
    case 'items':
      return hasPermission(role, 'view', 'inventory');
    case 'accounting':
      return hasPermission(role, 'view', 'accounting');
    case 'reports':
      return hasPermission(role, 'view', 'reports');
    case 'team_members':
      return hasPermission(role, 'view', 'team');
    case 'client_collab':
      return hasPermission(role, 'view', 'documents');
    case 'expenses':
      return hasPermission(role, 'view', 'expenses');
    case 'settings':
      return hasPermission(role, 'view', 'settings') || hasPermission(role, 'view', 'team');
    default:
      return true;
  }
}

export function PermissionProvider({
  role,
  businessId,
  children,
}: {
  role: BusinessRole | null;
  businessId: string | null;
  children: React.ReactNode;
}) {
  const can = (action: ActionPermission, resource: ResourceScope): boolean => {
    if (!role) return false;
    return hasPermission(role, action, resource);
  };

  const canAccessTab = (tabId: string): boolean => canAccessNavigationTab(role, tabId);

  return (
    <PermissionContext.Provider value={{ role, businessId, can, canAccessTab }}>
      {children}
    </PermissionContext.Provider>
  );
}

export function usePermissions(): PermissionContextValue {
  return useContext(PermissionContext);
}
