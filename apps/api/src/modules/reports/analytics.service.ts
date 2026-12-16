import { Injectable } from '@nestjs/common';
import {
  Decimal,
  type ReportDefinition,
  type ReportField,
  type ReportRow,
  runReport,
  suppressSmallGroups,
  wrapUntrusted,
} from '@hrm/business-rules';
import {
  type AiSuggestion,
  type AnalyticsChart,
  type AnalyticsDashboardId,
  type AnalyticsDashboardInfo,
  type AnalyticsDashboardResult,
  type AnalyticsSummary,
  type AnalyticsTile,
  type AnalyticsUnit,
  PERMISSIONS,
  type ReportDatasetId,
} from '@hrm/shared-types';
import { type analyticsQuerySchema, rangeDays } from '@hrm/validation';
import type { z } from 'zod';
import type { Prisma } from '../../../generated/prisma/client.js';
import { AppException } from '../../common/http/app.exception.js';
import { PrismaService } from '../../infrastructure/database/prisma.service.js';
import { type AuthPrincipal, can, hasOrganizationWide } from '../access/principal.js';
import { AiTaskService } from '../ai-tasks/ai-task.service.js';
import { TASKS } from '../ai-tasks/tasks.js';
import { employeeScopeWhere, inForceWhere } from '../employees/employee-scope.js';
import { canUseDataset, DATASETS, type Dataset } from './datasets.js';
import { MIN_GROUP, ReportRunner } from './report-runner.service.js';

type Query = z.output<typeof analyticsQuerySchema>;
const P = PERMISSIONS;

interface DashboardDef {
  id: AnalyticsDashboardId;
  label: string;
  description: string;
  dataset: ReportDatasetId;
  build: (ctx: BuildContext) => { tiles: AnalyticsTile[]; charts: AnalyticsChart[] };
}

interface BuildContext {
  rows: ReportRow[];
  fields: ReportField[];
  from: string;
  to: string;
  principal: AuthPrincipal;
  extra: { openPositions?: number };
}

// ------------------------------------------------------------------------------ helpers

const num = (v: unknown): number | null =>
  v === null || v === undefined || v === '' ? null : Number(v);
const pct = (part: number, whole: number): string | null =>
  whole > 0 ? new Decimal(part).div(whole).mul(100).toFixed(1) : null;
const sum = (rows: ReportRow[], key: string): Decimal =>
  rows.reduce(
    (a, r) => (r[key] === null || r[key] === undefined ? a : a.plus(String(r[key]))),
    new Decimal(0),
  );
const median = (xs: number[]): string | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return (s.length % 2 ? (s[m] ?? 0) : ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2).toFixed(1);
};
const tile = (
  key: string,
  label: string,
  value: string | number | null,
  unit: AnalyticsUnit,
  hint?: string,
): AnalyticsTile => ({
  key,
  label,
  value: value === null ? null : String(value),
  unit,
  ...(hint ? { hint } : {}),
});

const monthsIn = (from: string, to: string): string[] => {
  const out: string[] = [];
  let [y, m] = from.split('-').map(Number) as [number, number];
  const [ty, tm] = to.split('-').map(Number) as [number, number];
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${String(y)}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
};
const monthEnd = (ym: string) => {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

/** Runs a grouped definition and turns it into chart rows (numbers for drawing). */
function chart(
  c: BuildContext,
  opts: {
    key: string;
    title: string;
    kind: AnalyticsChart['kind'];
    unit: AnalyticsUnit;
    def: ReportDefinition;
    series: { key: string; label: string }[];
    xLabel: string;
    dataset: ReportDatasetId;
    drillField?: string;
    rows?: ReportRow[];
    suppress?: boolean;
    order?: readonly string[];
  },
): AnalyticsChart {
  let result = runReport(c.fields, opts.rows ?? c.rows, opts.def);
  let suppressed = 0;
  if (opts.suppress) {
    const s = suppressSmallGroups(result, MIN_GROUP);
    result = s;
    suppressed = s.suppressed;
  }
  const x = opts.def.groupBy[0];
  const xKey = x ? (x.bucket ? `${x.field}__${x.bucket}` : x.field) : 'x';
  let rows = result.rows.map((r) => ({
    [xKey]: r[xKey] ?? '(none)',
    ...Object.fromEntries(opts.series.map((s) => [s.key, num(r[s.key])])),
  }));
  if (opts.order) {
    const order = opts.order;
    rows = [...rows].sort(
      (a, b) => order.indexOf(String(a[xKey])) - order.indexOf(String(b[xKey])),
    );
  }
  return {
    key: opts.key,
    title: opts.title,
    kind: opts.kind,
    unit: opts.unit,
    x: { key: xKey, label: opts.xLabel },
    series: opts.series,
    rows,
    drill: opts.drillField
      ? {
          dataset: opts.dataset,
          field: opts.drillField,
          ...(x?.bucket === 'month' ? { bucket: 'month' as const } : {}),
        }
      : null,
    suppressed,
  };
}

const byMonth = (field: string): ReportDefinition['groupBy'] => [{ field, bucket: 'month' }];
const def = (
  groupBy: ReportDefinition['groupBy'],
  aggregates: ReportDefinition['aggregates'],
  filters: ReportDefinition['filters'] = [],
  sort: ReportDefinition['sort'] = [],
): ReportDefinition => ({ columns: [], filters, groupBy, aggregates, sort });

// ------------------------------------------------------------------------------ dashboards

const workforce: DashboardDef = {
  id: 'workforce',
  label: 'Workforce',
  description: 'Headcount, joiners and leavers, attrition, departments and tenure.',
  dataset: 'employees',
  build: (c) => {
    const activeAt = (r: ReportRow, d: string) =>
      String(r.dateOfJoining) <= d && (!r.lastWorkingDate || String(r.lastWorkingDate) >= d);
    const dayBefore = new Date(Date.parse(`${c.from}T00:00:00Z`) - 86_400_000)
      .toISOString()
      .slice(0, 10);
    const start = c.rows.filter((r) => activeAt(r, dayBefore)).length;
    const endRows = c.rows.filter((r) => activeAt(r, c.to));
    const joiners = c.rows.filter((r) => r.joinedInPeriod === 'Yes').length;
    const leavers = c.rows.filter((r) => r.leftInPeriod === 'Yes');
    const voluntary = leavers.filter(
      (r) => r.separationType === 'RESIGNATION' || r.separationType === 'RETIREMENT',
    ).length;
    const avg = (start + endRows.length) / 2;
    const months = monthsIn(c.from, c.to);
    const trend: AnalyticsChart = {
      key: 'headcount',
      title: 'Headcount at month end',
      kind: 'line',
      unit: 'count',
      x: { key: 'month', label: 'Month' },
      series: [{ key: 'headcount', label: 'Headcount' }],
      rows: months.map((m) => {
        const end = monthEnd(m) > c.to ? c.to : monthEnd(m);
        return { month: m, headcount: c.rows.filter((r) => activeAt(r, end)).length };
      }),
      drill: null,
      suppressed: 0,
    };
    const flows: AnalyticsChart = {
      key: 'flows',
      title: 'Joiners and leavers by month',
      kind: 'bar',
      unit: 'count',
      x: { key: 'month', label: 'Month' },
      series: [
        { key: 'joiners', label: 'Joiners' },
        { key: 'leavers', label: 'Leavers' },
      ],
      rows: months.map((m) => ({
        month: m,
        joiners: c.rows.filter(
          (r) => r.joinedInPeriod === 'Yes' && String(r.dateOfJoining).startsWith(m),
        ).length,
        leavers: leavers.filter((r) => String(r.lastWorkingDate).startsWith(m)).length,
      })),
      drill: null,
      suppressed: 0,
    };
    const bands = [
      ['Under 1 year', 0, 1],
      ['1–3 years', 1, 3],
      ['3–5 years', 3, 5],
      ['5–10 years', 5, 10],
      ['10+ years', 10, 1000],
    ] as const;
    const tenure: AnalyticsChart = {
      key: 'tenure',
      title: 'Tenure (headcount at period end)',
      kind: 'bar',
      unit: 'count',
      x: { key: 'band', label: 'Tenure' },
      series: [{ key: 'count', label: 'People' }],
      rows: bands.map(([band, lo, hi]) => ({
        band,
        count: endRows.filter((r) => {
          const t = Number(r.tenureYears ?? 0);
          return t >= lo && t < hi;
        }).length,
      })),
      drill: null,
      suppressed: 0,
    };
    const charts: AnalyticsChart[] = [
      trend,
      flows,
      chart(c, {
        key: 'department',
        title: 'Headcount by department (period end)',
        kind: 'bar',
        unit: 'count',
        rows: endRows,
        def: def([{ field: 'department' }], [{ fn: 'count' }], [], [{ key: 'count', dir: 'desc' }]),
        series: [{ key: 'count', label: 'People' }],
        xLabel: 'Department',
        dataset: 'employees',
        drillField: 'department',
      }),
      chart(c, {
        key: 'employmentType',
        title: 'Headcount by employment type',
        kind: 'bar',
        unit: 'count',
        rows: endRows,
        def: def(
          [{ field: 'employmentType' }],
          [{ fn: 'count' }],
          [],
          [{ key: 'count', dir: 'desc' }],
        ),
        series: [{ key: 'count', label: 'People' }],
        xLabel: 'Employment type',
        dataset: 'employees',
        drillField: 'employmentType',
      }),
      chart(c, {
        key: 'separation',
        title: 'Leavers by separation type',
        kind: 'bar',
        unit: 'count',
        def: def(
          [{ field: 'separationType' }],
          [{ fn: 'count' }],
          [{ field: 'leftInPeriod', op: 'eq', value: 'Yes' }],
          [{ key: 'count', dir: 'desc' }],
        ),
        series: [{ key: 'count', label: 'Leavers' }],
        xLabel: 'Separation type',
        dataset: 'employees',
        drillField: 'separationType',
      }),
      tenure,
    ];
    if (can(c.principal, P.EMPLOYEES_PERSONAL_READ))
      charts.push(
        chart(c, {
          key: 'gender',
          title: 'Headcount by gender (period end)',
          kind: 'bar',
          unit: 'count',
          rows: endRows,
          def: def([{ field: 'gender' }], [{ fn: 'count' }]),
          series: [{ key: 'count', label: 'People' }],
          xLabel: 'Gender',
          dataset: 'employees',
          suppress: true,
        }),
      );
    return {
      tiles: [
        tile('headcountEnd', 'Headcount (period end)', endRows.length, 'count'),
        tile('headcountStart', 'Headcount (period start)', start, 'count'),
        tile('joiners', 'Joiners', joiners, 'count'),
        tile('leavers', 'Leavers', leavers.length, 'count', `${String(voluntary)} voluntary`),
        tile(
          'attrition',
          'Attrition',
          avg > 0 ? new Decimal(leavers.length).div(avg).mul(100).toFixed(1) : null,
          'percent',
          'Leavers ÷ average headcount',
        ),
      ],
      charts,
    };
  },
};

const ATTENDANCE_STATUSES = ['PRESENT', 'HALF_DAY', 'ON_LEAVE', 'ABSENT'] as const;

const attendance: DashboardDef = {
  id: 'attendance',
  label: 'Attendance',
  description: 'Present, absent, late and on-leave rates; overtime (up to 92 days).',
  dataset: 'attendance',
  build: (c) => {
    const working = c.rows.filter((r) =>
      (ATTENDANCE_STATUSES as readonly string[]).includes(String(r.status)),
    );
    const count = (s: string) => working.filter((r) => r.status === s).length;
    const attended = working.filter((r) => r.status === 'PRESENT' || r.status === 'HALF_DAY');
    const late = attended.filter((r) => r.late === 'Yes').length;
    const months = monthsIn(c.from, c.to);
    const rateRows = (group: (r: ReportRow) => string, keys: string[]) =>
      keys.map((k) => {
        const g = working.filter((r) => group(r) === k);
        const att = g.filter((r) => r.status === 'PRESENT' || r.status === 'HALF_DAY');
        return {
          k,
          present: num(pct(att.length, g.length)),
          absent: num(pct(g.filter((r) => r.status === 'ABSENT').length, g.length)),
          onLeave: num(pct(g.filter((r) => r.status === 'ON_LEAVE').length, g.length)),
          late: num(pct(att.filter((r) => r.late === 'Yes').length, att.length)),
        };
      });
    const series = [
      { key: 'present', label: 'Present %' },
      { key: 'absent', label: 'Absent %' },
      { key: 'onLeave', label: 'On leave %' },
      { key: 'late', label: 'Late %' },
    ];
    const departments = [...new Set(working.map((r) => String(r.department ?? '(none)')))].sort();
    return {
      tiles: [
        tile(
          'present',
          'Present rate',
          pct(attended.length, working.length),
          'percent',
          'Of working days',
        ),
        tile('absent', 'Absent rate', pct(count('ABSENT'), working.length), 'percent'),
        tile('onLeave', 'On-leave rate', pct(count('ON_LEAVE'), working.length), 'percent'),
        tile('late', 'Late arrivals', pct(late, attended.length), 'percent', 'Of days attended'),
        tile('overtime', 'Overtime', sum(c.rows, 'overtimeHours').toFixed(1), 'hours'),
      ],
      charts: [
        {
          key: 'monthly',
          title: 'Rates by month',
          kind: 'line',
          unit: 'percent',
          x: { key: 'month', label: 'Month' },
          series,
          rows: rateRows((r) => String(r.date).slice(0, 7), months).map(({ k, ...v }) => ({
            month: k,
            ...v,
          })),
          drill: { dataset: 'attendance', field: 'date', bucket: 'month' },
          suppressed: 0,
        },
        {
          key: 'department',
          title: 'Rates by department',
          kind: 'bar',
          unit: 'percent',
          x: { key: 'department', label: 'Department' },
          series,
          rows: rateRows((r) => String(r.department ?? '(none)'), departments).map(
            ({ k, ...v }) => ({ department: k, ...v }),
          ),
          drill: { dataset: 'attendance', field: 'department' },
          suppressed: 0,
        },
        chart(c, {
          key: 'overtime',
          title: 'Overtime hours by department',
          kind: 'bar',
          unit: 'hours',
          def: def(
            [{ field: 'department' }],
            [{ fn: 'sum', field: 'overtimeHours' }],
            [],
            [{ key: 'sum_overtimeHours', dir: 'desc' }],
          ),
          series: [{ key: 'sum_overtimeHours', label: 'Overtime hours' }],
          xLabel: 'Department',
          dataset: 'attendance',
          drillField: 'department',
        }),
      ],
    };
  },
};

const leave: DashboardDef = {
  id: 'leave',
  label: 'Leave',
  description: 'Days by type, month and department; approval turnaround.',
  dataset: 'leave',
  build: (c) => {
    const approved = c.rows.filter((r) => r.status === 'APPROVED');
    const decided = c.rows.map((r) => num(r.turnaroundDays)).filter((x): x is number => x !== null);
    const approvedOnly = [{ field: 'status', op: 'eq' as const, value: 'APPROVED' }];
    return {
      tiles: [
        tile('days', 'Approved leave days', sum(approved, 'days').toFixed(1), 'days'),
        tile('requests', 'Requests', c.rows.length, 'count'),
        tile('pending', 'Pending', c.rows.filter((r) => r.status === 'PENDING').length, 'count'),
        tile('turnaround', 'Median decision time', median(decided), 'days'),
      ],
      charts: [
        chart(c, {
          key: 'type',
          title: 'Approved days by leave type',
          kind: 'bar',
          unit: 'days',
          def: def([{ field: 'leaveType' }], [{ fn: 'sum', field: 'days' }], approvedOnly, [
            { key: 'sum_days', dir: 'desc' },
          ]),
          series: [{ key: 'sum_days', label: 'Days' }],
          xLabel: 'Leave type',
          dataset: 'leave',
          drillField: 'leaveType',
        }),
        chart(c, {
          key: 'month',
          title: 'Approved days by month (start date)',
          kind: 'bar',
          unit: 'days',
          def: def(byMonth('startDate'), [{ fn: 'sum', field: 'days' }], approvedOnly, [
            { key: 'startDate__month', dir: 'asc' },
          ]),
          series: [{ key: 'sum_days', label: 'Days' }],
          xLabel: 'Month',
          dataset: 'leave',
          drillField: 'startDate',
        }),
        chart(c, {
          key: 'department',
          title: 'Approved days by department',
          kind: 'bar',
          unit: 'days',
          def: def([{ field: 'department' }], [{ fn: 'sum', field: 'days' }], approvedOnly, [
            { key: 'sum_days', dir: 'desc' },
          ]),
          series: [{ key: 'sum_days', label: 'Days' }],
          xLabel: 'Department',
          dataset: 'leave',
          drillField: 'department',
        }),
        chart(c, {
          key: 'turnaround',
          title: 'Average decision time by month (days)',
          kind: 'line',
          unit: 'days',
          def: def(
            byMonth('requestedOn'),
            [{ fn: 'avg', field: 'turnaroundDays' }],
            [{ field: 'decidedOn', op: 'notEmpty' }],
            [{ key: 'requestedOn__month', dir: 'asc' }],
          ),
          series: [{ key: 'avg_turnaroundDays', label: 'Days' }],
          xLabel: 'Month',
          dataset: 'leave',
          drillField: 'requestedOn',
        }),
      ],
    };
  },
};

const PAY = [
  { key: 'sum_gross', label: 'Gross' },
  { key: 'sum_deductions', label: 'Deductions' },
  { key: 'sum_netPay', label: 'Net pay' },
  { key: 'sum_employerCost', label: 'Employer cost' },
];

const payroll: DashboardDef = {
  id: 'payroll',
  label: 'Payroll',
  description: 'Gross, deductions, net and employer cost by month; variance; cost by department.',
  dataset: 'payroll',
  build: (c) => {
    const monthly = chart(c, {
      key: 'monthly',
      title: 'Pay by month (finalised runs)',
      kind: 'line',
      unit: 'money',
      def: def(
        byMonth('payMonth'),
        PAY.map((p) => ({ fn: 'sum' as const, field: p.key.slice(4) })),
        [],
        [{ key: 'payMonth__month', dir: 'asc' }],
      ),
      series: PAY,
      xLabel: 'Month',
      dataset: 'payroll',
      drillField: 'payMonth',
    });
    const months = runReport(
      c.fields,
      c.rows,
      def(
        byMonth('payMonth'),
        [{ fn: 'sum', field: 'gross' }],
        [],
        [{ key: 'payMonth__month', dir: 'asc' }],
      ),
    ).rows;
    const variance = months.map((m, i) => {
      const prev = i > 0 ? months[i - 1]?.sum_gross : null;
      return {
        month: String(m.payMonth__month),
        change:
          prev !== null && prev !== undefined && Number(prev) !== 0
            ? Number(
                new Decimal(String(m.sum_gross))
                  .minus(String(prev))
                  .div(String(prev))
                  .mul(100)
                  .toFixed(1),
              )
            : null,
      };
    });
    const last = variance[variance.length - 1]?.change ?? null;
    return {
      tiles: [
        tile('gross', 'Gross pay', sum(c.rows, 'gross').toFixed(2), 'money'),
        tile('deductions', 'Deductions', sum(c.rows, 'deductions').toFixed(2), 'money'),
        tile('net', 'Net pay', sum(c.rows, 'netPay').toFixed(2), 'money'),
        tile('cost', 'Employer cost', sum(c.rows, 'employerCost').toFixed(2), 'money'),
        tile(
          'variance',
          'Gross change, last month',
          last === null ? null : last.toFixed(1),
          'percent',
          'Against the month before',
        ),
      ],
      charts: [
        monthly,
        {
          key: 'variance',
          title: 'Gross pay change month over month',
          kind: 'bar',
          unit: 'percent',
          x: { key: 'month', label: 'Month' },
          series: [{ key: 'change', label: 'Change %' }],
          rows: variance,
          drill: null,
          suppressed: 0,
        },
        chart(c, {
          key: 'department',
          title: 'Employer cost by department',
          kind: 'bar',
          unit: 'money',
          def: def(
            [{ field: 'department' }],
            [{ fn: 'sum', field: 'employerCost' }],
            [],
            [{ key: 'sum_employerCost', dir: 'desc' }],
          ),
          series: [{ key: 'sum_employerCost', label: 'Employer cost' }],
          xLabel: 'Department',
          dataset: 'payroll',
          drillField: 'department',
          suppress: true,
        }),
      ],
    };
  },
};

const STAGE_ORDER = [
  'APPLIED',
  'SCREENING',
  'ASSESSMENT',
  'INTERVIEW',
  'OFFER',
  'HIRED',
  'REJECTED',
  'WITHDRAWN',
] as const;

const recruitment: DashboardDef = {
  id: 'recruitment',
  label: 'Recruitment',
  description: 'Funnel by stage, time to hire, sources and open positions.',
  dataset: 'recruitment',
  build: (c) => {
    const hired = c.rows.filter((r) => r.stage === 'HIRED');
    const days = hired.map((r) => num(r.daysToHire)).filter((x): x is number => x !== null);
    return {
      tiles: [
        tile('applications', 'Applications', c.rows.length, 'count'),
        tile('hired', 'Hired', hired.length, 'count'),
        tile('hireRate', 'Hire rate', pct(hired.length, c.rows.length), 'percent'),
        tile('timeToHire', 'Median time to hire', median(days), 'days'),
        tile(
          'open',
          'Open positions',
          c.extra.openPositions ?? null,
          'count',
          'Published openings now',
        ),
      ],
      charts: [
        chart(c, {
          key: 'funnel',
          title: 'Applications by current stage',
          kind: 'bar',
          unit: 'count',
          def: def([{ field: 'stage' }], [{ fn: 'count' }]),
          series: [{ key: 'count', label: 'Applications' }],
          xLabel: 'Stage',
          dataset: 'recruitment',
          drillField: 'stage',
          order: STAGE_ORDER,
        }),
        {
          key: 'source',
          title: 'Applications and hires by source',
          kind: 'bar',
          unit: 'count',
          x: { key: 'source', label: 'Source' },
          series: [
            { key: 'applications', label: 'Applications' },
            { key: 'hired', label: 'Hired' },
          ],
          rows: [...new Set(c.rows.map((r) => String(r.source)))].sort().map((s) => ({
            source: s,
            applications: c.rows.filter((r) => r.source === s).length,
            hired: hired.filter((r) => r.source === s).length,
          })),
          drill: { dataset: 'recruitment', field: 'source' },
          suppressed: 0,
        },
        chart(c, {
          key: 'month',
          title: 'Applications by month',
          kind: 'bar',
          unit: 'count',
          def: def(
            byMonth('appliedOn'),
            [{ fn: 'count' }],
            [],
            [{ key: 'appliedOn__month', dir: 'asc' }],
          ),
          series: [{ key: 'count', label: 'Applications' }],
          xLabel: 'Month',
          dataset: 'recruitment',
          drillField: 'appliedOn',
        }),
      ],
    };
  },
};

const expenses: DashboardDef = {
  id: 'expenses',
  label: 'Expenses',
  description: 'Spend by category and month; approval rate.',
  dataset: 'expenses',
  build: (c) => {
    const ok = c.rows.filter(
      (r) => r.claimStatus === 'FINANCE_APPROVED' || r.claimStatus === 'REIMBURSED',
    );
    const rejected = c.rows.filter((r) => r.claimStatus === 'REJECTED');
    return {
      tiles: [
        tile('claimed', 'Claimed', sum(c.rows, 'amount').toFixed(2), 'money'),
        tile('approved', 'Approved', sum(ok, 'approvedAmount').toFixed(2), 'money'),
        tile(
          'approvalRate',
          'Approval rate',
          pct(ok.length, ok.length + rejected.length),
          'percent',
          'Decided items',
        ),
        tile('items', 'Items', c.rows.length, 'count'),
      ],
      charts: [
        chart(c, {
          key: 'category',
          title: 'Spend by category',
          kind: 'bar',
          unit: 'money',
          def: def(
            [{ field: 'category' }],
            [{ fn: 'sum', field: 'amount' }],
            [],
            [{ key: 'sum_amount', dir: 'desc' }],
          ),
          series: [{ key: 'sum_amount', label: 'Claimed' }],
          xLabel: 'Category',
          dataset: 'expenses',
          drillField: 'category',
        }),
        chart(c, {
          key: 'month',
          title: 'Spend by month',
          kind: 'bar',
          unit: 'money',
          def: def(
            byMonth('date'),
            [{ fn: 'sum', field: 'amount' }],
            [],
            [{ key: 'date__month', dir: 'asc' }],
          ),
          series: [{ key: 'sum_amount', label: 'Claimed' }],
          xLabel: 'Month',
          dataset: 'expenses',
          drillField: 'date',
        }),
      ],
    };
  },
};

const helpdesk: DashboardDef = {
  id: 'helpdesk',
  label: 'Helpdesk',
  description: 'Volume, SLA breach rate and resolution time by category.',
  dataset: 'helpdesk',
  build: (c) => {
    const withSla = c.rows.filter((r) => r.slaBreached !== null);
    const breached = withSla.filter((r) => r.slaBreached === 'Yes').length;
    const resolution = c.rows
      .map((r) => num(r.resolutionHours))
      .filter((x): x is number => x !== null);
    const categories = [...new Set(c.rows.map((r) => String(r.category)))].sort();
    return {
      tiles: [
        tile('volume', 'Tickets raised', c.rows.length, 'count'),
        tile('resolved', 'Resolved', resolution.length, 'count'),
        tile('breach', 'SLA breach rate', pct(breached, withSla.length), 'percent'),
        tile('resolution', 'Median resolution time', median(resolution), 'hours'),
      ],
      charts: [
        chart(c, {
          key: 'month',
          title: 'Tickets by month',
          kind: 'bar',
          unit: 'count',
          def: def(
            byMonth('raisedOn'),
            [{ fn: 'count' }],
            [],
            [{ key: 'raisedOn__month', dir: 'asc' }],
          ),
          series: [{ key: 'count', label: 'Tickets' }],
          xLabel: 'Month',
          dataset: 'helpdesk',
          drillField: 'raisedOn',
        }),
        chart(c, {
          key: 'resolution',
          title: 'Average resolution time by category (hours)',
          kind: 'bar',
          unit: 'hours',
          def: def(
            [{ field: 'category' }],
            [{ fn: 'avg', field: 'resolutionHours' }],
            [],
            [{ key: 'avg_resolutionHours', dir: 'desc' }],
          ),
          series: [{ key: 'avg_resolutionHours', label: 'Hours' }],
          xLabel: 'Category',
          dataset: 'helpdesk',
          drillField: 'category',
        }),
        {
          key: 'breach',
          title: 'SLA breach rate by category',
          kind: 'bar',
          unit: 'percent',
          x: { key: 'category', label: 'Category' },
          series: [{ key: 'breach', label: 'Breached %' }],
          rows: categories.map((k) => {
            const g = withSla.filter((r) => r.category === k);
            return {
              category: k,
              breach: num(pct(g.filter((r) => r.slaBreached === 'Yes').length, g.length)),
            };
          }),
          drill: { dataset: 'helpdesk', field: 'category' },
          suppressed: 0,
        },
      ],
    };
  },
};

const learning: DashboardDef = {
  id: 'learning',
  label: 'Learning',
  description: 'Enrollments, completion rate and overdue assignments.',
  dataset: 'learning',
  build: (c) => {
    const done = c.rows.filter((r) => r.status === 'COMPLETED');
    const active = c.rows.filter((r) => r.status !== 'WITHDRAWN');
    const overdue = c.rows.filter(
      (r) => r.overdue === 'Yes' && (r.status === 'ENROLLED' || r.status === 'IN_PROGRESS'),
    ).length;
    const courses = [...new Set(c.rows.map((r) => String(r.course)))];
    return {
      tiles: [
        tile('enrollments', 'Enrollments', c.rows.length, 'count'),
        tile('completed', 'Completed', done.length, 'count'),
        tile('completion', 'Completion rate', pct(done.length, active.length), 'percent'),
        tile('overdue', 'Overdue now', overdue, 'count'),
      ],
      charts: [
        {
          key: 'course',
          title: 'Enrollments and completions by course',
          kind: 'bar',
          unit: 'count',
          x: { key: 'course', label: 'Course' },
          series: [
            { key: 'enrolled', label: 'Enrolled' },
            { key: 'completed', label: 'Completed' },
          ],
          rows: courses
            .map((k) => ({
              course: k,
              enrolled: c.rows.filter((r) => r.course === k).length,
              completed: done.filter((r) => r.course === k).length,
            }))
            .sort((a, b) => b.enrolled - a.enrolled)
            .slice(0, 20),
          drill: { dataset: 'learning', field: 'course' },
          suppressed: 0,
        },
        chart(c, {
          key: 'month',
          title: 'Enrollments by month',
          kind: 'bar',
          unit: 'count',
          def: def(
            byMonth('enrolledOn'),
            [{ fn: 'count' }],
            [],
            [{ key: 'enrolledOn__month', dir: 'asc' }],
          ),
          series: [{ key: 'count', label: 'Enrollments' }],
          xLabel: 'Month',
          dataset: 'learning',
          drillField: 'enrolledOn',
        }),
        chart(c, {
          key: 'status',
          title: 'Enrollments by status',
          kind: 'bar',
          unit: 'count',
          def: def([{ field: 'status' }], [{ fn: 'count' }]),
          series: [{ key: 'count', label: 'Enrollments' }],
          xLabel: 'Status',
          dataset: 'learning',
          drillField: 'status',
          order: ['ENROLLED', 'IN_PROGRESS', 'COMPLETED', 'WITHDRAWN'],
        }),
      ],
    };
  },
};

export const DASHBOARDS: Record<AnalyticsDashboardId, DashboardDef> = {
  workforce,
  attendance,
  leave,
  payroll,
  recruitment,
  expenses,
  helpdesk,
  learning,
};

/** Datasets without people behind every row: placement filters apply differently. */
const NOT_PEOPLE = new Set<ReportDatasetId>(['recruitment']);

/**
 * Analytics dashboards (ADR-022). Each needs `analytics.dashboard.read` and its dataset's module
 * permission; a scoped analytics grant narrows the people behind the figures to that scope.
 */
@Injectable()
export class AnalyticsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly runner: ReportRunner,
    private readonly tasks: AiTaskService,
  ) {}

  private usable(principal: AuthPrincipal, d: DashboardDef): boolean {
    const ds: Dataset = DATASETS[d.dataset];
    if (!canUseDataset(principal, ds)) return false;
    // Datasets not about people need an organization-wide analytics grant.
    return NOT_PEOPLE.has(d.dataset)
      ? hasOrganizationWide(principal, P.ANALYTICS_DASHBOARD_READ)
      : (principal.grants.get(P.ANALYTICS_DASHBOARD_READ)?.length ?? 0) > 0;
  }

  list(principal: AuthPrincipal): AnalyticsDashboardInfo[] {
    return Object.values(DASHBOARDS)
      .filter((d) => this.usable(principal, d))
      .map((d) => ({
        id: d.id,
        label: d.label,
        description: d.description,
        maxRangeDays: DATASETS[d.dataset].maxRangeDays,
      }));
  }

  async dashboard(
    principal: AuthPrincipal,
    id: AnalyticsDashboardId,
    q: Query,
  ): Promise<AnalyticsDashboardResult> {
    const d = DASHBOARDS[id];
    if (!this.usable(principal, d)) throw AppException.notFound('Dashboard');
    const ds = DATASETS[d.dataset];
    if (ds.maxRangeDays && rangeDays(q.from, q.to) > ds.maxRangeDays)
      throw AppException.badRequest(
        `The ${d.label} dashboard covers at most ${String(ds.maxRangeDays)} days`,
        'to',
      );
    const scope = employeeScopeWhere(principal, P.ANALYTICS_DASHBOARD_READ, q.to);
    if (scope === null) throw AppException.notFound('Dashboard');
    const placement = {
      ...(q.companyId ? { companyId: q.companyId } : {}),
      ...(q.departmentId ? { departmentId: q.departmentId } : {}),
      ...(q.branchId ? { branchId: q.branchId } : {}),
    };
    const hasPlacement = Object.keys(placement).length > 0;
    const employeeWhere: Prisma.EmployeeWhereInput = {
      AND: [
        scope,
        hasPlacement
          ? { employmentRecords: { some: { AND: [inForceWhere(q.to), placement] } } }
          : {},
      ],
    };
    const { rows } = await this.runner.load(principal, ds, q.from, q.to, {
      employeeWhere,
      ...(hasPlacement ? { placement } : {}),
    });
    const extra: BuildContext['extra'] = {};
    if (id === 'recruitment')
      extra.openPositions = await this.prisma.withTenant((tx) =>
        tx.jobOpening.count({ where: { status: 'PUBLISHED', ...placement } }),
      );
    const built = d.build({
      rows,
      fields: ds.fields(principal),
      from: q.from,
      to: q.to,
      principal,
      extra,
    });
    return {
      id,
      label: d.label,
      from: q.from,
      to: q.to,
      minGroup: MIN_GROUP,
      ...built,
      scoped:
        !hasOrganizationWide(principal, P.ANALYTICS_DASHBOARD_READ) ||
        (ds.scoped && !hasOrganizationWide(principal, ds.permission)),
    };
  }

  /** AI summary over the dashboard's aggregates only (tiles and chart rows), never people rows. */
  async summary(
    principal: AuthPrincipal,
    id: AnalyticsDashboardId,
    q: Query,
  ): Promise<AiSuggestion<AnalyticsSummary>> {
    await this.tasks.ensureAvailable(principal, TASKS.analyticsSummary);
    const r = await this.dashboard(principal, id, q);
    const payload = {
      dashboard: r.label,
      from: r.from,
      to: r.to,
      minGroup: r.minGroup,
      tiles: r.tiles.map((t) => ({ label: t.label, value: t.value, unit: t.unit })),
      charts: r.charts.map((c) => ({
        title: c.title,
        ...(c.suppressed
          ? { note: `null values are hidden groups smaller than ${String(r.minGroup)}` }
          : {}),
        rows: c.rows.slice(0, 40),
      })),
    };
    return this.tasks.run(principal, TASKS.analyticsSummary, [
      { type: 'text', text: wrapUntrusted('dashboard figures', JSON.stringify(payload, null, 2)) },
    ]);
  }
}
