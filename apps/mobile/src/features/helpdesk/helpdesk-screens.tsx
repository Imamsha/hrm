import { ticketSchema } from '@hrm/validation';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Button, Card, Text } from '@/components/primitives';
import { Banner, Choice, Field, ListRow, QueryState, Screen, TextField } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { useOnline } from '@/lib/offline';
import {
  STATUS_LABEL,
  useCategories,
  useMyTickets,
  useRaiseTicket,
  useReply,
  useTicket,
} from './helpdesk-api';

/** My helpdesk tickets. */
export function TicketsScreen() {
  const router = useRouter();
  const online = useOnline();
  const tickets = useMyTickets();
  return (
    <Screen
      title="Helpdesk"
      refreshing={tickets.isRefetching}
      onRefresh={() => void tickets.refetch()}
    >
      <Button
        label="Ask the helpdesk"
        disabled={!online}
        onPress={() => {
          router.push('/helpdesk/new');
        }}
      />
      <QueryState
        pending={tickets.isPending && online}
        error={tickets.error ? errorMessage(tickets.error) : null}
        errorTitle="Could not load your tickets"
        onRetry={() => void tickets.refetch()}
      />
      {tickets.data?.length === 0 ? <Text muted>No tickets yet.</Text> : null}
      {tickets.data?.length ? (
        <Card>
          {tickets.data.map((t) => (
            <ListRow
              key={t.id}
              title={t.subject}
              subtitle={`${t.number} · ${t.category.name} · ${STATUS_LABEL[t.status]}`}
              onPress={() => {
                router.push({ pathname: '/helpdesk/[id]', params: { id: t.id } });
              }}
            />
          ))}
        </Card>
      ) : null}
    </Screen>
  );
}

/** Raise a ticket. */
export function NewTicketScreen() {
  const router = useRouter();
  const online = useOnline();
  const categories = useCategories();
  const raise = useRaiseTicket();
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [priority, setPriority] = useState<'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT'>('MEDIUM');
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const active = (categories.data ?? []).filter((c) => c.status === 'ACTIVE');
  return (
    <Screen>
      <QueryState
        pending={categories.isPending}
        error={categories.error ? errorMessage(categories.error) : null}
        errorTitle="Could not load the categories"
        onRetry={() => void categories.refetch()}
      />
      <Choice
        label="Category"
        value={categoryId}
        options={active.map((c) => ({ value: c.id, label: c.name }))}
        onChange={setCategoryId}
        error={errors.categoryId}
      />
      {active.find((c) => c.id === categoryId)?.confidential ? (
        <Banner>Only the helpdesk agents of this category can see your ticket.</Banner>
      ) : null}
      <Choice
        label="Priority"
        value={priority}
        options={[
          { value: 'LOW', label: 'Low' },
          { value: 'MEDIUM', label: 'Medium' },
          { value: 'HIGH', label: 'High' },
          { value: 'URGENT', label: 'Urgent' },
        ]}
        onChange={setPriority}
      />
      <TextField
        label="Subject"
        value={subject}
        onChangeText={setSubject}
        maxLength={200}
        error={errors.subject}
      />
      <TextField
        label="Describe the problem"
        value={description}
        onChangeText={setDescription}
        multiline
        error={errors.description}
      />
      {raise.error ? <Banner tone="destructive">{errorMessage(raise.error)}</Banner> : null}
      <Button
        label="Send"
        disabled={!online}
        loading={raise.isPending}
        onPress={() => {
          const parsed = ticketSchema.safeParse({
            categoryId: categoryId ?? '',
            subject,
            description,
            priority,
          });
          if (!parsed.success) {
            setErrors(
              Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])),
            );
            return;
          }
          setErrors({});
          raise.mutate(parsed.data, {
            onSuccess: (t) => {
              router.replace({ pathname: '/helpdesk/[id]', params: { id: t.id } });
            },
          });
        }}
      />
    </Screen>
  );
}

/** One ticket: the conversation with the helpdesk (internal notes are never sent to me). */
export function TicketScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const online = useOnline();
  const ticket = useTicket(id);
  const reply = useReply(id);
  const [text, setText] = useState('');
  const t = ticket.data;
  const closed = t?.status === 'CLOSED';
  return (
    <Screen refreshing={ticket.isRefetching} onRefresh={() => void ticket.refetch()}>
      <QueryState
        pending={ticket.isPending && online}
        error={ticket.error ? errorMessage(ticket.error) : null}
        errorTitle="Could not load the ticket"
        onRetry={() => void ticket.refetch()}
      />
      {t ? (
        <>
          <Text variant="title" accessibilityRole="header">
            {t.subject}
          </Text>
          <Card>
            <Field label="Ticket" value={`${t.number} · ${t.category.name}`} />
            <Field label="Status" value={STATUS_LABEL[t.status]} />
            {t.assignee ? <Field label="With" value={t.assignee.displayName} /> : null}
            {t.resolution ? <Field label="Resolution" value={t.resolution} /> : null}
          </Card>
          <Card>
            <Text variant="caption" muted>
              You wrote
            </Text>
            <Text>{t.description}</Text>
          </Card>
          {t.comments
            .filter((c) => !c.internal)
            .map((c) => (
              <Card key={c.id}>
                <Text variant="caption" muted>
                  {c.byRequester ? 'You' : (c.author ?? 'Helpdesk')} · {c.createdAt.slice(0, 10)}
                </Text>
                <Text>{c.body}</Text>
              </Card>
            ))}
          {closed ? (
            <Text muted>This ticket is closed.</Text>
          ) : (
            <>
              <TextField label="Reply" value={text} onChangeText={setText} multiline />
              {reply.error ? <Banner tone="destructive">{errorMessage(reply.error)}</Banner> : null}
              <Button
                label="Send reply"
                disabled={!online || !text.trim()}
                loading={reply.isPending}
                onPress={() => {
                  reply.mutate(text.trim(), {
                    onSuccess: () => {
                      setText('');
                    },
                  });
                }}
              />
            </>
          )}
        </>
      ) : null}
    </Screen>
  );
}
