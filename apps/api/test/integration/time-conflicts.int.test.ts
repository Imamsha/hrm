import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TimeRemindersService } from '../../src/modules/time/time-reminders.service.js';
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

/** Leave, work from home, attendance and location rules, and reminders (ADR-025). */

let app: NestExpressApplication;
let client: Api;
let owner: Account;
let other: Account;
let db: pg.Client;
let co: { id: string };
let branch: { id: string };
let location: { id: string };
let leaveType: { id: string };
let manager: Person;

interface Person {
  token: string;
  email: string;
  employeeId: string;
  membershipId: string;
  number: string;
}

const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
/** The employees' local date (Asia/Kolkata). */
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const todayMs = Date.parse(`${TODAY}T00:00:00Z`);
const day = (n: number) => iso(todayMs + n * DAY);
const IST = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+05:30`);

const OFFICE = { latitude: '12.971600', longitude: '77.594600' };
/** About `m` metres north of the office. */
const north = (m: number) => ({
  latitude: (12.9716 + m / 111_195).toFixed(6),
  longitude: OFFICE.longitude,
});
const fix = (over: object = {}) => ({
  ...OFFICE,
  accuracy: 20,
  locatedAt: new Date().toISOString(),
  ...over,
});

beforeAll(async () => {
  app = await startApp();
  client = api(app);
  db = new pg.Client({ connectionString: testEnv.migrationDatabaseUrl });
  await db.connect();
  owner = await registerAccount(client, 'Conflicts');
  other = await registerAccount(client, 'Elsewhere');
  co = await create('/companies', { code: 'CONF', name: 'Conflict Co', timezone: 'Asia/Kolkata' });
  location = await create('/locations', {
    code: 'OFF-1',
    name: 'Head office',
    addressLine1: '1 Test Road',
    city: 'Bengaluru',
    ...OFFICE,
    attendanceRadiusMeters: 150,
  });
  branch = await create('/branches', {
    companyId: co.id,
    code: 'C-BLR',
    name: 'Bengaluru',
    locationId: location.id,
  });
  // Every day is a working day, so the suite does not depend on the weekday it runs on.
  await create('/work-weeks', {
    name: 'All days',
    isDefault: true,
    rules: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, dayType: 'FULL' })),
  });
  const cal = await create('/holiday-calendars', { name: 'Holidays', isDefault: true });
  await client.post(
    `/holiday-calendars/${cal.id}/holidays`,
    { holidays: [{ date: day(60), name: 'Founders Day' }] },
    owner.accessToken,
  );
  leaveType = await create('/leave/types', {
    code: 'LOP',
    name: 'Unpaid leave',
    isPaid: false,
    tracksBalance: false,
    accrualMethod: 'NONE',
  });
  manager = await person('Meera', null);
}, 90_000);

afterAll(async () => {
  await db.end();
  await app.close();
});

async function create(path: string, body: object): Promise<{ id: string }> {
  const res = await client.post(path, body, owner.accessToken);
  expect(res.status, `${path}: ${JSON.stringify(res.body)}`).toBe(201);
  return res.body.data as { id: string };
}

async function person(
  firstName: string,
  managerId: string | null,
  extra: object = {},
): Promise<Person> {
  const roles = await client.get('/roles', owner.accessToken);
  const roleId = (roles.body.data as { id: string; key: string }[]).find(
    (r) => r.key === 'employee',
  )?.id;
  const email = uniqueEmail('conf');
  await client.post('/invitations', { email, roleIds: [roleId] }, owner.accessToken);
  const token = tokenFromLink((await waitForEmail(email)).text, '/accept-invitation');
  const accepted = await client.post('/invitations/accept', {
    token,
    fullName: `${firstName} Person`,
    password: OTHER_PASSWORD,
    tokenTransport: 'body',
  });
  const me = await client.get('/auth/me', accepted.body.data.accessToken);
  const membershipId = me.body.data.activeOrganization.membershipId as string;
  const e = await create('/employees', {
    firstName,
    dateOfJoining: '2025-01-06',
    companyId: co.id,
    branchId: branch.id,
    employmentType: 'FULL_TIME',
    membershipId,
    ...(managerId ? { managerId } : {}),
    ...extra,
  });
  return {
    token: accepted.body.data.accessToken as string,
    email,
    membershipId,
    employeeId: e.id,
    number: (e as unknown as { employeeNumber: string }).employeeNumber,
  };
}

const settings = async (over: object = {}) => {
  const res = await client.put(
    '/attendance/settings',
    {
      leaveYearStartMonth: 1,
      webPunchEnabled: true,
      mobilePunchEnabled: true,
      qrPunchEnabled: true,
      geolocationRequired: false,
      qrRotationSeconds: 30,
      offlinePunchMaxHours: 12,
      geofenceEnabled: false,
      ...over,
    },
    owner.accessToken,
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data as Record<string, unknown>;
};
const leave = (p: Person, startDate: string, endDate = startDate, extra: object = {}) =>
  client.post(
    '/me/leave/requests',
    { leaveTypeId: leaveType.id, startDate, endDate, ...extra },
    p.token,
  );
const wfh = (p: Person, startDate: string, endDate = startDate, extra: object = {}) =>
  client.post('/me/wfh/requests', { startDate, endDate, ...extra }, p.token);
const decide = (
  kind: 'leave' | 'wfh',
  id: string,
  decision: 'APPROVED' | 'REJECTED' = 'APPROVED',
  token = manager.token,
) => client.post(`/${kind}/requests/${id}/decision`, { decision, note: 'ok' }, token);
const punch = (p: Person, body: object = {}) =>
  client.post(
    '/me/attendance/punches',
    { source: 'MOBILE', clientPunchId: randomUUID(), ...body },
    p.token,
  );
const count = async (sql: string, args: unknown[]) =>
  Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM ${sql}`, args)).rows[0]?.n);

describe('leave and work-from-home periods', () => {
  let p: Person;
  beforeAll(async () => {
    p = await person('Ravi', manager.employeeId);
  });

  it.each([
    ['exact duplicate', day(10), day(12)],
    ['overlap at the start', day(8), day(10)],
    ['overlap at the end', day(12), day(14)],
    ['contained', day(11), day(11)],
    ['containing', day(9), day(13)],
  ])('refuses leave and work from home on leave dates: %s', async (_n, from, to) => {
    if ((await count(`leave_requests WHERE employee_id = $1`, [p.employeeId])) === 0)
      expect((await leave(p, day(10), day(12))).status).toBe(201);
    for (const res of [await leave(p, from, to), await wfh(p, from, to)]) {
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      expect(res.body.error.message).toContain(`${day(10)} to ${day(12)}`);
      expect(res.body.error.details[0]).toMatchObject({
        path: 'startDate',
        code: 'LEAVE_CONFLICT',
      });
    }
  });

  it('allows adjacent dates and opposite halves, and previews conflicts without saving', async () => {
    const before = await wfh(p, day(13), day(14));
    expect(before.status, JSON.stringify(before.body)).toBe(201);
    expect(before.body.data).toMatchObject({ status: 'PENDING', days: '2.00' });
    const half = { startSession: 'FIRST_HALF', endSession: 'FIRST_HALF' };
    const pm = { startSession: 'SECOND_HALF', endSession: 'SECOND_HALF' };
    expect((await leave(p, day(16), day(16), half)).status).toBe(201);
    expect((await wfh(p, day(16), day(16), pm)).status).toBe(201);
    expect((await wfh(p, day(16), day(16), half)).status).toBe(409);
    const preview = await client.post(
      '/me/wfh/requests/preview',
      { startDate: day(12), endDate: day(13) },
      p.token,
    );
    expect(preview.status).toBe(200);
    expect(preview.body.data.conflicts.map((c: { kind: string }) => c.kind)).toEqual([
      'LEAVE',
      'WFH',
    ]);
    const leavePreview = await client.post(
      '/me/leave/requests/preview',
      { leaveTypeId: leaveType.id, startDate: day(13), endDate: day(13) },
      p.token,
    );
    expect(leavePreview.body.data.problems[0]).toMatch(/pending work-from-home request/);
  });

  it('refuses work from home only on holidays and skips holidays inside a longer request', async () => {
    const only = await wfh(p, day(60));
    expect(only.status).toBe(400);
    expect(only.body.error.message).toContain(`${day(60)} is a holiday (Founders Day)`);
    const around = await wfh(p, day(59), day(61));
    expect(around.status).toBe(201);
    expect(around.body.data.days).toBe('2.00');
    expect((await wfh(p, day(-1))).status).toBe(400);
  });

  it('records one of many simultaneous requests', async () => {
    const q = await person('Race', manager.employeeId);
    const results = await Promise.all([
      leave(q, day(20), day(22)),
      wfh(q, day(20), day(22)),
      leave(q, day(21), day(23)),
      wfh(q, day(22), day(22)),
      leave(q, day(20), day(22)),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409]);
    expect(await count('time_claims WHERE employee_id = $1', [q.employeeId])).toBe(1);
  });

  it('is enforced by the database for writes that skip the API', async () => {
    const q = await person('Direct', manager.employeeId);
    const insert = (table: string, from: string, to: string) =>
      db.query(
        `INSERT INTO ${table} (id, organization_id, employee_id, ${table === 'leave_requests' ? 'leave_type_id, ' : ''}start_date, end_date, days, updated_at)
         SELECT gen_random_uuid(), organization_id, id, ${table === 'leave_requests' ? '$4, ' : ''}$2::date, $3::date, 1, now() FROM employees WHERE id = $1`,
        [q.employeeId, from, to, ...(table === 'leave_requests' ? [leaveType.id] : [])],
      );
    await insert('leave_requests', day(30), day(31));
    await expect(insert('wfh_requests', day(31), day(33))).rejects.toThrow(
      /time_claims_no_overlap/,
    );
    await expect(insert('leave_requests', day(30), day(30))).rejects.toThrow(
      /time_claims_no_overlap/,
    );
    await insert('wfh_requests', day(32), day(33));
    // The API role cannot touch the claims themselves.
    const appDb = new pg.Client({ connectionString: testEnv.databaseUrl });
    await appDb.connect();
    await expect(appDb.query('DELETE FROM time_claims')).rejects.toThrow(/permission denied/);
    await appDb.end();
  });

  it('returns the first request for a retried submission', async () => {
    const q = await person('Retry', manager.employeeId);
    const clientRequestId = randomUUID();
    const first = await wfh(q, day(20), day(20), { clientRequestId });
    const again = await wfh(q, day(20), day(20), { clientRequestId });
    expect([first.status, again.status]).toEqual([201, 201]);
    expect(again.body.data.id).toBe(first.body.data.id);
    const l = { clientRequestId: randomUUID() };
    const both = await Promise.all([leave(q, day(24), day(24), l), leave(q, day(24), day(24), l)]);
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    expect(both[0].body.data.id).toBe(both[1].body.data.id);
    // Somebody else cannot read a request through its key.
    expect((await wfh(manager, day(20), day(20), { clientRequestId })).status).toBe(409);
  });

  it('frees the dates on cancellation and rejection, and keeps the history', async () => {
    const q = await person('Free', manager.employeeId);
    const a = await leave(q, day(20), day(21));
    expect((await wfh(q, day(20))).status).toBe(409);
    expect(
      (await client.post(`/leave/requests/${a.body.data.id}/cancel`, {}, q.token)).status,
    ).toBe(200);
    const b = await wfh(q, day(20));
    expect(b.status).toBe(201);
    expect((await decide('wfh', b.body.data.id, 'REJECTED')).body.data.status).toBe('REJECTED');
    const c = await leave(q, day(20));
    expect(c.status).toBe(201);
    expect((await decide('leave', c.body.data.id)).body.data.status).toBe('APPROVED');
    expect((await wfh(q, day(20))).status).toBe(409);
    expect(await count('leave_requests WHERE employee_id = $1', [q.employeeId])).toBe(2);
    expect(await count('wfh_requests WHERE employee_id = $1', [q.employeeId])).toBe(1);
    const audit = await client.get('/audit-logs?search=wfh.rejected', owner.accessToken);
    expect(audit.body.data.length).toBeGreaterThanOrEqual(1);
  });

  it('edits a pending request against everything but itself', async () => {
    const q = await person('Edit', manager.employeeId);
    const a = await wfh(q, day(20), day(22));
    const b = await leave(q, day(25), day(26));
    const move = (startDate: string, endDate: string) =>
      client.patch(`/me/wfh/requests/${a.body.data.id}`, { startDate, endDate }, q.token);
    const preview = (query: string) =>
      client.post(
        `/me/wfh/requests/preview${query}`,
        { startDate: day(21), endDate: day(23) },
        q.token,
      );
    expect((await preview('')).body.data.conflicts).toHaveLength(1);
    expect((await preview(`?editing=${a.body.data.id as string}`)).body.data.conflicts).toEqual([]);
    const ok = await move(day(21), day(23));
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.data).toMatchObject({ startDate: day(21), endDate: day(23), days: '3.00' });
    expect((await move(day(23), day(25))).status).toBe(409);
    const l = await client.patch(
      `/me/leave/requests/${b.body.data.id}`,
      { leaveTypeId: leaveType.id, startDate: day(23), endDate: day(26) },
      q.token,
    );
    expect(l.status).toBe(409);
    // Only the owner, and only while pending.
    expect(
      (
        await client.patch(
          `/me/wfh/requests/${a.body.data.id}`,
          { startDate: day(40), endDate: day(40) },
          manager.token,
        )
      ).status,
    ).toBe(404);
    await decide('wfh', a.body.data.id);
    expect((await move(day(40), day(40))).status).toBe(409);
  });

  it('decides once and only by an approver; other tenants see nothing', async () => {
    const q = await person('Decide', manager.employeeId);
    const r = await wfh(q, day(20));
    const id = r.body.data.id as string;
    const inbox = await client.get('/me/approvals', manager.token);
    expect(inbox.body.data.wfh.map((x: { id: string }) => x.id)).toContain(id);
    expect((await decide('wfh', id, 'APPROVED', q.token)).status).toBe(403);
    expect((await decide('wfh', id, 'APPROVED', p.token)).status).toBe(404);
    expect((await decide('wfh', id, 'APPROVED', other.accessToken)).status).toBe(404);
    const both = await Promise.all([decide('wfh', id), decide('wfh', id, 'REJECTED')]);
    expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
    const list = await client.get('/wfh/requests', other.accessToken);
    expect(list.body.data).toEqual([]);
    expect((await client.get('/wfh/requests', q.token)).status).toBe(403);
  });
});

describe('attendance against leave and work from home', () => {
  beforeAll(() => settings());

  it('blocks clocking in on full-day leave, whichever way it is recorded', async () => {
    const q = await person('OnLeave', manager.employeeId);
    const l = await leave(q, TODAY);
    expect(l.status, JSON.stringify(l.body)).toBe(201);
    expect((await decide('leave', l.body.data.id)).status).toBe(200);
    const today = await client.get('/me/attendance/today', q.token);
    expect(today.body.data.blockedReason).toContain(TODAY);
    const res = await punch(q);
    expect(res.status).toBe(409);
    expect(res.body.error.details[0].code).toBe('LEAVE_CONFLICT');
    const at = new Date(Date.now() - 60_000).toISOString();
    const manual = await client.post(
      `/employees/${q.employeeId}/attendance/punches`,
      { punchedAt: at, direction: 'IN', note: 'x' },
      owner.accessToken,
    );
    expect(manual.status).toBe(409);
    const imported = await client.post(
      '/attendance/punches/import',
      { punches: [{ employeeNumber: q.number, punchedAt: at, direction: 'IN' }] },
      owner.accessToken,
    );
    expect(imported.body.data).toMatchObject({ imported: 0, errors: [{ row: 0 }] });
    await expect(
      db.query(
        `INSERT INTO attendance_punches (id, organization_id, employee_id, punched_at, direction, source, work_date)
         SELECT gen_random_uuid(), organization_id, id, now(), 'IN', 'WEB', $2::date FROM employees WHERE id = $1`,
        [q.employeeId, TODAY],
      ),
    ).rejects.toThrow(/Approved leave covers/);
    expect(await count('attendance_punches WHERE employee_id = $1', [q.employeeId])).toBe(0);
    // Once the leave is cancelled the day is open again.
    await client.post(`/leave/requests/${l.body.data.id}/cancel`, {}, manager.token);
    expect((await punch(q)).status).toBe(201);
    // And leave can no longer be taken over recorded attendance, but half a day can.
    const over = await leave(q, TODAY);
    expect(over.status).toBe(409);
    expect(over.body.error.details[0]).toMatchObject({ code: 'ATTENDANCE_CONFLICT' });
    const half = await leave(q, TODAY, TODAY, { startSession: 'SECOND_HALF' });
    expect(half.status, JSON.stringify(half.body)).toBe(201);
    expect((await decide('leave', half.body.data.id)).status).toBe(200);
  });

  it('refuses to approve leave after the employee clocked in', async () => {
    const q = await person('Late', manager.employeeId);
    const l = await leave(q, TODAY);
    expect((await punch(q)).status).toBe(201);
    const res = await decide('leave', l.body.data.id);
    expect(res.status).toBe(409);
    expect(res.body.error.message).toContain(`Attendance is already recorded on ${TODAY}`);
    expect((await decide('leave', l.body.data.id, 'REJECTED')).status).toBe(200);
    const direct = db.query(
      `INSERT INTO leave_requests (id, organization_id, employee_id, leave_type_id, start_date, end_date, days, status, decided_at, updated_at)
       SELECT gen_random_uuid(), organization_id, id, $2, $3::date, $3::date, 1, 'APPROVED', now(), now() FROM employees WHERE id = $1`,
      [q.employeeId, leaveType.id, TODAY],
    );
    await expect(direct).rejects.toThrow(/Attendance is already recorded/);
  });

  it('records work-from-home punches without a position and keeps the office apart', async () => {
    await settings({ geofenceEnabled: true });
    const q = await person('Home', manager.employeeId);
    const w = await wfh(q, TODAY);
    await decide('wfh', w.body.data.id);
    const kiosk = await client.get(`/attendance/kiosk/${branch.id}/token`, owner.accessToken);
    const office = await punch(q, { qrToken: kiosk.body.data.token });
    expect(office.status).toBe(409);
    expect(office.body.error.details[0].code).toBe('WFH_CONFLICT');
    // Far from the office, and the position is not kept.
    const home = await punch(q, fix(north(5_000)));
    expect(home.status, JSON.stringify(home.body)).toBe(201);
    expect(home.body.data.day.wfh).toBe('FULL');
    expect(home.body.data.punches.at(-1)).toMatchObject({
      workMode: 'WFH',
      latitude: null,
      distanceMeters: null,
    });
    // Working from home that was used can only be cancelled by an approver.
    expect((await client.post(`/wfh/requests/${w.body.data.id}/cancel`, {}, q.token)).status).toBe(
      409,
    );
    // Office attendance rules out work from home for the same day.
    const r = await person('Desk', manager.employeeId);
    expect((await punch(r, { qrToken: kiosk.body.data.token })).status).toBe(201);
    const late = await wfh(r, TODAY);
    expect(late.status).toBe(409);
    expect(late.body.error.message).toContain('Office attendance is already recorded');
    await settings();
  });

  it('records one punch for simultaneous, repeated and re-sent requests', async () => {
    const q = await person('Taps', manager.employeeId);
    const same = { clientPunchId: randomUUID(), direction: 'IN' };
    const burst = await Promise.all([1, 2, 3, 4].map(() => punch(q, same)));
    expect(burst.map((r) => r.status)).toEqual([201, 201, 201, 201]);
    const taps = await Promise.all([1, 2, 3].map(() => punch(q, { direction: 'IN' })));
    expect(taps.map((r) => r.status)).toEqual([409, 409, 409]);
    expect(taps[0]?.body.error.message).toMatch(/You already clocked in at \d\d:\d\d/);
    expect((await client.post('/me/attendance/punches', {}, q.token)).status).toBe(409);
    expect(await count('attendance_punches WHERE employee_id = $1', [q.employeeId])).toBe(1);
    const out = await Promise.all([1, 2, 3].map(() => punch(q, { direction: 'OUT' })));
    expect(out.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    await expect(
      db.query(
        `INSERT INTO attendance_punches (id, organization_id, employee_id, punched_at, direction, source)
         SELECT gen_random_uuid(), organization_id, id, now(), 'OUT', 'WEB' FROM employees WHERE id = $1`,
        [q.employeeId],
      ),
    ).rejects.toThrow(/already recorded/);
  });
});

describe('office location', () => {
  let q: Person;
  beforeAll(async () => {
    await settings({ geofenceEnabled: true });
    q = await person('Geo', manager.employeeId);
  });
  afterAll(() => settings());

  it('explains a missing, invalid, stale, inaccurate or distant position', async () => {
    const today = await client.get('/me/attendance/today', q.token);
    expect(today.body.data.allowed).toMatchObject({
      geofence: true,
      geolocationRequired: true,
      office: { name: 'Bengaluru', radiusMeters: 150 },
    });
    const cases: [object, string][] = [
      [{}, 'LOCATION_MISSING'],
      [fix({ latitude: '0', longitude: '0' }), 'LOCATION_INVALID'],
      [fix({ accuracy: undefined }), 'LOCATION_INVALID'],
      [fix({ locatedAt: new Date(Date.now() - 10 * 60_000).toISOString() }), 'LOCATION_STALE'],
      [fix({ accuracy: 900 }), 'LOCATION_INACCURATE'],
      [fix(north(400)), 'LOCATION_OUTSIDE'],
    ];
    for (const [body, code] of cases) {
      const res = await punch(q, body);
      expect(res.status, code).toBe(400);
      expect(res.body.error.details[0]).toMatchObject({ path: 'latitude', code });
      // Messages never repeat coordinates.
      expect(res.body.error.message).not.toMatch(/\d{2}\.\d{3,}/);
    }
    expect((await punch(q, { latitude: '95', longitude: '10' })).status).toBe(400);
    expect((await punch(q, { latitude: '12.9' })).status).toBe(400);
    expect(await count('attendance_punches WHERE employee_id = $1', [q.employeeId])).toBe(0);
  });

  it('accepts a position inside the radius and hides it from people who only read attendance', async () => {
    const res = await punch(q, fix(north(100)));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data.punches.at(-1)).toMatchObject({ workMode: 'OFFICE', accuracyMeters: 20 });
    expect(res.body.data.punches.at(-1).distanceMeters).toBeGreaterThan(95);
    const path = `/employees/${q.employeeId}/attendance/punches?from=${TODAY}&to=${TODAY}`;
    const hr = await client.get(path, owner.accessToken);
    expect(hr.body.data[0].latitude).not.toBeNull();
    // A role that may read but not manage attendance.
    const perms = await client.post(
      '/roles',
      {
        key: 'attendance_viewer',
        name: 'Attendance viewer',
        permissions: ['attendance.self.use', 'attendance.record.read'],
      },
      owner.accessToken,
    );
    expect(perms.status, JSON.stringify(perms.body)).toBe(201);
    const viewer = await person('Viewer', manager.employeeId);
    const set = await client.put(
      `/members/${viewer.membershipId}/roles`,
      { roleIds: [perms.body.data.id] },
      owner.accessToken,
    );
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    const login = await client.post('/auth/login', {
      email: viewer.email,
      password: OTHER_PASSWORD,
      tokenTransport: 'body',
    });
    const seen = await client.get(path, login.body.data.accessToken);
    expect(seen.status, JSON.stringify(seen.body)).toBe(200);
    expect(seen.body.data[0]).toMatchObject({
      workMode: 'OFFICE',
      latitude: null,
      longitude: null,
      distanceMeters: null,
      accuracyMeters: null,
    });
    // Reading is not correcting.
    expect(
      (
        await client.post(
          `/employees/${q.employeeId}/attendance/punches`,
          { punchedAt: new Date().toISOString(), direction: 'OUT', note: 'x' },
          login.body.data.accessToken,
        )
      ).status,
    ).toBe(403);
  });

  it('applies the methods of the location and needs a branch with coordinates', async () => {
    const patch = (body: object) =>
      client.patch(`/locations/${location.id}`, body, owner.accessToken);
    expect((await patch({ attendanceMethods: ['QR'] })).status).toBe(200);
    const r = await person('Method', manager.employeeId);
    const app = await punch(r, fix());
    expect(app.status).toBe(403);
    expect(app.body.error.message).toContain('kiosk QR code');
    expect((await patch({ attendanceMethods: [] })).status).toBe(200);

    const bare = await create('/branches', { companyId: co.id, code: 'C-NEW', name: 'New branch' });
    const s = await person('NoPlace', manager.employeeId, { branchId: bare.id });
    const unset = await punch(s, fix());
    expect(unset.status).toBe(409);
    expect(unset.body.error.message).toContain('No office location is set up for New branch');
    // HR can still record the day, with a note and an audit entry.
    const manual = await client.post(
      `/employees/${s.employeeId}/attendance/punches`,
      {
        punchedAt: new Date(Date.now() - 60_000).toISOString(),
        direction: 'IN',
        note: 'Branch has no coordinates yet',
      },
      owner.accessToken,
    );
    expect(manual.status).toBe(201);
  });

  it('checks an offline punch against the time it was captured', async () => {
    const r = await person('Offline', manager.employeeId);
    const capturedAt = new Date(Date.now() - 2 * 60_000).toISOString();
    const offline = (over: object) => punch(r, { direction: 'IN', capturedAt, ...fix(over) });
    const stale = new Date(Date.parse(capturedAt) - 10 * 60_000).toISOString();
    expect((await offline({ locatedAt: stale })).status).toBe(400);
    expect((await offline({ locatedAt: capturedAt })).status).toBe(201);
  });
});

describe('reminders', () => {
  let service: TimeRemindersService;
  let org: string;
  let q: Person;
  let boss: Person;
  /** 10:00 local on a day. */
  const morning = (n: number) => IST(day(n), '10:00');
  const sentTo = async (membershipId: string, type?: string) =>
    (
      await db.query<{ type: string; title: string; body: string; link: string }>(
        `SELECT type, title, body, link FROM notifications WHERE membership_id = $1 AND ($2::text IS NULL OR type = $2) ORDER BY created_at`,
        [membershipId, type ?? null],
      )
    ).rows;

  beforeAll(async () => {
    service = app.get(TimeRemindersService);
    const me = await client.get('/auth/me', owner.accessToken);
    org = me.body.data.activeOrganization.organizationId as string;
    await create('/shifts', {
      code: 'GEN',
      name: 'General',
      startTime: '09:30',
      endTime: '18:30',
      breakMinutes: 60,
      fullDayMinutes: 480,
      halfDayMinutes: 240,
      isDefault: true,
    });
    await settings({ upcomingReminderDays: 2, approvalReminderMax: 2, reminderEmailEnabled: true });
    boss = await person('Boss', null);
    q = await person('Asha', boss.employeeId);
  }, 60_000);

  it('reminds the approver once a day in their hours, up to the limit, until it is decided', async () => {
    const r = await wfh(q, day(12));
    await service.run(org, new Date());
    expect(await sentTo(boss.membershipId, 'approval.reminder')).toEqual([]);
    // Early morning and late evening in the approver's time zone are quiet.
    await service.run(org, IST(day(2), '06:00'));
    await service.run(org, IST(day(2), '22:30'));
    expect(await sentTo(boss.membershipId, 'approval.reminder')).toEqual([]);
    await Promise.all([service.run(org, morning(2)), service.run(org, morning(2))]);
    await service.run(org, IST(day(2), '15:00'));
    const first = await sentTo(boss.membershipId, 'approval.reminder');
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      title: 'A work-from-home request is still waiting for your approval',
      link: '/me/approvals',
    });
    // The title is also the push and e-mail text: no names or dates.
    expect(first[0]?.title).not.toContain('Asha');
    expect(first[0]?.body).toContain('Asha');
    await service.run(org, morning(3));
    await service.run(org, morning(4));
    expect(await sentTo(boss.membershipId, 'approval.reminder')).toHaveLength(2);
    const mail = await waitForEmail(boss.email, 15_000, 'waiting');
    expect(mail.text).toContain('/me/approvals');
    expect(mail.text).not.toContain('Asha');

    // Deciding closes the open approval notifications and stops further reminders.
    await decide('wfh', r.body.data.id, 'APPROVED', boss.token);
    expect(
      await count(
        `notifications WHERE membership_id = $1 AND category = 'APPROVALS' AND read_at IS NULL`,
        [boss.membershipId],
      ),
    ).toBe(0);
    const s = await leave(q, day(14));
    await client.post(`/leave/requests/${s.body.data.id}/cancel`, {}, q.token);
    await service.run(org, morning(5));
    expect(await sentTo(boss.membershipId, 'approval.reminder')).toHaveLength(2);
    expect((await sentTo(boss.membershipId, 'request.cancelled'))[0]?.title).toBe(
      'A leave request was cancelled',
    );
  });

  it('announces approved time off once to the employee and the manager', async () => {
    // Approved above for day 12: two days ahead is day 10.
    await service.run(org, morning(9));
    expect(await sentTo(q.membershipId, 'timeoff.upcoming')).toEqual([]);
    await service.run(org, morning(10));
    await service.run(org, morning(11));
    const mine = await sentTo(q.membershipId, 'timeoff.upcoming');
    expect(mine).toMatchObject([
      { title: 'Your approved work from home starts soon', link: '/me/wfh' },
    ]);
    expect(await sentTo(boss.membershipId, 'timeoff.team_upcoming')).toHaveLength(1);
    // Cancelled time off is never announced.
    const l = await leave(q, day(20));
    await decide('leave', l.body.data.id, 'APPROVED', boss.token);
    await client.post(`/leave/requests/${l.body.data.id}/cancel`, {}, q.token);
    await service.run(org, morning(18));
    expect(await sentTo(q.membershipId, 'timeoff.upcoming')).toHaveLength(1);
  });

  it('reminds about a missed clock-in and an incomplete day, not about leave', async () => {
    const before = (await sentTo(q.membershipId, 'attendance.missed_in')).length;
    await service.run(org, IST(day(6), '10:15'));
    expect(await sentTo(q.membershipId, 'attendance.missed_in')).toHaveLength(before);
    await service.run(org, IST(day(6), '10:45'));
    await service.run(org, IST(day(6), '11:00'));
    const missed = await sentTo(q.membershipId, 'attendance.missed_in');
    expect(missed).toHaveLength(before + 1);
    expect(missed.at(-1)).toMatchObject({ link: '/me/attendance' });
    // The previous day had no attendance; yesterday's reminder is sent once.
    expect(
      (await sentTo(q.membershipId, 'attendance.incomplete')).filter((n) =>
        n.body.includes(day(5)),
      ),
    ).toHaveLength(1);
    const l = await leave(q, day(7));
    await decide('leave', l.body.data.id, 'APPROVED', boss.token);
    await service.run(org, IST(day(7), '11:00'));
    await service.run(org, morning(8));
    const all = await sentTo(q.membershipId);
    expect(all.filter((n) => n.type.startsWith('attendance.') && n.body.includes(day(7)))).toEqual(
      [],
    );
  });

  it('respects the organization switch and never crosses organizations', async () => {
    await settings({ remindersEnabled: false });
    expect(await service.tenants()).not.toContain(org);
    expect(await service.run(org, morning(13))).toBe(0);
    await settings({ remindersEnabled: true });
    expect(await service.tenants()).toContain(org);
    const foreign = await client.get('/me/notifications', other.accessToken);
    expect(foreign.body.data.items).toEqual([]);
    expect(
      await count(
        `reminder_deliveries d JOIN memberships m ON m.id = d.membership_id WHERE m.organization_id <> d.organization_id`,
        [],
      ),
    ).toBe(0);
    // Omitted settings keep their stored value.
    const kept = await settings();
    expect(kept).toMatchObject({ upcomingReminderDays: 2, approvalReminderMax: 2 });
  });
});
