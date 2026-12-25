import * as SecureStore from 'expo-secure-store';

const REFRESH_TOKEN_KEY = 'hrm.auth.refreshToken';

/**
 * Only the refresh token is persisted, and only in the OS keystore (Keychain / Android Keystore),
 * never in AsyncStorage. Access tokens stay in memory.
 */
const options: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

export const secureTokens = {
  getRefreshToken(): Promise<string | null> {
    return SecureStore.getItemAsync(REFRESH_TOKEN_KEY, options);
  },

  setRefreshToken(token: string): Promise<void> {
    return SecureStore.setItemAsync(REFRESH_TOKEN_KEY, token, options);
  },

  clear(): Promise<void> {
    return SecureStore.deleteItemAsync(REFRESH_TOKEN_KEY, options);
  },
};

/** Small JSON values kept in the keystore (offline punch queue, app lock). */
export const secureJson = {
  async get<T>(key: string): Promise<T | null> {
    const raw = await SecureStore.getItemAsync(key, options);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  },
  set(key: string, value: unknown): Promise<void> {
    return SecureStore.setItemAsync(key, JSON.stringify(value), options);
  },
  remove(key: string): Promise<void> {
    return SecureStore.deleteItemAsync(key, options);
  },
};

/** Keystore keys must be [A-Za-z0-9._-]; user ids are UUIDs. */
export const userKey = (name: string, userId: string) => `hrm.${name}.${userId}`;
