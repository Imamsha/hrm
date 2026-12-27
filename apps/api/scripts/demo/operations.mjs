/** Letters, policies, helpdesk, separation, compliance, reports and notifications. */
import { day, get, patch, pdfForm, pick, post, put, step, workday } from './client.mjs';

export async function seedDocuments(ctx) {
  await step('Letters (to accept, accepted, declined) and an offer letter', async () => {
    const template = async (name, category, title, body) =>
      pick(
        await post('hr', '/documents/templates', { name, category, title, body }),
        (t) => t.name === name,
        name,
      ).id;
    const note = '\n\n(Fictional demo letter.)';
    const appointment = await template(
      'Appointment letter',
      'APPOINTMENT_LETTER',
      'Appointment letter — {{employee.name}}',
      `Dear {{employee.firstName}},\n\nWelcome to {{organization.name}} as {{employee.designation}} in {{employee.department}}, {{employee.location}}, from {{employee.dateOfJoining}}.${note}`,
    );
    ctx.experienceLetter = await template(
      'Experience letter',
      'EXPERIENCE_LETTER',
      'Experience letter — {{employee.name}}',
      `{{employee.name}} worked with {{organization.name}} from {{employee.dateOfJoining}} to {{employee.lastWorkingDay}}.${note}`,
    );
    const offer = await template(
      'Offer letter',
      'OFFER_LETTER',
      'Offer — {{candidate.name}}',
      `Dear {{candidate.name}},\n\nWe offer you the role of {{offer.jobTitle}} from {{offer.joiningDate}} at {{offer.currency}} {{offer.ctc}} a year.${note}`,
    );
    const letters = {};
    for (const key of ['sneha', 'ananya', 'karan', 'rahul'])
      letters[key] = (
        await post('hr', '/documents', {
          templateId: appointment,
          employeeId: ctx.emp[key],
          signers: [{ kind: 'EMPLOYEE', employeeId: ctx.emp[key] }],
        })
      ).id;
    for (const key of ['ananya', 'karan']) await post(key, `/documents/${letters[key]}/accept`);
    await post('rahul', `/documents/${letters.rahul}/decline`, {
      reason: 'The designation is out of date',
    });
    await post('hr', '/documents', {
      templateId: offer,
      offerId: ctx.offer,
      signers: [{ kind: 'CANDIDATE' }],
    });
  });

  await step('Company policies with acknowledgements', async () => {
    const publish = async (title, lines, values) =>
      pick(
        await post(
          'hr',
          '/library',
          await pdfForm('file', `${title.toLowerCase().replace(/\W+/g, '-')}.pdf`, title, lines, {
            title,
            category: 'Policies',
            ...values,
          }),
        ),
        (d) => d.title === title,
        title,
      ).id;
    const conduct = await publish(
      'Code of conduct (demo)',
      ['1. Be respectful.', '2. Protect company data.', '3. Report concerns.'],
      { requiresAcknowledgement: 'true' },
    );
    await publish(
      'Pune office guide (demo)',
      ['Reception opens at 08:00.', 'Parking is on level 1.'],
      {
        audienceDepartmentId: ctx.dept.DEL,
      },
    );
    for (const key of ['ananya', 'karan', 'manager', 'hr.pune'])
      await post(key, `/library/${conduct}/acknowledge`);
  });
}

export async function seedHelpdesk(ctx) {
  await step('Helpdesk queues, tickets in every status and knowledge articles', async () => {
    const category = async (code, name, agent, extra = {}) =>
      pick(
        await post('hr', '/helpdesk/categories', {
          code,
          name,
          agentEmployeeIds: [ctx.emp[agent]],
          defaultAssigneeId: ctx.emp[agent],
          escalationEmployeeId: ctx.emp.owner,
          sla: [
            { priority: 'HIGH', firstResponseHours: 4, resolutionHours: 24 },
            { priority: 'MEDIUM', firstResponseHours: 8, resolutionHours: 72 },
          ],
          ...extra,
        }),
        (c) => c.code === code,
        code,
      ).id;
    const it = await category('IT', 'IT support', 'admin');
    const people = await category('HRQ', 'HR and payroll questions', 'hr', { confidential: true });
    const pune = await category('PUNE', 'Pune facilities', 'hr.pune');
    const ticket = async (who, categoryId, priority, subject, description) =>
      (await post(who, '/helpdesk/tickets', { categoryId, priority, subject, description })).id;
    const say = (who, id, body, internal = false) =>
      post(who, `/helpdesk/tickets/${id}/comments`, { body, internal });
    const update = (who, id, body) => patch(who, `/helpdesk/tickets/${id}`, body);

    const slow = await ticket(
      'rahul',
      it,
      'HIGH',
      'Laptop is very slow',
      'It takes 10 minutes to start.',
    );
    await post(
      'rahul',
      `/helpdesk/tickets/${slow}/attachments`,
      await pdfForm('file', 'startup-times.pdf', 'Start-up times (demo)', [
        'Monday: 10 min',
        'Tuesday: 9 min',
      ]),
    );
    await update('admin', slow, { status: 'IN_PROGRESS' });
    await say('admin', slow, 'I will look at it this afternoon.');
    await say('admin', slow, 'Probably the disk. Check the warranty.', true);
    await ticket(
      'divya',
      it,
      'MEDIUM',
      'Need access to the design tool',
      'My manager approved it.',
    );
    await ticket('isha', pune, 'MEDIUM', 'Meeting room screen is dark', 'Room 2, second floor.');
    const waiting = await ticket(
      'omkar',
      people,
      'MEDIUM',
      'Question about my last month',
      'How are my last days counted?',
    );
    await say('hr', waiting, 'Which dates do you mean?');
    await update('hr', waiting, { status: 'WAITING_ON_REQUESTER' });
    const resolved = await ticket(
      'karan',
      it,
      'HIGH',
      'VPN does not connect',
      'Error since this morning.',
    );
    await say('admin', resolved, 'Please try the new profile.');
    await update('admin', resolved, {
      status: 'RESOLVED',
      resolution: 'New VPN profile installed',
    });
    await post('karan', `/helpdesk/tickets/${resolved}/rating`, {
      rating: 5,
      comment: 'Quick help',
    });
    const closed = await ticket('ananya', it, 'LOW', 'Second monitor', 'For the new desk.');
    await update('admin', closed, {
      status: 'RESOLVED',
      resolution: 'Monitor delivered to the desk',
    });
    await update('admin', closed, { status: 'CLOSED' });

    for (const [categoryId, title, body, status] of [
      [
        it,
        'Reset your VPN password',
        'Open the self-service page, choose "Forgot password" and follow the e-mail.',
        'PUBLISHED',
      ],
      [it, 'Request a new laptop', 'Raise an IT ticket and mention your manager.', 'PUBLISHED'],
      [pune, 'Book a meeting room in Pune', 'Use the tablet next to the door.', 'PUBLISHED'],
      [people, 'Read your payslip (draft)', 'Draft article.', 'DRAFT'],
    ]) {
      const list = await post('hr', '/helpdesk/articles', { categoryId, title, body, status });
      if (title.startsWith('Reset'))
        for (const key of ['karan', 'rahul'])
          await post(
            key,
            `/helpdesk/articles/${pick(list, (a) => a.title === title, title).id}/vote`,
            {
              helpful: true,
            },
          );
    }
  });
}

export async function seedSeparation(ctx) {
  await step('Separations: a pending resignation, one on notice, one completed', async () => {
    await put('hr', '/separation/settings', {
      noticeDays: 30,
      items: [
        { title: 'Return the ID card', ownerRoleKey: 'hr_admin' },
        { title: 'Settle advances and claims', ownerRoleKey: 'finance' },
      ],
      questions: [
        { id: 'manager', type: 'RATING', text: 'How was your manager?' },
        {
          id: 'reason',
          type: 'CHOICE',
          text: 'Main reason',
          options: ['Career', 'Pay', 'Relocation'],
        },
        { id: 'better', type: 'TEXT', text: 'What could we do better?' },
      ],
    });
    await post('sneha', '/me/resignation', {
      reasonCategory: 'CAREER',
      note: 'Demo: moving to a new role',
      requestedLastDay: day(35),
    });

    const omkar = await post('omkar', '/me/resignation', {
      reasonCategory: 'RELOCATION',
      note: 'Demo: moving to another city',
      requestedLastDay: day(30),
    });
    await post('manager.pune', `/separation/resignations/${omkar.id}/decision`, {
      decision: 'APPROVED',
      note: 'Sorry to see you go',
    });
    const cases = await get('hr', '/separation/cases');
    const running = pick(cases, (c) => c.employee.id === ctx.emp.omkar, 'the case of Omkar');
    const clear = async (who, id, test) => {
      const { items } = await get(who, `/separation/cases/${id}`);
      for (const i of items.filter((x) => x.status === 'PENDING' && test(x)))
        await post(who, `/separation/cases/${id}/items/${i.id}`, {
          status: 'CLEARED',
          note: 'Done',
        });
    };
    await clear('finance', running.id, (i) => i.title.startsWith('Settle'));

    // A contract that ended: cleared, interviewed, closed, with an experience letter.
    await post('hr', `/employees/${ctx.emp.gaurav}/separation`, {
      separationType: 'CONTRACT_END',
      resignationDate: day(-30),
      lastWorkingDate: ctx.contractEnd,
      reason: 'Demo: contract ended',
    });
    const ended = await post('hr', '/separation/cases', {
      employeeId: ctx.emp.gaurav,
      separationType: 'CONTRACT_END',
      lastWorkingDay: ctx.contractEnd,
      note: 'Demo: contract ended',
    });
    await clear('hr', ended.id, () => true);
    await post('hr', `/separation/cases/${ended.id}/interview`, {
      answers: { manager: 4, reason: 'Career', better: 'Longer contracts' },
    });
    await post('hr', `/separation/cases/${ended.id}/complete`);
    await post('hr', '/documents', {
      templateId: ctx.experienceLetter,
      employeeId: ctx.emp.gaurav,
    });
  });
}

export async function seedCompliance(ctx) {
  await step('Compliance calendar (fictional reminders, no legal advice)', async () => {
    const obligation = (title, category, owner, firstDueOn, recurrence) =>
      post('hr', '/compliance/obligations', {
        title: `Demo: ${title}`,
        category,
        ownerEmployeeId: ctx.emp[owner],
        firstDueOn,
        recurrence,
        description: 'Fictional example. Replace with your own obligations.',
      });
    await obligation('monthly filing review', 'STATUTORY_FILING', 'finance', day(5), 'MONTHLY');
    await obligation('annual policy review', 'POLICY_REVIEW', 'hr', day(-2), 'YEARLY');
    await obligation('Pune fire drill', 'AUDIT', 'manager.pune', day(18), 'HALF_YEARLY');
    await obligation('Bengaluru office licence', 'LICENCE_RENEWAL', 'admin', workday(3), 'YEARLY');
    const tasks = await get('admin', '/compliance/tasks?scope=all');
    const done = pick(
      tasks,
      (t) => t.obligation.title.endsWith('office licence'),
      'the licence task',
    );
    await post(
      'admin',
      `/compliance/tasks/${done.id}/complete`,
      await pdfForm('file', 'renewal.pdf', 'Renewal receipt (demo)', ['Sample evidence.'], {
        note: 'Renewed for a year',
      }),
    );
  });
}

export async function seedReports(ctx) {
  await step('Saved reports, sharing, a schedule and an export', async () => {
    const count = (field, sort = field) => ({
      columns: [],
      filters: [],
      groupBy: [{ field }],
      aggregates: [{ fn: 'count' }],
      sort: [{ key: sort, dir: 'asc' }],
    });
    const save = (who, name, dataset, definition, roles) =>
      post(who, '/reports/saved', {
        name,
        description: 'Demo report',
        dataset,
        definition,
        chart: { kind: 'bar' },
      }).then(async (r) => {
        await put(who, `/reports/saved/${r.id}/shares`, {
          roleIds: roles.map((k) => ctx.roles[k]),
        });
        return r.id;
      });
    const headcount = await save('hr', 'Headcount by branch', 'employees', count('branch'), [
      'manager',
      'finance',
    ]);
    await save('hr', 'Attendance by status', 'attendance', count('status'), ['manager']);
    await save(
      'finance',
      'Expenses by category',
      'expenses',
      { ...count('category'), aggregates: [{ fn: 'count' }, { fn: 'sum', field: 'amount' }] },
      ['hr_admin'],
    );
    await post('hr', `/reports/saved/${headcount}/schedules`, {
      frequency: 'WEEKLY',
      weekday: 1,
      hour: 8,
      period: 'LAST_30_DAYS',
      format: 'XLSX',
      recipientMembershipIds: [ctx.member.hr, ctx.member.owner],
    });
    await post('hr', `/reports/saved/${headcount}/export`, {
      from: day(-30),
      to: day(0),
      format: 'CSV',
    });
  });
}

/** The last step: its announcement marks the seed as complete (see `isComplete`). */
const MARKER = 'Welcome to the Meridian demo';

export async function finish(ctx) {
  await step('Notifications and announcements', async () => {
    await put('rahul', '/me/notification-preferences', {
      preferences: [{ category: 'TASKS', pushEnabled: false }],
    });
    await post('karan', '/me/notifications/read-all');
    const publish = (title, body, extra = {}) =>
      post('hr', '/engagement/announcements', { title, body, ...extra });
    await publish('Pune: new late shift', 'The support desk is now open until 22:00.', {
      audience: { departmentId: ctx.dept.SUP },
    });
    const list = await publish(
      MARKER,
      'Everything here is fictional: two branches, sample people and sample requests. Explore freely.',
      { pinned: true, requiresAcknowledgement: true },
    );
    const { id } = pick(list, (a) => a.title === MARKER, 'the welcome announcement');
    for (const key of ['ananya', 'karan'])
      await post(key, `/engagement/announcements/${id}/acknowledge`);
  });
}

export async function isComplete() {
  const list = await get('owner', '/engagement/announcements?all=true');
  return list.some((a) => a.title === MARKER);
}
