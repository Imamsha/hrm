import type { GoalCheckInItem, GoalItem, SurveyItem } from '@hrm/shared-types';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

/** Not in the offline cache (ADR-023 allowlist). */
export const TALENT = ['talent'] as const;

export const useMyGoals = () =>
  useQuery({
    queryKey: [...TALENT, 'goals'],
    queryFn: async () =>
      (
        await api.getPage<GoalItem>('/goals', {
          query: { ownerType: 'EMPLOYEE', pageSize: 100 },
        })
      ).items,
  });

export const useGoalHistory = (id: string | null) =>
  useQuery({
    queryKey: [...TALENT, 'goal-history', id],
    queryFn: () => api.get<GoalCheckInItem[]>(`/goals/${id ?? ''}/check-ins`),
    enabled: !!id,
  });

export function useCheckIn(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { progress?: string; current?: string; note: string }) =>
      api.post(`/goals/${id}/check-ins`, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: TALENT }),
  });
}

export const useSurveys = () =>
  useQuery({
    queryKey: [...TALENT, 'surveys'],
    queryFn: () => api.get<SurveyItem[]>('/engagement/surveys'),
  });

export function useRespond(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (answers: Record<string, number | string | null>) =>
      api.post(`/engagement/surveys/${id}/responses`, { answers }),
    onSuccess: () => qc.invalidateQueries({ queryKey: [...TALENT, 'surveys'] }),
  });
}

/** "42.50" → "42.5%". */
export const pct = (v: string) => `${v.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1')}%`;
