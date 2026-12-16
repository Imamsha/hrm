# Project status

_Last updated: 2026-12-16_

## Current phase

**Phase 13 — analytics & reporting: verified locally, awaiting owner approval.** Design:
[ADR-022](docs/architecture/ADR-022-analytics-reporting.md).

- Phases 01–12b: approved and pushed (Phase 12b = `09bdb64`); CI not checked from this machine
  (no `gh` CLI).
- Owner decisions for 13: everything in one phase; charts with Recharts; CSV, Excel and PDF
  export; regulatory registers as configurable templates with a required source reference, none
  pre-loaded.

**Next phase (after approval):** Phase 14 — complete React Native app.

## Phase 13 verification (2026-12-16)

| Check                                                     | Result                                                                                                                                                                                                              |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm turbo run typecheck lint test build` (11 packages)  | ✅ 37/37 tasks (`--concurrency=2`)                                                                                                                                                                                  |
| `pnpm format:check`                                       | ✅ clean                                                                                                                                                                                                            |
| Unit/component tests                                      | ✅ API 146 · shared-types 3 · validation 105 · api-client 12 · design-tokens 38 · business-rules 146 · ui-web 12 · web 90 · mobile 8 (jest)                                                                         |
| Integration tests (real Postgres/Redis/S3/Mailpit)        | ✅ 189/189 in 20 files; 14 new for Phase 13 (`reports.int.test.ts`); no schema drift                                                                                                                                |
| Migrations                                                | ✅ 17 applied to dev and test (`20261216000000_analytics_reporting`: 5 tables)                                                                                                                                      |
| Playwright E2E (production build + separate API on :3101) | ✅ 18 passed, 17 skipped by design (mobile duplicates), 1 failed under load (Phase 05 clock-in flow: a 5 s wait for the new employee page; passes alone in 16 s). New: dashboard → drill → run → CSV → save → Excel |
| Charts checked by eye                                     | ✅ light and dark screenshots; fixed overlapping month labels, fractional count ticks, and series-coloured tooltip/legend text                                                                                      |
| GitHub Actions                                            | ⏳ runs when Phase 13 is pushed                                                                                                                                                                                     |

## Phase 13 delivered

- **Dashboards** (`/analytics`, `analytics.dashboard.read`): workforce, attendance, leave,
  payroll, recruitment, expenses, helpdesk and learning. Tiles and charts computed live **as the
  viewer** (module permissions and scopes apply; a scoped user sees a note). Filters: date range,
  company, department, branch (placement at the end of the period). Every chart has a table view
  and a hover tooltip; clicking a category opens those records in the report builder. Optional
  AI summary from the aggregates only.
- **Report builder** (`/reports/new`): pick data (8 datasets), columns, filters, grouping (with
  day/month/quarter/year buckets), totals, sort and an optional chart; run a preview; export
  **CSV, Excel (.xlsx) or PDF**. Gender groups and pay totals under 5 people are hidden.
- **Saved reports**: save, share with roles, archive. A shared report runs as whoever opens it,
  so sharing never widens access.
- **Schedules**: daily, weekly or monthly at an hour in the organization's time zone, for a
  relative period, to chosen members. Runs as the owner every 15 minutes; recipients get an
  e-mail **with a sign-in link, never the file**. Files are kept 30 days, then purged. Every run
  and download is recorded.
- **Registers**: saved reports of kind REGISTER with a **required source reference** and an
  optional title block (form, establishment, address, registration numbers); the PDF prints both.
  None is pre-loaded.
- New dependencies, pinned: `recharts` 3.11.3 (web), `fflate` 0.8.3 (API).

## Assumptions (recorded in ADR-022; the owner may override)

1. Analytics are computed on demand: no warehouse or nightly snapshots.
2. The minimum group size for gender and pay breakdowns is 5.
3. Scheduled reports send a sign-in link, never the file as an attachment.
4. Report files are kept for 30 days.
5. Reports run as the viewer; schedules run as their owner. A recipient who did not produce a
   file needs its permissions organization-wide to download it.
6. Department, branch and company filters use each person's placement at the end of the period.
7. In-memory limits: 100,000 source rows, 10,000 result rows, 92 days of attendance per request.

## Issues found and fixed during Phase 13

1. Schedules were never claimed: Postgres keeps microseconds and JavaScript milliseconds, so an
   equality check on the next run time failed. Claims now use "due at or before now".
2. Creating a schedule with nested recipients failed under the composite foreign key; recipients
   are now written separately.
3. Saving a report did not check its sort keys; it now validates the full definition.
4. Charts: overlapping month labels, fractional ticks on counts, tooltip and legend text drawn in
   the series colour (dataviz review).
5. Web tests run from Git Bash on `D:` vs `d:` load the test matchers twice and fail; run them via
   `pnpm` from PowerShell (as the gate does).

## Known issues and risks

1. **Payroll calculations must be validated by a qualified payroll professional before production
   use** (master rules). The engines are tested with fictional values only.
2. Payroll runs are calculated synchronously in one transaction (5-minute limit); very large
   organizations will need batched background calculation (BullMQ).
3. Arrears for a past month whose revision also started mid-month are approximated.
4. Large organizations can exceed the analytics in-memory limits (they get a clear error asking
   for a narrower range); SQL pushdown is carried forward.
5. Receipts and documents are not malware-scanned yet (Phase 10/14).
6. Local Node is 22.13.1 (22.22+ or 24 LTS recommended); MinIO was replaced by RustFS.
7. Self-registered owners have no e-mail verification; there are no passkeys.
8. Reference pickers load at most 200 options.
9. Mobile has no payroll, recruitment, onboarding, expense, asset, performance, learning or
   engagement screens yet (Phase 14).
10. **Local machine:** with little free memory, the gate needs `--concurrency=2` and E2E needs
    `--workers=1` with a pre-started preview. Stopping a background `pnpm start` / `pnpm preview`
    can leave node holding the port. See `docs/TESTING_GUIDE.md`.
11. **AI answers can be wrong.** The assistant cites its sources and tells people to check with
    HR. Limits are soft when two requests arrive at the same moment. Keep `AI_PRICE_*_PER_MTOK`
    in line with your provider prices; cost is an estimate.

## Database migration status

| Migration                                         | dev | test |
| ------------------------------------------------- | --- | ---- |
| 20261116000000_platform_foundation                | ✅  | ✅   |
| 20261116000100_organizations_and_audit            | ✅  | ✅   |
| 20261116010000_identity_access_subscriptions      | ✅  | ✅   |
| 20261116020000_user_scope_policies_without_tenant | ✅  | ✅   |
| 20261117000000_organization_structure             | ✅  | ✅   |
| 20261118000000_employee_management                | ✅  | ✅   |
| 20261119000000_time_attendance_leave              | ✅  | ✅   |
| 20261120000000_recruitment_onboarding             | ✅  | ✅   |
| 20261123000000_india_payroll                      | ✅  | ✅   |
| 20261124000000_expenses_travel_assets             | ✅  | ✅   |
| 20261125000000_performance_learning_engagement    | ✅  | ✅   |
| 20261126000000_clients_projects                   | ✅  | ✅   |
| 20261127000000_workflows_documents                | ✅  | ✅   |
| 20261128000000_helpdesk_separation_compliance     | ✅  | ✅   |
| 20261214000000_ai_platform                        | ✅  | ✅   |
| 20261215000000_ai_features                        | ✅  | ✅   |
| 20261216000000_analytics_reporting                | ✅  | ✅   |

## Next recommended task

1. Owner reviews Phase 13 (start the API and web with `pnpm dev`):
   - **Analytics → Dashboards**: switch tabs, change the period and filters, open **Table** on a
     chart, click a bar to drill into the builder;
   - **Analytics → Reports → New report**: choose data, columns, filters and grouping, **Run**,
     export CSV/Excel/PDF, **Save**, **Share** with a role, add a **schedule** (the e-mail arrives
     in Mailpit at http://localhost:8025 with a link);
   - **New register**: enter the source reference of the official form, a title block, export PDF;
   - with AI on, **Summarise** on a dashboard or a grouped report.
2. Confirm or override the assumptions above.
3. On approval: commit and push Phase 13, then start Phase 14.
