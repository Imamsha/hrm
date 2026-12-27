#!/usr/bin/env node
/**
 * Demo data for manual testing (development only).
 *
 * Creates ONE demo organization with two branches through the real API, so every record passes
 * the same validation, permissions, approvals and audit logging as data entered in the UI.
 * Nothing is written to the database directly.
 *
 * Needs: `pnpm infra:up`, `pnpm db:deploy` and the API running (`pnpm dev`). Run
 * `pnpm seed:demo`; re-running never adds data twice. DEMO_TAG=2 (etc.) creates a separate demo
 * organization. Accounts and a walkthrough: docs/TESTING_GUIDE.md.
 *
 * All names, rates and dates are fictional. No statutory payroll rule, payroll run, bank account
 * or tax identifier is seeded.
 */
import {
  assertLocal,
  DOMAIN,
  email,
  login,
  ORGANIZATION,
  PASSWORD,
  preflight,
  workday,
} from './demo/client.mjs';
import { seedHiring } from './demo/hiring.mjs';
import {
  finish,
  isComplete,
  seedCompliance,
  seedDocuments,
  seedHelpdesk,
  seedReports,
  seedSeparation,
} from './demo/operations.mjs';
import { register, seedOrganization } from './demo/organization.mjs';
import { ACCOUNTS } from './demo/people.mjs';
import { seedProjects } from './demo/projects.mjs';
import { seedAssets, seedPayrollSetup, seedSpend, seedWorkflows } from './demo/spend.mjs';
import { seedEngagement, seedLearning, seedPerformance } from './demo/talent.mjs';
import { seedTime } from './demo/time.mjs';

const NEW_TAG =
  'Set DEMO_TAG to a new value (letters or digits) to create a separate demo organization.';

function printAccounts() {
  console.log(
    `\n${ORGANIZATION}: sign in at http://localhost:5180 (password for all: ${PASSWORD})\n`,
  );
  for (const [key, role, branch, explore] of ACCOUNTS)
    console.log(`  ${email(key).padEnd(40)} ${role.padEnd(30)} ${branch}\n      ${explore}`);
}

/** The owner account exists: report a finished seed, or refuse to touch a partial one. */
async function existing() {
  try {
    await login('owner');
  } catch (err) {
    throw new Error(
      `${email('owner')} already exists but cannot sign in with this password (${err.message}). ` +
        `Set DEMO_PASSWORD to the one it was created with. ${NEW_TAG}`,
      { cause: err },
    );
  }
  if (!(await isComplete()))
    throw new Error(
      `${ORGANIZATION} exists but an earlier seed did not finish. Nothing was changed. ${NEW_TAG}`,
    );
  console.log('The demo organization already exists; nothing was added.');
  printAccounts();
  console.log(`\n${NEW_TAG}`);
}

async function main() {
  assertLocal();
  await preflight();
  console.log(`Seeding ${ORGANIZATION} (accounts @${DOMAIN}). This takes a few minutes.\n`);
  if (!(await register())) return existing();

  const ctx = {
    emp: {},
    number: {},
    member: {},
    /** Approved past leave: no punches and no timesheet hours on that day. */
    off: {},
    /** [person, working days ago] with a forgotten clock-out. */
    missingOut: [
      ['ananya', 3],
      ['karan', 5],
      ['isha', 2],
    ],
    contractEnd: workday(1),
  };
  await seedOrganization(ctx);
  await seedTime(ctx);
  await seedWorkflows(ctx);
  await seedHiring(ctx);
  await seedPayrollSetup(ctx);
  await seedSpend();
  await seedAssets(ctx);
  await seedProjects(ctx);
  await seedPerformance(ctx);
  await seedLearning(ctx);
  await seedEngagement(ctx);
  await seedDocuments(ctx);
  await seedHelpdesk(ctx);
  await seedSeparation(ctx);
  await seedCompliance(ctx);
  await seedReports(ctx);
  await finish(ctx);

  printAccounts();
  console.log(
    '\nNot seeded on purpose: statutory payroll rules, payroll runs, bank accounts, tax identifiers and AI chats.',
  );
}

main().catch((err) => {
  console.error(`\n${err.message}`);
  process.exitCode = 1;
});
