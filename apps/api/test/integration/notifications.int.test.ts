import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { getQueueToken } from '@nestjs/bullmq';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Queue } from 'bullmq';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NOTIFICATIONS_QUEUE } from '../../src/modules/notifications/notifications.service.js';
import { PushDeliveryService } from '../../src/modules/notifications/push-delivery.service.js';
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

/*
 * Notification inbox and push (Phase 14b, ADR-024). Push goes to a local HTTP stand-in for
 * Expo's push service (the only stubbed boundary); everything else is the real stack.
 */

interface ExpoCall {
  to: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
}
let expoCalls: ExpoCall[] = [];
/** Per-token ticket answers; anything else is accepted. */
let expoAnswer: (m: ExpoCall) => object = () => ({ status: 'ok', id: 'ticket' });
let expoDown = false;
let expo: Server;

let app: NestExpressApplication;
let client: Api;
let owner: Account;
let co: { id: string };
let branch: { id: string };
let dept: { id: string };
let manager: Person;
let worker: Person;
let outsider: Account;

interface Person {
  token: string;
  membershipId: string;
  employeeId: string;
}

const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const todayUtc = Date.parse(`${iso(Date.now())}T00:00:00Z`);
// A weekday in the past week (regularizations look back up to 30 days).
const dow = new Date(todayUtc).getUTCDay();
const PAST_WEEKDAY = iso(todayUtc - ((dow + 7 - 3) % 7 || 7) * DAY); // the last Wednesday
const IST = (date: string, hhmm: string) => `${date}T${hhmm}:00+05:30`;
const token = (n: number) => `ExponentPushToken[device-token-${String(n).padStart(6, '0')}]`;

const readBody = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let s = '';
    req.on('data', (c: Buffer) => (s += c.toString()));
    req.on('end', () => {
      resolve(s);
    });
  });

beforeAll(async () => {
  expo = createServer((req, res) => {
    void readBody(req).then((raw) => {
      if (expoDown) {
        res.writeHead(503).end();
        return;
      }
      const messages = JSON.parse(raw) as ExpoCall[];
      expoCalls.push(...messages);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: messages.map((m) => expoAnswer(m)) }));
    });
  });
  await new Promise<void>((resolve) => expo.listen(0, '127.0.0.1', resolve));
  const port = String((expo.address() as AddressInfo).port);
  // Own Redis database: every test file's app runs a notifications worker on the shared queue, and
  // the others have push turned off, so they would take this file's delivery jobs.
  app = await startApp({
    PUSH_PROVIDER: 'expo',
    EXPO_PUSH_URL: `http://127.0.0.1:${port}/push`,
    REDIS_URL: testEnv.redisUrl.replace(/\/\d+$/, '/3'),
  });
  client = api(app);
  owner = await registerAccount(client, 'Notify');
  outsider = await registerAccount(client, 'Other Org');
  co = await create('/companies', { code: 'NTF', name: 'Notify Co', timezone: 'Asia/Kolkata' });
  branch = await create('/branches', { companyId: co.id, code: 'N-BLR', name: 'Bengaluru' });
  dept = await create('/departments', { companyId: co.id, code: 'N-ENG', name: 'Engineering' });
  await create('/work-weeks', {
    name: 'Mon–Fri',
    isDefault: true,
    rules: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, dayType: 'FULL' })),
  });
  manager = await person('Meera', null);
  worker = await person('Ravi', manager.employeeId);
});

afterAll(async () => {
  await app.close();
  await new Promise((resolve) => expo.close(resolve));
});

async function create(path: string, body: object, t = owner.accessToken): Promise<{ id: string }> {
  const res = await client.post(path, body, t);
  expect(res.status, `${path}: ${JSON.stringify(res.body)}`).toBe(201);
  return res.body.data as { id: string };
}

async function person(firstName: string, managerId: string | null): Promise<Person> {
  const roles = await client.get('/roles', owner.accessToken);
  const roleId = (roles.body.data as { id: string; key: string }[]).find(
    (r) => r.key === 'employee',
  )?.id;
  const email = uniqueEmail(firstName.toLowerCase());
  await client.post('/invitations', { email, roleIds: [roleId] }, owner.accessToken);
  const invite = tokenFromLink((await waitForEmail(email)).text, '/accept-invitation');
  const accepted = await client.post('/invitations/accept', {
    token: invite,
    fullName: `${firstName} Person`,
    password: OTHER_PASSWORD,
    tokenTransport: 'body',
  });
  const t = accepted.body.data.accessToken as string;
  const me = await client.get('/auth/me', t);
  const membershipId = me.body.data.activeOrganization.membershipId as string;
  const e = await create('/employees', {
    firstName,
    dateOfJoining: '2025-01-06',
    companyId: co.id,
    branchId: branch.id,
    departmentId: dept.id,
    employmentType: 'FULL_TIME',
    membershipId,
    ...(managerId ? { managerId } : {}),
  });
  return { token: t, membershipId, employeeId: e.id };
}

type Note = {
  id: string;
  category: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  entityType: string | null;
  entityId: string | null;
  readAt: string | null;
};
const inbox = async (t: string, q = '') =>
  (await client.get(`/me/notifications${q}`, t)).body.data as {
    items: Note[];
    nextCursor: string | null;
    unread: number;
  };

async function sql<T = Record<string, unknown>>(text: string, values: unknown[] = []) {
  const db = new pg.Client({ connectionString: testEnv.migrationDatabaseUrl });
  await db.connect();
  try {
    return (await db.query(text, values)).rows as T[];
  } finally {
    await db.end();
  }
}

const deliver = () => app.get(PushDeliveryService).deliverPending(owner.organizationId);

describe('notification inbox', () => {
  let regId: string;

  it('tells the manager an attendance correction waits, without personal details in the title', async () => {
    const req = await client.post(
      '/me/attendance/regularizations',
      {
        date: PAST_WEEKDAY,
        requestedIn: IST(PAST_WEEKDAY, '09:30'),
        requestedOut: IST(PAST_WEEKDAY, '18:30'),
        reason: 'Forgot to clock out',
      },
      worker.token,
    );
    expect(req.status, JSON.stringify(req.body)).toBe(201);
    regId = req.body.data.id as string;

    const m = await inbox(manager.token);
    expect(m.unread).toBe(1);
    expect(m.items[0]).toMatchObject({
      category: 'APPROVALS',
      type: 'approval.requested',
      title: 'Attendance correction waiting for your approval',
      link: '/me/approvals',
      entityType: 'ATTENDANCE_REGULARIZATION',
      entityId: regId,
      readAt: null,
    });
    expect(m.items[0]?.title).not.toMatch(/Ravi|Forgot/);
    // The detail (who, which day) is inside the app only; the reason never is.
    expect(m.items[0]?.body).toContain('Ravi');
    expect(m.items[0]?.body).not.toContain('Forgot');
    // The requester is not told about their own request.
    expect((await inbox(worker.token)).items).toHaveLength(0);
  });

  it('tells the requester about the decision, and not the person who decided', async () => {
    const decided = await client.post(
      `/attendance/regularizations/${regId}/decision`,
      { decision: 'REJECTED', note: 'No badge record' },
      manager.token,
    );
    expect(decided.status, JSON.stringify(decided.body)).toBe(200);
    const w = await inbox(worker.token);
    expect(w.items[0]).toMatchObject({
      category: 'REQUESTS',
      type: 'request.decided',
      title: 'Your attendance correction was rejected',
    });
    expect(w.items[0]?.body).toContain('No badge record');
    expect((await inbox(manager.token)).items).toHaveLength(1);
  });

  it('routes leave through the built-in approver and reports the decision', async () => {
    const lop = await create('/leave/types', {
      code: 'LOP',
      name: 'Loss of pay',
      isPaid: false,
      tracksBalance: false,
      accrualMethod: 'NONE',
    });
    const day = iso(
      todayUtc + 14 * DAY + ((8 - new Date(todayUtc + 14 * DAY).getUTCDay()) % 7) * DAY,
    );
    const req = await client.post(
      '/me/leave/requests',
      { leaveTypeId: lop.id, startDate: day, endDate: day, reason: 'Personal' },
      worker.token,
    );
    expect(req.status, JSON.stringify(req.body)).toBe(201);
    const m = await inbox(manager.token, '?unread=true');
    expect(m.items[0]).toMatchObject({
      title: 'Leave request waiting for your approval',
      entityType: 'LEAVE_REQUEST',
      entityId: req.body.data.id,
    });
    await client.post(
      `/leave/requests/${req.body.data.id as string}/decision`,
      { decision: 'APPROVED' },
      manager.token,
    );
    expect((await inbox(worker.token)).items[0]).toMatchObject({
      title: 'Your leave request was approved',
      entityType: 'LEAVE_REQUEST',
    });
  });

  it('pages, counts and marks read — only one’s own entries', async () => {
    const all = await inbox(manager.token, '?limit=1');
    expect(all.items).toHaveLength(1);
    expect(all.nextCursor).not.toBeNull();
    const older = await inbox(manager.token, `?limit=1&before=${all.nextCursor ?? ''}`);
    expect(older.items[0]?.id).not.toBe(all.items[0]?.id);

    const first = all.items[0];
    if (!first) throw new Error('no notification');
    // Someone else's notification does not exist for the caller.
    expect((await client.post(`/me/notifications/${first.id}/read`, {}, worker.token)).status).toBe(
      404,
    );
    const read = await client.post(`/me/notifications/${first.id}/read`, {}, manager.token);
    expect(read.body.data.readAt).not.toBeNull();
    // Both requests are decided, so neither still counts as waiting for the manager.
    const unread = async () =>
      (await client.get('/me/notifications/unread-count', manager.token)).body.data
        .unread as number;
    expect(await unread()).toBe(0);
    await sql(
      `INSERT INTO notifications (id, organization_id, membership_id, category, type, title)
       VALUES (gen_random_uuid(), $1, $2, 'TASKS', 'survey.published', 'A new survey is open for you')`,
      [owner.organizationId, manager.membershipId],
    );
    expect(await unread()).toBe(1);
    const allRead = await client.post('/me/notifications/read-all', {}, manager.token);
    expect(allRead.body.data.updated).toBe(1);
    expect((await inbox(manager.token)).unread).toBe(0);
    // Another organization sees none of it.
    expect((await inbox(outsider.accessToken)).items).toHaveLength(0);
    expect((await client.get('/me/notifications?limit=500', manager.token)).status).toBe(400);
  });
});

describe('preferences and devices', () => {
  it('switches push per category; everything stays in the inbox', async () => {
    const def = await client.get('/me/notification-preferences', worker.token);
    expect(def.body.data).toHaveLength(6);
    expect(def.body.data.every((p: { pushEnabled: boolean }) => p.pushEnabled)).toBe(true);
    const put = await client.put(
      '/me/notification-preferences',
      { preferences: [{ category: 'HELPDESK', pushEnabled: false }] },
      worker.token,
    );
    expect(
      put.body.data.find((p: { category: string }) => p.category === 'HELPDESK').pushEnabled,
    ).toBe(false);
    expect(
      (
        await client.put(
          '/me/notification-preferences',
          { preferences: [{ category: 'ADS', pushEnabled: false }] },
          worker.token,
        )
      ).status,
    ).toBe(400);
  });

  it('registers Expo tokens only, and a phone belongs to one member at a time', async () => {
    expect(
      (
        await client.post(
          '/me/push-devices',
          { token: 'fcm-token-123', platform: 'android' },
          worker.token,
        )
      ).status,
    ).toBe(400);
    const reg = await client.post(
      '/me/push-devices',
      { token: token(1), platform: 'android', deviceName: 'Pixel' },
      manager.token,
    );
    expect(reg.status, JSON.stringify(reg.body)).toBe(201);
    // The same phone signed in by someone in another organization: it leaves the manager.
    await client.post(
      '/me/push-devices',
      { token: token(1), platform: 'android' },
      outsider.accessToken,
    );
    expect((await client.get('/me/push-devices', manager.token)).body.data).toHaveLength(0);
    // …and back again.
    await client.post('/me/push-devices', { token: token(1), platform: 'android' }, manager.token);
    expect((await client.get('/me/push-devices', outsider.accessToken)).body.data).toHaveLength(0);
    expect((await client.get('/me/push-devices', manager.token)).body.data).toHaveLength(1);
    await client.post('/me/push-devices', { token: token(2), platform: 'ios' }, worker.token);
    await client.post('/me/push-devices', { token: token(3), platform: 'ios' }, worker.token);
    const gone = await client.post(
      '/me/push-devices/unregister',
      { token: token(3) },
      worker.token,
    );
    expect(gone.body.data.removed).toBe(1);
  });
});

describe('push delivery', () => {
  it('sends minimal text and ids only, and skips muted categories and members without a phone', async () => {
    // Everything so far was written before any phone was registered.
    await sql(`UPDATE notifications SET push_state = 'SKIPPED' WHERE organization_id = $1`, [
      owner.organizationId,
    ]);
    expoCalls = [];
    const since = (await sql<{ t: Date }>(`SELECT clock_timestamp() AS t`))[0]?.t;
    // Approval for the manager (has a phone), a muted helpdesk-style notice for the worker.
    const req = await client.post(
      '/me/attendance/regularizations',
      {
        date: iso(Date.parse(`${PAST_WEEKDAY}T00:00:00Z`) - 7 * DAY),
        requestedIn: IST(iso(Date.parse(`${PAST_WEEKDAY}T00:00:00Z`) - 7 * DAY), '09:30'),
        requestedOut: IST(iso(Date.parse(`${PAST_WEEKDAY}T00:00:00Z`) - 7 * DAY), '18:30'),
        reason: 'Card reader down',
      },
      worker.token,
    );
    expect(req.status, JSON.stringify(req.body)).toBe(201);
    await sql(
      `INSERT INTO notifications (id, organization_id, membership_id, category, type, title)
       VALUES (gen_random_uuid(), $1, $2, 'HELPDESK', 'helpdesk.reply', 'The helpdesk replied to your ticket')`,
      [owner.organizationId, worker.membershipId],
    );
    await sql(
      `INSERT INTO notifications (id, organization_id, membership_id, category, type, title)
       VALUES (gen_random_uuid(), $1, $2, 'TASKS', 'survey.published', 'A new survey is open for you')`,
      [owner.organizationId, owner.membershipId],
    );

    // The request also queued the app's own delivery job (2 s delay): whichever runs first sends it,
    // and the other finds nothing left to claim.
    await deliver();
    for (let i = 0; i < 50; i += 1) {
      const [row] = await sql<{ push_state: string }>(
        `SELECT push_state FROM notifications WHERE organization_id = $1 AND entity_id = $2`,
        [owner.organizationId, req.body.data.id],
      );
      if (row?.push_state !== 'PENDING') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(expoCalls).toHaveLength(1);
    expect(expoCalls[0]).toMatchObject({
      to: token(1),
      title: 'HRM Platform',
      body: 'Attendance correction waiting for your approval',
      data: {
        category: 'APPROVALS',
        entityType: 'ATTENDANCE_REGULARIZATION',
        entityId: req.body.data.id,
      },
    });
    expect(JSON.stringify(expoCalls[0])).not.toMatch(/Ravi|Card reader|\d{4}-\d{2}-\d{2}/);
    const states = await sql<{ type: string; push_state: string; membership_id: string }>(
      `SELECT type, push_state, membership_id FROM notifications
       WHERE organization_id = $1 AND created_at >= $2`,
      [owner.organizationId, since],
    );
    expect(states.find((s) => s.type === 'approval.requested')?.push_state).toBe('SENT');
    // Muted category (worker turned off HELPDESK) and a member without a phone: inbox only.
    expect(states.find((s) => s.type === 'helpdesk.reply')?.push_state).toBe('SKIPPED');
    expect(states.find((s) => s.type === 'survey.published')?.push_state).toBe('SKIPPED');
  });

  it('retries while the push service is down, then gives up after three attempts', async () => {
    // The previous test's own delayed job would count as an extra attempt here.
    const queue = app.get<Queue>(getQueueToken(NOTIFICATIONS_QUEUE), { strict: false });
    await vi.waitFor(
      async () => {
        expect(await queue.getJob(`push-${owner.organizationId}`)).toBeUndefined();
      },
      { timeout: 10_000, interval: 100 },
    );
    await sql(
      `INSERT INTO notifications (id, organization_id, membership_id, category, type, title)
       VALUES (gen_random_uuid(), $1, $2, 'APPROVALS', 'approval.requested', 'Timesheet waiting for your approval')`,
      [owner.organizationId, manager.membershipId],
    );
    expoDown = true;
    try {
      expect(await deliver()).toBe(0);
      const [row] = await sql<{ push_state: string; push_attempts: number }>(
        `SELECT push_state, push_attempts FROM notifications
         WHERE organization_id = $1 AND title = 'Timesheet waiting for your approval'`,
        [owner.organizationId],
      );
      expect(row).toMatchObject({ push_state: 'PENDING', push_attempts: 1 });
      await deliver();
      await deliver();
      const [after] = await sql<{ push_state: string; push_attempts: number }>(
        `SELECT push_state, push_attempts FROM notifications
         WHERE organization_id = $1 AND title = 'Timesheet waiting for your approval'`,
        [owner.organizationId],
      );
      expect(after).toMatchObject({ push_state: 'FAILED', push_attempts: 3 });
    } finally {
      expoDown = false;
    }
  });

  it('forgets phones the push service no longer knows', async () => {
    expoAnswer = (m) =>
      m.to === token(1)
        ? { status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } }
        : { status: 'ok', id: 't' };
    try {
      await sql(
        `INSERT INTO notifications (id, organization_id, membership_id, category, type, title)
         VALUES (gen_random_uuid(), $1, $2, 'APPROVALS', 'approval.requested', 'Trip request waiting for your approval')`,
        [owner.organizationId, manager.membershipId],
      );
      expect(await deliver()).toBe(0);
      expect((await client.get('/me/push-devices', manager.token)).body.data).toHaveLength(0);
      const [row] = await sql<{ push_state: string }>(
        `SELECT push_state FROM notifications
         WHERE organization_id = $1 AND title = 'Trip request waiting for your approval'`,
        [owner.organizationId],
      );
      expect(row?.push_state).toBe('FAILED');
    } finally {
      expoAnswer = () => ({ status: 'ok', id: 'ticket' });
    }
  });
});

describe('database protections', () => {
  it('keeps content fixed and tenants apart', async () => {
    const app = new pg.Client({ connectionString: testEnv.databaseUrl });
    await app.connect();
    try {
      await app.query('BEGIN');
      await app.query(`SELECT set_config('app.organization_id', $1, true)`, [owner.organizationId]);
      // The runtime role may mark read / record push, but never rewrite what was said.
      await expect(
        app.query(`UPDATE notifications SET title = 'changed' WHERE organization_id = $1`, [
          owner.organizationId,
        ]),
      ).rejects.toThrow(/permission denied/);
      await app.query('ROLLBACK');
      await app.query('BEGIN');
      await app.query(`SELECT set_config('app.organization_id', $1, true)`, [owner.organizationId]);
      await expect(app.query('DELETE FROM notifications')).rejects.toThrow(/permission denied/);
      await app.query('ROLLBACK');
      // Without the tenant setting nothing is visible.
      const none = await app.query('SELECT count(*)::int AS n FROM notifications');
      expect(none.rows[0]).toEqual({ n: 0 });
    } finally {
      await app.end();
    }
    const bad = await sql(`SELECT 1 FROM pg_constraint WHERE conname = 'push_devices_token_check'`);
    expect(bad).toHaveLength(1);
  });
});
