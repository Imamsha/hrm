/** Clients, projects, timesheets, invoices and the client portal. */
import {
  addDays,
  day,
  email,
  get,
  patch,
  pick,
  post,
  put,
  step,
  week,
  workday,
} from './client.mjs';
import { invite } from './organization.mjs';
import { CLIENTS } from './people.mjs';

export async function seedProjects(ctx) {
  const client = {};
  const project = {};
  const item = {};

  await step('Two clients and three projects', async () => {
    for (const [code, name] of [
      ['BLUEPEAK', 'Bluepeak Retail (fictional)'],
      ['HARBOUR', 'Harbour Logistics (fictional)'],
    ]) {
      const portal = pick(CLIENTS, (c) => c.client === code, code);
      client[code] = (
        await post('admin', '/clients', {
          code,
          name,
          currency: 'INR',
          paymentTermsDays: 30,
          billingAddress: '2 Example Avenue, Mumbai',
          email: email(portal.key),
        })
      ).id;
      await post('admin', `/clients/${client[code]}/contacts`, {
        name: portal.name,
        email: email(portal.key),
        role: 'Project sponsor',
      });
    }
    const create = async (key, body, members) => {
      const p = await post('admin', '/projects', { key, startDate: day(-60), ...body });
      for (const [who, role, billingRate] of members)
        await post('admin', `/projects/${p.id}/members`, {
          employeeId: ctx.emp[who],
          role,
          billingRate,
          allocationPercent: '80',
        });
      project[key] = { id: p.id, columns: p.columns };
      await patch('admin', `/projects/${p.id}`, { status: 'ACTIVE' });
    };
    await create(
      'WEB',
      {
        name: 'Bluepeak web shop',
        description: 'Run from Bengaluru.',
        clientId: client.BLUEPEAK,
        billingType: 'TIME_AND_MATERIALS',
        hourlyRate: '1500',
        budgetHours: '400',
        portalEnabled: true,
      },
      [
        ['manager', 'MANAGER', '2500'],
        ['ananya', 'MEMBER', '1800'],
        ['rahul', 'MEMBER', '1500'],
      ],
    );
    await create(
      'LOG',
      {
        name: 'Harbour tracking app',
        description: 'Run from Pune.',
        clientId: client.HARBOUR,
        billingType: 'FIXED_FEE',
        budgetAmount: '900000',
        portalEnabled: true,
      },
      [
        ['manager.pune', 'MANAGER', null],
        ['karan', 'MEMBER', null],
        ['isha', 'MEMBER', null],
      ],
    );
    await create('INT', { name: 'Internal tools', billingType: 'NON_BILLABLE' }, [
      ['manager', 'MANAGER', null],
      ['karan', 'MEMBER', null],
      ['rahul', 'MEMBER', null],
    ]);
  });

  await step('Boards with a finished, an active and a planned sprint', async () => {
    const column = (key, category) =>
      pick(project[key].columns, (c) => c.category === category, category).id;
    const add = async (who, key, name, body) => {
      item[name] = (
        await post(who, `/projects/${project[key].id}/items`, {
          title: name,
          ...body,
          ...(body.parentId ? { parentId: item[body.parentId] } : {}),
          ...(body.assigneeId ? { assigneeId: ctx.emp[body.assigneeId] } : {}),
        })
      ).id;
    };
    const update = (who, key, name, body) =>
      patch(who, `/projects/${project[key].id}/items/${item[name]}`, body);
    const sprint = async (who, key, name, startDate, endDate, items) => {
      const list = await post(who, `/projects/${project[key].id}/sprints`, {
        name,
        startDate,
        endDate,
        goal: `Demo goal of ${name.toLowerCase()}`,
      });
      const { id } = pick(list, (s) => s.name === name, name);
      for (const i of items) await update(who, key, i, { sprintId: id });
      return id;
    };
    const run = (who, key, id, action, body) =>
      post(who, `/projects/${project[key].id}/sprints/${id}/${action}`, body);

    for (const [key, who, dev, tester, words] of [
      [
        'WEB',
        'manager',
        'ananya',
        'rahul',
        [
          'Checkout',
          'Product search',
          'Pay by card',
          'Saved carts',
          'Total shows the wrong discount',
        ],
      ],
      [
        'LOG',
        'manager.pune',
        'karan',
        'isha',
        [
          'Live tracking',
          'Driver login',
          'Map of shipments',
          'Delivery alerts',
          'Map does not refresh',
        ],
      ],
    ]) {
      const [epic, finished, active, planned, bug] = words;
      const story = { type: 'STORY', parentId: epic, clientVisible: true };
      await add(who, key, epic, { type: 'EPIC', clientVisible: true });
      await add(who, key, finished, { ...story, storyPoints: 5, assigneeId: dev });
      await add(who, key, active, {
        ...story,
        storyPoints: 8,
        assigneeId: dev,
        priority: 'HIGH',
        dueDate: day(9),
      });
      await add(who, key, planned, { ...story, storyPoints: 3, assigneeId: tester });
      await add(who, key, `${active}: screen`, { type: 'TASK', parentId: active, assigneeId: dev });
      await add(who, key, `${active}: tests`, {
        type: 'TASK',
        parentId: active,
        assigneeId: tester,
      });
      await add(who, key, bug, {
        type: 'BUG',
        severity: 'MAJOR',
        stepsToReproduce: 'Open the page and wait a minute.',
        assigneeId: tester,
        clientVisible: true,
      });
      const one = await sprint(who, key, 'Sprint 1', week(-3), addDays(week(-1), -3), [finished]);
      await run(who, key, one, 'start');
      await update(who, key, finished, { columnId: column(key, 'DONE') });
      await run(who, key, one, 'complete', {});
      const two = await sprint(who, key, 'Sprint 2', week(-1), addDays(week(1), 4), [active, bug]);
      await run(who, key, two, 'start');
      await update(who, key, active, { columnId: column(key, 'IN_PROGRESS') });
      await sprint(who, key, 'Sprint 3', week(2), addDays(week(3), 4), [planned]);
      await post(dev, `/projects/${project[key].id}/items/${item[active]}/comments`, {
        body: 'First version is ready for review.',
        clientVisible: true,
      });
    }
    await add('manager', 'INT', 'Upgrade the build server', { type: 'TASK', assigneeId: 'rahul' });
    await add('manager', 'INT', 'Clean up old branches', { type: 'TASK', assigneeId: 'karan' });
  });

  await step('Timesheets: approved, submitted, rejected and draft', async () => {
    const fill = async (key, n, projectKey, name) => {
      const monday = week(n);
      const entries = [0, 1, 2, 3, 4]
        .map((d) => addDays(monday, d))
        // No hours on a holiday, on leave, or on days that have not happened yet.
        .filter((d) => d !== ctx.pastHoliday && d !== ctx.off[key] && (n < 0 || d === monday))
        .map((date) => ({
          date,
          projectId: project[projectKey].id,
          workItemId: item[name],
          hours: '7.5',
          note: name,
        }));
      return (await put(key, '/me/timesheet', { weekStart: monday, entries })).id;
    };
    const submit = (key, id) => post(key, `/timesheets/${id}/submit`);
    const decide = (who, id, decision, note) =>
      post(who, `/timesheets/${id}/decision`, { decision, note });
    for (const [key, who, projectKey, name] of [
      ['ananya', 'manager', 'WEB', 'Product search'],
      ['rahul', 'manager', 'WEB', 'Product search'],
      ['karan', 'manager.pune', 'LOG', 'Driver login'],
      ['isha', 'manager.pune', 'LOG', 'Driver login'],
    ])
      for (const n of [-3, -2]) {
        const id = await fill(key, n, projectKey, name);
        await submit(key, id);
        await decide(who, id, 'APPROVED', 'Thanks');
      }
    await submit('ananya', await fill('ananya', -1, 'WEB', 'Pay by card'));
    await submit('isha', await fill('isha', -1, 'LOG', 'Map of shipments: tests'));
    const rejected = await fill('rahul', -1, 'WEB', 'Pay by card: tests');
    await submit('rahul', rejected);
    await decide('manager', rejected, 'REJECTED', 'Please split the hours by task');
    await fill('karan', 0, 'LOG', 'Map of shipments');
  });

  await step('Invoices: part-paid, paid, draft and void', async () => {
    await put('finance', '/billing/settings', { invoicePrefix: 'MDP' });
    const tax = pick(
      await post('finance', '/billing/tax-rates', {
        name: 'Demo tax 10% (fictional)',
        ratePercent: '10',
        effectiveFrom: '2024-01-01',
      }),
      (t) => t.name.startsWith('Demo tax'),
      'the demo tax rate',
    ).id;
    const invoice = (code, body) =>
      post('finance', '/invoices', {
        clientId: client[code],
        notes: 'Fictional demo invoice',
        ...body,
      });
    const line = (key, description, unitPrice) => ({
      lines: [{ projectId: project[key].id, description, quantity: 1, unitPrice, taxRateId: tax }],
    });
    const issue = (id, issuedOn) => post('finance', `/invoices/${id}/issue`, { issuedOn });
    const pay = (id, amount, receivedOn) =>
      post('finance', `/invoices/${id}/payments`, { amount, receivedOn, reference: 'DEMO-RCPT' });

    // Bills the approved WEB time of the two finished weeks.
    const time = await invoice('BLUEPEAK', {
      timeFrom: week(-3),
      timeTo: addDays(week(-1), -1),
      timeTaxRateId: tax,
    });
    await issue(time.id, workday(4));
    await pay(time.id, '50000', workday(1));
    const milestone = await invoice('HARBOUR', line('LOG', 'Milestone 1: prototype', '200000'));
    await issue(milestone.id, workday(10));
    await pay(milestone.id, '220000', workday(2));
    await invoice('BLUEPEAK', line('WEB', 'Discovery workshop', '75000'));
    const wrong = await invoice('HARBOUR', line('LOG', 'Milestone 2: raised too early', '150000'));
    await issue(wrong.id, workday(3));
    await post('finance', `/invoices/${wrong.id}/void`, {
      reason: 'Demo: raised before the milestone',
    });
  });

  for (const c of CLIENTS)
    await step(`Client portal: ${c.name}`, async () => {
      const membershipId = await invite(ctx, c.key, c.name, 'client');
      await post('admin', `/clients/${client[c.client]}/portal-users`, { membershipId });
      const key = c.client === 'BLUEPEAK' ? 'WEB' : 'LOG';
      const [who, visible] =
        key === 'WEB' ? ['manager', 'Pay by card'] : ['manager.pune', 'Map of shipments'];
      const request = await post(c.key, '/portal/requests', {
        projectId: project[key].id,
        type: 'STORY',
        title: key === 'WEB' ? 'Add gift cards' : 'Export the delivery list',
        description: 'Demo request raised from the client portal.',
      });
      await post(who, `/projects/${project[key].id}/items/${request.id}/comments`, {
        body: 'Thank you, we will estimate this for sprint 3.',
        clientVisible: true,
      });
      await post(c.key, `/portal/items/${item[visible]}/comments`, {
        body: 'Looks good. When can we try it?',
      });
      await get(c.key, '/portal');
    });
}
