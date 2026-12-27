import type {
  ApprovalInbox,
  AttendanceDayItem,
  AttendanceRangeItem,
  LeaveBalanceItem,
  LeaveTypeItem,
  TodayAttendance,
  WfhRequestItem,
} from '@hrm/shared-types';
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ok, renderAt, signInAs, signOutForTest, stubFetch } from '@/test/utils';

const ref = { id: 'e-1', employeeNumber: 'EMP-0001', displayName: 'Asha Rao' };
const page = (n: number) => ({ pagination: { page: 1, pageSize: 50, total: n, totalPages: 1 } });

const day = (date: string, over: Partial<AttendanceDayItem> = {}): AttendanceDayItem => ({
  date,
  status: 'PRESENT',
  leave: null,
  wfh: null,
  holidayName: null,
  shift: { code: 'GEN', name: 'General' },
  scheduledStart: `${date}T04:00:00.000Z`,
  scheduledEnd: `${date}T13:00:00.000Z`,
  firstIn: `${date}T04:20:00.000Z`,
  lastOut: `${date}T13:00:00.000Z`,
  workedMinutes: 520,
  lateMinutes: 10,
  earlyExitMinutes: 0,
  overtimeMinutes: 0,
  missingPunch: false,
  workedOnOffDay: false,
  regularized: false,
  pendingRegularization: false,
  ...over,
});

const today: TodayAttendance = {
  day: day('2026-11-19', {
    status: 'PENDING',
    firstIn: null,
    lastOut: null,
    workedMinutes: 0,
    lateMinutes: 0,
  }),
  punches: [],
  nextDirection: 'IN',
  timeZone: 'Asia/Kolkata',
  allowed: {
    web: true,
    mobile: true,
    qr: true,
    geolocationRequired: false,
    offlineMaxHours: 12,
    geofence: false,
    office: null,
    maxAccuracyMeters: 100,
  },
  blockedReason: null,
};

function rangeFor(from: string, to: string): AttendanceRangeItem {
  return {
    employee: ref,
    timeZone: 'Asia/Kolkata',
    from,
    to,
    days: [
      day(from),
      day(`${from.slice(0, 8)}02`, {
        status: 'ABSENT',
        firstIn: null,
        lastOut: null,
        workedMinutes: 0,
        lateMinutes: 0,
      }),
    ],
    totals: {
      present: 1,
      halfDay: 0,
      absent: 1,
      onLeave: 0,
      weeklyOff: 0,
      holiday: 0,
      pending: 0,
      workedMinutes: 520,
      lateDays: 1,
      overtimeMinutes: 0,
      missingPunches: 0,
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  signOutForTest();
});

describe('time navigation', () => {
  it('shows self-service to employees and team views only with permissions', async () => {
    signInAs(['attendance.self.use', 'leave.self.use']);
    stubFetch(() => ok({ leave: [], wfh: [], regularizations: [] }));
    renderAt('/me/approvals');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'My attendance' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'My leave' })).toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'Team attendance' })).not.toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'Shifts' })).not.toBeInTheDocument();
    expect(await screen.findByText('Nothing to approve')).toBeInTheDocument();
  });
});

describe('my attendance', () => {
  it('clocks in through the API and shows the month', async () => {
    signInAs(['attendance.self.use']);
    const user = userEvent.setup();
    const calls = stubFetch((c) => {
      if (c.url.includes('/me/attendance/today')) return ok(today);
      if (c.method === 'POST' && c.url.endsWith('/me/attendance/punches'))
        return ok({ ...today, nextDirection: 'OUT' });
      if (c.url.includes('/me/attendance/regularizations')) return ok([]);
      if (c.url.includes('/me/attendance?')) {
        const u = new URL(c.url);
        return ok(rangeFor(u.searchParams.get('from') ?? '', u.searchParams.get('to') ?? ''));
      }
      return ok(null);
    });
    renderAt('/me/attendance');
    await user.click(await screen.findByRole('button', { name: /Clock in/ }));
    await waitFor(() => {
      expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
        source: 'WEB',
        direction: 'IN',
        clientPunchId: expect.any(String) as string,
      });
    });
    expect(await screen.findByRole('grid', { name: 'Attendance calendar' })).toBeInTheDocument();
    expect(screen.getByText(/1 present · 0 half · 1 absent/)).toBeInTheDocument();
    // Selecting an absent day offers a regularization request.
    const absent = screen
      .getAllByRole('gridcell')
      .find((c) => c.getAttribute('aria-label')?.endsWith('Absent'));
    expect(absent).toBeDefined();
    await user.click(absent as HTMLElement);
    expect(
      await screen.findByRole('button', { name: 'Request regularization' }),
    ).toBeInTheDocument();
  });
});

describe('leave', () => {
  const types: LeaveTypeItem[] = [
    {
      id: 'lt-1',
      code: 'CL',
      name: 'Casual leave',
      description: null,
      isPaid: true,
      tracksBalance: true,
      accrualMethod: 'YEARLY',
      annualQuota: '12.00',
      prorateOnJoining: false,
      carryForwardMax: null,
      allowNegativeBalance: false,
      allowHalfDay: true,
      countWeeklyOffs: false,
      countHolidays: false,
      minNoticeDays: 0,
      maxConsecutiveDays: null,
      allowDuringProbation: true,
      employmentTypes: [],
      status: 'ACTIVE',
    },
  ];
  const balance: LeaveBalanceItem = {
    leaveType: { id: 'lt-1', code: 'CL', name: 'Casual leave', isPaid: true, tracksBalance: true },
    year: 2026,
    opening: '0.00',
    accrued: '12.00',
    adjusted: '0.00',
    used: '2.00',
    pending: '0.00',
    balance: '10.00',
    available: '10.00',
  };

  it('shows balances and previews an application before applying', async () => {
    signInAs(['leave.self.use']);
    const user = userEvent.setup();
    const calls = stubFetch((c) => {
      if (c.url.includes('/me/leave/balances')) return ok([balance]);
      if (c.url.includes('/me/leave/requests/preview'))
        return ok({ days: '2.00', breakdown: [], balance, problems: [], conflicts: [] });
      if (c.method === 'POST' && c.url.endsWith('/me/leave/requests')) return ok({ id: 'r-1' });
      if (c.url.includes('/me/leave/requests')) return ok([], page(0));
      if (c.url.includes('/leave/types')) return ok(types);
      return ok(null);
    });
    renderAt('/me/leave');
    const balances = await screen.findByRole('list', { name: 'Leave balances' });
    expect(within(balances).getByText('10.00')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Apply for leave/ }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => {
      expect(within(dialog).getByRole('option', { name: 'Casual leave' })).toBeInTheDocument();
    });
    await user.selectOptions(within(dialog).getByLabelText(/^Leave type/), 'lt-1');
    await user.type(within(dialog).getByLabelText(/^From/), '2026-12-03');
    await user.clear(within(dialog).getByLabelText(/^To/));
    await user.type(within(dialog).getByLabelText(/^To/), '2026-12-04');
    expect(await within(dialog).findByText('2.00 day(s)')).toBeInTheDocument();
    expect(within(dialog).getByText(/after this 8.00/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Apply' }));
    await waitFor(() => {
      expect(
        calls.find((c) => c.method === 'POST' && c.url.endsWith('/me/leave/requests'))?.body,
      ).toMatchObject({
        leaveTypeId: 'lt-1',
        startDate: '2026-12-03',
        endDate: '2026-12-04',
        startSession: 'FULL',
        endSession: 'FULL',
      });
    });
  });

  it('approves requests from the inbox', async () => {
    signInAs(['leave.self.use']);
    const user = userEvent.setup();
    const inbox: ApprovalInbox = {
      leave: [
        {
          id: 'r-9',
          employee: ref,
          leaveType: { id: 'lt-1', code: 'CL', name: 'Casual leave' },
          startDate: '2026-12-03',
          endDate: '2026-12-04',
          startSession: 'FULL',
          endSession: 'FULL',
          days: '2.00',
          reason: 'Family',
          status: 'PENDING',
          approver: null,
          decidedBy: null,
          decidedAt: null,
          decisionNote: null,
          createdAt: '',
          canDecide: true,
        },
      ],
      wfh: [],
      regularizations: [],
    };
    const calls = stubFetch((c) => (c.url.includes('/decision') ? ok({}) : ok(inbox)));
    renderAt('/me/approvals');
    const list = await screen.findByRole('list', { name: 'Leave approvals' });
    expect(within(list).getByText(/Asha Rao · Casual leave · 2.00 day/)).toBeInTheDocument();
    await user.click(within(list).getByRole('button', { name: /Approve/ }));
    await waitFor(() => {
      expect(calls.find((c) => c.url.endsWith('/leave/requests/r-9/decision'))?.body).toEqual({
        decision: 'APPROVED',
      });
    });
  });
});

describe('work from home and conflicts', () => {
  const wfhRequest: WfhRequestItem = {
    id: 'w-1',
    employee: ref,
    startDate: '2026-12-10',
    endDate: '2026-12-10',
    startSession: 'FULL',
    endSession: 'FULL',
    days: '1.00',
    reason: 'Plumber visit',
    status: 'PENDING',
    approver: { id: 'e-2', employeeNumber: 'EMP-0002', displayName: 'Meera Nair' },
    decidedBy: null,
    decidedAt: null,
    decisionNote: null,
    createdAt: '',
    canDecide: true,
  };

  it('names the clashing request before sending and keeps the button off', async () => {
    signInAs(['leave.self.use']);
    const user = userEvent.setup();
    const message = 'Casual leave from 2026-12-10 to 2026-12-11 (approved) covers these dates';
    const calls = stubFetch((c) => {
      if (c.url.includes('/preview'))
        return ok({
          days: '1.00',
          breakdown: [],
          problems: [message],
          conflicts: [
            {
              kind: 'LEAVE',
              id: 'r-1',
              startDate: '2026-12-10',
              endDate: '2026-12-11',
              status: 'APPROVED',
              message,
            },
          ],
        });
      return ok([wfhRequest], page(1));
    });
    renderAt('/me/wfh');
    const list = await screen.findByRole('list', { name: 'Work-from-home requests' });
    expect(within(list).getByText(/With Meera Nair/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Request work from home' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/^From/), '2026-12-10');
    const conflicts = await within(dialog).findByRole('list', { name: 'Conflicts' });
    expect(within(conflicts).getAllByRole('listitem')).toHaveLength(1);
    expect(conflicts).toHaveTextContent(message);
    expect(within(dialog).getByRole('button', { name: 'Send request' })).toBeDisabled();
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/me/wfh/requests'))).toBe(
      false,
    );
  });

  it('changes a pending request and previews it without clashing with itself', async () => {
    signInAs(['leave.self.use']);
    const user = userEvent.setup();
    const calls = stubFetch((c) =>
      c.url.includes('/preview')
        ? ok({ days: '1.00', breakdown: [], problems: [], conflicts: [] })
        : ok([wfhRequest], page(1)),
    );
    renderAt('/me/wfh');
    await user.click(await screen.findByRole('button', { name: 'Change request 2026-12-10' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('1.00 day(s)');
    expect(calls.find((c) => c.url.includes('/preview'))?.url).toContain('editing=w-1');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => {
      expect(calls.find((c) => c.method === 'PATCH')?.url).toMatch(/\/me\/wfh\/requests\/w-1$/);
    });
  });

  it('retries a request that lost its connection under the same key', async () => {
    signInAs(['leave.self.use']);
    const user = userEvent.setup();
    let sent = 0;
    const calls = stubFetch((c) => {
      if (c.url.includes('/preview'))
        return ok({ days: '1.00', breakdown: [], problems: [], conflicts: [] });
      if (c.method === 'POST' && ++sent === 1) throw new TypeError('Failed to fetch');
      return ok([], page(0));
    });
    renderAt('/me/wfh');
    await user.click(await screen.findByRole('button', { name: 'Request work from home' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/^From/), '2026-12-10');
    await within(dialog).findByText('1.00 day(s)');
    await user.click(within(dialog).getByRole('button', { name: 'Send request' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Cannot reach/);
    await user.click(within(dialog).getByRole('button', { name: 'Send request' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    const keys = calls
      .filter((c) => c.method === 'POST' && c.url.endsWith('/me/wfh/requests'))
      .map((c) => (c.body as { clientRequestId: string }).clientRequestId);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it('decides work from home in the inbox', async () => {
    signInAs(['leave.self.use']);
    const user = userEvent.setup();
    const calls = stubFetch((c) =>
      c.url.includes('/decision')
        ? ok({})
        : ok({ leave: [], wfh: [wfhRequest], regularizations: [] }),
    );
    renderAt('/me/approvals');
    await user.click(await screen.findByRole('button', { name: 'Reject Asha Rao, 2026-12-10' }));
    await waitFor(() => {
      expect(calls.find((c) => c.url.endsWith('/wfh/requests/w-1/decision'))?.body).toEqual({
        decision: 'REJECTED',
      });
    });
  });
});

describe('clocking in at the office', () => {
  const office = {
    ...today,
    allowed: {
      ...today.allowed,
      geofence: true,
      geolocationRequired: true,
      office: { name: 'Hyderabad HQ', radiusMeters: 150 },
    },
  };
  const respond = (t: TodayAttendance) => (c: { url: string; method: string }) => {
    if (c.url.includes('/me/attendance/today')) return ok(t);
    if (c.method === 'POST') return ok(t);
    if (c.url.includes('/me/attendance?')) {
      const u = new URL(c.url);
      return ok(rangeFor(u.searchParams.get('from') ?? '', u.searchParams.get('to') ?? ''));
    }
    return ok([]);
  };
  const locate = (impl: Geolocation['getCurrentPosition']) => {
    Object.defineProperty(window.navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition: impl },
    });
  };

  it('explains the office rule and sends position, accuracy and time', async () => {
    signInAs(['attendance.self.use']);
    const user = userEvent.setup();
    const calls = stubFetch(respond(office));
    locate((done) => {
      done({
        coords: { latitude: 17.385044, longitude: 78.486671, accuracy: 12.4 },
        timestamp: Date.parse('2026-11-19T04:00:00.000Z'),
      } as GeolocationPosition);
    });
    renderAt('/me/attendance');
    expect(await screen.findByText(/within 150 m of Hyderabad HQ/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clock in' }));
    await waitFor(() => {
      expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({
        latitude: '17.385044',
        longitude: '78.486671',
        accuracy: 12,
        locatedAt: '2026-11-19T04:00:00.000Z',
      });
    });
  });

  it('says how to fix a denied location and sends nothing', async () => {
    signInAs(['attendance.self.use']);
    const user = userEvent.setup();
    const calls = stubFetch(respond(office));
    locate((_done, fail) => {
      fail?.({ code: 1 } as GeolocationPositionError);
    });
    renderAt('/me/attendance');
    await user.click(await screen.findByRole('button', { name: 'Clock in' }));
    expect(await screen.findByText(/Allow this site to use your location/)).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('stops clock-in on approved leave and says why', async () => {
    signInAs(['attendance.self.use']);
    stubFetch(respond({ ...today, blockedReason: 'You are on approved leave on 2026-11-19' }));
    renderAt('/me/attendance');
    expect(await screen.findByText('You are on approved leave on 2026-11-19')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clock in' })).toBeDisabled();
  });
});
