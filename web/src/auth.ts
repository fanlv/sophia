import { useEffect, useState } from 'react';
import { setGroupChatCacheUser } from './utils/groupChatCache';
import { canReadMessagePresets, setMessagePresetCacheUser } from './utils/messagePresets';
import { setLocalSentHistoryAccount } from './utils/sentMessageHistory';

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  roleIds: string[];
  chatAgentIds?: string[];
  status: string;
  mustChangePassword: boolean;
  totpEnabled?: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  createdBy?: string;
}

export interface AuthPrincipal {
  user: AuthUser;
  permissions: string[];
  csrfToken: string;
}

const AUTH_CHANGED_EVENT = 'quartet:auth-changed';
export const AUTH_EXPIRED_EVENT = 'quartet:auth-expired';

let currentPrincipal: AuthPrincipal | null = null;

export function setAuthPrincipal(principal: AuthPrincipal | null) {
  setGroupChatCacheUser(principal?.permissions.includes('job.read') && !principal.permissions.includes('chat.use') &&
    !principal.user.mustChangePassword ? principal.user.id : undefined);
  setLocalSentHistoryAccount(principal?.user.id, principal?.user.createdBy === 'system');
  if (currentPrincipal?.user.id !== principal?.user.id ||
      currentPrincipal?.csrfToken !== principal?.csrfToken ||
      canReadMessagePresets(currentPrincipal?.permissions) !== canReadMessagePresets(principal?.permissions)) {
    setMessagePresetCacheUser(canReadMessagePresets(principal?.permissions) ? principal?.user.id : undefined);
  }
  currentPrincipal = principal;
  window.dispatchEvent(new CustomEvent(AUTH_CHANGED_EVENT, { detail: principal }));
}

export function getCSRFToken(): string {
  return currentPrincipal?.csrfToken ?? '';
}

export function useAuthPrincipal(): AuthPrincipal | null {
  const [principal, setPrincipal] = useState<AuthPrincipal | null>(() => currentPrincipal);
  useEffect(() => {
    const update = (event: Event) => setPrincipal((event as CustomEvent<AuthPrincipal | null>).detail);
    window.addEventListener(AUTH_CHANGED_EVENT, update);
    return () => window.removeEventListener(AUTH_CHANGED_EVENT, update);
  }, []);
  return principal;
}

