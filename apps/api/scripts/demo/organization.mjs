/** Structure, calendars, people, accounts and profiles. */
import {
  addDays,
  API,
  call,
  day,
  email,
  get,
  invitationToken,
  leaveMonday,
  ORGANIZATION,
  PASSWORD,
  patch,
  pdfForm,
  pick,
  post,
  put,
  setToken,
  step,
  workday,
} from './client.mjs';
import { BRANCHES, DEPARTMENTS, DESIGNATIONS, PEOPLE, TEAMS } from './people.mjs';

/** Registers the organization. Returns false when the owner account already exists. */
export async function register() {
  const owner = PEOPLE[0];
  try {
    const res = await call(null, 'POST', '/auth/register', {
      organizationName: ORGANIZATION,
      fullName: `${owner.first} ${owner.last}`,
      email: email('owner'),
      password: PASSWORD,
      tokenTransport: 'body',
    });
    setToken('owner', res.accessToken);
    return true;
  } catch (err) {
    if (err.status === 409) return false;
    throw err;
  }
}

/** Invites a person by e-mail, accepts as them and returns their membership id. */
export async function invite(ctx, key, fullName, roleKey) {
  await post('owner', '/invitations', { email: email(key), roleIds: [ctx.roles[roleKey]] });
  const accepted = await call(null, 'POST', '/invitations/accept', {
    token: await invitationToken(email(key)),
    fullName,
    password: PASSWORD,
    tokenTransport: 'body',
  });
  setToken(key, accepted.accessToken);
  return (await get(key, '/auth/me')).activeOrganization.membershipId;
}

export async function seedOrganization(ctx) {
  await step('Organization settings, company, locations and two branches', async () => {
    await patch('owner', '/organizations/current', {
      defaultTimezone: 'Asia/Kolkata',
      defaultCurrency: 'INR',
      defaultLocale: 'en-IN',
    });
    ctx.slug = (await get('owner', '/organizations/current')).slug;
    ctx.roles = Object.fromEntries((await get('owner', '/roles')).map((r) => [r.key, r.id]));
    ctx.company = (
      await post('owner', '/companies', {
        code: 'MERIDIAN',
        name: ORGANIZATION,
        timezone: 'Asia/Kolkata',
      })
    ).id;
    const entity = await post('owner', '/legal-entities', {
      companyId: ctx.company,
      code: 'MERIDIAN',
      legalName: `${ORGANIZATION} (fictional demo entity)`,
    });
    ctx.entity = entity.id;

    // Each branch has its own work week and holidays.
    const weekdays = [1, 2, 3, 4, 5].map((weekday) => ({ weekday, dayType: 'FULL' }));
    const weeks = {
      BLR: await post('owner', '/work-weeks', {
        name: 'Monday to Friday',
        isDefault: true,
        rules: weekdays,
      }),
      PUN: await post('owner', '/work-weeks', {
        name: 'Pune: weekdays and first Saturday (half day)',
        rules: [...weekdays, { weekday: 6, occurrence: 1, dayType: 'HALF' }],
      }),
    };
    ctx.pastHoliday = workday(12);
    const holidays = {
      BLR: [addDays(leaveMonday(5), 2), 'Demo: Bengaluru founders day'],
      PUN: [addDays(leaveMonday(6), 3), 'Demo: Pune founders day'],
    };
    ctx.branch = {};
    ctx.location = {};
    for (const [code, b] of Object.entries(BRANCHES)) {
      const calendar = await post('owner', '/holiday-calendars', {
        name: `${b.city} demo holidays`,
        isDefault: code === 'BLR',
      });
      await post('owner', `/holiday-calendars/${calendar.id}/holidays`, {
        holidays: [
          { date: ctx.pastHoliday, name: 'Demo: company day' },
          { date: holidays[code][0], name: holidays[code][1] },
        ],
      });
      ctx.location[code] = (
        await post('owner', '/locations', {
          code,
          name: `${b.name} office`,
          addressLine1: 'Demo Tower, 1 Example Street',
          city: b.city,
          state: b.state,
          postalCode: b.postalCode,
        })
      ).id;
      ctx.branch[code] = (
        await post('owner', '/branches', {
          companyId: ctx.company,
          code,
          name: b.name,
          legalEntityId: ctx.entity,
          locationId: ctx.location[code],
          timezone: 'Asia/Kolkata',
          workWeekId: weeks[code].id,
          holidayCalendarId: calendar.id,
        })
      ).id;
    }
  });

  await step('Departments, teams, cost centres, grades and designations', async () => {
    ctx.dept = {};
    ctx.team = {};
    ctx.desig = {};
    ctx.grade = {};
    ctx.cost = {};
    for (const [code, name] of [
      ['CC-BLR', 'Bengaluru operations'],
      ['CC-PUN', 'Pune operations'],
    ])
      ctx.cost[code.slice(3)] = (
        await post('owner', '/cost-centers', { code, name, companyId: ctx.company })
      ).id;
    for (const [code, name] of DEPARTMENTS)
      ctx.dept[code] = (
        await post('owner', '/departments', { companyId: ctx.company, code, name })
      ).id;
    for (const [code, name, dept] of TEAMS)
      ctx.team[code] = (
        await post('owner', '/teams', { code, name, departmentId: ctx.dept[dept] })
      ).id;
    for (const [i, name] of ['Associate', 'Senior', 'Lead', 'Executive'].entries())
      ctx.grade[`G${i + 1}`] = (
        await post('owner', '/job-grades', { code: `G${i + 1}`, name, rank: i + 1 })
      ).id;
    for (const [code, name, grade] of DESIGNATIONS)
      ctx.desig[code] = (
        await post('owner', '/designations', { code, name, jobGradeId: ctx.grade[grade] })
      ).id;
    await put('owner', '/employees/settings', {
      numberPrefix: 'MDP-',
      numberPadding: 4,
      nextNumber: 1,
    });
  });

  for (const [i, p] of PEOPLE.entries())
    await step(
      `${p.first} ${p.last} (${BRANCHES[p.branch].name}, ${p.role ?? 'no login'})`,
      async () => {
        const name = `${p.first} ${p.last}`;
        let membershipId = null;
        if (p.key === 'owner')
          membershipId = (await get('owner', '/auth/me')).activeOrganization.membershipId;
        else if (p.login) membershipId = await invite(ctx, p.key, name, p.role);
        ctx.member[p.key] = membershipId;
        const e = await post('owner', '/employees', {
          firstName: p.first,
          lastName: p.last,
          gender: p.gender,
          dateOfBirth: `${1980 + ((i * 3) % 19)}-0${1 + (i % 9)}-1${i % 9}`,
          nationality: 'IN',
          personalEmail: `${p.first.toLowerCase()}.personal@example.test`,
          workEmail: email(p.key),
          workPhone: `+91 00000 000${String(i + 10)}`,
          dateOfJoining: p.joined ?? workday(12),
          probationEndDate: p.newJoiner ? day(80) : null,
          noticePeriodDays: 30,
          employmentType: p.type ?? 'FULL_TIME',
          companyId: ctx.company,
          legalEntityId: ctx.entity,
          branchId: ctx.branch[p.branch],
          departmentId: ctx.dept[p.dept],
          teamId: p.team ? ctx.team[p.team] : null,
          designationId: ctx.desig[p.desig],
          jobGradeId: ctx.grade[pick(DESIGNATIONS, (d) => d[0] === p.desig, p.desig)[2]],
          costCenterId: ctx.cost[p.branch],
          managerId: p.manager ? ctx.emp[p.manager] : null,
          membershipId,
        });
        ctx.emp[p.key] = e.id;
        ctx.number[p.key] = e.employeeNumber;
        if (p.scopedRole)
          await post('owner', `/members/${membershipId}/role-assignments`, {
            roleId: ctx.roles[p.scopedRole],
            scopeType: 'BRANCH',
            scopeId: ctx.branch[p.branch],
          });
      },
    );

  await step(
    'Profiles: addresses, contacts, education, skills, certificates, documents',
    async () => {
      const add = (key, collection, body) =>
        post('hr', `/employees/${ctx.emp[key]}/${collection}`, body);
      for (const p of PEOPLE.filter((x) => x.login && x.key !== 'hr')) {
        const b = BRANCHES[p.branch];
        await add(p.key, 'addresses', {
          type: 'CURRENT',
          line1: 'Flat 1, Example Residency',
          city: b.city,
          state: b.state,
          postalCode: b.postalCode,
        });
        await add(p.key, 'emergency-contacts', {
          name: `Demo Contact ${p.last}`,
          relationship: 'Sibling',
          phone: '+91 00000 00001',
          isPrimary: true,
        });
      }
      for (const [key, name, level, years] of [
        ['ananya', 'TypeScript', 'ADVANCED', 4],
        ['rahul', 'PostgreSQL', 'INTERMEDIATE', 2],
        ['karan', 'React', 'EXPERT', 6],
        ['isha', 'Test automation', 'ADVANCED', 3],
        ['omkar', 'Customer support', 'ADVANCED', 3],
      ]) {
        await add(key, 'skills', { name, level, years });
        await add(key, 'education', {
          qualification: 'Bachelor of Engineering',
          fieldOfStudy: 'Computer Science',
          institution: 'Example Institute of Technology',
          startYear: 2015,
          endYear: 2019,
        });
      }
      await add('ananya', 'experience', {
        employer: 'Sample Softworks (fictional)',
        jobTitle: 'Junior Developer',
        startDate: '2021-06-01',
        endDate: '2023-06-15',
      });
      // One certificate expires soon and shows in the compliance expiry list.
      for (const [key, name, expiresOn] of [
        ['karan', 'Demo Cloud Practitioner', day(25)],
        ['isha', 'Demo Certified Tester', day(200)],
      ])
        await add(key, 'certifications', {
          name,
          issuer: 'Example Certification Board',
          issuedOn: day(-340),
          expiresOn,
          credentialId: 'DEMO-CERT-01',
        });
      for (const key of ['ananya', 'karan'])
        await post(
          'hr',
          `/employees/${ctx.emp[key]}/documents`,
          await pdfForm(
            'file',
            'demo-contract.pdf',
            'Employment contract (demo)',
            ['Sample text.'],
            {
              category: 'CONTRACT',
              title: 'Employment contract (demo)',
            },
          ),
        );
    },
  );

  await step('Job history: a promotion and a planned team change', async () => {
    const change = (key, extra) => {
      const p = pick(PEOPLE, (x) => x.key === key, key);
      return post('hr', `/employees/${ctx.emp[key]}/job-changes`, {
        companyId: ctx.company,
        legalEntityId: ctx.entity,
        branchId: ctx.branch[p.branch],
        departmentId: ctx.dept[p.dept],
        teamId: ctx.team[p.team],
        designationId: ctx.desig[p.desig],
        jobGradeId: ctx.grade.G1,
        costCenterId: ctx.cost[p.branch],
        managerId: ctx.emp[p.manager],
        employmentType: 'FULL_TIME',
        ...extra,
      });
    };
    await change('ananya', {
      changeType: 'PROMOTION',
      effectiveFrom: day(-120),
      designationId: ctx.desig.SSE,
      jobGradeId: ctx.grade.G2,
      remarks: 'Demo: promoted after the annual review',
    });
    await change('rahul', {
      changeType: 'TRANSFER',
      effectiveFrom: day(45),
      teamId: ctx.team.MOBILE,
      remarks: 'Demo: moves to the mobile team',
    });
  });

  console.log(`    Careers page: ${API.replace(/:\d+\/.*/, ':5180')}/careers/${ctx.slug}`);
}
