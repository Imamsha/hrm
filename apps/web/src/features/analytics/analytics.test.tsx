import type {
  AnalyticsDashboardInfo,
  AnalyticsDashboardResult,
  ReportDatasetInfo,
  ReportResultDto,
  SavedReportItem,
} from '@hrm/shared-types';
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Call, ok, renderAt, signInAs, signOutForTest, stubFetch } from '@/test/utils';

// The analytics route (with the chart library) is loaded lazily; the first render can be slow.
const SLOW = { timeout: 20_000 };

afterEach(() => {
  vi.unstubAllGlobals();
  signOutForTest();
});

const aiOff = {
  provider: 'disabled',
  model: null,
  embeddings: false,
  organizationEnabled: false,
  canUse: false,
  canManage: false,
  dailyMessageLimit: 0,
  messagesToday: 0,
};
const emptyPage = { pagination: { page: 1, pageSize: 100, total: 0, totalPages: 1 } };

const dashboards: AnalyticsDashboardInfo[] = [
  { id: 'workforce', label: 'Workforce', description: 'Headcount', maxRangeDays: null },
  { id: 'attendance', label: 'Attendance', description: 'Days', maxRangeDays: 92 },
];

const workforce: AnalyticsDashboardResult = {
  id: 'workforce',
  label: 'Workforce',
  from: '2026-01-01',
  to: '2026-12-16',
  minGroup: 5,
  scoped: true,
  tiles: [
    { key: 'headcount', label: 'Headcount', value: '42', unit: 'count' },
    { key: 'attrition', label: 'Attrition', value: '7.32', unit: 'percent' },
  ],
  charts: [
    {
      key: 'byDepartment',
      title: 'Headcount by department',
      kind: 'bar',
      unit: 'count',
      x: { key: 'department', label: 'Department' },
      series: [{ key: 'count', label: 'People' }],
      rows: [
        { department: 'Engineering', count: 30 },
        { department: 'Sales', count: 12 },
      ],
      drill: { dataset: 'employees', field: 'department' },
      suppressed: 0,
    },
    {
      key: 'byGender',
      title: 'Headcount by gender',
      kind: 'bar',
      unit: 'count',
      x: { key: 'gender', label: 'Gender' },
      series: [{ key: 'count', label: 'People' }],
      rows: [{ gender: 'FEMALE', count: null }],
      drill: null,
      suppressed: 1,
    },
  ],
};

const employees: ReportDatasetInfo = {
  id: 'employees',
  label: 'Employees',
  description: 'People and their placement.',
  periodLabel: 'Active during',
  maxRangeDays: null,
  fields: [
    { key: 'employeeNumber', label: 'Employee number', type: 'text' },
    { key: 'employeeName', label: 'Name', type: 'text' },
    { key: 'department', label: 'Department', type: 'text' },
  ],
};

const result: ReportResultDto = {
  columns: [
    { key: 'employeeNumber', label: 'Employee number', type: 'text' },
    { key: 'employeeName', label: 'Name', type: 'text' },
  ],
  rows: [{ employeeNumber: 'E-001', employeeName: 'Ravi Kumar' }],
  totalRows: 1,
  truncated: false,
  grouped: false,
};

function analyticsApi(c: Call) {
  if (c.url.includes('/ai/status')) return ok(aiOff);
  if (c.url.includes('/analytics/dashboards/workforce')) return ok(workforce);
  if (/\/analytics\/dashboards(\?|$)/.test(c.url)) return ok(dashboards);
  if (c.url.includes('/reports/datasets')) return ok([employees]);
  if (c.method === 'POST' && c.url.includes('/run')) return ok(result);
  return ok([], emptyPage);
}

describe('analytics dashboards', { timeout: 60_000 }, () => {
  it('shows tiles, scoped note, hidden groups and a table view of each chart', async () => {
    signInAs(['analytics.dashboard.read']);
    const user = userEvent.setup();
    const calls = stubFetch(analyticsApi);
    renderAt('/analytics');
    expect(await screen.findByText('Headcount', {}, SLOW)).toBeInTheDocument();
    expect(screen.getByText('42')).toBeInTheDocument();
    expect(screen.getByText(/only the people within your access/)).toBeInTheDocument();
    expect(screen.getByText('1 group(s) hidden: fewer than 5 people.')).toBeInTheDocument();
    // Charts are images for screen readers, with the figures one click away.
    expect(screen.getByRole('img', { name: /Headcount by department chart/ })).toBeInTheDocument();
    const gender = screen.getByText('Headcount by gender').closest('.viz-root') as HTMLElement;
    await user.click(within(gender).getByRole('button', { name: 'Table' }));
    expect(within(gender).getByText('Hidden')).toBeInTheDocument();
    // The dashboard request carries the period; the default is the year to date.
    const get = calls.find((c) => c.url.includes('/analytics/dashboards/workforce'));
    expect(get?.url).toMatch(/from=\d{4}-01-01/);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Dashboards' })).toBeInTheDocument();
  });

  it('drills from a chart category into the report builder with a filter', async () => {
    signInAs(['analytics.dashboard.read', 'reports.report.manage', 'reports.report.read']);
    const user = userEvent.setup();
    stubFetch(analyticsApi);
    const { router } = renderAt('/analytics');
    const dept = (await screen.findByText('Headcount by department', {}, SLOW)).closest(
      '.viz-root',
    ) as HTMLElement;
    await user.click(within(dept).getByRole('button', { name: 'Table' }));
    await user.click(within(dept).getByRole('button', { name: 'Engineering' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/reports/new');
    }, SLOW);
    const q = new URLSearchParams(router.state.location.search);
    expect(q.get('dataset')).toBe('employees');
    expect(q.get('field')).toBe('department');
    expect(q.get('value')).toBe('Engineering');
    expect(await screen.findByDisplayValue('Engineering', {}, SLOW)).toBeInTheDocument();
  });

  it('is not in the menu without the permission', async () => {
    signInAs(['employees.self.access']);
    stubFetch(analyticsApi);
    renderAt('/overview');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(within(nav).queryByRole('link', { name: 'Dashboards' })).not.toBeInTheDocument();
  });
});

describe('report builder', { timeout: 60_000 }, () => {
  it('runs an ad-hoc report with the chosen columns and shows the rows', async () => {
    signInAs(['reports.report.read', 'reports.report.manage']);
    const user = userEvent.setup();
    const calls = stubFetch(analyticsApi);
    renderAt('/reports/new?dataset=employees&from=2026-01-01&to=2026-12-16');
    const dept = await screen.findByRole('checkbox', { name: 'Department' }, SLOW);
    expect(dept).toBeChecked();
    await user.click(dept);
    await user.click(screen.getByRole('button', { name: 'Run' }));
    expect(await screen.findByText('Ravi Kumar')).toBeInTheDocument();
    expect(screen.getByText('1 row')).toBeInTheDocument();
    const run = calls.find((c) => c.method === 'POST' && c.url.includes('/reports/run'));
    expect(run?.body).toMatchObject({
      dataset: 'employees',
      from: '2026-01-01',
      to: '2026-12-16',
      definition: { columns: ['employeeNumber', 'employeeName'] },
    });
  });

  it('lets a viewer of a shared report run it but not change it', async () => {
    signInAs(['reports.report.read']);
    const user = userEvent.setup();
    const saved: SavedReportItem = {
      id: 'r-1',
      kind: 'REGISTER',
      name: 'Register of employees',
      description: null,
      dataset: 'employees',
      definition: {
        columns: ['employeeNumber', 'employeeName'],
        filters: [],
        groupBy: [],
        aggregates: [],
        sort: [],
      },
      chart: null,
      sourceReference: 'State rules, Form XIII',
      titleBlock: null,
      owner: { membershipId: 'm-9', name: 'HR Admin' },
      sharedWithRoles: [{ id: 'r-mgr', name: 'Manager' }],
      canManage: false,
      schedules: 0,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    };
    const calls = stubFetch((c) =>
      c.method === 'GET' && c.url.includes('/reports/saved/r-1') ? ok(saved) : analyticsApi(c),
    );
    renderAt('/reports/r-1');
    expect(await screen.findByText(/source: State rules, Form XIII/, {}, SLOW)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Save/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Share' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Run' }));
    expect(await screen.findByText('Ravi Kumar')).toBeInTheDocument();
    const run = calls.find((c) => c.method === 'POST');
    expect(run?.url).toContain('/reports/saved/r-1/run');
    expect(run?.body).not.toHaveProperty('definition');
  });
});
