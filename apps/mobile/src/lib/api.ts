import { ApiClientError, createApiClient } from '@hrm/api-client';
import type { AuthTokens } from '@hrm/shared-types';
import { QueryClient } from '@tanstack/react-query';
import Constants from 'expo-constants';
import { useAuth } from '@/features/auth/auth-store';
import { resolveApiUrl } from './api-url';
import { CACHE_MAX_AGE_MS } from './query-cache';
import { secureTokens } from './secure-storage';

/**
 * Set with EXPO_PUBLIC_API_BASE_URL. In development a `localhost` address is replaced by this
 * computer's address on the network, so phones and emulators work without extra setup.
 */
const configuredBaseUrl: unknown = process.env.EXPO_PUBLIC_API_BASE_URL;
export const apiBaseUrl: string = resolveApiUrl(
  typeof configuredBaseUrl === 'string' && configuredBaseUrl.length > 0
    ? configuredBaseUrl
    : 'http://localhost:3100/api/v1',
  __DEV__ ? Constants.expoConfig?.hostUri : null,
);

export type RefreshOutcome = 'ok' | 'rejected' | 'offline';

let refreshInFlight: Promise<RefreshOutcome> | null = null;

/**
 * Rotates the keystore refresh token; concurrent callers share one request (rotation is
 * single-use). Only a definitive 401 ends the session; network errors keep the stored token so
 * the app can keep working offline (ADR-023).
 */
export function tryRefresh(): Promise<RefreshOutcome> {
  refreshInFlight ??= (async (): Promise<RefreshOutcome> => {
    const refreshToken = await secureTokens.getRefreshToken();
    if (!refreshToken) return 'rejected';
    try {
      const tokens = await api.post<AuthTokens>(
        '/auth/refresh',
        { refreshToken, tokenTransport: 'body' },
        { skipAuthRefresh: true },
      );
      await storeTokens(tokens);
      return 'ok';
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        await secureTokens.clear();
        useAuth.getState().clear();
        return 'rejected';
      }
      return 'offline';
    }
  })().finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

export async function refreshAccessToken(): Promise<boolean> {
  return (await tryRefresh()) === 'ok';
}

export async function storeTokens(tokens: AuthTokens): Promise<void> {
  useAuth.getState().setAccessToken(tokens.accessToken);
  if (tokens.refreshToken) await secureTokens.setRefreshToken(tokens.refreshToken);
}

export const api = createApiClient({
  baseUrl: apiBaseUrl,
  getAccessToken: () => useAuth.getState().accessToken,
  onUnauthorized: () => refreshAccessToken(),
});

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        // Kept as long as the offline cache may be (persisted queries must outlive it in memory).
        gcTime: CACHE_MAX_AGE_MS,
        retry: (count, error) =>
          !(error instanceof ApiClientError && error.status >= 400 && error.status < 500) &&
          count < 2,
      },
    },
  });
}

/** The app's single query client (the layout provides it; sign-out clears it). */
export const queryClient = createQueryClient();

export function errorMessage(error: unknown): string {
  if (error instanceof ApiClientError && error.isNetworkError)
    return `Cannot reach the API at ${apiBaseUrl}.`;
  return error instanceof Error ? error.message : 'Unexpected error';
}
