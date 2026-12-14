/**
 * Phase 12a AI platform and HR assistant against PostgreSQL + pgvector. The AI provider is an
 * in-process OpenAI-compatible HTTP stub (a network boundary): chat answers are scripted per
 * test and embeddings are a deterministic bag-of-words hash. Policy wording is fictional.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { NestExpressApplication } from '@nestjs/platform-express';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runInTenantJobContext } from '../../src/infrastructure/queue/tenant-job.js';
import { KnowledgeService } from '../../src/modules/assistant/knowledge.service.js';
import { testEnv } from './env.js';
import {
  type Account,
  type Api,
  api,
  OTHER_PASSWORD,
  registerAccount,
  startApp,
  tokenFromLink,
  uniqueEmail,
  waitForEmail,
} from './helpers.js';

// ------------------------------------------------------------------------------ provider stub

type StubMessage = {
  role: string;
  content: string | null;
  tool_calls?: { id: string; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
};
type ChatBody = {
  model: string;
  messages: StubMessage[];
  tools?: { function: { name: string } }[];
};
type ChatReply = { status?: number; body?: object };

const DIMS = 16;
const chatBodies: ChatBody[] = [];
let script: ((body: ChatBody, call: number) => ChatReply)[] = [];
let stub: Server;

const usage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 };
const say = (content: string, finish = 'stop'): ChatReply => ({
  body: {
    model: 'stub-chat-1',
    choices: [{ message: { role: 'assistant', content }, finish_reason: finish }],
    usage,
  },
});
const callTools = (...calls: [string, object][]): ChatReply => ({
  body: {
    model: 'stub-chat-1',
    choices: [
      {
        message: {
          role: 'assistant',
          content: null,
          tool_calls: calls.map(([name, args], i) => ({
            id: `call_${String(chatBodies.length)}_${String(i)}`,
            type: 'function',
            function: { name, arguments: JSON.stringify(args) },
          })),
        },
        finish_reason: 'tool_calls',
      },
    ],
    usage,
  },
});

/** Deterministic embedding: hashed bag of lower-cased words, L2-normalised. */
function embed(text: string): number[] {
  const v = new Array<number>(DIMS).fill(0);
  for (const w of text.toLowerCase().match(/[a-z]{3,}/g) ?? []) {
    let h = 0;
    for (const ch of w) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    v[h % DIMS] = (v[h % DIMS] ?? 0) + 1;
  }
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}

function startStub(): Promise<string> {
  stub = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString()));
    req.on('end', () => {
      const body = JSON.parse(raw || '{}') as ChatBody & { input?: string[] };
      const send = (status: number, payload: object) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(payload));
      };
      if (req.headers.authorization !== 'Bearer stub-key') {
        send(401, { error: 'key' });
        return;
      }
      if (req.url === '/v1/embeddings') {
        const inputs = body.input ?? [];
        send(200, {
          model: 'stub-embed-1',
          data: inputs.map((t, index) => ({ index, embedding: embed(t) })),
          usage: { prompt_tokens: inputs.length * 10, total_tokens: inputs.length * 10 },
        });
        return;
      }
      if (req.url === '/v1/chat/completions') {
        chatBodies.push(body);
        const next = script.shift();
        if (!next) {
          send(500, { error: 'no scripted reply' });
          return;
        }
        const r = next(body, chatBodies.length);
        send(r.status ?? 200, r.body ?? {});
        return;
      }
      send(404, {});
    });
  });
  return new Promise((resolve) => {
    stub.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${String((stub.address() as AddressInfo).port)}/v1`);
    });
  });
}

// ------------------------------------------------------------------------------ fixtures

let app: NestExpressApplication;
let client: Api;
let owner: Account;
let outsider: Account;
let co: { id: string };
let other: { id: string };
type Person = { id: string; token: string; userId: string };
let emp: Person;
let peer: Person;

const server = () => app.getHttpServer() as Parameters<typeof request>[0];

beforeAll(async () => {
  const url = await startStub();
  app = await startApp({
    AI_PROVIDER: 'openai-compatible',
    AI_BASE_URL: url,
    AI_API_KEY: 'stub-key',
    AI_CHAT_MODEL: 'stub-chat-1',
    AI_EMBEDDING_PROVIDER: 'openai-compatible',
    AI_EMBEDDING_MODEL: 'stub-embed-1',
    AI_EMBEDDING_DIMENSIONS: String(DIMS),
    AI_PRICE_INPUT_PER_MTOK: '3',
    AI_PRICE_OUTPUT_PER_MTOK: '15',
    AI_PRICE_EMBEDDING_PER_MTOK: '0.02',
  });
  client = api(app);
  owner = await registerAccount(client, 'AI');
  outsider = await registerAccount(client, 'AI other');
  co = await create('/companies', { code: 'AIC', name: 'AI Co' });
  other = await create('/companies', { code: 'AIX', name: 'Board Co' });
  emp = await person('Esha');
  peer = await person('Pavan');
});

afterAll(async () => {
  await app.close();
  await new Promise((r) => stub.close(r));
});

async function create(path: string, body: object, token = owner.accessToken) {
  const res = await client.post(path, body, token);
  expect(res.status, `${path}: ${JSON.stringify(res.body)}`).toBe(201);
  return res.body.data as { id: string; [k: string]: unknown };
}

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- typed accessor for response data in tests
function data<T = Record<string, unknown>>(
  res: { status: number; body: { data: unknown } },
  status = 200,
): T {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body.data as T;
}

async function person(firstName: string): Promise<Person> {
  const roles = await client.get('/roles', owner.accessToken);
  const roleId = (roles.body.data as { id: string; key: string }[]).find(
    (r) => r.key === 'employee',
  )?.id;
  const email = uniqueEmail(firstName.toLowerCase());
  await client.post('/invitations', { email, roleIds: [roleId] }, owner.accessToken);
  const token = tokenFromLink((await waitForEmail(email)).text, '/accept-invitation');
  const accepted = await client.post('/invitations/accept', {
    token,
    fullName: firstName,
    password: OTHER_PASSWORD,
    tokenTransport: 'body',
  });
  const me = await client.get('/auth/me', accepted.body.data.accessToken);
  const e = await create('/employees', {
    firstName,
    dateOfJoining: '2025-01-01',
    companyId: co.id,
    employmentType: 'FULL_TIME',
    membershipId: me.body.data.activeOrganization.membershipId,
  });
  return {
    id: e.id,
    token: accepted.body.data.accessToken as string,
    userId: me.body.data.user.id as string,
  };
}

/** Runs SQL as the application role inside the given tenant (rolled back unless `commit`). */
async function sql<T extends pg.QueryResultRow>(
  text: string,
  params: unknown[] = [],
  org = owner.organizationId,
): Promise<pg.QueryResult<T>> {
  const db = new pg.Client({ connectionString: testEnv.databaseUrl });
  await db.connect();
  try {
    await db.query('BEGIN');
    await db.query(`SELECT set_config('app.organization_id', $1, true)`, [org]);
    return await db.query<T>(text, params);
  } finally {
    await db.query('ROLLBACK').catch(() => undefined);
    await db.end();
  }
}

/** A one-page PDF whose text layer holds `lines` (standard Helvetica, so text extracts). */
function textPdf(lines: string[]): Buffer {
  const esc = (s: string) => s.replace(/[()\\]/g, (c) => `\\${c}`);
  const content = `BT /F1 12 Tf 72 720 Td 16 TL ${lines.map((l) => `(${esc(l)}) '`).join(' ')} ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${String(content.length)} >>\nstream\n${content}\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(out.length);
    out += `${String(i + 1)} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R >>\nstartxref\n${String(xref)}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

async function publishPdf(title: string, lines: string[], audienceCompanyId?: string) {
  const req = request(server())
    .post('/api/v1/library')
    .set('Authorization', `Bearer ${owner.accessToken}`)
    .field('title', title)
    .field('category', 'Policies')
    .field('requiresAcknowledgement', 'false');
  if (audienceCompanyId) void req.field('audienceCompanyId', audienceCompanyId);
  const res = await req.attach('file', textPdf(lines), {
    filename: 'policy.pdf',
    contentType: 'application/pdf',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return (res.body.data as { id: string }[])[0]?.id ?? '';
}

const index = (org = owner.organizationId) =>
  runInTenantJobContext({ organizationId: org }, () => app.get(KnowledgeService).indexTenant(org));

const settings = (body: object, token = owner.accessToken) =>
  client.put(
    '/ai/settings',
    { enabled: true, dailyMessageLimit: 50, monthlyTokenLimit: null, redactPii: true, ...body },
    token,
  );

type Conversation = {
  id: string;
  messageCount: number;
  canContinue: boolean;
  messages: {
    role: string;
    content: string;
    status: string;
    citations: { ref: string; sourceType: string; sourceId: string; title: string }[];
    tools: { tool: string; outcome: string }[];
  }[];
};

/** Text of the tool results in the most recent chat request. */
const toolResults = (body: ChatBody | undefined) =>
  (body?.messages ?? []).filter((m) => m.role === 'tool').map((m) => m.content ?? '');

// ------------------------------------------------------------------------------ tests

describe('opt-in and administration', () => {
  it('reports status and refuses assistant calls until the organization opts in', async () => {
    const status = data(await client.get('/ai/status', emp.token));
    expect(status).toMatchObject({
      provider: 'openai-compatible',
      model: 'stub-chat-1',
      embeddings: true,
      organizationEnabled: false,
      canUse: true,
      canManage: false,
    });
    const off = await client.post('/ai/conversations', { message: 'Hello' }, emp.token);
    expect(off.status).toBe(403);
    expect(chatBodies).toHaveLength(0);
    // Employees cannot change settings or read usage.
    expect((await settings({}, emp.token)).status).toBe(403);
    expect((await client.get('/ai/usage', emp.token)).status).toBe(403);
  });

  it('turns AI on with an audited settings change', async () => {
    const s = data(await settings({ dailyMessageLimit: 40 }));
    expect(s).toMatchObject({ enabled: true, dailyMessageLimit: 40, redactPii: true });
    const audit = await sql<{ changes: Record<string, unknown> }>(
      `SELECT changes FROM audit_logs WHERE action = 'ai.settings.updated' ORDER BY occurred_at DESC LIMIT 1`,
    );
    expect(audit.rows[0]?.changes).toMatchObject({
      enabled: { from: false, to: true },
      dailyMessageLimit: { from: 50, to: 40 },
    });
    const bad = await settings({ dailyMessageLimit: 0 });
    expect(bad.status).toBe(400);
  });
});

describe('knowledge index and retrieval', () => {
  let leaveDoc: string;
  let boardDoc: string;

  it('indexes published articles and PDFs with embeddings, skipping drafts', async () => {
    await create('/helpdesk/articles', {
      title: 'Remote work',
      body: 'Employees may work remotely two days per week with manager approval.',
      status: 'PUBLISHED',
    });
    await create('/helpdesk/articles', {
      title: 'Draft sabbatical',
      body: 'Sabbatical rules are not ready.',
      status: 'DRAFT',
    });
    leaveDoc = await publishPdf('Parental leave policy', [
      'Parental leave allows sixteen weeks of paid leave.',
      'Apply at least four weeks before the expected date.',
    ]);
    boardDoc = await publishPdf(
      'Board bonus pool',
      ['The executive bonus pool is reviewed by the board each quarter.'],
      other.id,
    );
    // A tenant job may already be running for the settings change; the per-source lock keeps
    // concurrent runs from duplicating chunks.
    await Promise.all([index(), index()]);

    const sources = data<{ title: string; status: string; chunks: number; embedded: boolean }[]>(
      await client.get('/ai/knowledge', owner.accessToken),
    );
    expect(sources.map((s) => s.title).sort()).toEqual([
      'Board bonus pool',
      'Parental leave policy',
      'Remote work',
    ]);
    expect(sources.every((s) => s.status === 'INDEXED' && s.embedded && s.chunks === 1)).toBe(true);
    const chunks = await sql<{ n: string; dims: number }>(
      `SELECT count(*) AS n, max(vector_dims(embedding)) AS dims FROM knowledge_chunks`,
    );
    expect(chunks.rows[0]).toEqual({ n: '3', dims: DIMS });
    // Unchanged sources are not rebuilt.
    expect(await index()).toEqual({ indexed: 0, removed: 0 });
  });

  it('retrieves only documents the caller may read and cites them', async () => {
    script = [
      () =>
        callTools(
          ['search_company_knowledge', { query: 'executive bonus pool board' }],
          ['search_company_knowledge', { query: 'parental leave weeks' }],
        ),
      (body) => {
        const ref = /(S\d+): Parental leave policy/.exec(toolResults(body).join('\n'))?.[1] ?? '';
        return say(`You get sixteen weeks of paid parental leave [${ref}].`);
      },
    ];
    const c = data<Conversation>(
      await client.post('/ai/conversations', { message: 'How long is parental leave?' }, emp.token),
      201,
    );
    const results = toolResults(chatBodies.at(-1));
    expect(results).toHaveLength(2);
    // The board-only document is filtered out BEFORE ranking, even for a direct match.
    expect(results.join('\n')).not.toContain('executive bonus');
    expect(results[1]).toContain('sixteen weeks');
    expect(results[1]).toMatch(/<untrusted_data source="S\d+: Parental leave policy">/);
    const answer = c.messages[1];
    expect(answer).toMatchObject({ role: 'ASSISTANT', status: 'OK' });
    expect(answer?.citations).toEqual([
      expect.objectContaining({ sourceType: 'LIBRARY_DOCUMENT', sourceId: leaveDoc }),
    ]);
    expect(answer?.content).toContain(`[${answer?.citations[0]?.ref ?? '?'}]`);
    expect(answer?.tools).toEqual([
      { tool: 'search_company_knowledge', outcome: 'OK' },
      { tool: 'search_company_knowledge', outcome: 'OK' },
    ]);

    // The owner manages the library, so the same search reaches the board document.
    script = [
      () => callTools(['search_company_knowledge', { query: 'executive bonus pool board' }]),
      () => say('Reviewed quarterly.'),
    ];
    data(
      await client.post('/ai/conversations', { message: 'Bonus pool?' }, owner.accessToken),
      201,
    );
    expect(toolResults(chatBodies.at(-1)).join('\n')).toContain('executive bonus pool');
    expect(boardDoc).toBeTruthy();
  });

  it('drops sources that are no longer published', async () => {
    data(
      await client.put(`/library/${boardDoc}/status`, { status: 'ARCHIVED' }, owner.accessToken),
    );
    expect(await index()).toEqual({ indexed: 0, removed: 1 });
  });
});

describe('conversations', () => {
  let convo: Conversation;

  it('replays the stored transcript append-only, with a frozen system prompt', async () => {
    script = [() => callTools(['get_my_profile', {}]), () => say('You joined on 2025-01-01.')];
    convo = data<Conversation>(
      await client.post('/ai/conversations', { message: 'When did I join?' }, emp.token),
      201,
    );
    const first = chatBodies.slice(-2);
    expect(toolResults(first[1])[0]).toMatch(/^<untrusted_data source="get_my_profile">/);
    expect(toolResults(first[1])[0]).toContain('2025-01-01');
    expect(first[0]?.tools?.map((t) => t.function.name)).toContain('get_my_leave_balances');

    script = [() => say('Anything else?')];
    convo = data<Conversation>(
      await client.post(`/ai/conversations/${convo.id}/messages`, { message: 'Thanks' }, emp.token),
    );
    const replay = chatBodies.at(-1);
    const turn1 = first[1]?.messages ?? [];
    const prefix = [...turn1, { role: 'assistant', content: 'You joined on 2025-01-01.' }];
    // Same system prompt, and the whole first turn (user, tool call, tool result, answer) replayed
    // byte-for-byte before the new user message.
    expect(replay?.messages.slice(0, prefix.length)).toEqual(prefix);
    expect(replay?.messages[0]?.role).toBe('system');
    expect(replay?.messages[1]?.content).toMatch(/^\[\d{4}-\d{2}-\d{2}\] When did I join\?$/);
    expect(replay?.messages.at(-1)?.content).toMatch(/^\[\d{4}-\d{2}-\d{2}\] Thanks$/);
    expect(convo).toMatchObject({ messageCount: 4, canContinue: true });

    const update = sql(`UPDATE ai_messages SET content = 'edited' WHERE conversation_id = $1`, [
      convo.id,
    ]);
    await expect(update).rejects.toThrow();
  });

  it('does not replay refused or failed turns', async () => {
    script = [() => say('', 'content_filter')];
    let c = data<Conversation>(
      await client.post(`/ai/conversations/${convo.id}/messages`, { message: 'Odd' }, emp.token),
    );
    expect(c.messages.at(-1)).toMatchObject({ status: 'REFUSED', citations: [] });
    script = [() => ({ status: 503, body: { error: 'overloaded' } })];
    c = data<Conversation>(
      await client.post(`/ai/conversations/${convo.id}/messages`, { message: 'Again' }, emp.token),
    );
    expect(c.messages.at(-1)?.status).toBe('ERROR');
    expect(c.messages.at(-1)?.content).not.toContain('503');

    script = [() => say('Fine.')];
    data(await client.post(`/ai/conversations/${convo.id}/messages`, { message: 'Ok' }, emp.token));
    const contents = (chatBodies.at(-1)?.messages ?? []).map((m) => m.content ?? '');
    expect(contents.some((t) => t.endsWith('Odd') || t.endsWith('Again'))).toBe(false);
    expect(contents.filter((t) => /\] (When did I join\?|Thanks|Ok)$/.test(t))).toHaveLength(3);
  });

  it('masks personal data before it reaches the provider', async () => {
    script = [() => say('Noted.')];
    const c = data<Conversation>(
      await client.post(
        '/ai/conversations',
        { message: 'My PAN is ABCDE1234F, mail asha@example.com' },
        emp.token,
      ),
      201,
    );
    const sent = chatBodies.at(-1)?.messages.at(-1)?.content ?? '';
    expect(sent).toContain('[PAN]');
    expect(sent).toContain('[EMAIL]');
    expect(sent).not.toContain('ABCDE1234F');
    // The user's own history keeps what they typed.
    expect(c.messages[0]?.content).toContain('ABCDE1234F');
  });

  it('refuses tools outside the conversation and logs every call', async () => {
    script = [
      () =>
        callTools(
          ['get_payroll_of_everyone', { employee: 'all' }],
          ['get_my_leave_balances', { year: 1 }],
        ),
      () => say('I cannot see that.'),
    ];
    const c = data<Conversation>(
      await client.post('/ai/conversations', { message: 'Show all salaries' }, emp.token),
      201,
    );
    expect(toolResults(chatBodies.at(-1))).toEqual([
      'This tool is not available.',
      'Invalid tool input.',
    ]);
    expect(c.messages[1]?.tools).toEqual([
      { tool: 'get_payroll_of_everyone', outcome: 'DENIED' },
      { tool: 'get_my_leave_balances', outcome: 'INVALID' },
    ]);
    const log = await sql<{ tool: string; outcome: string; user_id: string }>(
      `SELECT tool, outcome, user_id FROM ai_tool_calls WHERE conversation_id = $1 ORDER BY created_at, tool`,
      [c.id],
    );
    expect(log.rows).toEqual([
      { tool: 'get_my_leave_balances', outcome: 'INVALID', user_id: emp.userId },
      { tool: 'get_payroll_of_everyone', outcome: 'DENIED', user_id: emp.userId },
    ]);
  });

  it('keeps conversations private to their author', async () => {
    expect((await client.get(`/ai/conversations/${convo.id}`, peer.token)).status).toBe(404);
    expect((await client.get(`/ai/conversations/${convo.id}`, owner.accessToken)).status).toBe(404);
    const reply = await client.post(
      `/ai/conversations/${convo.id}/messages`,
      { message: 'hi' },
      peer.token,
    );
    expect(reply.status).toBe(404);
    expect(data<unknown[]>(await client.get('/ai/conversations', peer.token))).toEqual([]);
    const mine = data<{ id: string }[]>(await client.get('/ai/conversations', emp.token));
    expect(mine.map((m) => m.id)).toContain(convo.id);
    const after = data<{ id: string }[]>(
      await client.post(`/ai/conversations/${convo.id}/archive`, {}, emp.token),
    );
    expect(after.map((m) => m.id)).not.toContain(convo.id);
  });
});

describe('limits, usage and isolation', () => {
  it('enforces the daily message limit and records the refusal', async () => {
    const used = data<{ messagesToday: number }>(await client.get('/ai/status', emp.token));
    data(await settings({ dailyMessageLimit: used.messagesToday }));
    const before = chatBodies.length;
    const res = await client.post('/ai/conversations', { message: 'One more' }, emp.token);
    expect(res.status).toBe(429);
    expect(chatBodies.length).toBe(before);
    // Other users keep their own allowance.
    script = [() => say('Hi Pavan.')];
    data(await client.post('/ai/conversations', { message: 'Hi' }, peer.token), 201);
    data(await settings({}));
  });

  it('reports usage with cost from configured prices', async () => {
    const u = data<{
      calls: number;
      cost: string | null;
      limited: number;
      refused: number;
      errors: number;
      byFeature: { key: string; calls: number }[];
    }>(await client.get('/ai/usage', owner.accessToken));
    expect(u.limited).toBe(1);
    expect(u.refused).toBe(1);
    expect(u.errors).toBe(1);
    expect(u.cost).toMatch(/^\d+\.\d{4}$/);
    expect(u.byFeature.map((f) => f.key).sort()).toEqual([
      'assistant',
      'knowledge-index',
      'knowledge-search',
    ]);
    // A two-call turn: 200 input × 3 + 40 output × 15 per million tokens.
    const rows = await sql<{ cost: string; input_tokens: number }>(
      `SELECT u.cost::text AS cost, u.input_tokens FROM ai_usage u
         JOIN ai_conversations c ON c.id = u.conversation_id
        WHERE c.title = 'How long is parental leave?'`,
    );
    expect(rows.rows).toEqual([{ cost: '0.001200', input_tokens: 200 }]);
    const ledger = sql(`DELETE FROM ai_usage`);
    await expect(ledger).rejects.toThrow();
  });

  it('isolates tenants', async () => {
    const mine = await sql<{ n: string }>(`SELECT count(*) AS n FROM ai_conversations`);
    expect(Number(mine.rows[0]?.n)).toBeGreaterThan(0);
    for (const table of ['ai_conversations', 'ai_messages', 'ai_usage', 'knowledge_chunks']) {
      const theirs = await sql<{ n: string }>(
        `SELECT count(*) AS n FROM ${table}`,
        [],
        outsider.organizationId,
      );
      expect(theirs.rows[0]?.n, table).toBe('0');
    }
    const [first] = data<{ id: string }[]>(await client.get('/ai/conversations', emp.token));
    expect(
      (await client.get(`/ai/conversations/${first?.id ?? ''}`, outsider.accessToken)).status,
    ).toBe(404);
    // The outsider's organization has AI off.
    const off = await client.post('/ai/conversations', { message: 'Hi' }, outsider.accessToken);
    expect(off.status).toBe(403);
  });
});
