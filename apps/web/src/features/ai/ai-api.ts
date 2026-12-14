import type {
  AiConversationDetails,
  AiConversationItem,
  AiSettings,
  AiStatus,
  AiUsageSummary,
  KnowledgeSourceItem,
} from '@hrm/shared-types';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, errorMessage } from '@/lib/api';

export const AI = ['ai'] as const;

export const useAiStatus = () =>
  useQuery({ queryKey: [...AI, 'status'], queryFn: () => api.get<AiStatus>('/ai/status') });
export const useConversations = (enabled: boolean) =>
  useQuery({
    queryKey: [...AI, 'conversations'],
    queryFn: () => api.get<AiConversationItem[]>('/ai/conversations'),
    enabled,
  });
export const useConversation = (id: string | null) =>
  useQuery({
    queryKey: [...AI, 'conversation', id],
    queryFn: () => api.get<AiConversationDetails>(`/ai/conversations/${id ?? ''}`),
    enabled: !!id,
  });
export const useAiSettings = () =>
  useQuery({ queryKey: [...AI, 'settings'], queryFn: () => api.get<AiSettings>('/ai/settings') });
export const useKnowledge = () =>
  useQuery({
    queryKey: [...AI, 'knowledge'],
    queryFn: () => api.get<KnowledgeSourceItem[]>('/ai/knowledge'),
  });
export const useAiUsage = (month: string) =>
  useQuery({
    queryKey: [...AI, 'usage', month],
    queryFn: () => api.get<AiUsageSummary>('/ai/usage', { query: { month } }),
  });

/** Runs a mutation, refreshes AI data and keeps the last error for display. */
export function useAiAct() {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onSuccess: async () => {
      setError(null);
      await queryClient.invalidateQueries({ queryKey: AI });
    },
    onError: (e) => {
      setError(errorMessage(e));
    },
  });
  return { error, setError, run };
}

export const PROVIDER_LABEL: Record<AiStatus['provider'], string> = {
  disabled: 'Not configured',
  anthropic: 'Claude (Anthropic)',
  'openai-compatible': 'OpenAI-compatible endpoint',
};
