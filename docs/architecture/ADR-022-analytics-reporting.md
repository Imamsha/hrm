# ADR-022: Analytics and reporting (Phase 13)

- Status: Proposed (2026-12-14), Phase 13.
- Owner decisions (2026-12-14):
  - one phase (not split);
  - charts drawn with **Recharts**;
  - exports in **CSV, Excel and PDF**;
  - regulatory registers as **configurable templates** the organization defines, with a source
    reference. Nothing statutory is pre-loaded, the same rule as payroll (ADR-014).

## Context

Every module so far has lists and a few day-level summaries. The master instructions ask for:

- analytics on headcount, attendance, leave, payroll, recruitment, attrition, performance,
  learning and employee cost, with interactive dashboards and drill-down;
- a custom report builder, with Excel, CSV and PDF export;
- scheduled reports;
- AI summaries.

Earlier phases deferred several items here:

- attendance analytics (Phase 05);
- recruitment analytics (Phase 06);
- payroll variance (Phase 07);
- regulatory reports (Phase 11b);
- insight filters and trends (Phase 12b).

## Decision

### One engine: datasets, a pure query engine, and outputs

1. **Datasets** (`modules/reports/datasets`). Each dataset declares:
   - a key and label;
   - the permission needed to use it;
   - a field catalog: key, label, type (`text | number | decimal | date | enum`), and an optional
     extra permission for sensitive fields;
   - a loader that returns plain rows for a date range, **as the caller**.

   Loaders use the owning module's access rules:
   - The employee-based datasets (employees, attendance, leave) limit people with
     `employeeScopeWhere` for **their module's own read permission**, exactly as those modules'
     screens do, so a department-scoped grant sees only that department.
   - The other datasets need an organization-wide grant of their module permission.
   - RLS bounds everything to the tenant.

   | Dataset       | Needs                              | Rows                                                                                                                                |
   | ------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
   | `employees`   | `employees.employee.read` (scoped) | one per employee: placement, status, dates, tenure; gender and date of birth only with `employees.personal.read`                    |
   | `attendance`  | `attendance.record.read` (scoped)  | one per employee-day, computed by the attendance engine: status, worked, late and overtime minutes; **at most 92 days per request** |
   | `leave`       | `leave.request.read` (scoped)      | one per leave request: type, dates, days, status                                                                                    |
   | `payroll`     | `payroll.run.read`                 | one per payslip line in finalised runs: gross, deductions, net, employer cost                                                       |
   | `recruitment` | `recruitment.candidate.read`       | one per application: opening, department, source, stage, dates                                                                      |
   | `expenses`    | `expenses.claim.read`              | one per claim item: category, amount, status, dates                                                                                 |
   | `helpdesk`    | `helpdesk.ticket.manage`           | one per ticket in categories the caller works: category, priority, status, times, SLA breach                                        |
   | `learning`    | `learning.assignment.manage`       | one per enrollment: course, status, due and completion dates                                                                        |

2. **Query engine** (`@hrm/business-rules/report-engine`, pure and unit-tested). It takes rows
   and a definition:
   - columns;
   - filters (`eq, neq, in, contains, gt, gte, lt, lte, between, empty, notEmpty`);
   - optional group-by (up to 2 fields, dates bucketed by day, month, quarter or year);
   - aggregates (`count, countDistinct, sum, avg, min, max`). Sums and averages of decimal fields
     use `Decimal`, never JS numbers.
   - sort and limit.

   It validates every field against the catalog: unknown or forbidden fields are rejected, never
   ignored.

   Limits: 100,000 source rows and 10,000 output rows. Above that the request fails with a clear
   message asking for a narrower range. Everything is computed in memory, which suits the target
   organization sizes; a SQL-pushdown engine is a later optimisation.

3. **Outputs.**
   - **JSON** for the UI.
   - **CSV:** RFC 4180, UTF-8 with BOM for Excel. Cells starting with `= + - @` or a tab are
     prefixed with `'` against formula injection.
   - **Excel:** a minimal `.xlsx` writer: one sheet, typed cells, bold header, frozen first row,
     column widths. It zips the files with `fflate` 0.8.3 (pinned).
     - **Why not exceljs:** its last stable release was in 2023, with outdated transitive
       dependencies.
     - **Why not SheetJS:** it is not published on npm.
   - **PDF:** an A4 landscape table with `pdf-lib` (already used in Phase 11a). Repeated headers,
     page numbers, and a footer with the title, filters, generator and time. Registers add their
     title block and source reference.

### Dashboards (`/analytics`)

Fixed dashboards built from the same datasets and engine. Each has filters for date range,
company, department and branch, KPI tiles, charts (Recharts), and a drill-down table.

| Dashboard   | Permission (plus `analytics.dashboard.read`)     | Content                                                                                                                                                                             |
| ----------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Workforce   | `employees.employee.read` (scoped)               | Headcount trend by month, joiners and leavers, attrition (voluntary/involuntary), by department and employment type, tenure bands; gender split only with `employees.personal.read` |
| Attendance  | `attendance.record.read` (scoped), up to 92 days | Present, absent, late and on-leave rates by month and department; overtime hours                                                                                                    |
| Leave       | `leave.request.read` (scoped)                    | Days by type and month, by department, approval turnaround                                                                                                                          |
| Payroll     | `payroll.run.read`                               | Gross, deductions, net and employer cost by month; month-over-month variance; cost by department                                                                                    |
| Recruitment | `recruitment.candidate.read`                     | Funnel by stage, time to hire, by source, open positions                                                                                                                            |
| Expenses    | `expenses.claim.read`                            | Spend by category and month, approval rate                                                                                                                                          |
| Helpdesk    | `helpdesk.ticket.manage`                         | Volume, SLA breach rate, resolution time by category                                                                                                                                |
| Learning    | `learning.assignment.manage`                     | Enrollments, completion rate, overdue                                                                                                                                               |

- **Privacy:** groups smaller than the minimum group size (5) are hidden for gender splits and
  for any average of pay. Counts by department are shown, as the directory already shows them.
- **Drill-down:** opens the matching report in the builder with the dashboard's filters plus the
  clicked group. The rows obey the same dataset rules.
- **AI summary:** an `analytics.summary` AI task (same framework as ADR-021) over the dashboard's
  aggregates only, never rows about people. It is offered only when AI is on.

### Report builder, saved reports and sharing (`/reports`)

- Users with `reports.report.manage` build a report: dataset, columns, filters, grouping,
  aggregates, sort, and an optional chart. They preview it, export it, and save it.
- Saved reports can be shared with roles. Users with `reports.report.read` see shared reports.
- **A report always runs as the person viewing it.** Someone without a dataset's permission, or
  with a narrower scope, gets an error or fewer rows; sharing never widens access.
- AI summary of a report result is offered only for grouped reports (aggregates).

### Scheduled reports

- A saved report gets a schedule:
  - frequency: daily, weekly (weekday) or monthly (day 1–28);
  - hour, in the organization's time zone;
  - a relative period (yesterday, last 7 days, last month, month to date, last quarter);
  - format;
  - recipients: members of the organization.
- A BullMQ sweep (every 15 minutes) runs due schedules **as the schedule owner**, re-resolving
  their current access. If the owner left or lost a permission, the run fails and the owner is
  told.
- The file is stored in object storage for 30 days. Recipients get an e-mail **with a link, not
  an attachment**. Personal data therefore never travels by e-mail.
- **Who may download a stored file:** the person who produced it needs the run's dataset
  permissions at any scope (the file already reflects their scope). Anyone else, recipients
  included, needs those permissions **organization-wide**, because the file reflects the
  producer's access, not theirs. Every download is audited (`report.downloaded`).
- Every run is recorded (append-only `report_runs`: status, rows, file, error, and the
  permissions it needed).
- **Expiry:** the sweep deletes files whose expiry passed within the last 2 days (a bounded
  window, so the sweep stays cheap); the run row stays, marked as no longer downloadable.
- Saved reports and schedules are **archived, not deleted**: runs are append-only and keep
  referring to them. Archiving a report also archives its schedules and removes its shares.

### Regulatory registers

- A **register** is a saved report of kind `REGISTER`, managed with `reports.register.manage`. It
  requires a **source reference** (the rule or form it implements) and may add a title block
  (establishment name, address, registration numbers, form name).
- It renders like any report; the PDF carries the title block and the source reference.
- **No register is pre-loaded.** The organization defines each register from the sourced official
  format.

### Data model (migration `20261216000000_analytics_reporting`)

| Table                        | Purpose                                                                                                                                                                                         |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `saved_reports`              | name, description, kind (REPORT/REGISTER), dataset, definition (jsonb, validated by `@hrm/validation`), chart, source reference (**required for registers**, CHECK), title block (jsonb), owner |
| `saved_report_shares`        | report + role (composite FKs)                                                                                                                                                                   |
| `report_schedules`           | report, owner, frequency, weekday or day of month, hour, period, format, active, next run, last run                                                                                             |
| `report_schedule_recipients` | schedule + membership                                                                                                                                                                           |
| `report_runs`                | **append-only**: report, schedule (nullable), triggered by, format, period, status, rows, storage key, file name, size, error, expiry                                                           |

All tables are tenant-owned with RLS and composite foreign keys.

### Permissions

| Permission                 | Owner | Admin | HR admin | Finance | Manager | Employee |
| -------------------------- | :---: | :---: | :------: | :-----: | :-----: | :------: |
| `analytics.dashboard.read` |   ✓   |   ✓   |    ✓     |    ✓    |         |          |
| `reports.report.read`      |   ✓   |   ✓   |    ✓     |    ✓    |    ✓    |          |
| `reports.report.manage`    |   ✓   |   ✓   |    ✓     |    ✓    |         |          |
| `reports.register.manage`  |   ✓   |   ✓   |    ✓     |         |         |          |

Each dashboard and dataset still needs its module permission, so finance sees payroll and
expense analytics but not workforce data unless also granted it. Organizations can grant
`analytics.dashboard.read` to managers with a department scope, which shows their department
only.

## Assumptions (the owner may override)

1. Analytics are computed on demand, with no warehouse or nightly snapshots. Headcount history is
   rebuilt from joining and exit dates and the employment record history.
2. The minimum group size for gender and pay breakdowns is 5 (the 12b insights rule).
3. Scheduled reports send a sign-in link, never the file as an attachment.
4. Report files are kept for 30 days.
5. Reports run as the viewer; schedules run as their owner.
6. Department, branch and company filters use each person's placement at the end of the period.

## Consequences

- One engine serves dashboards, the builder, exports, schedules and registers.
- Large organizations may hit the in-memory limits, which then need SQL pushdown.
- New dependencies: `recharts` 3.11.3 (web) and `fflate` 0.8.3 (API), both pinned.
