import type { AiConversationDetails, AiMessageItem } from '@hrm/shared-types';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  EmptyState,
  ErrorState,
  Skeleton,
  Textarea,
} from '@hrm/ui-web';
import { aiMessageSchema } from '@hrm/validation';
import { useQueryClient } from '@tanstack/react-query';
import { Archive, Bot, MessageSquarePlus, Send } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Page, PageHeader } from '@/app/layout/page';
import { api } from '@/lib/api';
import { AI, useAiAct, useAiStatus, useConversation, useConversations } from './ai-api';

const TOOL_LABEL: Record<string, string> = {
  search_company_knowledge: 'company documents',
  get_my_profile: 'your profile',
  get_my_leave_balances: 'leave balances',
  get_my_leave_requests: 'leave requests',
  get_my_attendance_today: "today's attendance",
  get_my_pending_approvals: 'pending approvals',
  get_my_team: 'your team',
  get_my_helpdesk_tickets: 'helpdesk tickets',
};

const sourceLink = (type: string) => (type === 'KB_ARTICLE' ? '/helpdesk/knowledge' : '/library');

/** One message. Content is rendered as plain text only: model output is never treated as HTML. */
function Message({ m }: { m: AiMessageItem }) {
  const mine = m.role === 'USER';
  const looked = [
    ...new Set(m.tools.filter((t) => t.outcome === 'OK').map((t) => TOOL_LABEL[t.tool] ?? t.tool)),
  ];
  return (
    <li
      className={mine ? 'flex justify-end' : 'flex justify-start'}
      aria-label={mine ? 'You' : 'Assistant'}
    >
      <div
        className={
          mine
            ? 'max-w-[80%] rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground'
            : 'max-w-[80%] rounded-lg border border-border bg-card px-3 py-2 text-sm'
        }
      >
        {m.status === 'REFUSED' || m.status === 'ERROR' ? (
          <Alert tone={m.status === 'ERROR' ? 'destructive' : 'warning'}>{m.content}</Alert>
        ) : (
          <p className="whitespace-pre-wrap break-words">{m.content}</p>
        )}
        {m.citations.length ? (
          <div className="mt-2 flex flex-col gap-0.5 text-xs text-muted-foreground">
            <span>Sources</span>
            <ul aria-label="Sources">
              {m.citations.map((c) => (
                <li key={c.ref}>
                  [{c.ref}]{' '}
                  <Link to={sourceLink(c.sourceType)} className="text-primary hover:underline">
                    {c.title}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {looked.length ? (
          <p className="mt-1 text-xs text-muted-foreground">Looked up: {looked.join(', ')}</p>
        ) : null}
      </div>
    </li>
  );
}

export function AssistantPage() {
  const status = useAiStatus();
  const ready =
    !!status.data && status.data.provider !== 'disabled' && status.data.organizationEnabled;
  const conversations = useConversations(ready);
  const [active, setActive] = useState<string | null>(null);
  const convo = useConversation(active);
  const queryClient = useQueryClient();
  const { error, setError, run } = useAiAct();
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState<string | null>(null);

  if (status.isPending) return <Skeleton className="h-64" />;
  if (status.isError) return <ErrorState title="Could not load the assistant" />;
  const s = status.data;

  const header = (
    <PageHeader
      title="HR assistant"
      description="Ask about company policies, your leave, attendance, approvals and tickets."
    />
  );
  if (s.provider === 'disabled')
    return (
      <Page>
        {header}
        <EmptyState
          icon={<Bot />}
          title="The AI assistant is not available"
          description="This deployment has no AI provider configured."
        />
      </Page>
    );
  if (!s.organizationEnabled)
    return (
      <Page>
        {header}
        <EmptyState
          icon={<Bot />}
          title="AI is turned off for your organization"
          description={
            s.canManage
              ? 'You can turn it on in AI settings.'
              : 'Ask an administrator to turn it on.'
          }
          action={
            s.canManage ? (
              <Button asChild>
                <Link to="/admin/ai">Open AI settings</Link>
              </Button>
            ) : undefined
          }
        />
      </Page>
    );

  const details: AiConversationDetails | undefined = active ? convo.data : undefined;
  const closed = details ? !details.canContinue : false;
  const limitReached = s.dailyMessageLimit !== null && s.messagesToday >= s.dailyMessageLimit;

  const send = () => {
    const parsed = aiMessageSchema.safeParse({ message: draft });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Enter a message');
      return;
    }
    const message = parsed.data.message;
    setPending(message);
    setDraft('');
    run.mutate(
      async () => {
        const res = active
          ? await api.post<AiConversationDetails>(`/ai/conversations/${active}/messages`, {
              message,
            })
          : await api.post<AiConversationDetails>('/ai/conversations', { message });
        queryClient.setQueryData([...AI, 'conversation', res.id], res);
        setActive(res.id);
      },
      {
        onError: () => {
          setDraft(message);
        },
        onSettled: () => {
          setPending(null);
        },
      },
    );
  };

  return (
    <Page>
      {header}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-[16rem_1fr]">
        <Card>
          <CardContent className="flex flex-col gap-2 p-3">
            <Button
              variant="outline"
              onClick={() => {
                setActive(null);
                setError(null);
              }}
            >
              <MessageSquarePlus /> New conversation
            </Button>
            <nav aria-label="Conversations" className="flex flex-col gap-1">
              {conversations.data?.length ? (
                conversations.data.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    aria-current={c.id === active ? 'page' : undefined}
                    className={
                      c.id === active
                        ? 'truncate rounded-md bg-muted px-2 py-1.5 text-left text-sm font-medium'
                        : 'truncate rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted'
                    }
                    onClick={() => {
                      setActive(c.id);
                      setError(null);
                    }}
                  >
                    {c.title}
                  </button>
                ))
              ) : (
                <p className="px-2 text-sm text-muted-foreground">No conversations yet</p>
              )}
            </nav>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex min-h-[28rem] flex-col gap-3 p-4">
            {details ? (
              <div className="flex items-center gap-2">
                <h2 className="truncate text-md font-medium">{details.title}</h2>
                <Badge variant="neutral">{details.model}</Badge>
                <Button
                  size="xs"
                  variant="ghost"
                  className="ml-auto"
                  onClick={() => {
                    run.mutate(() => api.post(`/ai/conversations/${details.id}/archive`), {
                      onSuccess: () => {
                        setActive(null);
                      },
                    });
                  }}
                >
                  <Archive /> Archive
                </Button>
              </div>
            ) : null}
            {active && convo.isPending ? <Skeleton className="h-40" /> : null}
            <ul className="flex flex-1 flex-col gap-3" aria-label="Messages">
              {details?.messages.map((m) => (
                <Message key={m.id} m={m} />
              ))}
              {pending ? (
                <>
                  <li className="flex justify-end" aria-label="You">
                    <p className="max-w-[80%] whitespace-pre-wrap rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground">
                      {pending}
                    </p>
                  </li>
                  <li className="text-sm text-muted-foreground" role="status">
                    Thinking…
                  </li>
                </>
              ) : null}
            </ul>
            {!details && !pending ? (
              <EmptyState
                icon={<Bot />}
                title="How can I help?"
                description="Try “How many casual leave days do I have left?” or “What is the notice period in our policy?”"
              />
            ) : null}
            {error ? <Alert tone="destructive">{error}</Alert> : null}
            {closed ? (
              <Alert tone="info">This conversation is closed. Start a new one to continue.</Alert>
            ) : null}
            <form
              className="flex flex-col gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                send();
              }}
            >
              <Textarea
                aria-label="Message"
                placeholder="Ask a question…"
                rows={3}
                maxLength={4000}
                value={draft}
                disabled={closed || run.isPending}
                onChange={(e) => {
                  setDraft(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    send();
                  }
                }}
              />
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <span>
                  AI answers can be wrong. Check important details with HR.
                  {s.dailyMessageLimit !== null
                    ? ` ${String(s.messagesToday)} of ${String(s.dailyMessageLimit)} AI requests used today.`
                    : ''}
                </span>
                <Button
                  type="submit"
                  className="ml-auto"
                  disabled={closed || run.isPending || limitReached || !draft.trim()}
                >
                  <Send /> Send
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      </div>
    </Page>
  );
}
