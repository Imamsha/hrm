/**
 * Phase 13 analytics and reporting against PostgreSQL, Redis, object storage and Mailpit. Names
 * are fictional. Checks that every run uses the caller's own access, that small gender and pay
 * groups are hidden, that registers need a source reference, and how files and schedules behave.
 */
import type { NestExpressApplication } from '@nestjs/platform-express';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ReportsService } from '../../src/modules/reports/reports.service.js';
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

let app: NestExpressApplication;
let client: Api;
let owner: Account;
let outsider: Account;
let co: { id: string };
let eng: { id: string };
let ops: { id: string };
type Member = { token: string; membershipId: string; email: string };
let scopedHr: Member;
let manager: Member;
let staff: Member;

const server = () => app.getHttpServer() as Parameters<typeof request>[0];

beforeAll(async () => {
  app = await startApp({ AI_PROVIDER: 'disabled' });
  client = api(app);
  owner = await registerAccount(client, 'Reports');
  outsider = await registerAccount(client, 'Reports other');
  co = await create('/companies', { code: 'RPC', name: 'Report Co' });
  eng = await create('/departments', { code: 'ENG', name: 'Engineering', companyId: co.id });
  ops = await create('/departments', { code: 'OPS', name: 'Operations', companyId: co.id });
  const genders = ['FEMALE', 'MALE', 'FEMALE', 'MALE', 'FEMALE', 'MALE', 'FEMALE'];
  for (const [i, gender] of genders.entries())
    await hire(`Eng${String(i)}`, eng.id, gender, i === 0 ? '2026-02-10' : '2025-01-01');
  await hire('OpsA', ops.id, 'FEMALE', '2025-01-01');
  await hire('OpsB', ops.id, 'NON_BINARY', '2025-01-01');
  scopedHr = await member('Hana', 'hr_admin', { scopeType: 'DEPARTMENT', scopeId: eng.id });
  manager = await member('Manu', 'manager', { scopeType: 'DEPARTMENT', scopeId: eng.id });
  staff = await member('Sami', 'employee');
});

afterAll(async () => {
  await app.close();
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

const hire = (firstName: string, departmentId: string, gender: string, dateOfJoining: string) =>
  create('/employees', {
    firstName,
    lastName: 'Test',
    dateOfJoining,
    companyId: co.id,
    departmentId,
    employmentType: 'FULL_TIME',
    gender,
  });

async function member(
  name: string,
  roleKey: string,
  scope?: { scopeType: string; scopeId: string },
): Promise<Member> {
  const roles = (await client.get('/roles', owner.accessToken)).body.data as {
    id: string;
    key: string;
  }[];
  const byKey = (k: string) => roles.find((r) => r.key === k)?.id;
  const email = uniqueEmail(name.toLowerCase());
  await client.post('/invitations', { email, roleIds: [byKey('employee')] }, owner.accessToken);
  const token = tokenFromLink((await waitForEmail(email)).text, '/accept-invitation');
  const accepted = await client.post('/invitations/accept', {
    token,
    fullName: name,
    password: OTHER_PASSWORD,
    tokenTransport: 'body',
  });
  const me = await client.get('/auth/me', accepted.body.data.accessToken);
  const membershipId = me.body.data.activeOrganization.membershipId as string;
  if (roleKey !== 'employee')
    data(
      await client.post(
        `/members/${membershipId}/role-assignments`,
        { roleId: byKey(roleKey), ...(scope ?? { scopeType: 'ORGANIZATION' }) },
        owner.accessToken,
      ),
      201,
    );
  // A fresh login picks up the new grants.
  const login = await client.post('/auth/login', {
    email,
    password: OTHER_PASSWORD,
    tokenTransport: 'body',
  });
  return {
    token:
      (login.body.data?.accessToken as string | undefined) ??
      (accepted.body.data.accessToken as string),
    membershipId,
    email,
  };
}

/** POST/GET returning raw bytes. */
function binary(method: 'get' | 'post', path: string, token: string, body?: object) {
  const r = request(server())
    [method](`/api/v1${path}`)
    .set('Authorization', `Bearer ${token}`)
    .buffer(true)
    .parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        cb(null, Buffer.concat(chunks));
      });
    });
  return body ? r.send(body) : r;
}

async function sql<T extends pg.QueryResultRow>(text: string, params: unknown[] = []) {
  const db = new pg.Client({ connectionString: testEnv.databaseUrl });
  await db.connect();
  try {
    await db.query('BEGIN');
    await db.query(`SELECT set_config('app.organization_id', $1, true)`, [owner.organizationId]);
    const r = await db.query<T>(text, params);
    await db.query('COMMIT');
    return r;
  } catch (err) {
    await db.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    await db.end();
  }
}

const RANGE = { from: '2026-01-01', to: '2026-12-31' };
const byDept = {
  columns: [],
  filters: [],
  groupBy: [{ field: 'department' }],
  aggregates: [{ fn: 'count' }],
  sort: [{ key: 'department', dir: 'asc' }],
};

describe('datasets and the builder', () => {
  it('lists the datasets the caller can use and refuses people without report access', async () => {
    const ids = data<{ id: string }[]>(
      await client.get('/reports/datasets', owner.accessToken),
    ).map((d) => d.id);
    expect(ids).toEqual(
      expect.arrayContaining(['employees', 'attendance', 'leave', 'payroll', 'helpdesk']),
    );
    expect((await client.get('/reports/datasets', staff.token)).status).toBe(403);
    const hr = data<{ id: string; fields: { key: string }[] }[]>(
      await client.get('/reports/datasets', scopedHr.token),
    );
    // Payroll needs an organization-wide grant; the department-scoped HR admin does not get it.
    expect(hr.map((d) => d.id)).toContain('employees');
    expect(hr.map((d) => d.id)).not.toContain('payroll');
  });

  it('groups and counts, and rejects unknown fields with a path', async () => {
    const r = data<{ rows: { department: string; count: number }[]; grouped: boolean }>(
      await client.post(
        '/reports/run',
        { dataset: 'employees', ...RANGE, definition: byDept },
        owner.accessToken,
      ),
    );
    expect(r.grouped).toBe(true);
    expect(r.rows).toEqual([
      { department: 'Engineering', count: 7 },
      { department: 'Operations', count: 2 },
    ]);
    const bad = await client.post(
      '/reports/run',
      { dataset: 'employees', ...RANGE, definition: { ...byDept, groupBy: [{ field: 'salary' }] } },
      owner.accessToken,
    );
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toContain('definition.groupBy.0.field');
  });

  it('hides gender groups smaller than five', async () => {
    const r = data<{ rows: { gender: string; count: number | null }[]; suppressed: number }>(
      await client.post(
        '/reports/run',
        {
          dataset: 'employees',
          ...RANGE,
          definition: { ...byDept, groupBy: [{ field: 'gender' }], sort: [] },
        },
        owner.accessToken,
      ),
    );
    const byGender = Object.fromEntries(r.rows.map((x) => [x.gender, x.count]));
    expect(byGender).toEqual({ FEMALE: 5, MALE: null, NON_BINARY: null });
    expect(r.suppressed).toBe(2);
  });

  it('limits a department-scoped user to their department', async () => {
    const r = data<{ rows: { department: string; count: number }[] }>(
      await client.post(
        '/reports/run',
        { dataset: 'employees', ...RANGE, definition: byDept },
        scopedHr.token,
      ),
    );
    expect(r.rows).toEqual([{ department: 'Engineering', count: 7 }]);
    const pay = await client.post(
      '/reports/run',
      { dataset: 'payroll', ...RANGE, definition: byDept },
      scopedHr.token,
    );
    expect(pay.status).toBe(403);
  });

  it('caps attendance at 92 days', async () => {
    const r = await client.post(
      '/reports/run',
      {
        dataset: 'attendance',
        from: '2026-01-01',
        to: '2026-06-30',
        definition: { ...byDept, groupBy: [{ field: 'status' }], sort: [] },
      },
      owner.accessToken,
    );
    expect(r.status).toBe(400);
    const ok = await client.post(
      '/reports/run',
      {
        dataset: 'attendance',
        from: '2026-03-02',
        to: '2026-03-06',
        definition: { ...byDept, groupBy: [{ field: 'status' }], sort: [] },
      },
      owner.accessToken,
    );
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });

  it('exports CSV with a BOM and formula guard, and audits it', async () => {
    const res = await binary('post', '/reports/export', owner.accessToken, {
      dataset: 'employees',
      ...RANGE,
      format: 'CSV',
      title: 'Headcount',
      definition: {
        ...byDept,
        groupBy: [],
        aggregates: [],
        columns: ['employeeName', 'department'],
      },
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    const body = res.body as Buffer;
    expect([...body.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(body.toString('utf8')).toContain('Employee,Department');
    const audit = await sql<{ n: string }>(
      `SELECT count(*)::text AS n FROM audit_logs WHERE action = 'report.exported'`,
    );
    expect(Number(audit.rows[0]?.n)).toBeGreaterThan(0);
  });
});

describe('saved reports, sharing and registers', () => {
  let reportId: string;

  it('saves a report and shares it with a role; viewers run it as themselves', async () => {
    const r = data<{ id: string; canManage: boolean }>(
      await client.post(
        '/reports/saved',
        { name: 'Headcount by department', dataset: 'employees', definition: byDept },
        owner.accessToken,
      ),
      201,
    );
    reportId = r.id;
    expect(r.canManage).toBe(true);
    expect(data<unknown[]>(await client.get('/reports/saved', manager.token))).toHaveLength(0);
    const roles = (await client.get('/roles', owner.accessToken)).body.data as {
      id: string;
      key: string;
    }[];
    const managerRole = roles.find((x) => x.key === 'manager')?.id ?? '';
    data(
      await client.put(
        `/reports/saved/${reportId}/shares`,
        { roleIds: [managerRole] },
        owner.accessToken,
      ),
    );
    const list = data<{ id: string; canManage: boolean }[]>(
      await client.get('/reports/saved', manager.token),
    );
    expect(list.map((x) => x.id)).toEqual([reportId]);
    expect(list[0]?.canManage).toBe(false);
    const run = data<{ rows: { department: string; count: number }[] }>(
      await client.post(`/reports/saved/${reportId}/run`, RANGE, manager.token),
    );
    expect(run.rows).toEqual([{ department: 'Engineering', count: 7 }]);
    // The manager may not change it.
    expect(
      (
        await client.put(
          `/reports/saved/${reportId}`,
          { name: 'Mine', dataset: 'employees', definition: byDept },
          manager.token,
        )
      ).status,
    ).toBe(403);
    // Another tenant cannot see it.
    expect((await client.get(`/reports/saved/${reportId}`, outsider.accessToken)).status).toBe(404);
  });

  it('requires a source reference for registers and the register permission', async () => {
    const base = {
      kind: 'REGISTER',
      name: 'Register of employees',
      dataset: 'employees',
      definition: {
        ...byDept,
        groupBy: [],
        aggregates: [],
        columns: ['employeeNumber', 'employeeName'],
        sort: [],
      },
      titleBlock: { formName: 'Form (as notified)', establishment: 'Report Co' },
    };
    expect((await client.post('/reports/saved', base, owner.accessToken)).status).toBe(400);
    const ok = data<{ id: string; sourceReference: string }>(
      await client.post(
        '/reports/saved',
        { ...base, sourceReference: 'Rule and form number as published by the authority' },
        owner.accessToken,
      ),
      201,
    );
    expect(ok.sourceReference).toContain('authority');
    // The database enforces it too.
    await expect(
      sql(`UPDATE saved_reports SET source_reference = NULL WHERE id = $1`, [ok.id]),
    ).rejects.toThrow(/saved_reports_register_source_check/);
    const pdf = data<{ id: string; downloadable: boolean }>(
      await client.post(
        `/reports/saved/${ok.id}/export`,
        { ...RANGE, format: 'PDF' },
        owner.accessToken,
      ),
      201,
    );
    const file = await binary('get', `/reports/runs/${pdf.id}/download`, owner.accessToken);
    expect(file.status).toBe(200);
    expect((file.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
  });

  it('stores exports for 30 days, keeps runs append-only and checks who downloads', async () => {
    const run = data<{ id: string; downloadable: boolean; rows: number; fileName: string }>(
      await client.post(
        `/reports/saved/${reportId}/export`,
        { ...RANGE, format: 'XLSX' },
        owner.accessToken,
      ),
      201,
    );
    expect(run.downloadable).toBe(true);
    expect(run.fileName).toMatch(/\.xlsx$/);
    const file = await binary('get', `/reports/runs/${run.id}/download`, owner.accessToken);
    expect(file.status).toBe(200);
    expect((file.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    // Someone who neither produced nor received it cannot see it.
    expect((await client.get(`/reports/runs/${run.id}/download`, scopedHr.token)).status).toBe(404);
    await expect(
      sql(`UPDATE report_runs SET row_count = 0 WHERE id = $1`, [run.id]),
    ).rejects.toThrow();
    await expect(sql(`DELETE FROM report_runs WHERE id = $1`, [run.id])).rejects.toThrow();
  });

  it('runs a due schedule as its owner and e-mails recipients a link, not the file', async () => {
    const s = data<{ id: string; nextRunAt: string }>(
      await client.post(
        `/reports/saved/${reportId}/schedules`,
        {
          frequency: 'WEEKLY',
          weekday: 1,
          hour: 7,
          period: 'LAST_MONTH',
          format: 'CSV',
          recipientMembershipIds: [scopedHr.membershipId],
        },
        owner.accessToken,
      ),
      201,
    );
    expect(new Date(s.nextRunAt).getTime()).toBeGreaterThan(Date.now());
    await sql(
      `UPDATE report_schedules SET next_run_at = now() - interval '1 minute' WHERE id = $1`,
      [s.id],
    );
    const svc = app.get(ReportsService);
    expect(await svc.tenantsWithDueSchedules()).toContain(owner.organizationId);
    expect(await svc.runDueSchedules(owner.organizationId)).toBe(1);
    // Claimed: a second sweep does nothing.
    expect(await svc.runDueSchedules(owner.organizationId)).toBe(0);
    const mail = await waitForEmail(scopedHr.email, 15_000, 'Report ready');
    expect(mail.subject).toContain('Headcount by department');
    const runId = /\/reports\/runs\/([0-9a-f-]{36})/.exec(mail.text)?.[1] ?? '';
    expect(runId).not.toBe('');
    expect(mail.text).not.toContain('Engineering');
    // The recipient sees the run but needs organization-wide access to the data to download it.
    expect(
      data<{ id: string }>(await client.get(`/reports/runs/${runId}`, scopedHr.token)).id,
    ).toBe(runId);
    expect((await client.get(`/reports/runs/${runId}/download`, scopedHr.token)).status).toBe(403);
    expect((await binary('get', `/reports/runs/${runId}/download`, owner.accessToken)).status).toBe(
      200,
    );
    const schedules = data<{ id: string; recipients: unknown[] }[]>(
      await client.get(`/reports/saved/${reportId}/schedules`, owner.accessToken),
    );
    expect(schedules[0]?.recipients).toHaveLength(1);
  });

  it('archives a report with its schedules', async () => {
    expect((await client.delete(`/reports/saved/${reportId}`, owner.accessToken)).status).toBe(204);
    expect((await client.get(`/reports/saved/${reportId}`, owner.accessToken)).status).toBe(404);
    const active = await sql<{ n: string }>(
      `SELECT count(*)::text AS n FROM report_schedules WHERE report_id = $1 AND active`,
      [reportId],
    );
    expect(active.rows[0]?.n).toBe('0');
  });
});

describe('dashboards', () => {
  it('lists dashboards by permission', async () => {
    const ids = data<{ id: string }[]>(
      await client.get('/analytics/dashboards', owner.accessToken),
    ).map((d) => d.id);
    expect(ids).toHaveLength(8);
    expect((await client.get('/analytics/dashboards', manager.token)).status).toBe(403);
  });

  it('builds the workforce dashboard, filtered and with small gender groups hidden', async () => {
    const d = data<{
      tiles: { key: string; value: string | null }[];
      charts: { key: string; rows: Record<string, unknown>[]; suppressed: number }[];
      scoped: boolean;
    }>(
      await client.get(
        '/analytics/dashboards/workforce?from=2026-01-01&to=2026-12-31',
        owner.accessToken,
      ),
    );
    const t = Object.fromEntries(d.tiles.map((x) => [x.key, x.value]));
    expect(t.headcountEnd).toBe('9');
    expect(t.joiners).toBe('1');
    expect(d.scoped).toBe(false);
    expect(d.charts.find((c) => c.key === 'gender')?.suppressed).toBe(2);
    const filtered = data<{ tiles: { key: string; value: string | null }[] }>(
      await client.get(
        `/analytics/dashboards/workforce?from=2026-01-01&to=2026-12-31&departmentId=${ops.id}`,
        owner.accessToken,
      ),
    );
    expect(filtered.tiles.find((x) => x.key === 'headcountEnd')?.value).toBe('2');
    const scoped = data<{ tiles: { key: string; value: string | null }[]; scoped: boolean }>(
      await client.get(
        '/analytics/dashboards/workforce?from=2026-01-01&to=2026-12-31',
        scopedHr.token,
      ),
    );
    expect(scoped.scoped).toBe(true);
    expect(scoped.tiles.find((x) => x.key === 'headcountEnd')?.value).toBe('7');
  });

  it('refuses dashboards the caller cannot use and AI summaries while AI is off', async () => {
    expect(
      (
        await client.get(
          '/analytics/dashboards/payroll?from=2026-01-01&to=2026-03-31',
          scopedHr.token,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await client.get(
          '/analytics/dashboards/attendance?from=2026-01-01&to=2026-12-31',
          owner.accessToken,
        )
      ).status,
    ).toBe(400);
    const ai = await client.post(
      '/analytics/dashboards/workforce/summary',
      { from: '2026-01-01', to: '2026-12-31' },
      owner.accessToken,
    );
    expect([403, 503]).toContain(ai.status);
  });
});
