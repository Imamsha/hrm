/** Goals, reviews, improvement plans, learning and engagement. */
import {
  addDays,
  at,
  day,
  get,
  inHours,
  leaveMonday,
  patch,
  pick,
  post,
  put,
  step,
} from './client.mjs';

export async function seedPerformance(ctx) {
  await step('Goals and check-ins', async () => {
    const goal = async (who, body) => (await post(who, '/goals', { dueOn: day(120), ...body })).id;
    const own = (key, title, body = {}) => ({
      title,
      ownerType: 'EMPLOYEE',
      employeeId: ctx.emp[key],
      kind: 'GOAL',
      ...body,
    });
    const measure = (start, target, current, unit) => ({ start, target, current, unit });
    const objective = await goal('hr', {
      title: 'Delight our clients',
      ownerType: 'ORGANIZATION',
      kind: 'OBJECTIVE',
    });
    await goal('hr', {
      title: 'Client satisfaction score of 90',
      ownerType: 'ORGANIZATION',
      kind: 'KEY_RESULT',
      parentId: objective,
      measure: measure('70', '90', '82', 'points'),
    });
    await goal('hr', {
      title: 'Automate half of the regression tests',
      ownerType: 'DEPARTMENT',
      departmentId: ctx.dept.DEL,
      kind: 'KPI',
      measure: measure('0', '50', '20', '%'),
    });
    const check = (who, id, body) => post(who, `/goals/${id}/check-ins`, body);
    await check(
      'ananya',
      await goal(
        'ananya',
        own('ananya', 'Close support tickets', {
          kind: 'KPI',
          measure: measure('0', '200', '40', 'tickets'),
        }),
      ),
      { current: '85', note: 'Good month' },
    );
    await check('rahul', await goal('rahul', own('rahul', 'Learn query tuning')), {
      progress: '30',
      note: 'Finished the first module',
    });
    await check('karan', await goal('manager.pune', own('karan', 'Launch shipment tracking')), {
      progress: '60',
      note: 'Map view works',
    });
    const achieved = await goal('isha', own('isha', 'Write the test strategy'));
    await check('isha', achieved, { progress: '100', note: 'Shared with the team' });
    await patch('isha', `/goals/${achieved}`, { status: 'ACHIEVED' });
    await goal('manager', own('divya', 'Ship a first feature', { dueOn: day(60) }));
  });

  await step('Review cycles: one released, one open for everybody', async () => {
    const scale = pick(
      await post('hr', '/performance/scales', {
        name: 'Five point (demo)',
        points: [
          'Needs improvement',
          'Developing',
          'Meets expectations',
          'Exceeds',
          'Outstanding',
        ].map((label, i) => ({ value: String(i + 1), label })),
      }),
      (s) => s.name === 'Five point (demo)',
      'the rating scale',
    ).id;
    const competencies = [];
    for (const [code, name] of [
      ['COLLAB', 'Collaboration'],
      ['DELIVERY', 'Delivery'],
    ])
      competencies.push(
        pick(
          await post('hr', '/performance/competencies', { code, name }),
          (c) => c.code === code,
          code,
        ).id,
      );
    const templateId = pick(
      await post('hr', '/performance/templates', {
        name: 'Demo review',
        ratingScaleId: scale,
        goalsWeightPercent: '40',
        competencies: competencies.map((competencyId) => ({ competencyId, weight: '1' })),
        questions: [{ id: 'q1', text: 'What went best in this period?', required: true }],
        includeSelf: true,
        includeManager: true,
        peerMin: 0,
        peerMax: 2,
        includeUpward: false,
        anonymityMinimum: 2,
      }),
      (t) => t.name === 'Demo review',
      'the template',
    ).id;
    const open = async (name, periodStart, periodEnd, departmentId = null) => {
      const { id } = await post('hr', '/performance/cycles', {
        name,
        templateId,
        periodStart,
        periodEnd,
        selfDueOn: day(14),
        managerDueOn: day(28),
        audience: { departmentId },
      });
      await put('hr', `/performance/cycles/${id}/status`, { status: 'OPEN' });
      return id;
    };
    const review = async (who, cycle, role, about, rating, text, extra = {}) => {
      const task = pick(
        await get(who, '/me/review-tasks'),
        (t) => t.cycle.id === cycle && t.role === role && t.employee.id === ctx.emp[about],
        `a ${role} review of ${about} for ${who}`,
      );
      await put(who, `/performance/responses/${task.responseId}`, {
        competencies: competencies.map((competencyId) => ({ competencyId, rating })),
        answers: [{ questionId: 'q1', text }],
        overallComment: text,
        submit: true,
        ...extra,
      });
    };

    const midYear = day(-200).slice(0, 4);
    const past = await open(
      `${midYear} mid-year review`,
      `${midYear}-01-01`,
      `${midYear}-06-30`,
      ctx.dept.ENG,
    );
    const participants = await get('hr', `/performance/cycles/${past}/participants`);
    const part = (key) => pick(participants, (p) => p.employee.id === ctx.emp[key], key).id;
    await post('manager', `/performance/reviews/${part('ananya')}/peers`, {
      reviewerEmployeeIds: [ctx.emp.rahul, ctx.emp.karan],
    });
    for (const key of ['ananya', 'rahul'])
      await review(key, past, 'SELF', key, '4', 'The product search release.');
    for (const key of ['rahul', 'karan'])
      await review(key, past, 'PEER', 'ananya', '5', 'Always helps the team.');
    await review('manager', past, 'MANAGER', 'ananya', '4', 'Strong delivery and mentoring.', {
      promotion: 'RECOMMEND',
      promotionJustification: 'Already works at the next level.',
    });
    await review('manager', past, 'MANAGER', 'rahul', '3', 'Steady progress.');
    await review('manager', past, 'MANAGER', 'sameer', '4', 'Reliable mobile releases.');
    await review('owner', past, 'MANAGER', 'manager', '4', 'Built a healthy team.');
    await put('hr', `/performance/cycles/${past}/status`, { status: 'CALIBRATION' });
    await post('hr', `/performance/reviews/${part('rahul')}/calibrate`, {
      finalRating: '4',
      reason: 'Demo: aligned with similar roles',
    });
    await put('hr', `/performance/cycles/${past}/status`, { status: 'CLOSED' });
    await post('ananya', `/performance/reviews/${part('ananya')}/acknowledge`);

    const year = day(-14).slice(0, 4);
    const now = await open(`${year} annual review`, `${year}-01-01`, `${year}-12-31`);
    await review('ananya', now, 'SELF', 'ananya', '4', 'The new checkout.');
    await review('karan', now, 'SELF', 'karan', '4', 'Shipment tracking for Harbour.');
    await review('manager.pune', now, 'MANAGER', 'karan', '5', 'Led the Harbour project.');
  });

  await step('Improvement plans: active and passed', async () => {
    const plan = (who, key, text) =>
      post(who, '/performance/pips', {
        employeeId: ctx.emp[key],
        startDate: day(-20),
        endDate: day(40),
        reason: 'Demo: needs support with response times',
        objectives: [{ text, measure: 'Weekly review' }],
      });
    const active = await plan('manager.pune', 'aditya', 'Answer new tickets within four hours');
    await post('manager.pune', `/performance/pips/${active.id}/check-ins`, {
      note: 'Week 2: three of four targets met.',
    });
    const passed = await plan('hr', 'nikhil', 'Close the monthly books on time');
    await post('hr', `/performance/pips/${passed.id}/outcome`, {
      outcome: 'PASSED',
      note: 'Closed on time twice in a row.',
    });
  });
}

export async function seedLearning(ctx) {
  await step('Courses, a learning path, finished and running enrolments', async () => {
    const quiz = {
      title: 'Check yourself',
      type: 'QUIZ',
      questions: [
        {
          id: 'q1',
          text: 'What is the right first step?',
          options: ['Ignore it', 'Report it'],
          correct: [1],
        },
      ],
    };
    const course = async (code, title, skill, content, publish = true) => {
      const c = await post('hr', '/learning/courses', {
        code,
        title,
        description: 'Demo course',
        format: 'ONLINE',
        durationMinutes: 30,
        passPercent: 80,
        certificationValidityMonths: 12,
        skills: [skill],
        modules: [{ title: 'Read the guide', type: 'CONTENT', content }, quiz],
      });
      if (publish) await patch('hr', `/learning/courses/${c.id}`, { status: 'PUBLISHED' });
      return c;
    };
    const security = await course(
      'SEC-101',
      'Security basics',
      'Security',
      'Lock your screen. Report phishing.',
    );
    const care = await course(
      'CX-201',
      'Handling upset customers',
      'Customer care',
      'Listen first, then act.',
    );
    await course('LEAD-301', 'First-time managers (draft)', 'Leadership', 'Draft content.', false);
    await post('hr', '/learning/paths', {
      name: 'New joiner path',
      courseIds: [security.id, care.id],
    });
    await post('hr', '/learning/assignments', {
      courseId: security.id,
      audience: { companyId: ctx.company },
      dueOn: day(21),
    });
    await post('manager.pune', '/learning/assignments', {
      courseId: care.id,
      employeeIds: [ctx.emp.omkar, ctx.emp.aditya],
      dueOn: day(30),
    });
    const study = async (key, c, finish) => {
      const { id } = pick(await get(key, '/me/learning'), (e) => e.course.id === c.id, c.code);
      const [read, test] = c.modules;
      await post(key, `/me/learning/${id}/modules/${read.id}/complete`);
      if (!finish) return;
      await post(key, `/me/learning/${id}/quizzes/${test.id}`, { answers: { q1: [1] } });
      await post(key, `/me/learning/${id}/feedback`, { rating: 5, comment: 'Short and clear' });
    };
    for (const key of ['rahul', 'karan', 'hr.pune']) await study(key, security, true);
    for (const key of ['ananya', 'isha']) await study(key, security, false);
    await study('omkar', care, true);
  });
}

export async function seedEngagement(ctx) {
  await step('Recognition, rewards, events and suggestions', async () => {
    const find = async (path, name, body) =>
      pick(await post('hr', path, { name, ...body }), (x) => x.name === name, name).id;
    const team = await find('/engagement/badges', 'Team player', { points: 20 });
    const star = await find('/engagement/badges', 'Client star', { points: 50 });
    const coffee = await find('/engagement/rewards', 'Coffee voucher (demo)', {
      pointsCost: 20,
      stock: 20,
    });
    const book = await find('/engagement/rewards', 'Book of your choice (demo)', {
      pointsCost: 40,
      stock: 5,
    });
    const thank = (who, to, badgeId, message) =>
      post(who, '/engagement/recognitions', { toEmployeeId: ctx.emp[to], badgeId, message });
    await thank('manager', 'ananya', star, 'Great work on the release!');
    await thank('manager.pune', 'karan', star, 'Harbour loved the demo.');
    await thank('ananya', 'rahul', team, 'Thanks for the late review.');
    await thank('karan', 'isha', team, 'Found the bug nobody could.');
    await post('karan', `/engagement/rewards/${book}/redeem`);
    await post('isha', `/engagement/rewards/${coffee}/redeem`);
    const redemptions = await get('hr', '/engagement/redemptions');
    await post(
      'hr',
      `/engagement/redemptions/${pick(redemptions, (r) => r.reward.id === coffee, 'a redemption').id}/decision`,
      { status: 'FULFILLED', note: 'Handed over' },
    );

    const event = async (title, date, location, departmentId, answers) => {
      const list = await post('hr', '/engagement/events', {
        title,
        startsAt: at(date, '16:00'),
        endsAt: at(date, '18:00'),
        location,
        capacity: 40,
        audience: { departmentId },
      });
      const { id } = pick(list, (e) => e.title === title, title);
      for (const [key, response] of answers)
        await post(key, `/engagement/events/${id}/rsvp`, { response });
    };
    await event('Company town hall', addDays(leaveMonday(2), 4), 'Both offices and online', null, [
      ['ananya', 'GOING'],
      ['karan', 'GOING'],
      ['rahul', 'MAYBE'],
    ]);
    await event('Pune delivery lunch', addDays(leaveMonday(3), 4), 'Pune office', ctx.dept.DEL, [
      ['isha', 'GOING'],
    ]);

    const suggest = async (who, title, body, category) =>
      pick(
        await post(who, '/engagement/suggestions', { title, body, category }),
        (s) => s.title === title,
        title,
      ).id;
    const bikes = await suggest(
      'isha',
      'Bicycle parking in Pune',
      'Many of us cycle to work.',
      'Facilities',
    );
    await suggest(
      'rahul',
      'No-meeting Friday mornings',
      'It would help focus work.',
      'Ways of working',
    );
    for (const key of ['karan', 'omkar']) await post(key, `/engagement/suggestions/${bikes}/vote`);
    await put('hr', `/engagement/suggestions/${bikes}/status`, {
      status: 'ACCEPTED',
      response: 'The building owner agreed. Ready next month.',
    });
  });

  await step('Surveys: one with results, one open', async () => {
    const create = async (title, kind) => {
      const { id } = await post('hr', '/engagement/surveys', {
        title,
        kind,
        anonymous: true,
        minimumGroupSize: 3,
        opensAt: inHours(-1),
        closesAt: inHours(14 * 24),
        questions: [
          { id: 'mood', type: 'RATING', text: 'How was your month?', required: true },
          {
            id: 'enps',
            type: 'ENPS',
            text: 'Would you recommend us as an employer?',
            required: true,
          },
          { id: 'text', type: 'TEXT', text: 'What should we improve?' },
        ],
      });
      await post('hr', `/engagement/surveys/${id}/publish`);
      return id;
    };
    const answer = (key, id, mood, enps, text) =>
      post(key, `/engagement/surveys/${id}/responses`, { answers: { mood, enps, text } });
    const closed = await create('Office experience survey', 'SURVEY');
    for (const [key, mood, enps, text] of [
      ['ananya', 4, 9, 'More quiet rooms'],
      ['rahul', 3, 7, 'Faster laptops'],
      ['karan', 5, 10, 'Bicycle parking'],
      ['isha', 4, 9, 'Better coffee'],
      ['sneha', 2, 5, 'Clearer priorities'],
    ])
      await answer(key, closed, mood, enps, text);
    await post('hr', `/engagement/surveys/${closed}/close`);
    const pulse = await create('Monthly pulse', 'PULSE');
    await answer('karan', pulse, 4, 9, 'Good month');
  });
}
