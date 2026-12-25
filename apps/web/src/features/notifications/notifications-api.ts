import type {
  NotificationItem,
  NotificationPage,
  NotificationPreferenceItem,
} from '@hrm/shared-types';
import {
  type InfiniteData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { api } from '@/lib/api';

export const NOTES = ['notifications'] as const;

/** Unread badge: polled, and refreshed whenever the window regains focus. */
export const useUnreadCount = () =>
  useQuery({
    queryKey: [...NOTES, 'unread'],
    queryFn: () => api.get<{ unread: number }>('/me/notifications/unread-count'),
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });

export const useNotifications = (unread = false, limit = 20, enabled = true) =>
  useInfiniteQuery({
    enabled,
    queryKey: [...NOTES, 'list', { unread, limit }],
    queryFn: ({ pageParam }) =>
      api.get<NotificationPage>('/me/notifications', {
        query: {
          limit,
          ...(unread ? { unread: 'true' } : {}),
          ...(pageParam ? { before: pageParam } : {}),
        },
      }),
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

export function useMarkRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post<NotificationItem>(`/me/notifications/${id}/read`),
    onSuccess: (item) => {
      qc.setQueriesData<InfiniteData<NotificationPage>>({ queryKey: [...NOTES, 'list'] }, (d) =>
        d
          ? {
              ...d,
              pages: d.pages.map((p) => ({
                ...p,
                items: p.items.map((n) => (n.id === item.id ? item : n)),
              })),
            }
          : d,
      );
      void qc.invalidateQueries({ queryKey: [...NOTES, 'unread'] });
    },
  });
}

export function useMarkAllRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<{ updated: number }>('/me/notifications/read-all'),
    onSuccess: () => void qc.invalidateQueries({ queryKey: NOTES }),
  });
}

export const usePreferences = () =>
  useQuery({
    queryKey: [...NOTES, 'preferences'],
    queryFn: () => api.get<NotificationPreferenceItem[]>('/me/notification-preferences'),
  });

export function useSetPreference() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (p: { category: string; pushEnabled: boolean }) =>
      api.put<NotificationPreferenceItem[]>('/me/notification-preferences', { preferences: [p] }),
    onSuccess: (data) => {
      qc.setQueryData([...NOTES, 'preferences'], data);
    },
  });
}

/** "5 min ago", "Yesterday", or a date. */
export function when(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return 'Just now';
  if (s < 3600) return `${String(Math.floor(s / 60))} min ago`;
  if (s < 86_400) return `${String(Math.floor(s / 3600))} h ago`;
  if (s < 2 * 86_400) return 'Yesterday';
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
