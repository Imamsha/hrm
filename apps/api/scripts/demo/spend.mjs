/** Payroll setup, approval workflows, expenses, travel and assets. */
import {
  addDays,
  day,
  get,
  leaveMonday,
  pdfForm,
  pick,
  post,
  put,
  step,
  workday,
} from './client.mjs';
import { PEOPLE } from './people.mjs';

export async function seedWorkflows(ctx) {
  await step('Approval workflows for claims and trips, and a delegation', async () => {
    const activate = async (process, name, steps) => {
      const list = await post('owner', '/workflows', { process, name, steps });
      const created = pick(list, (d) => d.process === process && d.name === name, name);
      await put('owner', `/workflows/${created.id}/status`, { status: 'ACTIVE' });
    };
    const manager = { name: 'Reporting manager', approver: { type: 'REPORTING_MANAGER' } };
    await activate('EXPENSE_CLAIM', 'Claims: manager, then finance from 10,000', [
      manager,
      {
        name: 'Finance',
        approver: { type: 'ROLE', roleKey: 'finance' },
        minMeasure: '10000',
        slaHours: 48,
        escalateTo: { type: 'NEXT_MANAGER' },
      },
    ]);
    await activate('TRAVEL_REQUEST', 'Trips: manager, then the CEO from 50,000', [
      manager,
      {
        name: 'Chief executive',
        approver: { type: 'EMPLOYEE', employeeId: ctx.emp.owner },
        minMeasure: '50000',
      },
    ]);
    await post('manager.pune', '/me/delegations', {
      delegateEmployeeId: ctx.emp.manager,
      from: leaveMonday(4),
      to: addDays(leaveMonday(4), 4),
      processes: ['EXPENSE_CLAIM', 'TRAVEL_REQUEST'],
      note: 'Demo: on leave that week',
    });
  });
}

/** Setup only: no statutory rules, no runs, no bank details. */
export async function seedPayrollSetup(ctx) {
  await step('Payroll setup with fictional salaries (nothing is calculated)', async () => {
    const component = async (code, name, payslipOrder) =>
      (
        await post('finance', '/payroll/components', {
          code,
          name,
          kind: 'EARNING',
          payslipOrder,
          description: 'Fictional demo component',
        })
      ).id;
    const basic = await component('BASIC', 'Basic (demo)', 1);
    const housing = await component('HOUSING', 'Housing allowance (demo)', 2);
    const special = await component('SPECIAL', 'Special allowance (demo)', 3);
    const structure = await post('finance', '/payroll/structures', {
      name: 'Demo salary structure',
      description: 'Fictional split for exploring the screens. Not advice on pay or tax.',
      components: [
        { componentId: basic, calc: { type: 'PERCENT_OF_CTC', percent: '50' } },
        {
          componentId: housing,
          calc: { type: 'PERCENT_OF_COMPONENT', percent: '40', componentCode: 'BASIC' },
        },
        { componentId: special, calc: { type: 'BALANCING' } },
      ],
    });
    await put('finance', '/payroll/settings', {
      payableDaysMethod: 'CALENDAR_DAYS',
      absentIsLossOfPay: false,
      basicComponentCodes: ['BASIC'],
    });
    for (const p of PEOPLE) {
      const path = `/payroll/employees/${ctx.emp[p.key]}`;
      await post('finance', `${path}/salaries`, {
        structureId: structure.id,
        annualCtc: p.ctc,
        effectiveFrom: p.joined ?? workday(12),
        reason: 'JOINING',
        note: 'Fictional demo salary',
      });
      await put('finance', `${path}/profile`, {
        pfApplicable: false,
        esiApplicable: false,
        taxApplicable: false,
      });
    }
  });
}

export async function seedSpend() {
  const category = {};
  const claim = async (key, title, items, tripId = null) => {
    const c = await post(key, '/me/expense-claims', {
      title,
      tripId,
      items: items.map(([code, date, description, originalAmount]) => ({
        categoryId: category[code],
        date,
        description,
        merchant: 'Example Merchant',
        originalAmount,
      })),
    });
    for (const item of c.items)
      if (Number(item.amount) >= 1000)
        await post(
          key,
          `/expense-claims/${c.id}/items/${item.id}/receipt`,
          await pdfForm('file', 'receipt.pdf', 'Demo receipt', [
            `${item.description}: ${item.amount}`,
          ]),
        );
    return c.id;
  };
  const submit = (key, id) => post(key, `/expense-claims/${id}/submit`);
  const managerSays = (who, id, decision, note) =>
    post(who, `/expense-claims/${id}/manager-decision`, { decision, note });
  const financeApproves = (id, payoutMethod) =>
    post('finance', `/expense-claims/${id}/finance-decision`, {
      decision: 'APPROVED',
      payoutMethod,
    });

  await step('Expense policy and claims at every stage', async () => {
    await put('finance', '/expenses/settings', {
      claimWindowDays: 90,
      defaultPayoutMethod: 'EXTERNAL',
    });
    for (const [code, name, limits] of [
      ['MEALS', 'Meals', { maxPerItem: '3000', receiptRequiredAbove: '1000' }],
      ['TRAVEL', 'Travel and cabs', { receiptRequiredAbove: '2000' }],
      ['STAY', 'Hotel stay', { maxPerItem: '9000', receiptRequiredAbove: '1000' }],
      ['SUPPLY', 'Office supplies', { maxPerMonth: '8000' }],
    ])
      category[code] = (
        await post('finance', '/expenses/categories', { code, name, ...limits })
      ).id;

    await claim('rahul', 'Books and stationery (draft)', [
      ['SUPPLY', workday(2), 'Notebooks', '650'],
    ]);
    // 12,000: waits for the manager, then the finance step of the workflow.
    await submit(
      'ananya',
      await claim('ananya', 'Client workshop, Chennai', [
        ['MEALS', workday(6), 'Team lunch with the client', '1500'],
        ['TRAVEL', workday(6), 'Cab and train', '10500'],
      ]),
    );
    const large = await claim('sneha', 'Campus hiring drive', [
      ['TRAVEL', workday(10), 'Bus for the hiring team', '11200'],
    ]);
    await submit('sneha', large);
    await managerSays('hr', large, 'APPROVED', 'Planned event'); // now at the finance step
    const verify = await claim('isha', 'Test devices and lunch', [
      ['SUPPLY', workday(8), 'Phone stands', '1800'],
      ['MEALS', workday(8), 'Release lunch', '900'],
    ]);
    await submit('isha', verify);
    await managerSays('manager.pune', verify, 'APPROVED', 'Fine'); // finance verifies next
    const rejected = await claim('omkar', 'Headphones', [
      ['SUPPLY', workday(9), 'Headphones', '4500'],
    ]);
    await submit('omkar', rejected);
    await managerSays('manager.pune', rejected, 'REJECTED', 'IT provides headsets; raise a ticket');
    const paid = await claim('karan', 'Client visit, Mumbai', [
      ['TRAVEL', workday(14), 'Train tickets', '1400'],
      ['MEALS', workday(14), 'Lunch', '700'],
    ]);
    await submit('karan', paid);
    await managerSays('manager.pune', paid, 'APPROVED', 'Approved');
    await financeApproves(paid, 'EXTERNAL');
    await post('finance', `/expense-claims/${paid}/mark-paid`, {
      paidOn: workday(3),
      reference: 'DEMO-PAY-0001',
    });
  });

  await step('Trips: waiting, approved with bookings, rejected and settled', async () => {
    const trip = async (key, purpose, startDate, days, from, to, estimatedCost, advance) =>
      (
        await post(key, '/me/trips', {
          purpose,
          startDate,
          endDate: addDays(startDate, days),
          legs: [
            { from, to, departOn: startDate, mode: 'TRAIN' },
            { from: to, to: from, departOn: addDays(startDate, days), mode: 'TRAIN' },
          ],
          estimatedCost,
          advanceRequested: advance,
        })
      ).id;
    const decide = (who, id, decision, note) =>
      post(who, `/trips/${id}/decision`, { decision, note });
    const advance = (id, amount, paidOn) =>
      post('finance', `/trips/${id}/advances`, { amount, paidOn, reference: 'DEMO-ADV-0001' });

    await trip(
      'karan',
      'Harbour Logistics go-live',
      leaveMonday(3),
      2,
      'Pune',
      'Mumbai',
      '18000',
      '5000',
    );
    await decide(
      'manager.pune',
      await trip('isha', 'Testing conference', leaveMonday(5), 2, 'Pune', 'Delhi', '45000', null),
      'REJECTED',
      'Join online this year',
    );
    const large = await trip(
      'manager.pune',
      'Partner summit',
      leaveMonday(7),
      3,
      'Pune',
      'Chennai',
      '65000',
      null,
    );
    await decide('owner', large, 'APPROVED', 'Useful event'); // manager step; the CEO step follows
    const approved = await trip(
      'ananya',
      'Bluepeak design week',
      leaveMonday(2),
      3,
      'Bengaluru',
      'Chennai',
      '24000',
      '8000',
    );
    await decide('manager', approved, 'APPROVED', 'Have a good trip');
    await post('hr', `/trips/${approved}/bookings`, {
      type: 'HOTEL',
      vendor: 'Example Stay',
      reference: 'DEMO-BKG-01',
      bookedOn: day(0),
      amount: '7800',
    });
    await advance(approved, '8000', day(0));

    const past = workday(15);
    const settled = await trip(
      'rahul',
      'Customer training',
      past,
      1,
      'Bengaluru',
      'Mysuru',
      '6000',
      '5000',
    );
    await decide('manager', settled, 'APPROVED', 'Approved');
    await advance(settled, '5000', past);
    const id = await claim(
      'rahul',
      'Customer training, Mysuru',
      [
        ['STAY', past, 'One night', '2800'],
        ['MEALS', past, 'Meals', '900'],
      ],
      settled,
    );
    await submit('rahul', id);
    await managerSays('manager', id, 'APPROVED', 'Matches the trip');
    await financeApproves(id, 'EXTERNAL');
    await post('finance', `/trips/${settled}/settle`, {
      recovery: 'REPAID',
      reference: 'DEMO-REFUND-01',
    });
  });
}

export async function seedAssets(ctx) {
  await step('Assets and licences in both branches', async () => {
    const category = {};
    for (const [code, name, usefulLifeMonths] of [
      ['LAPTOP', 'Laptops', 36],
      ['MONITOR', 'Monitors', 60],
      ['PHONE', 'Test phones', 24],
    ])
      category[code] = pick(
        await post('admin', '/assets/categories', {
          code,
          name,
          usefulLifeMonths,
          salvagePercent: '10',
        }),
        (c) => c.code === code,
        code,
      ).id;
    const asset = async (tag, name, type, branch, warrantyEnd = day(400)) =>
      (
        await post('admin', '/assets', {
          tag,
          name,
          categoryId: category[type],
          serialNumber: `DEMO-${tag}`,
          manufacturer: 'Example Devices',
          vendor: 'Example IT Supplies',
          purchaseDate: day(-330),
          purchaseCost: type === 'LAPTOP' ? '85000' : '18000',
          warrantyEnd,
          locationId: ctx.location[branch],
        })
      ).id;
    const allocate = (id, key, allocatedOn) =>
      post('admin', `/assets/${id}/allocate`, {
        employeeId: ctx.emp[key],
        allocatedOn,
        conditionNote: 'Good condition',
      });
    for (const [i, [key, branch]] of [
      ['ananya', 'BLR'],
      ['rahul', 'BLR'],
      ['divya', 'BLR'],
      ['karan', 'PUN'],
      ['isha', 'PUN'],
      ['omkar', 'PUN'],
    ].entries()) {
      const id = await asset(
        `${branch}-LAP-0${i + 1}`,
        'Laptop 14"',
        'LAPTOP',
        branch,
        day(i ? 400 : 20),
      );
      await allocate(id, key, key === 'divya' ? workday(2) : day(-200));
    }
    // Divya and Isha still have to confirm they received theirs.
    for (const key of ['ananya', 'rahul', 'karan', 'omkar'])
      for (const a of (await get(key, '/me/assets')).assets)
        await post(key, `/me/assets/${a.allocationId}/acknowledge`);
    await asset('BLR-MON-01', 'Monitor 27"', 'MONITOR', 'BLR');
    await asset('PUN-MON-01', 'Monitor 27"', 'MONITOR', 'PUN');
    const returned = await asset('PUN-PHN-01', 'Android test phone', 'PHONE', 'PUN');
    await allocate(returned, 'tanvi', day(-100));
    await post('admin', `/assets/${returned}/return`, {
      returnedOn: workday(6),
      condition: 'DAMAGED',
      note: 'Cracked screen',
      toStatus: 'IN_REPAIR',
    });
    await post('admin', `/assets/${returned}/maintenance`, {
      startedOn: workday(5),
      vendor: 'Example Repairs',
      cost: '3500',
      description: 'Screen replacement',
    });
    const old = await asset('BLR-PHN-01', 'Old test phone', 'PHONE', 'BLR');
    await put('admin', `/assets/${old}/status`, { status: 'RETIRED', note: 'No longer supported' });

    for (const [name, seats, expiresOn, keys] of [
      ['Design suite (demo)', 5, day(20), ['ananya', 'karan']],
      ['Support desk tool (demo)', 3, day(210), ['omkar', 'aditya']],
    ]) {
      const list = await post('admin', '/licenses', {
        name,
        vendor: 'Example Software',
        seats,
        expiresOn,
        cost: '60000',
      });
      const { id } = pick(list, (l) => l.name === name, name);
      for (const key of keys)
        await post('admin', `/licenses/${id}/seats`, { employeeId: ctx.emp[key] });
    }
  });
}
