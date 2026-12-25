import AsyncStorage from '@react-native-async-storage/async-storage';
import { createAsyncStoragePersister } from '@tanstack/query-async-storage-persister';
import type { Query } from '@tanstack/react-query';

/**
 * Offline read cache (ADR-023). Only these query-key prefixes are written to the phone:
 * attendance, leave and the expense claim list. Payslips, documents, the profile and bank or
 * statutory details are never persisted.
 */
const CACHEABLE: readonly (readonly string[])[] = [['time'], ['leave'], ['expenses', 'claims']];

export const CACHE_MAX_AGE_MS = 7 * 24 * 3_600_000;

export function isCacheable(key: readonly unknown[]): boolean {
  return CACHEABLE.some((prefix) => prefix.every((part, i) => key[i] === part));
}

export const shouldPersist = (q: Query): boolean =>
  q.state.status === 'success' && isCacheable(q.queryKey);

const storageKey = (userId: string) => `hrm.cache.${userId}`;

export function persisterFor(userId: string) {
  return createAsyncStoragePersister({
    storage: AsyncStorage,
    key: storageKey(userId),
    throttleTime: 1_000,
  });
}

export function clearPersistedCache(userId: string): Promise<void> {
  return AsyncStorage.removeItem(storageKey(userId));
}
