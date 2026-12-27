import { ApiClientError } from '@hrm/api-client';
import type { PunchDirectionValue, TodayAttendance } from '@hrm/shared-types';
import { randomUUID } from 'expo-crypto';
import { create } from 'zustand';
import { onSignOut } from '@/features/auth/session';
import { api, queryClient } from '@/lib/api';
import { secureJson, userKey } from '@/lib/secure-storage';

/** A clock-in captured while offline, waiting to be sent (ADR-023). */
export interface QueuedPunch {
  clientPunchId: string;
  direction: PunchDirectionValue;
  /** Device time of the punch (ISO). */
  capturedAt: string;
  latitude?: string;
  longitude?: string;
  /** Metres, and when the phone measured the position. */
  accuracy?: number;
  locatedAt?: string;
}

export interface RejectedPunch {
  punch: QueuedPunch;
  message: string;
}

/** Kept small: the queue lives in the keystore. */
export const MAX_QUEUED_PUNCHES = 8;
export const TODAY_KEY = ['time', 'today'] as const;

interface QueueState {
  items: QueuedPunch[];
  rejected: RejectedPunch[];
  sending: boolean;
}

export const usePunchQueue = create<QueueState>()(() => ({
  items: [],
  rejected: [],
  sending: false,
}));

const queueKey = (userId: string) => userKey('punchQueue', userId);

onSignOut(async (userId) => {
  await secureJson.remove(queueKey(userId));
  usePunchQueue.setState({ items: [], rejected: [], sending: false });
});

async function save(userId: string, items: QueuedPunch[]): Promise<void> {
  usePunchQueue.setState({ items });
  if (items.length) await secureJson.set(queueKey(userId), items);
  else await secureJson.remove(queueKey(userId));
}

export async function loadPunchQueue(userId: string): Promise<void> {
  const items = (await secureJson.get<QueuedPunch[]>(queueKey(userId))) ?? [];
  usePunchQueue.setState({ items, rejected: [] });
}

export const newPunchId = (): string => randomUUID();

/** Direction of the next punch, counting punches still waiting in the queue. */
export function nextDirection(
  today: Pick<TodayAttendance, 'nextDirection'> | undefined,
  queue: QueuedPunch[],
): PunchDirectionValue {
  const last = queue.at(-1);
  if (last) return last.direction === 'IN' ? 'OUT' : 'IN';
  return today?.nextDirection ?? 'IN';
}

export async function enqueuePunch(userId: string, punch: QueuedPunch): Promise<void> {
  const { items } = usePunchQueue.getState();
  if (items.length >= MAX_QUEUED_PUNCHES)
    throw new Error('Too many punches are waiting to be sent. Connect to send them first.');
  await save(userId, [...items, punch]);
}

export function dismissRejected(): void {
  usePunchQueue.setState({ rejected: [] });
}

/**
 * Sends queued punches oldest first. A network error stops (they stay queued); a punch the server
 * refuses leaves the queue with its reason; the server's answer for today replaces the cache.
 */
export async function flushPunchQueue(userId: string): Promise<void> {
  if (usePunchQueue.getState().sending) return;
  usePunchQueue.setState({ sending: true });
  try {
    for (;;) {
      const [punch] = usePunchQueue.getState().items;
      if (!punch) return;
      try {
        const today = await api.post<TodayAttendance>('/me/attendance/punches', {
          source: 'MOBILE',
          ...punch,
        });
        queryClient.setQueryData(TODAY_KEY, today);
      } catch (err) {
        // Keep the punch for later unless the server refused this punch itself.
        const later =
          !(err instanceof ApiClientError) ||
          err.isNetworkError ||
          err.status >= 500 ||
          err.status === 401 ||
          err.status === 429;
        if (later) return;
        usePunchQueue.setState((s) => ({
          rejected: [...s.rejected, { punch, message: err.message }],
        }));
      }
      await save(userId, usePunchQueue.getState().items.slice(1));
    }
  } finally {
    usePunchQueue.setState({ sending: false });
  }
}
