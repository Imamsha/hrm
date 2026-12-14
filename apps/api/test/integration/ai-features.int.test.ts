/**
 * Phase 12b AI features against PostgreSQL. The provider is an in-process OpenAI-compatible HTTP
 * stub (a network boundary) that answers structured-output requests with scripted JSON; tests
 * check what was sent (masking, scoping, anonymity) and how answers are validated and mapped.
 * Names, receipts and résumés are fictional.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { NestExpressApplication } from '@nestjs/platform-express';
import pg from 'pg';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

type Part = { type: string; text?: string; image_url?: { url: string } };
type ChatBody = {
  model: string;
  messages: { role: string; content: string | Part[] }[];
  response_format?: {
    type: string;
    json_schema: { name: string; strict: boolean; schema: object };
  };
};

const bodies: ChatBody[] = [];
let script: (object | { raw: string; finish?: string } | { refusal: string })[] = [];
let stub: Server;

function startStub(): Promise<string> {
  stub = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString()));
    req.on('end', () => {
      const send = (status: number, payload: object) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(payload));
      };
      if (req.url !== '/v1/chat/completions') {
        send(404, {});
        return;
      }
      const body = JSON.parse(raw) as ChatBody;
      bodies.push(body);
      const next = script.shift();
      if (!next) {
        send(500, { error: 'no scripted reply' });
        return;
      }
      const message =
        'refusal' in next
          ? { role: 'assistant', content: null, refusal: next.refusal }
          : { role: 'assistant', content: 'raw' in next ? next.raw : JSON.stringify(next) };
      const finish = 'raw' in next ? (next.finish ?? 'stop') : 'stop';
      send(200, {
        model: 'stub-chat-1',
        choices: [{ message, finish_reason: finish }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      });
    });
  });
  return new Promise((resolve) => {
    stub.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${String((stub.address() as AddressInfo).port)}/v1`);
    });
  });
}

/** Everything the last request sent to the provider, as one string. */
const lastSent = () => JSON.stringify(bodies.at(-1)?.messages ?? []);
const userParts = (b: ChatBody | undefined) => {
  const c = b?.messages.find((m) => m.role === 'user')?.content;
  return typeof c === 'string' ? [{ type: 'text', text: c }] : (c ?? []);
};

// ------------------------------------------------------------------------------ fixtures

let app: NestExpressApplication;
let client: Api;
let owner: Account;
let outsider: Account;
let orgSlug: string;
let co: { id: string };
let eng: { id: string };
type Person = { id: string; token: string };
let emp: Person;
let agent: Person;
let peer: Person;

const server = () => app.getHttpServer() as Parameters<typeof request>[0];

beforeAll(async () => {
  const url = await startStub();
  app = await startApp({
    AI_PROVIDER: 'openai-compatible',
    AI_BASE_URL: url,
    AI_API_KEY: 'stub-key',
    AI_CHAT_MODEL: 'stub-chat-1',
  });
  client = api(app);
  owner = await registerAccount(client, 'AI features');
  outsider = await registerAccount(client, 'AI features other');
  orgSlug = (await client.get('/organizations/current', owner.accessToken)).body.data
    .slug as string;
  co = await create('/companies', { code: 'AFC', name: 'Feature Co' });
  eng = await create('/departments', { code: 'ENG', name: 'Engineering', companyId: co.id });
  emp = await person('Esha');
  agent = await person('Arun');
  peer = await person('Pooja');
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
    departmentId: eng.id,
    employmentType: 'FULL_TIME',
    membershipId: me.body.data.activeOrganization.membershipId,
  });
  return { id: e.id, token: accepted.body.data.accessToken as string };
}

const settings = (body: object, token = owner.accessToken) =>
  client.put(
    '/ai/settings',
    { enabled: true, dailyMessageLimit: 50, monthlyTokenLimit: null, redactPii: true, ...body },
    token,
  );

async function sql<T extends pg.QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<pg.QueryResult<T>> {
  const db = new pg.Client({ connectionString: testEnv.databaseUrl });
  await db.connect();
  try {
    await db.query('BEGIN');
    await db.query(`SELECT set_config('app.organization_id', $1, true)`, [owner.organizationId]);
    return await db.query<T>(text, params);
  } finally {
    await db.query('ROLLBACK').catch(() => undefined);
    await db.end();
  }
}

async function textPdf(lines: string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  lines.forEach((l, i) => {
    page.drawText(l, { x: 40, y: 760 - i * 16, size: 11, font });
  });
  return Buffer.from(await doc.save());
}

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const upload = (path: string, token: string, file: Buffer | null, fields: object = {}) => {
  let r = request(server()).post(`/api/v1${path}`).set('Authorization', `Bearer ${token}`);
  for (const [k, v] of Object.entries(fields)) r = r.field(k, String(v));
  return file ? r.attach('file', file, 'upload.bin') : r;
};

// ------------------------------------------------------------------------------ tests

describe('opt-in', () => {
  it('refuses AI suggestions until the organization opts in, but shows insight figures', async () => {
    const off = await client.post(
      '/ai/helpdesk/triage',
      { subject: 'Laptop', description: 'It does not boot' },
      emp.token,
    );
    expect(off.status).toBe(403);
    expect(bodies).toHaveLength(0);
    const figures = data<{ headcountEnd: number }>(
      await client.get('/ai/insights?from=2026-01-01&to=2026-12-31', owner.accessToken),
    );
    expect(figures.headcountEnd).toBe(3);
    expect((await client.get('/ai/insights?from=2026-01-01&to=2026-12-31', emp.token)).status).toBe(
      403,
    );
    data(await settings({}));
  });
});

describe('helpdesk', () => {
  let itId: string;
  let ticketId: string;

  it('suggests only non-confidential categories, masks personal data and maps the code', async () => {
    const cats = data<{ id: string; code: string }[]>(
      await client.post(
        '/helpdesk/categories',
        { code: 'it', name: 'IT', agentEmployeeIds: [agent.id], defaultAssigneeId: agent.id },
        owner.accessToken,
      ),
      201,
    );
    itId = cats.find((c) => c.code === 'IT')?.id ?? '';
    await client.post(
      '/helpdesk/categories',
      { code: 'grv', name: 'Grievances', agentEmployeeIds: [peer.id], confidential: true },
      owner.accessToken,
    );
    script = [{ categoryCode: 'it', priority: 'HIGH', reason: 'One person is blocked.' }];
    const r = data<{ suggestion: { categoryId: string | null; priority: string } }>(
      await client.post(
        '/ai/helpdesk/triage',
        {
          subject: 'Laptop dead',
          description: 'Mail me at esha.home@example.com, it will not boot',
        },
        emp.token,
      ),
    );
    expect(r.suggestion).toMatchObject({ categoryId: itId, priority: 'HIGH' });
    const body = bodies.at(-1);
    expect(body?.response_format).toMatchObject({
      type: 'json_schema',
      json_schema: { name: 'helpdesk_triage', strict: true },
    });
    expect(lastSent()).toContain('IT: IT');
    expect(lastSent()).not.toContain('GRV');
    expect(lastSent()).not.toContain('esha.home@example.com');

    // A confidential (or unknown) code is never mapped.
    script = [{ categoryCode: 'GRV', priority: 'LOW', reason: 'x' }];
    const hidden = data<{ suggestion: { categoryId: string | null } }>(
      await client.post(
        '/ai/helpdesk/triage',
        { subject: 'Question', description: 'A question about access' },
        emp.token,
      ),
    );
    expect(hidden.suggestion.categoryId).toBeNull();
  });

  it('drafts replies for agents only, without internal notes', async () => {
    ticketId = data<{ id: string }>(
      await client.post(
        '/helpdesk/tickets',
        { categoryId: itId, subject: 'VPN drops', description: 'VPN disconnects hourly' },
        emp.token,
      ),
      201,
    ).id;
    data(
      await client.post(
        `/helpdesk/tickets/${ticketId}/comments`,
        { body: 'Secret: user is on probation', internal: true },
        agent.token,
      ),
      201,
    );
    data(
      await client.post(
        `/helpdesk/tickets/${ticketId}/comments`,
        { body: 'Since Monday' },
        emp.token,
      ),
      201,
    );
    const before = bodies.length;
    expect(
      (await client.post(`/ai/helpdesk/tickets/${ticketId}/reply-draft`, {}, emp.token)).status,
    ).toBe(403);
    expect(bodies.length).toBe(before);
    script = [{ reply: 'Please reinstall the VPN client.', sourceRefs: ['S9'] }];
    const r = data<{ suggestion: { reply: string; sources: unknown[] } }>(
      await client.post(`/ai/helpdesk/tickets/${ticketId}/reply-draft`, {}, agent.token),
    );
    expect(r.suggestion).toEqual({ reply: 'Please reinstall the VPN client.', sources: [] });
    expect(lastSent()).toContain('Since Monday');
    expect(lastSent()).not.toContain('probation');
  });
});

describe('expenses', () => {
  let mealsId: string;

  it('reads receipt images with the vision model and maps the category', async () => {
    mealsId = (await create('/expenses/categories', { code: 'MEALS', name: 'Meals' })).id;
    script = [
      {
        merchant: 'Spice Route',
        date: '2026-11-05',
        currency: 'INR',
        amount: '766.50',
        description: 'Team dinner',
        categoryCode: 'meals',
        notes: [],
      },
    ];
    const r = data<{ suggestion: Record<string, unknown>; promptVersion: string }>(
      await upload('/ai/expenses/receipt-read', emp.token, PNG),
    );
    expect(r.suggestion).toMatchObject({ amount: '766.50', categoryId: mealsId, currency: 'INR' });
    expect(r.promptVersion).toBe('receipt-read.v1');
    const parts = userParts(bodies.at(-1));
    expect(parts.some((p) => p.image_url?.url.startsWith('data:image/png;base64,'))).toBe(true);
    expect(parts.some((p) => p.text?.includes('MEALS: Meals'))).toBe(true);
  });

  it('sends PDF receipts as text and rejects unusable answers and files', async () => {
    script = [
      {
        merchant: 'City Cabs',
        date: null,
        currency: 'INR',
        amount: '510',
        description: 'Taxi',
        categoryCode: null,
        notes: ['date unclear'],
      },
    ];
    const pdf = await textPdf([
      'CITY CABS',
      'Trip from Airport T2 to Andheri East',
      'Fare 450 Toll 60',
      'Total 510',
    ]);
    data(await upload('/ai/expenses/receipt-read', emp.token, pdf));
    expect(lastSent()).toContain('CITY CABS');
    expect(lastSent()).not.toContain('image_url');

    // Output outside the full schema (thousands separator) is never returned.
    script = [
      {
        merchant: null,
        date: null,
        currency: null,
        amount: '1,250.00',
        description: null,
        categoryCode: null,
        notes: [],
      },
    ];
    expect((await upload('/ai/expenses/receipt-read', emp.token, PNG)).status).toBe(503);
    script = [{ refusal: 'I cannot help with that.' }];
    expect((await upload('/ai/expenses/receipt-read', emp.token, PNG)).status).toBe(503);
    const before = bodies.length;
    expect(
      (await upload('/ai/expenses/receipt-read', emp.token, Buffer.from('MZ exe'))).status,
    ).toBe(400);
    expect((await upload('/ai/expenses/receipt-read', emp.token, null)).status).toBe(400);
    expect(bodies.length).toBe(before);
    const outcomes = await sql<{ outcome: string }>(
      `SELECT outcome FROM ai_usage WHERE feature = 'expenses.receipt-read' ORDER BY created_at`,
    );
    expect(outcomes.rows.map((r) => r.outcome)).toEqual(['OK', 'OK', 'ERROR', 'REFUSED']);
  });
});

describe('recruitment', () => {
  const resumeLines = [
    'Kavya Iyer',
    'kavya.iyer@example.com  +91 98450 11111',
    'Senior Engineer, Acme Payments, 2021 - present',
    'Skills: TypeScript, PostgreSQL',
  ];
  const parsed = {
    firstName: 'Kavya',
    lastName: 'Iyer',
    currentCompany: 'Acme Payments',
    currentTitle: 'Senior Engineer',
    totalExperienceMonths: 60,
    location: null,
    skills: ['TypeScript', 'PostgreSQL'],
    summary: 'Engineer focused on payments.',
  };
  let applicationId: string;
  let candidateId: string;

  it('parses uploaded résumés with contact details found locally, never sent', async () => {
    expect((await upload('/ai/recruitment/resume-parse', emp.token, PNG)).status).toBe(403);
    script = [parsed];
    const r = data<{ suggestion: Record<string, unknown> }>(
      await upload('/ai/recruitment/resume-parse', owner.accessToken, await textPdf(resumeLines)),
    );
    expect(r.suggestion).toMatchObject({
      ...parsed,
      email: 'kavya.iyer@example.com',
      phone: '+91 98450 11111',
    });
    expect(lastSent()).toContain('Acme Payments');
    expect(lastSent()).not.toContain('kavya.iyer@example.com');
    expect(lastSent()).not.toContain('98450');
  });

  it("reads a candidate's stored résumé (audited) and writes match notes without a score", async () => {
    const opening = await create('/recruitment/openings', {
      title: 'Payments Engineer',
      companyId: co.id,
      departmentId: eng.id,
      employmentType: 'FULL_TIME',
      description: 'Build card settlement services.',
      requirements: 'TypeScript, PostgreSQL, Kubernetes',
      experienceMinYears: 3,
    });
    await client.put(
      `/recruitment/openings/${opening.id}/status`,
      { status: 'PUBLISHED' },
      owner.accessToken,
    );
    const applied = await request(server())
      .post(`/api/v1/careers/${orgSlug}/jobs/${String(opening.slug)}/applications`)
      .field('firstName', 'Kavya')
      .field('lastName', 'Iyer')
      .field('email', 'kavya.iyer@example.com')
      .field('phone', '+91 98450 11111')
      .field('consent', 'true')
      .attach('resume', await textPdf(resumeLines), {
        filename: 'resume.pdf',
        contentType: 'application/pdf',
      });
    expect(applied.status, JSON.stringify(applied.body)).toBe(201);
    const apps = data<{ id: string; candidate: { id: string } }[]>(
      await client.get(`/recruitment/applications?openingId=${opening.id}`, owner.accessToken),
    );
    applicationId = apps[0]?.id ?? '';
    candidateId = apps[0]?.candidate.id ?? '';

    script = [parsed];
    data(await upload('/ai/recruitment/resume-parse', owner.accessToken, null, { candidateId }));
    expect(lastSent()).not.toContain('kavya.iyer@example.com');
    const audit = await sql(
      `SELECT 1 FROM audit_logs WHERE action = 'candidate.resume_ai_parsed' AND entity_id = $1`,
      [candidateId],
    );
    expect(audit.rowCount).toBe(1);

    script = [
      {
        summary: 'Shows TypeScript and PostgreSQL; Kubernetes is not mentioned.',
        matchedSkills: ['TypeScript', 'PostgreSQL'],
        missingSkills: ['Kubernetes'],
        strengths: ['Payments domain'],
        interviewQuestions: ['How have you run services on Kubernetes?'],
      },
    ];
    const m = data<{ suggestion: Record<string, unknown> }>(
      await client.post(
        `/ai/recruitment/applications/${applicationId}/match`,
        {},
        owner.accessToken,
      ),
    );
    expect(m.suggestion.missingSkills).toEqual(['Kubernetes']);
    expect(Object.keys(m.suggestion)).not.toContain('score');
    expect(lastSent()).toContain('Payments Engineer');
    expect(lastSent()).toContain('Kubernetes');
    expect(lastSent()).not.toContain('kavya.iyer@example.com');
  });

  it('drafts job descriptions from a brief', async () => {
    script = [{ description: 'You will build settlement services.', requirements: '- TypeScript' }];
    const r = data<{ suggestion: { description: string } }>(
      await client.post(
        '/ai/recruitment/job-draft',
        { title: 'Payments Engineer', departmentId: eng.id, employmentType: 'FULL_TIME' },
        owner.accessToken,
      ),
    );
    expect(r.suggestion.description).toContain('settlement');
    expect(lastSent()).toContain('Department: Engineering');
    const bad = await client.post(
      '/ai/recruitment/job-draft',
      { title: 'X', experienceMinYears: 5, experienceMaxYears: 2 },
      owner.accessToken,
    );
    expect(bad.status).toBe(400);
  });
});

describe('performance', () => {
  it('checks writing and suggests goals for the signed-in employee', async () => {
    script = [
      {
        suggestion: 'Ravi closed 14 tickets in Q3.',
        flags: [{ excerpt: 'great guy', issue: 'PERSONALITY', reason: 'About character.' }],
      },
    ];
    const w = data<{ suggestion: { flags: { issue: string }[] } }>(
      await client.post(
        '/ai/performance/writing-check',
        { text: 'Ravi is a great guy and closed 14 tickets in Q3.' },
        emp.token,
      ),
    );
    expect(w.suggestion.flags[0]?.issue).toBe('PERSONALITY');
    expect(
      (await client.post('/ai/performance/writing-check', { text: 'short' }, emp.token)).status,
    ).toBe(400);

    script = [
      {
        ideas: [
          {
            title: 'Cut VPN tickets',
            description: 'Halve VPN tickets',
            measureTarget: '50',
            unit: '%',
          },
        ],
      },
    ];
    const g = data<{ suggestion: { ideas: unknown[] } }>(
      await client.post('/ai/performance/goal-ideas', { notes: 'Focus on support' }, emp.token),
    );
    expect(g.suggestion.ideas).toHaveLength(1);
    expect(lastSent()).toContain('Department: Engineering');
  });
});

describe('engagement', () => {
  async function survey(minimumGroupSize: number, answers: [Person, string][]) {
    const s = await create('/engagement/surveys', {
      title: `Pulse ${String(minimumGroupSize)}`,
      kind: 'PULSE',
      anonymous: true,
      minimumGroupSize,
      opensAt: new Date(Date.now() - 60_000).toISOString(),
      closesAt: new Date(Date.now() + 86_400_000).toISOString(),
      questions: [
        { id: 'r', type: 'RATING', text: 'How are you?', required: true },
        { id: 't', type: 'TEXT', text: 'Anything else?', required: false },
      ],
    });
    data(await client.post(`/engagement/surveys/${s.id}/publish`, {}, owner.accessToken));
    for (const [who, text] of answers)
      data(
        await client.post(
          `/engagement/surveys/${s.id}/responses`,
          { answers: { r: 4, t: text } },
          who.token,
        ),
        201,
      );
    return s.id;
  }

  it('finds themes only in closed surveys with enough responses, sending answer text only', async () => {
    const small = await survey(3, [
      [emp, 'Too many meetings'],
      [agent, 'Meetings all day'],
    ]);
    const before = bodies.length;
    expect(
      (await client.post(`/ai/engagement/surveys/${small}/themes`, {}, owner.accessToken)).status,
    ).toBe(409);
    data(await client.post(`/engagement/surveys/${small}/close`, {}, owner.accessToken));
    const tooFew = await client.post(
      `/ai/engagement/surveys/${small}/themes`,
      {},
      owner.accessToken,
    );
    expect(tooFew.status).toBe(409);
    expect(bodies.length).toBe(before);

    const ok = await survey(2, [
      [emp, 'Too many meetings, mail esha.home@example.com'],
      [peer, 'Meetings eat the afternoon'],
    ]);
    data(await client.post(`/engagement/surveys/${ok}/close`, {}, owner.accessToken));
    expect((await client.post(`/ai/engagement/surveys/${ok}/themes`, {}, emp.token)).status).toBe(
      403,
    );
    script = [
      {
        themes: [
          {
            theme: 'Meeting load',
            sentiment: 'NEGATIVE',
            approximateCount: 2,
            example: 'Long meetings',
          },
        ],
      },
    ];
    const r = data<{ suggestion: { responsesAnalysed: number; themes: unknown[] } }>(
      await client.post(`/ai/engagement/surveys/${ok}/themes`, {}, owner.accessToken),
    );
    expect(r.suggestion.responsesAnalysed).toBe(2);
    expect(lastSent()).toContain('Meetings eat the afternoon');
    expect(lastSent()).not.toContain('esha.home@example.com');
    for (const name of ['Esha', 'Pooja', 'Engineering']) expect(lastSent()).not.toContain(name);
  });
});

describe('workforce insights', () => {
  it('merges and hides small groups and narrates aggregates only', async () => {
    const f = data<{
      headcountEnd: number;
      byDepartment: { department: string; hidden: boolean; headcount: number | null }[];
      helpdesk: { opened: number };
    }>(await client.get('/ai/insights?from=2026-01-01&to=2026-12-31', owner.accessToken));
    // Three people in Engineering: below the minimum group of five, so hidden.
    expect(f.byDepartment.map((d) => d.department)).not.toContain('Engineering');
    expect(f.byDepartment.every((d) => d.hidden && d.headcount === null)).toBe(true);
    expect(f.helpdesk.opened).toBe(1);
    expect(
      (await client.get('/ai/insights?from=2026-12-31&to=2026-01-01', owner.accessToken)).status,
    ).toBe(400);

    script = [{ highlights: ['Headcount is 3.'], questions: [], followUps: [] }];
    data(
      await client.post(
        '/ai/insights/narrative',
        { from: '2026-01-01', to: '2026-12-31' },
        owner.accessToken,
      ),
    );
    expect(lastSent()).toContain('headcountEnd');
    for (const name of ['Esha', 'Arun', 'Pooja', 'Engineering'])
      expect(lastSent()).not.toContain(name);
  });
});

describe('limits, usage and isolation', () => {
  it('counts AI suggestions toward the daily limit and reports them by feature', async () => {
    const used = data<{ messagesToday: number }>(await client.get('/ai/status', emp.token));
    expect(used.messagesToday).toBeGreaterThan(0);
    data(await settings({ dailyMessageLimit: used.messagesToday }));
    const before = bodies.length;
    const limited = await client.post(
      '/ai/performance/writing-check',
      { text: 'Closed fourteen tickets this quarter.' },
      emp.token,
    );
    expect(limited.status).toBe(429);
    expect(bodies.length).toBe(before);
    data(await settings({}));
    const u = data<{ byFeature: { key: string }[] }>(
      await client.get('/ai/usage', owner.accessToken),
    );
    expect(u.byFeature.map((x) => x.key)).toEqual(
      expect.arrayContaining([
        'helpdesk.triage',
        'helpdesk.reply-draft',
        'expenses.receipt-read',
        'recruitment.resume-parse',
        'recruitment.match',
        'engagement.survey-themes',
        'insights.narrative',
      ]),
    );
  });

  it('isolates tenants', async () => {
    const theirs = data<{ headcountEnd: number }>(
      await client.get('/ai/insights?from=2026-01-01&to=2026-12-31', outsider.accessToken),
    );
    expect(theirs.headcountEnd).toBe(0);
    data(await settings({}, outsider.accessToken));
    const apps = await sql<{ id: string }>('SELECT id FROM job_applications LIMIT 1');
    expect(
      (
        await client.post(
          `/ai/recruitment/applications/${apps.rows[0]?.id ?? ''}/match`,
          {},
          outsider.accessToken,
        )
      ).status,
    ).toBe(404);
  });
});
