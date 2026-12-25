import type { HelpdeskCategoryItem, TicketDetails, TicketItem } from '@hrm/shared-types';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

/** Not in the offline cache (ADR-023 allowlist). */
export const HELPDESK = ['helpdesk'] as const;

export const STATUS_LABEL = {
  OPEN: 'Open',
  IN_PROGRESS: 'In progress',
  WAITING_ON_REQUESTER: 'Waiting for you',
  RESOLVED: 'Resolved',
  CLOSED: 'Closed',
} as const;

export const useMyTickets = () =>
  useQuery({
    queryKey: [...HELPDESK, 'tickets'],
    queryFn: () => api.get<TicketItem[]>('/helpdesk/tickets', { query: { scope: 'mine' } }),
  });

export const useCategories = () =>
  useQuery({
    queryKey: [...HELPDESK, 'categories'],
    queryFn: () => api.get<HelpdeskCategoryItem[]>('/helpdesk/categories'),
  });

export const useTicket = (id: string) =>
  useQuery({
    queryKey: [...HELPDESK, 'ticket', id],
    queryFn: () => api.get<TicketDetails>(`/helpdesk/tickets/${id}`),
  });

export function useReply(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: string) =>
      api.post(`/helpdesk/tickets/${id}/comments`, { body, internal: false }),
    onSuccess: () => qc.invalidateQueries({ queryKey: HELPDESK }),
  });
}

export function useRaiseTicket() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: object) => api.post<TicketItem>('/helpdesk/tickets', body),
    onSuccess: () => qc.invalidateQueries({ queryKey: HELPDESK }),
  });
}
