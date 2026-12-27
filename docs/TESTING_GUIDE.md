# Testing guide

## Test layers

| Layer                                                    | Tool                                                 | Location                                    | Needs infrastructure |
| -------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------- | -------------------- |
| Unit — shared packages                                   | Vitest 5                                             | `packages/*/src/**/*.test.ts`               | no                   |
| Unit — API (incl. full Nest HTTP pipeline via Supertest) | Vitest 5 + SWC + Supertest                           | `apps/api/src/**/*.test.ts`                 | no                   |
| Integration — API against real Postgres/Redis/S3         | Vitest 5 + Supertest + pg                            | `apps/api/test/integration/*.int.test.ts`   | **yes**              |
| Component — web                                          | Vitest + React Testing Library + jsdom               | `packages/ui-web/src/**`, `apps/web/src/**` | no                   |
| Component — mobile                                       | Jest (`jest-expo`) + React Native Testing Library 14 | `apps/mobile/src/**/*.test.{ts,tsx}`        | no                   |
| E2E — web                                                | Playwright (desktop Chrome + Pixel 7)                | `apps/web/e2e`                              | yes (API + infra)    |
| E2E — mobile                                             | Maestro                                              | not yet (needs an emulator + dev build)     | —                    |
| Load                                                     | k6                                                   | Phase 14                                    | —                    |

Rule: tests may stub **network boundaries** (fetch) to exercise real client/UI code; they never
replace product functionality with mock data.

## Commands

```bash
pnpm turbo run typecheck lint test build        # everything that needs no infrastructure
pnpm format:check                               # Prettier

pnpm infra:up                                   # Docker: postgres, redis, storage, mailpit (healthy)
pnpm --filter @hrm/api test:integration         # applies migrations to hrm_test, then runs suites

# E2E (API running on :3100 against migrated dev DB)
pnpm db:deploy && pnpm --filter @hrm/api dev    # terminal 1
pnpm --filter @hrm/web exec playwright install chromium   # once
pnpm --filter @hrm/web test:e2e                 # terminal 2 (builds + previews the web app)
```

Integration tests use an isolated database (`hrm_test`), Redis DB 1 and bucket `hrm-test`
(`TEST_*` variables in `.env.example`). The audit log is append-only, so tests create uniquely
named tenants instead of cleaning up.

## Demo data for manual testing

```bash
pnpm infra:up          # Postgres, Redis, storage, Mailpit
pnpm db:deploy
pnpm dev               # API :3100, web :5180 (leave it running)
pnpm seed:demo         # in a second terminal; takes a few minutes (sign-in rate limit)
pnpm seed:demo:check   # optional: signs in as everyone and checks their screens and limits
```

This creates one fictional organization, **Meridian Demo Pvt Ltd**, with two branches,
**Bengaluru HQ** and **Pune Delivery Centre**, through the real API (local URLs only). Each branch
has its own departments, work week, holidays, shifts, people, project and client. Sign in at
http://localhost:5180. All accounts share the password `Demo-Pass-2026`:

| Role                 | User            | Sign in as                        | Branch    | What to try                                                                                      |
| -------------------- | --------------- | --------------------------------- | --------- | ------------------------------------------------------------------------------------------------ |
| Owner                | Priya Sharma    | owner@meridian-demo.test          | Both      | Analytics, Reports, Members, Roles, Audit log, Workflows; Vikram's leave to approve              |
| Organization admin   | Arjun Mehta     | admin@meridian-demo.test          | Bengaluru | Helpdesk (IT queue), Assets, Members                                                             |
| HR admin             | Kavitha Rao     | hr@meridian-demo.test             | Bengaluru | Sneha's resignation, a requisition to approve, applications, onboarding, separations, compliance |
| HR admin, Pune only  | Farah Shaikh    | hr.pune@meridian-demo.test        | Pune      | Employees, attendance and leave show Pune people only; Pune facilities tickets                   |
| Finance              | Rohan Iyer      | finance@meridian-demo.test        | Bengaluru | Verify Isha's claim, Sneha's 11,200 claim (second approval), invoices, payroll setup             |
| Manager              | Vikram Singh    | manager@meridian-demo.test        | Bengaluru | Ananya's leave, claim, timesheet and attendance correction; WEB board; annual reviews            |
| Manager              | Meera Kulkarni  | manager.pune@meridian-demo.test   | Pune      | Karan's trip and leave, Isha's timesheet, LOG board, improvement plan                            |
| Employee             | Ananya Das      | ananya@meridian-demo.test         | Bengaluru | Pending requests, approved trip, course in progress, goals, open survey                          |
| Employee             | Rahul Verma     | rahul@meridian-demo.test          | Bengaluru | Approved leave, settled trip, draft claim, returned timesheet, IT ticket                         |
| Employee, new joiner | Divya Nambiar   | divya@meridian-demo.test          | Bengaluru | Onboarding tasks, laptop to acknowledge                                                          |
| Employee             | Sneha Kapoor    | sneha@meridian-demo.test          | Bengaluru | Appointment letter to accept, pending resignation                                                |
| Employee             | Karan Patil     | karan@meridian-demo.test          | Pune      | Trip waiting, reimbursed claim, finished course, draft timesheet                                 |
| Employee             | Isha Joshi      | isha@meridian-demo.test           | Pune      | Submitted timesheet, claim with finance, interview feedback to give                              |
| Employee, on notice  | Omkar Deshpande | omkar@meridian-demo.test          | Pune      | Exit checklist and interview, rejected claim and leave                                           |
| Client (Bluepeak)    | Maria Fernandes | client@meridian-demo.test         | –         | Portal: WEB project, shared items, a request, invoices                                           |
| Client (Harbour)     | Daniel Okafor   | client.harbour@meridian-demo.test | –         | Portal: LOG project only                                                                         |

- **Repeatable:** if the organization exists and is complete, re-running adds nothing and prints the
  accounts. If an earlier run stopped half-way, the command changes nothing and exits with an error.
- **Fresh copy:** `DEMO_TAG=2 pnpm seed:demo` (PowerShell: `$env:DEMO_TAG='2'; pnpm seed:demo`)
  creates a separate organization with accounts `@meridian-demo-2.test`. There is no delete: the
  audit log is append-only. To start over completely, recreate your local database, which also
  removes every other local organization.
- Overrides: `DEMO_API_URL`, `DEMO_MAILPIT_URL`, `DEMO_PASSWORD`.
- Everything is fictional. **Not seeded on purpose:** statutory payroll rules, payroll runs, bank
  accounts, tax identifiers, AI chats. Salaries and the 10% invoice tax are labelled as demo values.
- Dates are relative to the day you seed. Next year's leave is only credited when that year starts.
- An "Acme Demo Pvt Ltd" organization (`@hrm-demo.test`) comes from the older seed and is separate.

## What is covered (time conflicts, work from home, reminders)

- **API integration** (`time-conflicts.int.test.ts`, 25 tests): duplicate, partly overlapping,
  contained and boundary requests; simultaneous submissions; edits, cancellation, approval,
  rejection and retries; repeated, simultaneous and offline punches; positions inside and outside
  the radius, missing, stale and inaccurate; missing branch; audited manual corrections; who sees
  coordinates; reminder timing, time zones, single delivery, stopping when resolved, tenant
  isolation.
- **Business rules** (`time-conflicts.test.ts`), **web** (`time.test.tsx`) and **mobile** (leave,
  attendance and approval screens): conflict messages, editing, retry keys, location errors.

## What is covered (Phase 14b)

- **API integration** (`notifications.int.test.ts`, 10 tests, own Redis database so other test
  apps' workers cannot take its push jobs). A local HTTP server stands in for the Expo push
  service:
  - an attendance correction notifies the manager (title without personal details, detail in the
    body without the reason); the decision notifies the requester and not the decider; leave goes
    to the built-in approver;
  - paging with `before`, read, read-all, another member's item → 404, another organization sees
    nothing, limit 500 → 400;
  - preferences (5 defaults, a category off, unknown category → 400); devices (non-Expo token →
    400, a token moves across organizations and back, unregister);
  - delivery: minimal text and identifiers only, `SENT`; muted category and no phone → `SKIPPED`;
    service down → stays `PENDING`, `FAILED` after 3 attempts; `DeviceNotRegistered` removes the
    device; title UPDATE and DELETE are refused by the database; no rows without tenant context.
- **validation** (`notifications.test.ts`, 3 tests): list query, preferences, push tokens.
- **web** (`notifications.test.tsx`, 4 tests): bell count, list loaded only when opened, open →
  mark read and navigate, mark all read; the page pages older items, filters unread and switches
  push per category; relative times.
- **mobile** (Jest, 50 tests in 20 files; +15): inbox (open marks read and goes to the screen,
  load older), deep-link mapping, push on (permission, Expo token with the EAS project id,
  registration) and per-category switch, no EAS project → "not set up", token released before
  sign-out; approvals merged from every source, approve, reject needs a reason; timesheet (weeks
  start Monday, add entry and submit, hour rules, server error shown); survey answering (required
  questions); goal check-in; helpdesk (raise in an active category, internal notes hidden,
  reply); HR assistant (off for the organization, ask with sources).
- **Not run:** real push to a phone — it needs a development build with an EAS project id
  (`expo.extra.eas.projectId` or `EXPO_PUBLIC_EAS_PROJECT_ID`); Expo Go cannot receive it. Mobile
  E2E (Maestro) as in 14a.

To try push end to end: create an EAS project (`eas init`), build a development client
(`eas build --profile development`), sign in on a phone and turn on push under More →
Notifications. Then request leave as a report of that user: the manager's phone shows "Leave
request waiting for your approval".

## What is covered (Phase 14a)

- **API integration** (`time.int.test.ts`, +1 test): queued offline mobile punches — the device
  time is kept and flagged, a retry with the same `clientPunchId` is recorded once, another
  employee's id gets 409, punches older than the configured window or in the future are refused,
  0 hours turns offline punches off.
- **validation** (+3 tests): offline punch rules (`time.test.ts`); a blank amount and a
  non-numeric progress are reported as validation issues instead of throwing (`expenses.test.ts`,
  `talent.test.ts`).
- **api-client** (+1 test): `FormData` bodies are sent as multipart (no JSON content type).
- **mobile** (Jest, 35 tests in 14 files). Native modules (keystore, AsyncStorage, NetInfo,
  location, biometrics, screen capture, sharing) are in-memory stand-ins in `jest.setup.ts`;
  `src/test/http.ts` routes `fetch` to canned API envelopes:
  - punch queue: next direction counts queued punches; survives a restart; capped at 8; sent
    oldest first; 5xx and network errors keep punches, a refused punch leaves with its reason;
  - attendance screen: punch id sent; location only when required; permission denied; network
    drop queues the punch; offline punches turned off; server refusal shown;
  - session: offline start uses the cached session and resumes online; a 401 signs out; sign-out
    offline removes tokens, cached session, read cache and punch queue;
  - app lock: turning on confirms once and locks on the next start; unavailable without a device
    lock; grace period; cancel does not count; five failures sign out;
  - leave request (preview → send; preview problems; field errors), payslips (screen capture
    blocked, opens the payslip), documents (accept, acknowledge, decline needs a reason; other
    people's letters hidden), new expense claim (validation, inactive categories hidden, save →
    open), kiosk token parser, rupee formatting, read-cache allowlist.
- **Typecheck** regenerates Expo Router's typed routes first (`scripts/typed-routes.cjs`), so a
  link to a missing screen fails `tsc`.
- **Not run:** mobile E2E (Maestro) — this machine has no Android emulator image or Maestro; the
  app was verified by component tests and an Android bundle (`expo export`).

## What is covered (Phase 13)

- **business-rules** (`report-engine.test.ts`, 12 tests): selected columns, filtered and
  sorted; every filter operator; day/month/quarter/year buckets; Decimal sums and averages (no
  floating point); limit and truncation; unknown fields and invalid combinations rejected with a
  path; the source-row cap; small-group suppression keeping the label; CSV (BOM, quoting,
  formula guard); relative periods; the next local run time.
- **validation** (`reports.test.ts`, 5 tests): definition limits and field keys, ranges (order,
  3 years), registers needing a source reference, schedule rules per frequency and recipients,
  dashboard filters.
- **API unit** (`modules/reports/reports.test.ts`, 8 tests): `.xlsx` structure (sheet, styles,
  frozen header, typed cells), Excel date serials, multi-page PDF and CSV bytes, file names and
  period labels, dataset access and scoping, personal fields, suppression, next run in the
  organization's time zone.
- **integration** (`reports.int.test.ts`, 14 tests):
  - datasets per permission; grouping; gender groups under 5 hidden;
  - a department-scoped HR user gets only their department; attendance range cap;
  - CSV export audited; save, share with a role, and a viewer running it as themselves;
  - registers: source required (CHECK and 400), PDF with the title block;
  - Excel export stored, downloaded, audited; runs append-only (direct SQL);
  - the schedule sweep runs as the owner and e-mails recipients a link, never the file; a
    recipient without organization-wide permissions gets 403; archiving;
  - dashboards: list per permission, workforce figures, placement filter, scoped flag, payroll
    404 without permission, attendance range 400, summary 503 with AI off.
- **web** (`features/analytics/analytics.test.tsx`, 5 tests): tiles, scoped note, hidden groups
  and the table view; drill-down into the builder with a filter; navigation gating; an ad-hoc run
  with the chosen columns; a viewer of a shared register can run it but not change it.
- **E2E:** add an employee, see the workforce dashboard, drill from the employment-type chart
  into the builder, run and export CSV, save the report, export Excel and find it under Files.
- **Charts:** rendered and checked by eye in light and dark mode (label collisions, axis ticks,
  tooltip and legend text in text inks). The categorical palette is the validated reference
  palette (slots 1–4); light slots 2–4 are below 3:1 contrast, so every chart has a table view.

## What is covered (Phase 12b)

No test calls a real AI provider. Integration tests use an in-process OpenAI-compatible stub
that answers structured-output requests with scripted JSON.

- **business-rules:** `insights.test.ts` (attrition, small departments merged into "Other" and
  hidden when still too small, hire rate, median resolution); `ai.test.ts` adds contact-detail
  finding and masking for résumés.
- **validation** (`ai.test.ts`): job-draft brief (experience range), triage, writing check
  length, goal-idea notes, insights range (at most a year).
- **API unit:**
  - `modules/ai-tasks/ai-tasks.test.ts` (34 tests): every task's model-facing schema passes the
    structured-output rules; every task has well-formed evaluation cases whose checks name real
    output fields; the task runner returns validated suggestions, meters them under the task id
    and turns refusals, cut-off answers, invalid output and provider failures into 503; PDF text
    is masked and wrapped, images are sent as images, scans need a provider that reads PDFs;
  - `modules/ai/providers.test.ts`: `extract()` for Anthropic (structured output, effort, image
    and PDF blocks, fallbacks, refusal and `max_tokens` never parsed) and OpenAI-compatible
    (strict `json_schema`, image data URLs, refusals, content filter, length, no PDFs).
- **integration** (`ai-features.int.test.ts`, 13 tests): 403 until opt-in while insight figures
  still work; triage never offers a confidential category and masks e-mail; reply drafts for
  agents only, without internal notes, unknown references dropped; receipts as images and as PDF
  text, invalid output and refusals rejected and metered; résumés parsed with e-mail and phone
  never sent, stored résumés audited; match notes without a score; job drafts; writing check and
  goal ideas; survey themes only for closed surveys with enough responses, sending answer text
  only; insights hide small groups and the narrative sees aggregates only; AI requests count
  toward the daily limit; tenant isolation.
- **web** (`features/ai/ai-features.test.tsx`, 6 tests): insights figures, hidden groups and the
  menu entry; the AI summary; triage filling category and priority; no AI button when AI is off;
  receipt upload filling only the fields found.

### Evaluation suite (manual, costs tokens)

Golden cases live in `apps/api/evals/<task id>.jsonl` (fictional data). Run them against the
provider configured in `.env` before changing a prompt, schema, model or provider:

```
pnpm --filter @hrm/api eval:ai                      # all tasks
pnpm --filter @hrm/api eval:ai helpdesk.triage      # one task
```

It builds the API, prints each case per task and prompt version with token totals, and exits
non-zero when a case fails. CI only runs the contract tests above.

## What is covered (Phase 12a)

No test calls a real AI provider. The integration suite runs an in-process OpenAI-compatible HTTP
stub (scripted chat replies, deterministic bag-of-words embeddings); unit tests stub the SDK's
HTTP stream.

- **business-rules** (`ai.test.ts`, 12 tests): PII masking (e-mail, Luhn-valid cards, ID numbers,
  phone, PAN, IFSC, long numbers), untrusted-data wrapping that neutralises nested tags,
  chunking with overlap and limits, reciprocal rank fusion, cost with cache prices falling back to
  the input price, limits.
- **validation** (`ai.test.ts`): settings limits, message length, usage month.
- **API unit:**
  - `config/env.schema.test.ts`: provider settings and prices;
  - `modules/ai/providers.test.ts`: Anthropic tool loop with the model's turn replayed
    verbatim, beta headers, usage sums, refusal, tool limit, errors without body; OpenAI tool
    mapping;
  - `modules/assistant/assistant.test.ts`: citations (including `[S1, S2]`), JSON-safe input
    masking, compact projections, tool gating (unknown, outside the conversation, revoked
    permission), invalid input, error pass-through, masking and wrapping of results.
- **integration** (`ai.int.test.ts`, 13 tests):
  - status, 403 until opt-in, settings and usage refused to employees, audited settings change;
  - indexing a help article and two text PDFs with embeddings, drafts skipped, two concurrent
    runs without duplicate passages, unchanged sources skipped, archived sources removed;
  - retrieval limited to documents the caller may read (a board-only PDF never reaches an
    employee, even on a direct match), citations;
  - the first turn replayed byte-for-byte with the same system prompt; messages append-only
    (direct SQL); refused and failed turns not replayed;
  - personal data masked before it reaches the provider;
  - unknown tools denied, invalid input refused, every call logged;
  - conversations private to their author (other employee, owner);
  - daily limit (429, metered, other users unaffected), usage with exact cost, ledger
    append-only;
  - tenant isolation (RLS on direct SQL and the API).
- **web** (`features/ai/ai.test.tsx`, 7 tests): navigation gating; no-provider and
  organization-off states; a conversation rendered as plain text with sources and tools; sending
  blocked at the daily limit; settings with an empty limit sent as no limit; usage totals.
- **E2E:** with `AI_PROVIDER=disabled`, the assistant and AI settings explain that no provider is
  configured, and the usage page opens.

To try the assistant locally, set `AI_PROVIDER=anthropic` (then `ant auth login` or set
`ANTHROPIC_API_KEY`) or point `AI_PROVIDER=openai-compatible` at any compatible server. Restart
the API, then turn AI on under **AI settings**.

## What is covered (Phase 11b)

- **business-rules** (`helpdesk-separation-compliance.test.ts`, 6 tests):
  - ticket moves, numbering, SLA due times and breaches;
  - notice last day and waived days, clearance completion, attrition, rating averages with a
    minimum;
  - monthly/quarterly/half-yearly/yearly recurrence with month-end clamping, due states.
- **validation** (`helpdesk.test.ts`): agents required, one SLA per priority, resolution
  required, reasons to reject and waive, one owner per clearance item, choice questions.
- **integration** (`operations.int.test.ts`, 8 tests):
  - ticket numbering and SLA, visibility (requester, agents, others), internal notes hidden,
    first response, resolution, rating and closing; closed tickets frozen (direct SQL);
  - escalation by the sweep to the escalation contact;
  - confidential categories hidden from `helpdesk.ticket.manage`; article search without
    drafts;
  - resignation with notice and waived days, a single pending resignation, manager approval
    putting the employee on notice, a case with template, licence and knowledge-transfer items;
    decided resignations frozen (direct SQL);
  - clearance by owners, the licence item auto-cleared on revocation, completion blocked until
    clear; exit interview once and hidden from the manager; completion suspending the login;
    analytics;
  - withdrawal;
  - a monthly obligation rolled forward with evidence; completed tasks frozen (direct SQL); an
    expiring licence; dashboard counts and audit;
  - tenant isolation.
- **web** (`features/operations/operations.test.tsx`, 5 tests): navigation gating; article
  suggestion and ticket body; resignation body; exit-interview privacy notice; completing a
  compliance task with evidence.
- **E2E:**
  - set up an IT category with an SLA;
  - raise an urgent ticket, reply, resolve and close it;
  - create a monthly obligation, complete the task and see the next month's task.

## What is covered (Phase 11a)

- **business-rules** (`workflows.test.ts`, 8 tests):
  - definition checks and thresholds;
  - approver resolution (managers, roles, named people; never the requester; skip reasons);
  - delegation (dates, processes, never to the requester) and overlap;
  - SLA and escalation targets;
  - template merge fields (unknown or unclosed), rendering with missing values, signer order
    and state.
- **validation** (`workflows.test.ts`): threshold normalisation, step rules, rejection reasons,
  delegation ranges, merge fields in title and body, one generation subject, OTP format.
- **integration:**
  - `workflows.int.test.ts` (6 tests):
    - one active definition (direct SQL);
    - a threshold step added only above 50,000 and completion on the last approval, from the
      inbox and from the module;
    - the approval trail, and decided steps frozen (direct SQL);
    - rejection with a reason, and a role step skipped when only the requester holds the role;
    - delegation, then escalation of an overdue step by the sweep, and revocation;
    - the built-in rule when switched off; tenant isolation;
    - leave booked only on the last of two steps.
  - `documents.int.test.ts` (6 tests):
    - unknown fields rejected; versions;
    - letters filled from records, refused with gaps, PDF hash = stored hash; letters visible
      only to the people they concern; hash immutable (direct SQL);
    - login acceptance with a certificate PDF, and refusal when the stored file is replaced;
    - candidate offer acceptance by e-mailed code (wrong code refused) marks the offer accepted;
    - library PDF-only upload, acknowledgement per version, tenant isolation.
  - Payslip and invoice PDFs are checked in the payroll and projects tests.
- **web** (`features/workflows/workflows.test.tsx`, 4 tests): navigation gating; inbox
  approve/reject with a required reason; library acknowledgement; public candidate acceptance
  with a code.
- **E2E:**
  - design and activate a two-step leave workflow;
  - write a template with a merge field;
  - generate a letter for the linked owner, accept it and see the certificate.

## What is covered (Phase 10)

Rates and the tax rate in tests are **fictional round numbers** (a 1000/h rate, a 10 % "Test tax").

- **business-rules** (`projects.test.ts`, 9 tests): hierarchy and cycles, item keys, board column
  rules, progress by count and points, sprint moves and velocity, ISO weeks, timesheet checks
  (week, quarter hours, 24 h/day), billing-rate fallback, invoice lines/tax/totals with half-up
  rounding, payments and overpayment, numbering, due dates, budget use.
- **validation** (`projects.test.ts`): codes/currency normalised and omitted update fields left
  untouched, billable/portal projects need a client, one column per category, bug-only fields,
  Monday weeks and quarter hours, invoices need time or lines.
- **integration** (`projects.int.test.ts`, 7 tests): member-only visibility and rates; numbering,
  hierarchy, history and the cross-project parent trigger (direct SQL); one active sprint,
  velocity and carry-over; timesheets to the reporting manager, no self-approval, frozen when
  approved (direct SQL); invoices from approved time at member rates with tax, no double billing,
  numbering, frozen issued invoices (direct SQL), partial and full payment, void; client portal
  isolation (projects, items, comments, invoices, no other endpoint); tenant isolation.
- **web** (`features/projects/projects.test.tsx`, 4 tests): navigation gating, client contacts
  land on the portal, moving a board card, timesheet save body.
- **E2E**: client → project → story moved on the board → milestone invoice drafted, issued
  (INV-YYYY-0001) and paid.

## What is covered (Phase 09)

- **business-rules** (`talent.test.ts`, 11 tests): metric progress (rising and falling targets),
  weighted roll-up, scale validation and nearest point, weighted review score, distribution,
  anonymity reveal, cycle moves, quiz grading (multi-answer), course progress, certification
  expiry, survey validation and aggregation (eNPS, hidden below the minimum), points balance.
- **validation** (`talent.test.ts`): goals need owners/measures/objectives, template weights and
  peers, quiz answers within options, survey choice options and dates, rejection reasons.
- **integration** (`talent.int.test.ts`, 9 tests): template snapshot and launch slots; manager
  score and calibration; peer anonymity below/above the minimum; closed cycle frozen (direct SQL);
  goal check-ins rolling up; PIP visibility; course assignment, quiz grading without leaking
  answers, certification and skills; anonymous survey responses store no employee and hide
  results below the minimum; recognition points, redemption under locks and rejection refunds;
  event capacity; anonymous suggestions; tenant isolation.
- **web** (`features/talent/talent.test.tsx`, 5 tests): navigation gating, KPI check-in body,
  hidden peer feedback and acknowledgement, quiz answers by option index, anonymous survey notice
  and answer body.
- **E2E**: owner linked as an employee creates a KPI goal and checks in (25 %), creates, publishes
  and answers an anonymous pulse survey, and sees the eNPS result.

## What is covered (Phase 08)

- **business-rules** (`expenses.test.ts`, 9 tests): currency conversion, blocking vs justified policy
  issues (receipts, future/stale dates, inactive categories, item/daily/monthly limits with
  month-to-date spend), claim state moves, travel settlement, straight-line book value.
- **validation** (`expenses.test.ts`): claim defaults, exchange rates, rejection reasons,
  unreimbursed items need a note, trip legs within dates, asset tags/warranty/salvage, partial
  updates leaving omitted fields untouched.
- **integration** (`expenses.int.test.ts`, 6 tests): policy check → receipts → manager routing →
  finance-approved amounts; frozen items (direct SQL) and tenant isolation; reimbursement through
  payroll (taxable split) marked reimbursed on finalize; trip with advance settled net and the
  balance recovered by the next payroll; one open allocation per asset, acknowledgement, return,
  licence seat limit; F&F flags assigned licence seats.
- **web** (`features/expenses/expenses.test.tsx`): navigation gating, draft creation body, policy
  issues and manager approval, trip settlement preview, asset acknowledgement.
- **E2E**: owner (no manager) claims → routed to finance → invited finance user approves and marks
  paid → asset registered, allocated and acknowledged.

## What is covered (Phase 07)

All statutory values in tests are **fictional round numbers** (e.g. 10 % rates, a 20,000
ceiling, state `IN-XX`) chosen for hand-checkable arithmetic — never real rates.

- **business-rules** (`payroll.test.ts`, 25 tests): CTC breakdown (percent chains, balancing,
  reserved employer cost, cycle and negative-balance problems), payable days and proration, loss of
  pay (unpaid leave, absences, half days), EPF ceilings/voluntary/pension, ESI periods and coverage,
  PT gender/month slabs, income tax (progressive slabs, rebate + marginal relief, surcharge +
  marginal relief, cess, section caps, senior bands, rounding), HRA exemption, TDS spreading,
  service years, gratuity, encashment, notice pay, arrears, full monthly pay with problems.
- **validation** (`payroll.test.ts`): percentages, reserved codes, consecutive financial years, ESI
  periods covering each month once, overlapping PT slabs, ascending tax bands, required source,
  one balancing component, fixed-days setting.
- **integration** (`payroll.int.test.ts`, 10 tests): components and immutable structures; drafts →
  activation, no overlap, frozen config (also via direct SQL); salaries and profiles; a run with
  EPF/PT/TDS figures, second-person approval, finalize, payslips; immutable finalized results;
  audited bank CSV; back-dated revision → arrears per month; missing ESI/PT rules → problems
  blocking approval; employee declarations; full & final with leave encashment excluded from the
  next run; tenant isolation.
- **web** (`features/payroll/payroll.test.tsx`): navigation gating, rule-set form requires a source
  and sends exactly the entered values, run results with arrears and approval, problem banner,
  payslip.
- **E2E**: components → structure → sourced EPF rule (activated) → employee salary and profile →
  run calculated → approved by an invited finance user → finalized with a bank file.

## What is covered (Phase 06)

- **business-rules** (`recruitment.test.ts`): stage transitions, feedback summary, task due
  dates, progress, slugs.
- **validation** (`recruitment.test.ts`): decimal money and ranges (`"9"` < `"10"`), consent,
  rejection reason, HIRED not settable by stage move, assessment bounds, feedback, templates.
- **integration** (`recruitment.int.test.ts`, real Postgres/Redis/S3): requisition approval
  (not your own), opening needs an approved requisition, public portal apply with resume +
  consent and tenant isolation, pipeline + independent panel feedback, offer → atomic hire →
  employee + onboarding plan + requisition FILLED, onboarding tasks (assignee/HR, document
  requirement, self upload), append-only events and RLS.
- **web** (`features/recruitment/recruitment.test.tsx`): navigation gating, public career site
  apply (consent required), panel feedback, my onboarding.
- **E2E**: owner raises a requisition → invited HR admin (Mailpit) approves → opening published →
  anonymous applicant applies on the career site → candidate appears in the pipeline.

## What is covered (Phase 05)

- **Integration (9, `time.int.test.ts`, dates relative to today):** shift validation, one
  default, night shifts, effective-dated assignments (later assignment → 409), roster day off;
  idempotent device import with error rows; a full week evaluated (late + overtime, rostered
  off, half day with early exit, holiday, missing punch); web punch toggle, duplicate 409,
  disabled channel 403, location required 400, kiosk QR punch and tampered token 400;
  regularization routing to the reporting manager (self-approval 403, duplicate pending 409,
  future 400) and its effect on the day; manual punch audit; day summary scope; leave types,
  yearly grant + carry-forward cap + lapse, monthly accrual, idempotent lazy ledger; preview,
  apply, half-day-aware overlap, insufficient balance, leave-year span, approval by manager,
  ON_LEAVE in attendance, cancel with reversal; minimum notice; HR adjustment and on-behalf
  application; cross-tenant 404s; RLS without context; append-only punches and ledger.
- **Unit:** time zones incl. DST, shift windows and validation, punch pairing, day evaluation
  (present/late/overtime, half day, absent, pending, leave halves, holidays, regularization,
  night shift, no shift), period totals; leave day counting (sandwich, halves), sessions, leave
  years with any start month, monthly/yearly accrual with remainders and proration,
  carry-forward; kiosk token windows and forgery.
- **Web (4):** Time navigation by permission, clock-in request and month calendar with
  regularization affordance, balances and live leave preview → apply payload, approvals inbox.
  **Mobile (2):** clock in from the phone; location-required message.
- **E2E:** link the owner as an employee, clock in from the web, create a leave type and see
  the balance.

## What is covered (Phase 04)

- **Employees (10 integration, `employees.int.test.ts`):** numbering from settings incl. skipping
  manual collisions; duplicate number / work e-mail → 409 on the field; placement consistency
  (department of another company, team of another department) in the API **and** the database
  trigger; field errors; directory filters (department subtree, branch, search, sort allow-list);
  job changes (start-date rules, closing the previous record, one future change, circular
  reporting), append-only history (UPDATE/DELETE rejected, no DELETE privilege on employees),
  overlap exclusion; probation extend/confirm; separation start/withdraw/complete with login
  suspension and rejoining; collections (unique address type and skill, single primary contact,
  merged-record validation, unknown collection 404); bank/PAN/UAN encryption at rest, masking,
  audited reveal; document upload with content sniffing, streamed download equality, delete;
  self-service (own profile only, limited fields, no directory); department-scoped HR (subtree
  visibility, 404 outside, scoped hiring, settings organization-wide only); cross-tenant ids,
  companies and managers; RLS with no tenant context.
- **Unit:** current-placement selection, scope filters, ABAC attributes, masks, date arithmetic;
  magic-byte sniffing, file-name sanitising, Content-Disposition; employee schemas (blank → null,
  date ordering, IFSC/PAN/UAN, numbering, self-service key stripping).
- **Web (5):** People navigation by permission, directory server filters and pre-submit
  validation, profile tabs/actions by access flags, job-change prefill, job history, payload
  normalisation (checkbox, omit-if-blank, explicit blank). **Mobile (2):** My profile, not linked.
- **E2E:** add an employee through the UI, add an address, see them in the directory.

## What is covered (Phase 03)

- **Structure (10 integration, `structure.int.test.ts`):** company/legal entity/location/branch
  lifecycle with audit entries; duplicate code → 409 on `code`, duplicate grade rank → 409 on
  `rank`; GSTIN-must-embed-PAN and India-only identifiers; branch legal entity of another company
  rejected; delete-in-use → 409 and archive instead; department tree, self/cyclic and
  cross-company parents rejected (API **and** database trigger); org chart nesting; work-week
  occurrence rules (2nd/4th Saturday off), one default per organization, holiday bulk insert and
  duplicate date → 409, calendar resolution with branch override and organization fallback,
  invalid patterns and > 366-day ranges → 400; employee role can read but not manage; scoped
  role assignments (duplicate → 409, owner with a scope → 400, scoped grant does not open
  organization-wide endpoints, department scope expands to new sub-departments immediately,
  referenced department cannot be deleted); cross-tenant ids → 404/400, cross-tenant optional
  reference refused by the same-tenant trigger, cross-tenant scope target refused; every
  organization's system roles equal `SYSTEM_ROLES` after the data migration.
- **Unit:** `can()` for COMPANY/BRANCH/TEAM attributes and DEPARTMENT subtrees (missing attribute →
  deny); org-chart tree building; calendar resolution, occurrence rules, half days, holiday
  precedence (`@hrm/business-rules`, 21); structure schemas incl. PAN/TAN/GSTIN/CIN and coordinates
  (`@hrm/validation`).
- **Web (10):** organization navigation by permission, job catalog guard, read-only lists, create
  with server 409 mapped to the field, shared-schema validation before any request, Indian
  identifiers hidden outside India, payload normalisation (blank → null, hidden → null,
  create-only fields not sent on edit), work-week summaries, month preview, org-chart tree
  expand/collapse, scoped role assignment dialog.
- **E2E:** create a company and a two-level department tree through the UI, then see it on the
  org chart (against the production build and live API).

## What is covered (Phase 02)

- **Auth (14 integration):** registration provisioning, cookie attributes, duplicate/weak/personal
  passwords, generic login errors, lockout, refresh rotation + reuse revocation, logout, session
  listing/revocation, password reset through Mailpit, password change, TOTP enrolment/challenge/
  recovery codes/replay protection, encrypted secret at rest, credential rate limiting (429).
- **Access control (14 integration):** employee permissions, single-use invitations, immediate
  effect of role changes, suspension, HR cannot grant owner, last-owner protections, immutable
  system roles, existing-account invitations + organization switching, duplicate invitations,
  settings validation + field-level audit, second organization, server pagination/search/sort.
- **Cross-tenant (10 integration):** foreign ids behave as non-existent, foreign roles rejected,
  switch without membership denied, client tenant headers ignored, RLS with no context, user-scope
  visibility, composite-FK protection, invitation lookup, read-only catalogs, permission catalog
  parity, tenant context never leaks a user's other memberships.
- **Web:** guards and safe redirects, login + MFA, server field errors, permission-aware navigation,
  members table server params, invite dialog, organization switcher. **Mobile:** login + MFA, only
  the refresh token persisted in the keystore. **E2E:** register → status/admin → reload → sign out
  → sign in, theme, mobile drawer.

## What was covered in Phase 01

- **Tenant isolation:** runtime role is non-superuser/no-BYPASSRLS; no context → no rows;
  `withTenant` sees only its tenant; context comes from request context; missing tenant rejected;
  no leakage on a reused pooled connection; cross-tenant INSERT (WITH CHECK) and UPDATE denied;
  10 concurrent mixed-tenant transactions isolated; audit log append-only; runtime role cannot
  create organizations or read `_prisma_migrations`; CHECK constraints enforced; pgvector usable.
- **HTTP pipeline:** envelope, pagination meta, Zod field errors, domain error mapping, no 5xx
  detail leakage, 404 envelope, request-id acceptance/rejection, security headers, CORS allow-list,
  malformed JSON, OpenAPI document.
- **Health:** all-up report and readiness 200; degraded storage → `/health` 200 degraded and
  `/health/ready` 503 without secrets.
- **Queue:** a job round-trips through Redis and the in-process worker.
- **Config:** fail-fast validation, CSV/boolean parsing, AI provider requirements, production guards.
- **Money:** decimal drift, rounding modes, proration, allocation remainder distribution.
- **Design tokens:** WCAG AA contrast for every text/surface pair in both themes; theme parity.
- **API client:** envelope unwrapping, error mapping, timeouts, late-bound fetch, contract validation.
- **AI:** OpenAI-compatible request/usage mapping, error-body non-leakage, response validation,
  embedding ordering and dimension enforcement, disabled provider, pgvector serialisation.
- **UI:** DataTable pagination, sorting (aria-sort), selection + bulk actions, keyboard navigation,
  empty/error/loading states, server mode; system status page (all-up, degraded, unreachable),
  routing/not-found, theme & density persistence; mobile health screen.

## Adding tests for a new module (checklist)

1. Service unit tests for business rules (edge cases, money via Decimal).
2. Integration tests: happy path through HTTP, validation errors, **other-tenant access denied**,
   permission denied per RBAC matrix row.
3. Component tests for screens using real API client with stubbed fetch.
4. Playwright happy path for critical flows.

## Local troubleshooting

- **Integration tests fail in `beforeAll` with 500 / "Stream isn't writeable":** Docker Desktop's
  port forwarding to Redis on `localhost` (IPv6 `::1`) can stall while `127.0.0.1` still works.
  `docker restart hrm-redis-1` restores it.
- **Vitest "Failed to start forks worker" / timeouts during `pnpm turbo run … test`:** the machine
  is short of memory. Re-run with `--concurrency=3`. jsdom suites allow 20 s per test.
- **E2E on a slow machine:** run `pnpm --filter @hrm/web build`, start `pnpm --filter @hrm/web preview`, wait for http://localhost:4173, then `pnpm exec playwright test --workers=1` in `apps/web`.
- **E2E "Unable to reach the server":** the Playwright web server runs `pnpm build`; on a
  memory-constrained machine the dev API (`node --watch`) can restart meanwhile. Build first,
  start `pnpm --filter @hrm/web preview`, then run `pnpm --filter @hrm/web test:e2e` (the
  existing preview server is reused).
- **E2E fails on a new screen while health checks pass:** an older API or preview process may still
  hold `:3100` / `:4173` (stopping a `pnpm start` / `pnpm preview` wrapper can leave its node child
  running, and the restart then exits with EADDRINUSE). Stop the processes listening on those ports,
  restart, and check that a new route answers (401, not 404) before running Playwright.
