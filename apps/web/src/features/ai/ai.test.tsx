import type { AiConversationDetails, AiStatus } from '@hrm/shared-types';
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ok, renderAt, signInAs, signOutForTest, stubFetch } from '@/test/utils';

afterEach(() => {
  vi.unstubAllGlobals();
  signOutForTest();
});

const status = (over: Partial<AiStatus> = {}): AiStatus => ({
  provider: 'anthropic',
  model: 'claude-opus-5-5',
  embeddings: false,
  organizationEnabled: true,
  canUse: true,
  canManage: false,
  dailyMessageLimit: 50,
  messagesToday: 2,
  ...over,
});

const convo: AiConversationDetails = {
  id: 'c-1',
  title: 'How long is parental leave?',
  model: 'claude-opus-5-5',
  messageCount: 2,
  createdAt: '2026-12-14T00:00:00.000Z',
  updatedAt: '2026-12-14T00:00:00.000Z',
  canContinue: true,
  messages: [
    {
      id: 'm-1',
      role: 'USER',
      content: 'How long is parental leave?',
      citations: [],
      tools: [],
      status: 'OK',
      createdAt: '2026-12-14T00:00:00.000Z',
    },
    {
      id: 'm-2',
      role: 'ASSISTANT',
      content: 'Sixteen weeks [S1]. <b>not html</b>',
      citations: [
        { ref: 'S1', sourceType: 'LIBRARY_DOCUMENT', sourceId: 'd-1', title: 'Parental leave' },
      ],
      tools: [{ tool: 'search_company_knowledge', outcome: 'OK' }],
      status: 'OK',
      createdAt: '2026-12-14T00:00:01.000Z',
    },
  ],
};

describe('AI navigation', () => {
  it('shows the assistant to employees and hides administration', async () => {
    signInAs(['ai.assistant.use', 'employees.self.access']);
    stubFetch((c) => (c.url.includes('/ai/status') ? ok(status()) : ok([])));
    renderAt('/assistant');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'HR assistant' })).toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'AI settings' })).not.toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'AI usage' })).not.toBeInTheDocument();
  });
});

describe('HR assistant', () => {
  it('explains when the deployment has no provider', async () => {
    signInAs(['ai.assistant.use']);
    stubFetch(() => ok(status({ provider: 'disabled', model: null })));
    renderAt('/assistant');
    expect(await screen.findByText('The AI assistant is not available')).toBeInTheDocument();
  });

  it('explains when the organization has not turned AI on', async () => {
    signInAs(['ai.assistant.use']);
    stubFetch(() => ok(status({ organizationEnabled: false })));
    renderAt('/assistant');
    expect(await screen.findByText('AI is turned off for your organization')).toBeInTheDocument();
    expect(screen.getByText('Ask an administrator to turn it on.')).toBeInTheDocument();
  });

  it('starts a conversation and shows the answer as plain text with its sources', async () => {
    signInAs(['ai.assistant.use']);
    const user = userEvent.setup();
    const calls = stubFetch((c) => {
      if (c.url.includes('/ai/status')) return ok(status());
      if (c.method === 'POST' && c.url.endsWith('/ai/conversations')) return ok(convo);
      if (c.url.includes('/ai/conversations/c-1')) return ok(convo);
      return ok([]);
    });
    renderAt('/assistant');
    await user.type(await screen.findByLabelText('Message'), 'How long is parental leave?');
    await user.click(screen.getByRole('button', { name: /Send/ }));
    await waitFor(() => {
      expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
        message: 'How long is parental leave?',
      });
    });
    const answer = await screen.findByText('Sixteen weeks [S1]. <b>not html</b>');
    expect(answer.querySelector('b')).toBeNull();
    const sources = screen.getByRole('list', { name: 'Sources' });
    expect(within(sources).getByRole('link', { name: 'Parental leave' })).toHaveAttribute(
      'href',
      '/library',
    );
    expect(screen.getByText('Looked up: company documents')).toBeInTheDocument();
  });

  it('blocks sending once the daily limit is used', async () => {
    signInAs(['ai.assistant.use']);
    const user = userEvent.setup();
    stubFetch((c) =>
      c.url.includes('/ai/status')
        ? ok(status({ dailyMessageLimit: 2, messagesToday: 2 }))
        : ok([]),
    );
    renderAt('/assistant');
    await user.type(await screen.findByLabelText('Message'), 'Hi');
    expect(screen.getByRole('button', { name: /Send/ })).toBeDisabled();
    expect(screen.getByText(/2 of 2 AI requests used today/)).toBeInTheDocument();
  });
});

describe('AI administration', () => {
  it('saves settings with an empty limit as no limit and lists indexed sources', async () => {
    signInAs(['ai.settings.manage', 'ai.usage.read']);
    const user = userEvent.setup();
    const calls = stubFetch((c) => {
      if (c.url.includes('/ai/status')) return ok(status({ canManage: true }));
      if (c.url.includes('/ai/settings'))
        return ok({
          enabled: false,
          dailyMessageLimit: 50,
          monthlyTokenLimit: null,
          redactPii: true,
          updatedAt: null,
        });
      if (c.url.includes('/ai/knowledge'))
        return ok([
          {
            id: 'k-1',
            sourceType: 'KB_ARTICLE',
            sourceId: 'a-1',
            title: 'Remote work',
            status: 'INDEXED',
            chunks: 2,
            embedded: false,
            error: null,
            indexedAt: '2026-12-14T00:00:00.000Z',
          },
        ]);
      return ok([]);
    });
    renderAt('/admin/ai');
    const table = await screen.findByRole('table', { name: 'Indexed sources' });
    expect(within(table).getByText('Remote work')).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: /Turn on AI/ }));
    await user.clear(screen.getByLabelText(/AI requests per person per day/));
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => {
      expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({
        enabled: true,
        dailyMessageLimit: null,
        monthlyTokenLimit: null,
        redactPii: true,
      });
    });
  });

  it('shows usage totals and cost', async () => {
    signInAs(['ai.usage.read']);
    stubFetch(() =>
      ok({
        month: '2026-12',
        currency: 'USD',
        calls: 12,
        inputTokens: 9000,
        outputTokens: 1000,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        cost: '0.0420',
        limited: 1,
        refused: 0,
        errors: 0,
        monthlyTokenLimit: null,
        byFeature: [
          { key: 'assistant', label: 'HR assistant', calls: 12, tokens: 10000, cost: '0.0420' },
        ],
        byUser: [],
        byDay: [],
      }),
    );
    renderAt('/admin/ai/usage');
    const totals = await screen.findByLabelText('Totals');
    expect(within(totals).getByText('0.0420 USD')).toBeInTheDocument();
    expect(within(totals).getByText((10000).toLocaleString())).toBeInTheDocument();
    const byFeature = screen.getByRole('table', { name: 'By feature' });
    expect(within(byFeature).getByText('HR assistant')).toBeInTheDocument();
  });
});
