import type { SessionInfo } from '@hrm/shared-types';
import { create } from 'zustand';

export type AuthStatus = 'loading' | 'authenticated' | 'anonymous';

interface AuthState {
  status: AuthStatus;
  /** Access token is kept in memory only; the refresh token lives in the OS keystore. */
  accessToken: string | null;
  session: SessionInfo | null;
  /** The session was restored from the phone without reaching the server (offline start). */
  offline: boolean;
  setAccessToken: (token: string | null) => void;
  setSession: (session: SessionInfo, offline?: boolean) => void;
  clear: () => void;
}

export const useAuth = create<AuthState>()((set) => ({
  status: 'loading',
  accessToken: null,
  session: null,
  offline: false,
  setAccessToken: (accessToken) => {
    set({ accessToken });
  },
  setSession: (session, offline = false) => {
    set({ session, offline, status: 'authenticated' });
  },
  clear: () => {
    set({ accessToken: null, session: null, offline: false, status: 'anonymous' });
  },
}));
