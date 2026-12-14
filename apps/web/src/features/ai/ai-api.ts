import type {
  AiConversationDetails,
  AiConversationItem,
  AiSettings,
  AiStatus,
  AiSuggestion,
  AiUsageSummary,
  KnowledgeSourceItem,
} from '@hrm/shared-types';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { authorizedFetch } from '@/features/recruitment/recruit-api';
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

/**
 * AI suggestions inside the modules (Phase 12b, ADR-021). Buttons only appear when the deployment
 * has a provider and the organization has turned AI on; whether the person may use a feature is
 * decided by the API (the same permission as the screen it sits on).
 */
export function useAiAvailable(): boolean {
  const s = useAiStatus();
  return !!s.data && s.data.provider !== 'disabled' && s.data.organizationEnabled;
}

export const aiPost = <T>(path: string, body: object = {}) => api.post<AiSuggestion<T>>(path, body);

/** Multipart AI call (document or image in `file`, plus optional text fields). */
export async function aiUpload<T>(
  path: string,
  file: File | null,
  fields: Record<string, string> = {},
): Promise<AiSuggestion<T>> {
  const form = new FormData();
  if (file) form.append('file', file);
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  const res = await authorizedFetch(path, { method: 'POST', body: form });
  return ((await res.json()) as { data: AiSuggestion<T> }).data;
}

/** One AI suggestion: run it, keep the latest result and error, refresh the usage counter. */
export function useAiSuggestion<T>() {
  const queryClient = useQueryClient();
  const [result, setResult] = useState<AiSuggestion<T> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const run = async (fn: () => Promise<AiSuggestion<T>>): Promise<AiSuggestion<T> | null> => {
    setPending(true);
    setError(null);
    try {
      const r = await fn();
      setResult(r);
      return r;
    } catch (e) {
      setError(errorMessage(e));
      return null;
    } finally {
      setPending(false);
      void queryClient.invalidateQueries({ queryKey: [...AI, 'status'] });
    }
  };
  const clear = () => {
    setResult(null);
    setError(null);
  };
  return { result, error, pending, run, clear };
}
