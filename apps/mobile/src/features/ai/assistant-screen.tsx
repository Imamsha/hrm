import type { AiConversationDetails, AiConversationItem, AiStatus } from '@hrm/shared-types';
import { aiMessageSchema } from '@hrm/validation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button, Card, Text } from '@/components/primitives';
import { Banner, ListRow, QueryState, Screen, TextField } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useOnline } from '@/lib/offline';

/** Not in the offline cache: questions and answers can be personal (ADR-023). */
const AI = ['ai'] as const;

const STATUS_NOTE = {
  OK: null,
  REFUSED: 'The assistant could not answer this.',
  ERROR: 'The assistant had a problem. Try again.',
  LIMITED: 'You have reached the assistant limit for today.',
} as const;

function Conversation({ details }: { details: AiConversationDetails }) {
  return (
    <>
      {details.messages.map((m) => (
        <Card key={m.id}>
          <Text variant="caption" muted>
            {m.role === 'USER' ? 'You' : 'HR assistant'}
          </Text>
          <Text>{m.content}</Text>
          {m.citations.length ? (
            <Text variant="caption" muted>
              Sources: {m.citations.map((c) => `[${c.ref}] ${c.title}`).join(', ')}
            </Text>
          ) : null}
          {STATUS_NOTE[m.status] ? (
            <Text variant="caption" muted>
              {STATUS_NOTE[m.status]}
            </Text>
          ) : null}
        </Card>
      ))}
    </>
  );
}

/** The HR assistant: questions about policies and my own records (ADR-020). */
export function AssistantScreen() {
  const online = useOnline();
  const qc = useQueryClient();
  const [active, setActive] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const status = useQuery({
    queryKey: [...AI, 'status'],
    queryFn: () => api.get<AiStatus>('/ai/status'),
  });
  const list = useQuery({
    queryKey: [...AI, 'conversations'],
    queryFn: () => api.get<AiConversationItem[]>('/ai/conversations'),
    enabled: status.data?.canUse === true,
  });
  const details = useQuery({
    queryKey: [...AI, 'conversation', active],
    queryFn: () => api.get<AiConversationDetails>(`/ai/conversations/${active ?? ''}`),
    enabled: !!active,
  });
  const send = useMutation({
    mutationFn: (message: string) =>
      active
        ? api.post<AiConversationDetails>(`/ai/conversations/${active}/messages`, { message })
        : api.post<AiConversationDetails>('/ai/conversations', { message }),
    onSuccess: (res) => {
      qc.setQueryData([...AI, 'conversation', res.id], res);
      setActive(res.id);
      setDraft('');
      void qc.invalidateQueries({ queryKey: [...AI, 'conversations'] });
      void qc.invalidateQueries({ queryKey: [...AI, 'status'] });
    },
    onError: (e) => {
      setProblem(errorMessage(e));
    },
  });
  const s = status.data;

  if (status.isPending || status.error || !s)
    return (
      <Screen title="HR assistant">
        <QueryState
          pending={status.isPending && online}
          error={status.error ? errorMessage(status.error) : null}
          errorTitle="Could not reach the assistant"
          onRetry={() => void status.refetch()}
        />
        {!online && !s ? <Text muted>The assistant needs a connection.</Text> : null}
      </Screen>
    );
  if (!s.canUse)
    return (
      <Screen title="HR assistant">
        <Text muted>
          {s.provider === 'disabled' || !s.organizationEnabled
            ? 'The HR assistant is not turned on for your organization.'
            : 'You do not have access to the HR assistant.'}
        </Text>
      </Screen>
    );

  const canContinue = !active || details.data?.canContinue !== false;
  return (
    <Screen title="HR assistant">
      <Banner>
        Answers come from your organization&apos;s policies and your own records. Check anything
        important with HR.
      </Banner>
      {s.dailyMessageLimit !== null ? (
        <Text variant="caption" muted>
          {String(s.messagesToday)} of {String(s.dailyMessageLimit)} questions used today
        </Text>
      ) : null}
      {active ? (
        <>
          <Button
            label="New conversation"
            variant="outline"
            onPress={() => {
              setActive(null);
              setProblem(null);
            }}
          />
          {details.data ? <Conversation details={details.data} /> : <Text muted>Loading…</Text>}
        </>
      ) : list.data?.length ? (
        <Card>
          <Text variant="label">Earlier conversations</Text>
          {list.data.slice(0, 10).map((c) => (
            <ListRow
              key={c.id}
              title={c.title}
              subtitle={c.updatedAt.slice(0, 10)}
              onPress={() => {
                setActive(c.id);
              }}
            />
          ))}
        </Card>
      ) : null}
      {canContinue ? (
        <>
          <TextField
            label={active ? 'Ask a follow-up' : 'Ask a question'}
            value={draft}
            onChangeText={setDraft}
            multiline
            maxLength={4000}
          />
          {problem ? <Banner tone="destructive">{problem}</Banner> : null}
          <Button
            label="Ask"
            disabled={!online}
            loading={send.isPending}
            onPress={() => {
              const parsed = aiMessageSchema.safeParse({ message: draft });
              if (!parsed.success) {
                setProblem(parsed.error.issues[0]?.message ?? 'Type a question');
                return;
              }
              setProblem(null);
              send.mutate(parsed.data.message);
            }}
          />
        </>
      ) : (
        <Text muted>This conversation is full. Start a new one.</Text>
      )}
    </Screen>
  );
}
