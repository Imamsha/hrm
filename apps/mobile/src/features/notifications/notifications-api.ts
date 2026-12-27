import type {
  NotificationItem,
  NotificationPage,
  NotificationPreferenceItem,
} from '@hrm/shared-types';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

/** Not in the offline cache: bodies can carry names and dates (ADR-024). */
export const NOTES = ['notifications'] as const;

export const useUnreadCount = () =>
  useQuery({
    queryKey: [...NOTES, 'unread'],
    queryFn: () => api.get<{ unread: number }>('/me/notifications/unread-count'),
    refetchInterval: 60_000,
  });

export const useInbox = (unread: boolean) =>
  useInfiniteQuery({
    queryKey: [...NOTES, 'list', unread],
    queryFn: ({ pageParam }) =>
      api.get<NotificationPage>('/me/notifications', {
        query: {
          limit: 25,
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
    onSettled: () => qc.invalidateQueries({ queryKey: NOTES }),
  });
}

export function useMarkAllRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<{ updated: number }>('/me/notifications/read-all'),
    onSettled: () => qc.invalidateQueries({ queryKey: NOTES }),
  });
}

export const usePushPreferences = () =>
  useQuery({
    queryKey: [...NOTES, 'preferences'],
    queryFn: () => api.get<NotificationPreferenceItem[]>('/me/notification-preferences'),
  });

export function useSetPushPreference() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (p: { category: string; pushEnabled: boolean }) =>
      api.put<NotificationPreferenceItem[]>('/me/notification-preferences', { preferences: [p] }),
    onSuccess: (data) => {
      qc.setQueryData([...NOTES, 'preferences'], data);
    },
  });
}

/** Where a notification opens in the app; the inbox when there is no screen for it on mobile. */
export type AppPath =
  | '/inbox'
  | '/approvals'
  | '/leave'
  | '/attendance'
  | '/documents'
  | '/timesheet'
  | '/goals'
  | '/surveys'
  | `/expenses/${string}`
  | `/helpdesk/${string}`
  | `/surveys/${string}`;

export function appPathFor(n: {
  category: string;
  entityType: string | null;
  entityId: string | null;
  type?: string;
}): AppPath {
  if (n.category === 'APPROVALS') return '/approvals';
  if (n.category === 'DOCUMENTS') return '/documents';
  if (n.type?.startsWith('attendance.')) return '/attendance';
  const id = n.entityId;
  switch (n.entityType) {
    case 'LEAVE_REQUEST':
    case 'WFH_REQUEST':
      return '/leave';
    case 'ATTENDANCE_REGULARIZATION':
      return '/attendance';
    case 'EXPENSE_CLAIM':
      return id ? `/expenses/${id}` : '/inbox';
    case 'TIMESHEET':
      return '/timesheet';
    case 'TICKET':
      return id ? `/helpdesk/${id}` : '/inbox';
    case 'SURVEY':
      return id ? `/surveys/${id}` : '/surveys';
    default:
      return '/inbox';
  }
}

/** "5 min ago", "Yesterday", or a date. */
export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return 'Just now';
  if (s < 3600) return `${String(Math.floor(s / 60))} min ago`;
  if (s < 86_400) return `${String(Math.floor(s / 3600))} h ago`;
  if (s < 2 * 86_400) return 'Yesterday';
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}
