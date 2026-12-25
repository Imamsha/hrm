import type { AuthTokens, LoginResult, SessionInfo } from '@hrm/shared-types';
import { api, queryClient, storeTokens, tryRefresh } from '@/lib/api';
import { clearPersistedCache } from '@/lib/query-cache';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { secureTokens } from '@/lib/secure-storage';
import { useAuth } from './auth-store';

/**
 * The last session (name, e-mail, roles, permissions — no tokens) in app storage, so the app opens
 * offline (ADR-023). Tokens stay in the keystore.
 */
const SESSION_KEY = 'hrm.session';
async function cachedSession(): Promise<SessionInfo | null> {
  try {
    const raw = await AsyncStorage.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as SessionInfo) : null;
  } catch {
    return null;
  }
}

/** Runs on sign-out for per-user data (offline punch queue, app lock). */
const signOutHooks: ((userId: string) => Promise<void>)[] = [];
export function onSignOut(hook: (userId: string) => Promise<void>): void {
  signOutHooks.push(hook);
}

/** Runs before the server session ends, while requests still work (push token release). */
const beforeSignOutHooks: ((userId: string) => Promise<void>)[] = [];
export function beforeSignOut(hook: (userId: string) => Promise<void>): void {
  beforeSignOutHooks.push(hook);
}

export async function loadSession(): Promise<SessionInfo> {
  const session = await api.get<SessionInfo>('/auth/me');
  useAuth.getState().setSession(session);
  await AsyncStorage.setItem(SESSION_KEY, JSON.stringify(session));
  return session;
}

/**
 * App start: restore the session from the keystore refresh token. Without a connection the last
 * session is used read-only until the server can be reached; a rejected token signs out.
 */
export async function bootstrapSession(): Promise<void> {
  const outcome = await tryRefresh();
  if (outcome === 'ok') {
    try {
      await loadSession();
      return;
    } catch {
      /* fall through to the cached session */
    }
  }
  if (outcome !== 'rejected') {
    const cached = await cachedSession();
    if (cached) {
      useAuth.getState().setSession(cached, true);
      return;
    }
  }
  useAuth.getState().clear();
}

/** Back online after an offline start: get a fresh token and session. */
export async function resumeOnlineSession(): Promise<void> {
  if (!useAuth.getState().offline) return;
  const outcome = await tryRefresh();
  if (outcome === 'ok') await loadSession();
}

/** Returns an MFA token when a second factor is required, otherwise completes sign-in. */
export async function signIn(
  email: string,
  password: string,
): Promise<{ mfaToken: string } | null> {
  const result = await api.post<LoginResult>(
    '/auth/login',
    { email, password, tokenTransport: 'body' },
    { skipAuthRefresh: true },
  );
  if (result.mfaRequired) return { mfaToken: result.mfaToken };
  await storeTokens(result);
  await loadSession();
  return null;
}

export async function verifyMfa(mfaToken: string, code: string): Promise<void> {
  const tokens = await api.post<AuthTokens>(
    '/auth/mfa/verify',
    { mfaToken, code, tokenTransport: 'body' },
    { skipAuthRefresh: true },
  );
  await storeTokens(tokens);
  await loadSession();
}

/** Signs out and removes everything this user left on the phone. */
export async function signOut(): Promise<void> {
  const userId = useAuth.getState().session?.user.id;
  if (userId)
    for (const hook of beforeSignOutHooks) {
      try {
        await hook(userId);
      } catch {
        /* best effort: sign-out must not be blocked */
      }
    }
  try {
    await api.post('/auth/logout', {}, { skipAuthRefresh: true });
  } catch {
    /* offline: the server session expires on its own; local data is still removed */
  } finally {
    queryClient.clear();
    await secureTokens.clear();
    await AsyncStorage.removeItem(SESSION_KEY);
    if (userId) {
      await clearPersistedCache(userId);
      for (const hook of signOutHooks) await hook(userId);
    }
    useAuth.getState().clear();
  }
}
