/** Requisitions, openings, the candidate pipeline, offers, a hire and onboarding. */
import {
  addDays,
  at,
  call,
  day,
  DOMAIN,
  get,
  leaveMonday,
  pdfForm,
  pick,
  post,
  put,
  step,
  workday,
} from './client.mjs';

export async function seedHiring(ctx) {
  const opening = {};
  await step(
    'Requisitions (approved, waiting, rejected) and openings in both branches',
    async () => {
      const requisition = async (who, body) => {
        const r = await post(who, '/recruitment/requisitions', {
          companyId: ctx.company,
          employmentType: 'FULL_TIME',
          headcount: 1,
          targetDate: day(60),
          ...body,
        });
        await post(who, `/recruitment/requisitions/${r.id}/submit`);
        return r.id;
      };
      const decide = (id, decision, note) =>
        post('hr', `/recruitment/requisitions/${id}/decision`, { decision, note });
      const ids = {};
      for (const [key, who, branch, dept, desig, title] of [
        ['ENG', 'manager', 'BLR', 'ENG', 'SWE', 'Backend Engineer'],
        ['QA', 'manager.pune', 'PUN', 'DEL', 'QAE', 'QA Engineer'],
      ]) {
        ids[key] = await requisition(who, {
          title,
          departmentId: ctx.dept[dept],
          branchId: ctx.branch[branch],
          designationId: ctx.desig[desig],
          justification: 'Demo: growing workload',
          budgetMin: '800000',
          budgetMax: '1600000',
        });
        await decide(ids[key], 'APPROVED', 'Within the plan');
      }
      await requisition('manager.pune', {
        title: 'Support Executive (evening)',
        departmentId: ctx.dept.SUP,
        branchId: ctx.branch.PUN,
        justification: 'Demo: replacement for a leaver',
      });
      await decide(
        await requisition('manager', {
          title: 'Design Intern',
          departmentId: ctx.dept.ENG,
          employmentType: 'INTERN',
        }),
        'REJECTED',
        'Not in this quarter’s budget',
      );
      for (const [key, branch, dept, manager, title, location] of [
        ['ENG', 'BLR', 'ENG', 'manager', 'Backend Engineer', 'Bengaluru'],
        ['QA', 'PUN', 'DEL', 'manager.pune', 'QA Engineer', 'Pune'],
      ]) {
        opening[key] = await post('hr', '/recruitment/openings', {
          requisitionId: ids[key],
          title,
          companyId: ctx.company,
          branchId: ctx.branch[branch],
          departmentId: ctx.dept[dept],
          hiringManagerId: ctx.emp[manager],
          location,
          employmentType: 'FULL_TIME',
          description: `Demo opening for a ${title} in ${location}.`,
          requirements: 'Clear communication and two years of relevant experience.',
          experienceMinYears: 2,
          experienceMaxYears: 6,
          salaryMin: '800000',
          salaryMax: '1600000',
        });
        await put('hr', `/recruitment/openings/${opening[key].id}/status`, { status: 'PUBLISHED' });
      }
    },
  );

  await step('Onboarding templates', async () => {
    const task = (title, assignee, dueOffsetDays, documentCategory = null) => ({
      title,
      assignee,
      dueOffsetDays,
      documentCategory,
    });
    ctx.onboarding = (
      await post('hr', '/onboarding/templates', {
        name: 'Standard joining (demo)',
        isDefault: true,
        tasks: [
          task('Prepare the laptop and accounts', 'IT', -2),
          task('Welcome call', 'HR', 0),
          task('Upload an address proof (use a sample file)', 'EMPLOYEE', 3, 'ADDRESS_PROOF'),
          task('Read the code of conduct', 'EMPLOYEE', 5),
          task('Agree the first 30-day goals', 'MANAGER', 7),
        ],
      })
    ).id;
  });

  await step('Candidates at every stage, interviews, offers and a hire', async () => {
    const candidate = async (first, last, key, extra = {}) => {
      const c = await post('hr', '/recruitment/candidates', {
        firstName: first,
        lastName: last,
        email: `${first.toLowerCase()}.candidate@${DOMAIN}`,
        phone: '+91 00000 00002',
        currentCompany: 'Example Labs (fictional)',
        totalExperienceMonths: 42,
        skills: ['Communication'],
        ...extra,
      });
      return (
        await post('hr', '/recruitment/applications', {
          candidateId: c.id,
          openingId: opening[key].id,
        })
      ).id;
    };
    const move = (id, stage, extra = {}) =>
      post('hr', `/recruitment/applications/${id}/stage`, { stage, ...extra });
    const interview = async (id, panel, scheduledAt) =>
      pick(
        (
          await post('hr', `/recruitment/applications/${id}/interviews`, {
            roundName: 'Technical round',
            scheduledAt,
            durationMinutes: 45,
            mode: 'VIDEO',
            locationOrLink: 'https://meet.example.test/demo',
            panelEmployeeIds: panel.map((k) => ctx.emp[k]),
          })
        ).interviews,
        () => true,
        'an interview',
      ).id;
    const feedback = (who, id, rating, recommendation, notes) =>
      post(who, `/me/interviews/${id}/feedback`, { rating, recommendation, notes });
    const offer = async (id, desig, joiningDate, annualCtc) =>
      pick(
        (
          await post('hr', `/recruitment/applications/${id}/offers`, {
            designationId: ctx.desig[desig],
            jobGradeId: ctx.grade.G1,
            joiningDate,
            annualCtc,
            notes: 'Fictional demo offer',
          })
        ).offers,
        (o) => o.status === 'DRAFT',
        'a draft offer',
      ).id;
    const offerStatus = (id, status) => put('hr', `/recruitment/offers/${id}/status`, { status });

    // Applied through the public careers page.
    await call(
      null,
      'POST',
      `/careers/${ctx.slug}/jobs/${opening.ENG.slug}/applications`,
      await pdfForm('resume', 'resume.pdf', 'Kabir Khan (demo resume)', ['Three years of APIs.'], {
        firstName: 'Kabir',
        lastName: 'Khan',
        email: `kabir.candidate@${DOMAIN}`,
        phone: '+91 00000 00003',
        coverLetter: 'Demo application from the careers page.',
        consent: 'true',
      }),
    );
    await move(await candidate('Nisha', 'Thomas', 'ENG', { source: 'REFERRAL' }), 'SCREENING');

    const assessed = await candidate('Harsh', 'Vora', 'QA');
    await move(assessed, 'ASSESSMENT');
    await post('hr', `/recruitment/applications/${assessed}/assessments`, {
      name: 'Test design exercise',
      score: '72',
      maxScore: '100',
      assessedOn: workday(3),
    });

    // One interview is done with feedback, one is waiting for it, one is coming up.
    const done = await candidate('Leena', 'George', 'ENG');
    await move(done, 'INTERVIEW');
    const first = await interview(done, ['manager', 'ananya'], at(workday(2), '15:00'));
    await feedback('manager', first, 4, 'YES', 'Good API design. Ask more about testing.');
    await feedback('ananya', first, 4, 'YES', 'Explained trade-offs well.');
    await put('hr', `/recruitment/interviews/${first}/status`, { status: 'COMPLETED' });
    const waiting = await candidate('Yusuf', 'Ali', 'QA');
    await move(waiting, 'INTERVIEW');
    await interview(waiting, ['isha'], at(workday(1), '11:00'));
    const upcoming = await candidate('Pooja', 'Hegde', 'ENG');
    await move(upcoming, 'INTERVIEW');
    await interview(upcoming, ['manager', 'rahul'], at(addDays(leaveMonday(1), 2), '11:00'));

    const offered = await candidate('Dev', 'Malhotra', 'ENG');
    await move(offered, 'OFFER');
    ctx.offer = await offer(offered, 'SWE', leaveMonday(6), '1200000');
    await offerStatus(ctx.offer, 'SENT');

    await move(await candidate('Rita', 'Fernandez', 'ENG'), 'REJECTED', {
      rejectionReason: 'Less experience than the role needs',
    });
    await move(await candidate('Tarun', 'Bose', 'QA'), 'WITHDRAWN', { note: 'Took another job' });

    const hired = await candidate('Zoya', 'Ansari', 'QA');
    await move(hired, 'OFFER');
    const accepted = await offer(hired, 'QAE', workday(4), '900000');
    await offerStatus(accepted, 'SENT');
    await offerStatus(accepted, 'ACCEPTED');
    ctx.emp.zoya = (
      await post('hr', `/recruitment/applications/${hired}/hire`, {
        companyId: ctx.company,
        legalEntityId: ctx.entity,
        employmentType: 'FULL_TIME',
        branchId: ctx.branch.PUN,
        departmentId: ctx.dept.DEL,
        teamId: ctx.team.QA,
        managerId: ctx.emp['manager.pune'],
        probationEndDate: day(90),
        onboardingTemplateId: ctx.onboarding,
      })
    ).id;
  });

  await step('Onboarding plans: in progress and completed', async () => {
    const start = (key) =>
      post('hr', '/onboarding/plans', { employeeId: ctx.emp[key], templateId: ctx.onboarding });
    const mark = (who, plan, title, status) =>
      put(
        who,
        `/onboarding/tasks/${pick(plan.tasks, (t) => t.title.startsWith(title), title).id}/status`,
        { status },
      );
    const divya = await start('divya');
    await mark('hr', divya, 'Prepare', 'DONE');
    await mark('hr', divya, 'Welcome', 'DONE');
    await mark('divya', divya, 'Read the code', 'DONE');
    const tanvi = await start('tanvi');
    for (const t of tanvi.tasks)
      await put('hr', `/onboarding/tasks/${t.id}/status`, {
        status: t.documentCategory ? 'SKIPPED' : 'DONE',
      });
    const plans = await get('hr', '/onboarding/plans');
    await mark(
      'hr',
      pick(plans, (p) => p.employee.id === ctx.emp.zoya, 'the hire’s plan'),
      'Welcome',
      'DONE',
    );
  });
}
