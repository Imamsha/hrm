# Architecture

Status: **Phase 05 — Shifts, attendance & leave** (2026-11-19). Decisions are recorded as ADRs in
[`docs/architecture/`](architecture/).

## 1. System overview

```
 ┌──────────────┐   ┌──────────────┐
 │  Web (Vite)  │   │ Mobile (Expo)│        both use @hrm/api-client + @hrm/validation
 └──────┬───────┘   └──────┬───────┘        + @hrm/design-tokens
        │  HTTPS /api/v1 (JSON envelope)
        ▼
 ┌─────────────────────────────────────────────────────────────┐
 │ NestJS API (ESM)                                             │
 │  request-id + AsyncLocalStorage context → helmet/CORS →      │
 │  throttler → controller → service → PrismaService.withTenant │
 │  global exception filter / response envelope / pino logging  │
 │  BullMQ workers (same process in Phase 01)                   │
 └───┬──────────────┬───────────────┬──────────────┬────────────┘
     ▼              ▼               ▼              ▼
 PostgreSQL 17   Redis 7        S3-compatible    AI provider
 + pgvector      (cache, rate   object storage   (Claude or OpenAI-
 RLS, hrm_app    limits, BullMQ) (tenant-prefixed compatible; opt-in)
 role            queues)         keys)
```

## 2. Monorepo

| Path                                          | Purpose                                                                   |
| --------------------------------------------- | ------------------------------------------------------------------------- |
| `apps/api`                                    | NestJS 12 REST API, Prisma 7, BullMQ, health, AI platform and assistant   |
| `apps/web`                                    | React 19 + Vite 8 + Tailwind 4 SPA (app shell, system status)             |
| `apps/mobile`                                 | Expo SDK 58 / React Native 0.88 app (Expo Router)                         |
| `packages/shared-types`                       | Transport types: response envelope, error codes, health, branded IDs      |
| `packages/validation`                         | Zod schemas shared by API, web, mobile (pagination, decimals, text)       |
| `packages/api-client`                         | Typed fetch client: envelope unwrapping, error normalisation, timeouts    |
| `packages/design-tokens`                      | Colours (light/dark, WCAG-tested), type scale, spacing, density; CSS + JS |
| `packages/business-rules`                     | Pure domain logic; Phase 01: decimal-safe money (`decimal.js`)            |
| `packages/ui-web`                             | Web component library (Radix + Tailwind, shadcn conventions), DataTable   |
| `packages/eslint-config`, `typescript-config` | Shared lint (type-aware, strict) and TS configs                           |
| `infrastructure/`                             | Postgres init (roles/extensions), placeholders for nginx/monitoring/ci-cd |

Dependency direction: `apps → packages`; packages never import apps. `ui-web` is web-only.
All packages are ESM, built with `tsc` to `dist/` and consumed by Node, Vite and Metro.

## 3. Backend structure (`apps/api/src`)

```
config/            env schema (Zod, fail-fast) + global APP_CONFIG provider
common/context/    AsyncLocalStorage request context (requestId, organizationId, userId)
common/http/       request-id middleware, AppException, global exception filter,
                   success envelope interceptor, Zod validation pipe
common/logging/    pino options (redaction, request correlation)
infrastructure/    database (PrismaService.withTenant), redis, queue (BullMQ, tenant jobs),
                   storage (S3 client, tenant key builder)
modules/health     liveness / dependency report / readiness
modules/ai         provider abstraction (Anthropic, OpenAI-compatible, disabled), pgvector helpers
modules/assistant  AI settings, metering, knowledge index (RAG) and the HR assistant (Phase 12a)
modules/ai-tasks   AI suggestions in the modules, workforce insights, evaluation suite (Phase 12b)
```

Business modules (`modules/<name>`) are added per phase with module, controller, service,
repository, DTO schemas (in `@hrm/validation`), policies, events and tests. Controllers only map
HTTP to service calls; services throw `AppException`.

## 4. Request lifecycle

1. `requestContextMiddleware` accepts a safe `X-Request-Id` or mints a UUID, echoes it, and opens
   the AsyncLocalStorage context.
2. pino-http logs with the same id (health probes are not logged; secrets are redacted).
3. Helmet, CORS allow-list, 1 MB body limit, global rate limiting (`@nestjs/throttler`).
4. Controller → service. Input validated by `ZodValidationPipe` with shared schemas.
5. Data access through `PrismaService.withTenant()` (see §5).
6. `EnvelopeInterceptor` wraps results as `{ success: true, data, meta }`; the global filter maps
   every error to `{ success: false, error: { code, message, details? }, meta }` and never leaks
   internals for 5xx.

## 5. Multi-tenancy and isolation (ADR-003)

- Shared database, shared schema; every tenant-owned table has `organization_id`.
- Runtime connects as **`hrm_app`** (NOSUPERUSER, NOBYPASSRLS, not table owner). Migrations run as
  **`hrm_migrator`** (schema owner). The API never holds migrator credentials.
- `withTenant(fn)` opens a transaction and runs `set_config('app.organization_id', $id, true)`
  (transaction-local → cannot leak through the connection pool), then executes `fn`.
- RLS policies compare `organization_id` with `app.current_organization_id()`; with no context
  the function returns NULL and **no rows** are visible or writable (fail closed).
- The tenant comes from trusted server context (Phase 02 authentication + membership check),
  never from request bodies or headers.
- Background jobs carry `organizationId` explicitly and restore the context in the worker.
- Object keys are always `org/<organizationId>/…`, built by `StorageService.tenantKey()`.
- Verified by integration tests: no-context = no rows, cross-tenant read/update/insert denied,
  no context leak on a single pooled connection, concurrent tenants isolated.

Phase 02 adds memberships, auth-derived context, composite tenant FKs, RBAC/ABAC policy engine and
a SECURITY DEFINER path for tenant registration.

## 6. Data and money

Prisma 7 (`prisma-client` generator, ESM, `@prisma/adapter-pg`). UUIDv7 keys, `timestamptz`,
`numeric` money, CHECK constraints / RLS / triggers in migration SQL. Audit log is append-only
(trigger + privilege revocation). Money math uses `@hrm/business-rules` (`decimal.js` clone,
precision 34, configurable rounding) and is transported as strings.

## 7. Background processing

BullMQ 5 on Redis 7 (`noeviction`, AOF). Queue prefix `hrm`. Default retries with exponential
backoff and bounded retention. Workers run inside the API process in Phase 01; Phase 14 splits a
dedicated worker deployment using the same modules.

## 8. Frontend

**Web:** React Router 8 data router, TanStack Query (server state), Zustand (UI preferences only),
Tailwind 4 with tokens from `@hrm/design-tokens`, components from `@hrm/ui-web`. App shell:
collapsible sidebar (drawer < md), sticky header, breadcrumbs from route handles, theme
(light/dark/system, no flash) and density (compact/comfortable) preferences, API indicator.

**Mobile:** Expo Router (`src/app`), native primitives themed from the same tokens (no NativeWind,
see ADR-005), TanStack Query, `expo-secure-store` for tokens (Keychain/Keystore only).

## 9. AI foundation (ADR-006, ADR-020)

`AiProvider` (chat, a tool-calling turn, usage and latency on every call) and `EmbeddingProvider`,
chosen by configuration:

- `AnthropicProvider`: official SDK, adaptive thinking with an explicit effort, prompt caching,
  server-side refusal fallbacks, a manual tool loop that keeps the model's turn verbatim.
- `OpenAiCompatibleProvider`: fetch, schema-validated responses, timeouts, no prompt echo in errors,
  embedding dimension check.
- `DisabledAiProvider`: explicit failure (the default).

Embeddings come only from an OpenAI-compatible endpoint (optional; keyword search works without).
Provider errors carry the HTTP status only, never the provider's body.

## 10. Security baseline (Phase 01)

Fail-fast config with production guards (no wildcard CORS, no auto-created buckets, no dev
credentials) · least-privilege DB role + RLS · append-only audit · Helmet · CORS allow-list ·
rate limiting · body size limits · request-id sanitisation · log redaction · generic 5xx messages
· supply-chain controls (pinned versions, pnpm `allowBuilds` allow-list, minimum release age).
Authentication, sessions, MFA and authorization arrive in Phase 02.

## 11. Identity and access (Phase 02)

- **Authentication:** argon2id passwords, 15-minute JWT access tokens, rotating opaque refresh
  tokens (httpOnly SameSite=Strict cookie on web, OS keystore on mobile), reuse detection, TOTP MFA
  with encrypted secrets and recovery codes, lockout, password reset via queued e-mail. See ADR-008.
- **Tenant resolution:** the global `AccessGuard` derives the tenant from the token's `org` claim
  **after** verifying an active membership in the database, then `withTenant()` + RLS scope all
  data access. Client tenant hints are ignored. See ADR-009.
- **Authorization:** per-organization roles over a shared permission catalog; ABAC scopes on role
  assignments; permission cache in Redis invalidated on every access change.
- **Modules:** `modules/auth`, `organizations`, `members` (members + invitations), `roles`,
  `audit`, `notifications` (e-mail), `access` (guard, policy, decorators), wired by
  `IdentityModule`.
- **Web:** session bootstrap from the refresh cookie, single-flight refresh on 401, route guards,
  permission-aware navigation, organization switcher, admin screens (members, roles, organization,
  audit) and account security.

## 12. Organization structure (Phase 03)

- **Module:** `modules/structure` — companies, legal entities, locations, branches, cost centers,
  departments, teams (`StructureController`), job grades and designations
  (`JobCatalogController`), work weeks, holiday calendars, calendar resolution and the org chart
  (`CalendarsController`). Services share `auditedCreate/Update/Delete`, `pagedList` and
  `mapWriteError` (constraint violation → 409/400 with the field path).
- **Integrity in depth:** services pre-validate references to return field errors; database
  triggers (same tenant, same company, department hierarchy, scope targets) are the backstop.
- **Calendars:** pure resolution in `@hrm/business-rules` (`resolveDays`, `countWorkingDays`),
  reused by attendance/leave/payroll later.
- **Structural ABAC:** `can()` evaluates COMPANY/BRANCH/TEAM attributes and DEPARTMENT subtrees;
  department coverage is resolved into the cached access and invalidated on tree changes.
  Scoped assignments are managed under `/members/:id/role-assignments`.
- **Web:** Organization section — Structure (tabbed), Org chart, Job catalog, Working days &
  holidays — built on a config-driven `EntityManager` (server-side list, filters, shared-schema
  forms, archive/delete) and the new `Tabs`/`Textarea` primitives in `@hrm/ui-web`.

See ADR-010.

## 13. Employee management (Phase 04)

- **Module:** `modules/employees` — `EmployeesService` (directory, profile, joining, numbering,
  account link, reports), `EmploymentService` (job changes, probation, separation, rejoining),
  `EmployeeRecordsService` (seven profile collections, one generic implementation for HR and
  self-service), `EmployeeSensitiveService` (encrypted bank/PAN/UAN, audited reveal),
  `EmployeeDocumentsService` (S3 upload/stream/delete). Controllers: `/employees` (HR) and
  `/me/employee` (self-service).
- **Effective dating:** `employment_records` with an exclusion constraint (no overlaps), one open
  record, append-only history trigger; "current placement" = record in force today.
- **Scoped access:** `@RequireScopedPermissions` lets any-scope grants through the guard; services
  filter lists with `employeeScopeWhere` and authorize records with `can()` (404 outside scope).
- **Web:** People section — Employees directory (server filters), profile with tabs (overview, job
  history, personal, background, bank & tax, documents, reports) shared with **My profile**;
  forms built on the extracted `ResourceForm` (date/checkbox/section fields).
- **Mobile:** read-only My profile screen.

See ADR-011.

## 14. Shifts, attendance and leave (Phase 05)

- **Module:** `modules/time` — `ShiftsService` (shifts, assignments, roster), `AttendanceService`
  (clocking, QR kiosk, device import, manual punches, ranges, summary, regularization),
  `LeaveService` (types, ledger-backed balances, preview/apply/decide/cancel, adjustments),
  `TimeSettingsService`; shared `time-context` loads calendars, shifts, leave and punches in
  batch and evaluates days with `@hrm/business-rules` (`evaluateDay`, `countLeaveDays`,
  `accrualCredits`, `carryForward`, time-zone helpers).
- **Computed, not stored:** attendance days are evaluated from raw (append-only) punches on read;
  the leave balance is an append-only ledger whose accruals and rollovers are written lazily and
  idempotently.
- **Web:** Time section — My attendance (clock, month calendar, regularization), QR clock-in and
  kiosk, My leave (balances, live preview), Approvals, Team attendance, Leave requests, Shifts,
  Leave & attendance policies. **Mobile:** Attendance screen (clock in/out).

See ADR-012.

## 15. Recruitment and onboarding (Phase 06)

- `modules/recruitment` (openings, candidates, applications services) and
  `modules/onboarding`; pure rules (`canMoveStage`, `summarizeFeedback`, `taskDueDate`,
  `onboardingProgress`, `openingSlug`) live in `@hrm/business-rules` and are shared with the web.
- **Hire** reuses `EmployeesService.joinInTx` inside one transaction (employee, candidate link,
  HIRED event, onboarding plan, requisition FILLED) — `withTenant` cannot nest, so services expose
  `*InTx` variants.
- **Public career site**: `/careers/:org` (web, outside `RequireAuth`) → `@Public` API →
  `app.career_portal_tenant` (`SECURITY DEFINER`) → `withTenant` with that organization; RLS
  still applies. Resumes go to S3 under the tenant prefix after magic-byte sniffing.
- Panel feedback stays hidden from other panelists until each submits; stage history is
  append-only. AI parsing is deferred to Phase 11 and will never decide (ADR-013).

## 16. India payroll (Phase 07)

- **Pure engine** in `@hrm/business-rules` (salary breakdown, proration, loss of pay, EPF, ESI,
  PT, income tax with rebate/surcharge relief and cess, HRA exemption, TDS projection, arrears,
  gratuity, encashment, notice pay). Every rate, ceiling and slab is an argument.
- **Statutory rule sets** are effective-dated, sourced configuration, frozen once active and
  never overlapping (database exclusion constraint). None are seeded. A missing rule is a
  problem on the employee's result and blocks approval; nothing falls back to a default.
- **Runs** (`modules/payroll`): `payroll-calc.ts` gathers each employee's inputs (salary
  segments, attendance loss of pay, adjustments, arrears, year-to-date from finalized runs) and
  stores the result with an input snapshot. A run moves calculate → approve (someone else) →
  finalize; finalized data is immutable at the database level. Payslips, the bank CSV and the
  full & final settlement read finalized data.

## 17. Expenses, travel and assets (Phase 08)

- `modules/expenses` (expenses, travel and assets services); pure rules in
  `@hrm/business-rules/expenses` (policy checks with blocking errors vs justified warnings,
  currency conversion, travel settlement, straight-line book value).
- Claims move claimant → reporting manager → finance with an append-only history; the database
  freezes submitted items and finished claims. Receipts live in S3 under the tenant prefix.
- Trips with advances settle net of their claims. Reimbursements and trip balances flow into
  payroll as one-time lines (`payroll-links.ts`) and complete when the run is finalized.
- Assets and licence seats are allocated under row locks with partial unique indexes; the full
  & final settlement reports anything still with a leaver.

## 18. Performance, learning and engagement (Phase 09)

- `modules/talent` (performance, learning and engagement services); pure rules in
  `@hrm/business-rules` (`performance.ts`: metric progress, roll-up, weighted review score,
  nearest scale point, distribution, cycle moves; `learning-engagement.ts`: quiz grading, course
  progress, certification expiry, survey aggregation with eNPS and minimum group sizes, points).
- A review cycle **snapshots its template** at launch, so later template edits never change a
  running cycle; a closed cycle is frozen by a database trigger.
- Visibility is computed per viewer: the reviewee never sees peer/upward reviewers, and their
  feedback is aggregated only after release and at the template's anonymity minimum.
- Anonymous survey answers and suggestions store no employee id (database CHECK/trigger) and use a
  random id and a day-only timestamp, so they cannot be re-identified by insert order or time.
- Correct quiz answers stay server-side for learners; completion issues the certification and
  records the course skills on the employee.

## 19. Clients & projects (Phase 10)

- `modules/projects` (clients, projects, timesheets, billing and portal services); pure rules in
  `@hrm/business-rules/projects` (work-item hierarchy and cycles, board progress, sprint moves and
  velocity, ISO weeks, timesheet checks, billing rate, invoice lines/tax/totals with half-up
  rounding, balances, numbering, due dates, budget use).
- One `work_items` table holds epics to subtasks with a database-checked hierarchy; numbers
  (`WEB-42`) come from a per-project counter under a row lock. Board columns are per project with
  three categories that drive progress and sprint velocity.
- Approved timesheets and issued invoices are frozen by triggers. Drafting an invoice reserves the
  approved time it bills, so hours are never billed twice; voiding releases them.
- The client portal reuses logins and memberships: a `client` role with one permission plus a link
  to one client. Every portal query is filtered to that client, portal-enabled projects and
  client-visible content.

## 20. Workflows and documents (Phase 11a)

- **Workflow engine** (`modules/workflows`):
  - Pure rules in `@hrm/business-rules/workflows`: definition checks, thresholds, approver
    resolution with skip reasons, delegation, SLA and escalation targets.
  - A request's approval snapshots its definition. Each step becomes one task; deciding the last
    one hands the final decision back to the owning module, which applies its own effects.
  - Modules register a handler (summary, link, decide) so one inbox serves every process.
  - A BullMQ job scheduler escalates late steps tenant by tenant.
- **Documents** (`modules/documents`):
  - Templates are the organization's own text with a fixed merge-field catalogue; a letter is
    never generated with an empty field.
  - Generated PDFs (pdf-lib) are stored in S3 with a SHA-256.
  - Acceptance re-checks the hash, records who, how, when and from where, and appends a
    certificate page.
  - Payslips and invoices are rendered on request from finalized figures.

## 21. Helpdesk, separation & compliance (Phase 11b)

- `OperationsModule` (`modules/helpdesk`, `modules/separation`, `modules/compliance`); pure
  rules in `@hrm/business-rules/helpdesk-separation-compliance` (ticket moves, SLA due times and
  breaches, notice last day and waived days, clearance completion, attrition, rating averages,
  recurrence with month-end clamping, due states).
- **Tickets** are numbered under a row lock. A BullMQ sweep reassigns tickets past their
  resolution time. Internal notes never reach the requester.
- **Resignations** use the workflow engine (`RESIGNATION`). Approval opens a separation case
  whose clearance list combines the organization's template with the leaver's assets, licence
  seats and the manager's handover. The database refuses to complete a case with anything
  pending.
- **Compliance** obligations generate one task per occurrence. The dashboard joins tasks,
  expiring certifications, licences and fixed-term engagements, policy acknowledgements and the
  audit log.

## 22. AI platform and HR assistant (Phase 12a)

- `AssistantModule` (`modules/assistant`): `AiPlatformService` (opt-in, limits, metering and cost),
  `KnowledgeService` (index and retrieval), `AssistantTools`, `AssistantService`. Pure rules in
  `@hrm/business-rules/ai`: PII masking, untrusted-data wrapping, chunking, rank fusion, cost
  and limits.
- **Opt-in:** a deployment provider (`AI_PROVIDER`) and the organization's switch are both needed.
  Limits are checked before every turn. Each provider call is metered (tokens, cost from
  configured prices, outcome); content is never stored in usage rows.
- **Knowledge index:** a BullMQ sweep (every 10 minutes, and on demand) chunks published library
  PDFs (text layer via `unpdf`) and published help articles, embeds them when configured, and
  rebuilds only what changed. Retrieval first limits candidates to what the caller may read (the
  library's own audience rules), then fuses full-text and vector rankings.
- **Assistant turn:** the conversation's system prompt and tool set are frozen when it starts.
  The provider call runs outside any database transaction. Tools are read-only and call the
  modules' services as the caller. Results are PII-masked and wrapped as untrusted data. The
  provider-native transcript of each finished turn is stored verbatim (TEXT) and replayed
  append-only. Messages, usage and tool calls are append-only.

## 23. AI features in the modules (Phase 12b)

- `AiFeaturesModule` (`modules/ai-tasks`): a task registry (`tasks.ts`: prompt, prompt version,
  effort, output cap, Zod output schema), `AiTaskService` (opt-in and limits, one
  structured-output call through `AiProvider.extract()`, full Zod re-validation, metering),
  `AiFeaturesService` (one method per feature, each checking access to the record through the
  owning module's rules) and `InsightsService`.
- The model receives a simplified JSON schema derived from the Zod schema (`model-schema.ts`);
  the answer is always re-validated with the full schema. Declined, cut-off or invalid answers
  return 503 and nothing is shown.
- Documents: PDFs with a text layer are sent as masked text; scanned PDFs go to Claude as
  `document` blocks; images go to the vision model. Résumé e-mail and phone are extracted
  locally and masked before sending.
- Suggestions are never stored; the person saves through the module's normal endpoint.
- Workforce insights are computed in code from aggregates with a minimum group of 5
  (`@hrm/business-rules/insights`); the AI narrative only sees those aggregates.
- Evaluation suite: golden cases in `apps/api/evals/<task>.jsonl`, run by hand with
  `pnpm --filter @hrm/api eval:ai`; contract tests in CI.

## 24. Analytics and reporting (Phase 13)

- `ReportsModule` (`modules/reports`). **Datasets** (`datasets.ts`) load rows for one module
  through `withTenant()`, applying the caller's module permission and scope. Each declares its
  fields, period meaning and range limit. Datasets: employees, attendance (computed with the
  Phase 05 evaluator), leave, payroll (finalized runs), recruitment, expenses, helpdesk and
  learning.
- A **pure engine** in `@hrm/business-rules` (`report-engine.ts`) validates a definition and runs
  filters, grouping (date buckets), aggregates (Decimal sums), sort and limit in memory, with
  caps of 100,000 source rows and 10,000 result rows. `ReportRunner` adds small-group suppression
  (minimum 5) for gender groups and pay totals.
- **Outputs:** CSV (BOM, formula-injection guard), Excel (`.xlsx` written with `fflate`: inline
  strings, typed numbers and dates, frozen header, autofilter) and PDF (A4 landscape, title block,
  period, criteria, source reference, repeated header, page numbers).
- Dashboards (`analytics.service.ts`) are definitions over the same datasets: tiles and charts
  computed on demand as the viewer, with drill-down into the builder.
- Saved reports, sharing by role, schedules and runs live in five RLS tables; runs are
  append-only. A BullMQ sweep every 15 minutes runs due schedules **as their owner**, stores the
  file in object storage for 30 days, e-mails recipients a sign-in link (never the file) and
  purges expired files.
- Web: `/analytics` (Recharts, validated categorical palette in `.viz-root`, table view for every
  chart) and `/reports` (builder, saved reports, registers, files).

## 25. Mobile employee app (Phase 14a)

- `apps/mobile` (Expo SDK 58, Expo Router). Bottom tabs Home, Attendance, Leave, Pay and More,
  shown by permission; stack screens for kiosk QR scan, leave request, payslip, expense claims,
  documents, profile, security and system status. Data comes from the existing `/me/*` and module
  endpoints through `@hrm/api-client`, validated with `@hrm/validation` (ADR-023).
- **Offline:** NetInfo drives TanStack Query's `onlineManager`. An allowlist of queries
  (attendance, leave, the claim list) is persisted per user to AsyncStorage for 7 days; payslips,
  documents and personal details never are. A clock-in made offline is queued in the keystore
  with a `clientPunchId` and the device time and sent oldest first when the connection returns;
  the API records a client id once and accepts offline punches up to
  `time_settings.offline_punch_max_hours` old.
- **Session:** refresh token in the keystore, access token in memory, the last session (no
  tokens) in AsyncStorage so the app opens offline; only a 401 on refresh signs out. Sign-out
  removes the tokens, cached session, read cache, punch queue and app-lock setting.
- **App security:** optional biometric / device-PIN lock after 30 s in the background, five
  failures sign out; payslips and documents block screen capture; a privacy cover hides the app
  in the switcher. Files are downloaded to the cache, opened with the share sheet and deleted.

## 26. Notifications and the manager app (Phase 14b)

- **Inbox:** `notifications` rows per recipient membership, written by the producing module inside
  its own transaction through `NotificationsService.notify` (actor excluded, active members only).
  Categories: approvals, decisions on my requests, letters to accept, helpdesk, surveys and
  reviews. Titles never carry personal details (they are the push text); the in-app body may.
  Content is immutable (column grants); only read and push state change.
- **Producers:** built-in approvers are notified by their module; workflow-routed requests by the
  engine (new steps and escalations); decisions, letters, helpdesk replies, review cycles and
  surveys by their services.
- **Push (outbox):** rows start `PENDING`; a delayed BullMQ job per organization plus a 60 s
  sweep claims them (`FOR UPDATE SKIP LOCKED`), sends to the Expo push service outside any
  transaction and records `SENT`/`SKIPPED`/`FAILED` (3 attempts; unregistered devices removed).
  Per-category push switches in `notification_preferences`; devices in `push_devices`, one owner
  per token across organizations.
- **Web:** header bell (unread count, latest items) and `/notifications` with push settings.
- **Mobile:** Inbox tab with an unread badge (Pay moved to More); Approvals merging workflow steps,
  leave, attendance corrections, claims, trips and timesheets; timesheet, goals, surveys, helpdesk
  and the HR assistant; push registration with `expo-notifications`, released before sign-out;
  tapping a push opens its screen (ADR-024).

## 27. Time conflicts, work from home and office location

- **One claim per half day:** pending and approved leave and work-from-home requests are mirrored by
  trigger into `time_claims`, whose exclusion constraint refuses overlap for any writer. Services
  lock the employee first, so users get a 409 that names the clashing record.
- **Punches** are refused on full-day approved leave, when repeated, and (if the organization turns
  it on) outside the radius of the branch location. Coordinates go only to the employee and to
  people who manage attendance.
- **Reminders** run every 15 minutes through the notification inbox, once per recipient and
  occasion, in the recipient's time zone (ADR-025).

## 28. ADR index

| ADR                                                                     | Title                                                             |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------- |
| [001](architecture/ADR-001-monorepo-and-toolchain.md)                   | Monorepo, toolchain and dependency policy                         |
| [002](architecture/ADR-002-backend-runtime-and-testing.md)              | NestJS 12 ESM runtime, validation and test runners                |
| [003](architecture/ADR-003-database-roles-and-rls.md)                   | Database roles, tenant context and Row-Level Security             |
| [004](architecture/ADR-004-api-conventions.md)                          | API conventions: versioning, envelope, errors, request IDs        |
| [005](architecture/ADR-005-design-system.md)                            | Design system across web and mobile                               |
| [006](architecture/ADR-006-ai-platform.md)                              | AI platform foundation and guardrails                             |
| [007](architecture/ADR-007-object-storage.md)                           | S3-compatible object storage (RustFS instead of MinIO)            |
| [008](architecture/ADR-008-authentication-and-sessions.md)              | Authentication and sessions                                       |
| [009](architecture/ADR-009-authorization-rbac-abac.md)                  | Authorization (RBAC + ABAC) and tenant resolution                 |
| [010](architecture/ADR-010-organization-structure-and-scoped-access.md) | Organization structure, calendars and structural ABAC scopes      |
| [011](architecture/ADR-011-employee-management.md)                      | Employee records, effective-dated job history and sensitive data  |
| [012](architecture/ADR-012-time-attendance-leave.md)                    | Shifts, attendance and leave                                      |
| [013](architecture/ADR-013-recruitment-and-onboarding.md)               | Recruitment (ATS), career portal and onboarding                   |
| [014](architecture/ADR-014-india-payroll.md)                            | India payroll: sourced statutory rules, runs, payslips, F&F       |
| [015](architecture/ADR-015-expenses-assets-travel.md)                   | Expenses, travel and assets                                       |
| [016](architecture/ADR-016-performance-learning-engagement.md)          | Performance, learning and engagement                              |
| [017](architecture/ADR-017-clients-and-projects.md)                     | Clients and projects (work, sprints, timesheets, billing, portal) |
| [018](architecture/ADR-018-workflows-and-documents.md)                  | Workflow engine, documents and e-acceptance                       |
| [019](architecture/ADR-019-helpdesk-separation-compliance.md)           | Helpdesk, separation & offboarding, compliance                    |
| [020](architecture/ADR-020-ai-platform-assistant.md)                    | AI platform and HR assistant                                      |
| [021](architecture/ADR-021-ai-features.md)                              | AI features in the modules                                        |
| [022](architecture/ADR-022-analytics-reporting.md)                      | Analytics and reporting                                           |
| [023](architecture/ADR-023-mobile-employee-app.md)                      | Mobile employee app: offline punches, read cache, app lock        |
| [024](architecture/ADR-024-notifications-and-manager-app.md)            | Notification inbox, push and the manager app                      |
| [025](architecture/ADR-025-time-conflicts-wfh-office-location.md)       | Conflict-safe leave and WFH, office location, reminders           |
