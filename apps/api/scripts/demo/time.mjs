/** Shifts, attendance and leave for both branches. */
import { addDays, at, day, get, leaveMonday, post, put, step, workday } from './client.mjs';
import { PEOPLE } from './people.mjs';

const DAYS = 25;

export async function seedTime(ctx) {
  const shift = {};
  await step('Shifts per branch, assignments and next week’s roster', async () => {
    for (const [code, name, startTime, endTime] of [
      ['GEN', 'Bengaluru general', '09:30', '18:30'],
      ['PUNE', 'Pune general', '08:30', '17:30'],
      ['LATE', 'Pune support late shift', '13:00', '22:00'],
    ])
      shift[code] = (
        await post('hr', '/shifts', {
          code,
          name,
          startTime,
          endTime,
          breakMinutes: 60,
          graceInMinutes: 10,
          fullDayMinutes: 480,
          halfDayMinutes: 240,
          overtimeAfterMinutes: 30,
          isDefault: code === 'GEN',
        })
      ).id;
    const pune = PEOPLE.filter((p) => p.branch === 'PUN');
    const assign = (keys, code) =>
      post('hr', '/shift-assignments', {
        employeeIds: keys.map((k) => ctx.emp[k]),
        shiftId: shift[code],
        effectiveFrom: day(-60),
      });
    await assign(
      pune.filter((p) => p.dept !== 'SUP').map((p) => p.key),
      'PUNE',
    );
    await assign(['omkar', 'aditya'], 'LATE');
    const monday = leaveMonday(1);
    await put('hr', '/roster', {
      entries: [
        {
          employeeId: ctx.emp.omkar,
          date: monday,
          shiftId: shift.PUNE,
          note: 'Covers the morning',
        },
        { employeeId: ctx.emp.aditya, date: addDays(monday, 1), shiftId: null, note: 'Day off' },
      ],
    });
  });

  const type = {};
  await step(
    'Leave types; approved, rejected, cancelled and pending leave in both branches',
    async () => {
      const create = async (body) => (await post('hr', '/leave/types', body)).id;
      // Next year's days are credited only once that year starts, so casual leave may be borrowed.
      type.CL = await create({
        code: 'CL',
        name: 'Casual leave',
        accrualMethod: 'YEARLY',
        annualQuota: '12',
        carryForwardMax: '5',
        allowNegativeBalance: true,
      });
      type.SL = await create({
        code: 'SL',
        name: 'Sick leave',
        accrualMethod: 'YEARLY',
        annualQuota: '8',
      });
      type.UL = await create({
        code: 'UL',
        name: 'Unpaid leave',
        isPaid: false,
        tracksBalance: false,
        accrualMethod: 'NONE',
      });
      const request = async (key, code, startDate, endDate, reason, session = 'FULL') =>
        (
          await post(key, '/me/leave/requests', {
            leaveTypeId: type[code],
            startDate,
            endDate,
            startSession: session,
            endSession: session,
            reason,
          })
        ).id;
      const decide = (who, id, decision, note) =>
        post(who, `/leave/requests/${id}/decision`, { decision, note });

      for (const [key, manager, code, date, reason] of [
        ['rahul', 'manager', 'SL', workday(7), 'Fever'],
        ['karan', 'manager.pune', 'SL', workday(9), 'Doctor appointment'],
        ['isha', 'manager.pune', 'CL', workday(4), 'Family function'],
        ['sneha', 'hr', 'CL', workday(16), 'Personal work'],
      ]) {
        await decide(manager, await request(key, code, date, date, reason), 'APPROVED', 'Approved');
        ctx.off[key] = date;
      }
      const next = leaveMonday(2);
      const later = leaveMonday(3);
      await decide(
        'manager.pune',
        await request('omkar', 'CL', next, next, 'Travel'),
        'REJECTED',
        'Two people are already away that day',
      );
      await decide(
        'manager',
        await request('rahul', 'CL', later, later, 'Moving house'),
        'APPROVED',
        'OK',
      );
      await post(
        'isha',
        `/leave/requests/${await request('isha', 'CL', later, later, 'Plans changed')}/cancel`,
      );
      // Waiting for a decision.
      await request('ananya', 'CL', next, addDays(next, 1), 'Family function');
      await request('karan', 'CL', addDays(next, 2), addDays(next, 3), 'Short trip home');
      await request('divya', 'CL', later, later, 'Bank work', 'FIRST_HALF');
      await request('manager', 'CL', addDays(later, 3), addDays(later, 4), 'Holiday');
      // HR corrects a balance (never their own).
      await post('hr', `/employees/${ctx.emp.ananya}/leave/adjustments`, {
        leaveTypeId: type.CL,
        year: Number(day(0).slice(0, 4)),
        days: '1',
        note: 'Demo: worked on a holiday',
      });
    },
  );

  await step(`Attendance for the last ${DAYS} working days (device import)`, async () => {
    const start = { BLR: [9, 25], PUN: [8, 25], LATE: [12, 55] };
    const punches = [];
    const clock = (h, m) =>
      `${String(h + Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    for (const [i, p] of PEOPLE.entries())
      for (let k = 1; k <= DAYS; k++) {
        const date = workday(k);
        if (date === ctx.pastHoliday || ctx.off[p.key] === date) continue;
        if (date < (p.joined ?? workday(12))) continue;
        const n = (i * 7 + k * 3) % 23;
        if (n === 11 && !p.login) continue; // an absent day for directory-only people
        const [h, m] = start[p.dept === 'SUP' ? 'LATE' : p.branch];
        const late = n === 5 ? 35 : n % 9;
        const minutes = n === 17 ? 5 * 60 : 9 * 60 + 10 + (n % 6) * 9;
        const row = { employeeNumber: ctx.number[p.key], deviceLabel: `${p.branch} lobby (demo)` };
        punches.push({ ...row, direction: 'IN', punchedAt: at(date, clock(h, m + late)) });
        // Days with a forgotten clock-out are corrected below.
        if (!ctx.missingOut.some(([key, x]) => key === p.key && x === k))
          punches.push({
            ...row,
            direction: 'OUT',
            punchedAt: at(date, clock(h, m + late + minutes)),
          });
      }
    for (let i = 0; i < punches.length; i += 1000) {
      const result = await post('hr', '/attendance/punches/import', {
        punches: punches.slice(i, i + 1000),
      });
      if (result.errors.length) throw new Error(result.errors[0].message);
    }
  });

  await step(
    'Attendance corrections (pending, approved, rejected) and a clock-in today',
    async () => {
      const correct = async (key, k, from, to, reason) =>
        (
          await post(key, '/me/attendance/regularizations', {
            date: workday(k),
            requestedIn: at(workday(k), from),
            requestedOut: at(workday(k), to),
            reason,
          })
        ).id;
      const decide = (who, id, decision, note) =>
        post(who, `/attendance/regularizations/${id}/decision`, { decision, note });
      await correct('ananya', 3, '09:30', '18:40', 'Forgot to clock out');
      await decide(
        'manager.pune',
        await correct('karan', 5, '08:30', '17:45', 'Card reader was down'),
        'APPROVED',
        'Confirmed with the front desk',
      );
      await decide(
        'manager',
        await correct('rahul', 8, '09:30', '20:30', 'Worked late'),
        'REJECTED',
        'Please add the ticket you worked on',
      );
      await correct('isha', 2, '08:30', '17:30', 'Visited a client site');
      for (const key of ['ananya', 'karan'])
        if (!(await get(key, '/me/attendance/punches?from=' + day(0) + '&to=' + day(0))).length)
          await post(key, '/me/attendance/punches', { direction: 'IN', source: 'WEB' });
    },
  );
}
