import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { fail, ok, routeFetch } from '@/test/http';
import { Providers } from '@/test/wrapper';
import { TimesheetScreen } from './timesheet-screen';
import { addDays, mondayOf } from './week';

const PROJECT = '0195f1d2-0000-7000-8000-0000000000f1';
const me = { id: 'e1', employeeCode: 'E1', displayName: 'Asha Rao' };
const sheet = (weekStart: string, over: object = {}) => ({
  id: 'ts1',
  employee: me,
  weekStart,
  status: 'DRAFT',
  totalHours: '0',
  billableHours: '0',
  submittedAt: null,
  approver: { id: 'e9', employeeCode: 'E9', displayName: 'Vikram Shah' },
  decisionNote: null,
  entries: [],
  can: { edit: true, submit: true, decide: false },
  ...over,
});
const project = {
  id: PROJECT,
  code: 'APOLLO',
  name: 'Apollo',
  status: 'ACTIVE',
  myRole: 'MEMBER',
};

afterEach(() => {
  jest.restoreAllMocks();
});

test('weeks start on Monday', () => {
  expect(mondayOf('2026-12-25')).toBe('2026-12-21');
  expect(mondayOf('2026-12-21')).toBe('2026-12-21');
  expect(mondayOf('2026-12-27')).toBe('2026-12-21');
  expect(addDays('2026-12-28', 7)).toBe('2027-01-04');
});

test('logs hours to my project and sends the week for approval', async () => {
  const http = routeFetch({
    'GET /me/timesheet': (c) => ok(sheet(c.query.date ?? '')),
    'GET /projects': ok([project]),
    'PUT /me/timesheet': (c) => ok(sheet((c.body as { weekStart: string }).weekStart)),
    'POST /timesheets/ts1/submit': ok({ id: 'ts1' }),
  });
  await render(<TimesheetScreen />, { wrapper: Providers });
  expect(http.calls.find((c) => c.path === '/projects')?.query).toEqual({ mine: 'true' });

  await fireEvent.press(await screen.findByRole('button', { name: 'Add entry' }));
  // Only one open project: chosen already.
  expect(screen.getByRole('radio', { name: 'Apollo' })).toBeChecked();
  await fireEvent.changeText(screen.getByLabelText('Hours'), '7.5');
  await fireEvent.changeText(screen.getByLabelText('Note'), 'Sprint planning');
  await fireEvent.press(screen.getByRole('button', { name: 'Submit for approval' }));

  await waitFor(() => {
    expect(http.find('POST', '/timesheets/ts1/submit')).toHaveLength(1);
  });
  const put = http.find('PUT', '/me/timesheet')[0]?.body as {
    weekStart: string;
    entries: object[];
  };
  expect(put.weekStart).toBe(mondayOf(new Date().toISOString().slice(0, 10)).slice(0, 10));
  expect(put.entries).toEqual([
    expect.objectContaining({
      projectId: PROJECT,
      hours: '7.5',
      billable: true,
      note: 'Sprint planning',
    }),
  ]);
});

test('checks hours before saving and shows what the server says', async () => {
  const http = routeFetch({
    'GET /me/timesheet': (c) => ok(sheet(c.query.date ?? '')),
    'GET /projects': ok([project]),
    'PUT /me/timesheet': fail(409, 'This week is locked'),
  });
  await render(<TimesheetScreen />, { wrapper: Providers });
  await fireEvent.press(await screen.findByRole('button', { name: 'Add entry' }));
  await fireEvent.changeText(screen.getByLabelText('Hours'), '0.1');
  await fireEvent.press(screen.getByRole('button', { name: 'Save draft' }));
  expect(await screen.findByText(/quarter hour|0\.25|at least/i)).toBeOnTheScreen();
  expect(http.find('PUT', '/me/timesheet')).toHaveLength(0);

  await fireEvent.changeText(screen.getByLabelText('Hours'), '8');
  await fireEvent.press(screen.getByRole('button', { name: 'Save draft' }));
  expect(await screen.findByText('This week is locked')).toBeOnTheScreen();
});
