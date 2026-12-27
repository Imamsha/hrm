#!/usr/bin/env node
/**
 * Checks the seeded demo organization (same DEMO_* variables as seed-demo.mjs): every account
 * signs in, finds work on its own screens and is refused what its role must not see. Read-only.
 */
import { assertLocal, email, get, login, ORGANIZATION } from './demo/client.mjs';
import { ACCOUNTS, BRANCHES, PEOPLE } from './demo/people.mjs';

let failed = 0;
async function check(name, fn) {
  try {
    const problem = await fn();
    if (problem) throw new Error(problem);
    console.log(`  ok    ${name}`);
  } catch (err) {
    failed++;
    console.log(`  FAIL  ${name}: ${err.message}`);
  }
}
const rows = async (who, path) => {
  const data = await get(who, path);
  return Array.isArray(data) ? data : data.items;
};
const sees = (who, path, test, what) =>
  check(`${who} sees ${what}`, async () =>
    (await rows(who, path)).some(test) ? null : `nothing suitable at ${path}`,
  );
const refused = (who, path) =>
  check(`${who} is refused ${path}`, () =>
    get(who, path).then(
      () => 'was allowed',
      (err) => (err.status === 403 ? null : err.message),
    ),
  );
const of = (name) => (r) => r.employee.displayName.startsWith(name);
const pending = (name) => (r) => of(name)(r) && r.status === 'PENDING';

async function main() {
  assertLocal();
  console.log(`${ORGANIZATION}\n\nSign-in`);
  for (const [key, role] of ACCOUNTS)
    await check(`${email(key)} (${role})`, async () => {
      const { activeOrganization } = await login(key).then(() => get(key, '/auth/me'));
      return activeOrganization.organizationName === ORGANIZATION
        ? null
        : `is in ${activeOrganization.organizationName}`;
    });

  console.log('\nWork waiting for each role');
  const all = '/employees?pageSize=100';
  await check('owner sees both branches', async () => {
    const names = (await rows('owner', '/branches')).map((b) => b.name).sort();
    const expected = Object.values(BRANCHES)
      .map((b) => b.name)
      .sort();
    return String(names) === String(expected) ? null : `found ${names}`;
  });
  await sees(
    'admin',
    '/helpdesk/tickets?scope=queue',
    (t) => t.category.code === 'IT',
    'the IT queue',
  );
  await sees(
    'hr',
    '/separation/resignations?scope=approvals',
    of('Sneha'),
    'a resignation to decide',
  );
  await sees(
    'hr',
    '/recruitment/requisitions',
    (r) => r.status === 'SUBMITTED',
    'a requisition to approve',
  );
  await sees('hr', '/separation/cases', (c) => c.status === 'COMPLETED', 'a completed separation');
  await sees(
    'finance',
    '/expense-claims?scope=all',
    (c) => c.status === 'MANAGER_APPROVED',
    'a claim to verify',
  );
  await sees('finance', '/invoices', (i) => i.status === 'DRAFT', 'a draft invoice');
  await sees('manager', '/leave/requests', pending('Ananya'), 'leave to decide');
  await sees(
    'manager',
    '/me/approval-tasks',
    (t) => t.process === 'EXPENSE_CLAIM',
    'a claim to approve',
  );
  await sees(
    'manager.pune',
    '/me/approval-tasks',
    (t) => t.process === 'TRAVEL_REQUEST',
    'a trip to approve',
  );
  await sees('manager.pune', '/timesheets', of('Isha'), 'a timesheet to approve');
  await sees('ananya', '/me/leave/requests', (r) => r.status === 'PENDING', 'their pending leave');
  await sees('karan', '/me/expense-claims', (c) => c.status === 'REIMBURSED', 'a reimbursed claim');
  await sees('sneha', '/documents', (d) => d.status !== 'COMPLETED', 'a letter to accept');

  console.log('\nLimits');
  await check('hr.pune sees only Pune employees', async () => {
    const pune = new Set(PEOPLE.filter((p) => p.branch === 'PUN').map((p) => email(p.key)));
    const list = await rows('hr.pune', all);
    const other = list.find((e) => e.displayName !== 'Zoya Ansari' && !pune.has(e.workEmail));
    return !list.length ? 'the list is empty' : other ? `also sees ${other.displayName}` : null;
  });
  for (const [who, path] of [
    ['hr.pune', '/members'],
    ['hr.pune', '/payroll/settings'],
    ['manager', '/payroll/runs'],
    ['ananya', '/employees'],
    ['ananya', '/invoices'],
    ['client', '/employees'],
    ['client', '/projects'],
  ])
    await refused(who, path);
  for (const [who, key] of [
    ['client', 'WEB'],
    ['client.harbour', 'LOG'],
  ])
    await check(`${who} sees only the ${key} project`, async () => {
      const keys = (await get(who, '/portal')).projects.map((p) => p.key);
      return String(keys) === key ? null : `sees ${keys}`;
    });

  console.log(failed ? `\n${failed} check(s) failed` : '\nAll demo checks passed');
  process.exitCode = failed ? 1 : 0;
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
