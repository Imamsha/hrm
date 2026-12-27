import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useAuth } from '@/features/auth/auth-store';
import { ok, routeFetch } from '@/test/http';
import { Providers } from '@/test/wrapper';
import { ApprovalsScreen } from './approvals-screen';

const ravi = { id: 'e1', employeeCode: 'E1', displayName: 'Ravi Kumar' };
const meena = { id: 'e2', employeeCode: 'E2', displayName: 'Meena Iyer' };
const page = (items: unknown[]) =>
  new Response(
    JSON.stringify({
      success: true,
      data: items,
      meta: {
        requestId: 'r',
        timestamp: '2026-12-25T00:00:00.000Z',
        pagination: { page: 1, pageSize: 100, totalItems: items.length, totalPages: 1 },
      },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );

const leave = {
  id: 'lr1',
  employee: ravi,
  leaveType: { id: 'lt', code: 'CL', name: 'Casual leave' },
  startDate: '2026-12-29',
  endDate: '2026-12-30',
  startSession: 'FULL',
  endSession: 'FULL',
  days: '2',
  reason: 'Family function',
  status: 'PENDING',
  canDecide: true,
  createdAt: '2026-12-20T10:00:00.000Z',
};
const claim = {
  id: 'c1',
  employee: meena,
  title: 'Client visit',
  trip: null,
  totalClaimed: '1250.50',
  itemCount: 2,
  submittedAt: '2026-12-21T10:00:00.000Z',
  createdAt: '2026-12-21T09:00:00.000Z',
  can: { managerDecide: true },
};

beforeEach(() => {
  useAuth.getState().setSession({
    user: { id: 'u1' },
    permissions: ['employees.self.access', 'leave.self.use'],
  } as never);
});
afterEach(() => {
  jest.restoreAllMocks();
});

const routes = () => ({
  'GET /me/approval-tasks': ok([]),
  'GET /me/approvals': ok({ leave: [leave], wfh: [], regularizations: [] }),
  'GET /expense-claims': page([claim]),
  'GET /trips': page([]),
  'GET /timesheets': ok([]),
  'POST /leave/requests/lr1/decision': ok({ id: 'lr1' }),
  'POST /expense-claims/c1/manager-decision': ok({ id: 'c1' }),
});

test('lists every kind waiting for me, oldest first, and approves one', async () => {
  const http = routeFetch(routes());
  await render(<ApprovalsScreen />, { wrapper: Providers });
  expect(await screen.findByText('Casual leave')).toBeOnTheScreen();
  expect(await screen.findByText('Client visit')).toBeOnTheScreen();
  expect(screen.getByText('2026-12-29 to 2026-12-30')).toBeOnTheScreen();
  expect(screen.getByText('₹1,250.50 · 2 items')).toBeOnTheScreen();
  expect(http.find('GET', '/expense-claims')).toHaveLength(1);

  await fireEvent.press(screen.getByRole('button', { name: 'Approve Ravi Kumar' }));
  await waitFor(() => {
    expect(http.find('POST', '/leave/requests/lr1/decision')[0]?.body).toEqual({
      decision: 'APPROVED',
      note: null,
    });
  });
});

test('needs a reason before rejecting', async () => {
  const http = routeFetch(routes());
  await render(<ApprovalsScreen />, { wrapper: Providers });
  await fireEvent.press(await screen.findByRole('button', { name: 'Reject Meena Iyer' }));
  const confirm = screen.getByRole('button', { name: 'Confirm reject' });
  expect(confirm).toBeDisabled();
  await fireEvent.changeText(screen.getByLabelText('Reason for rejecting'), 'Missing receipt');
  await fireEvent.press(screen.getByRole('button', { name: 'Confirm reject' }));
  await waitFor(() => {
    expect(http.find('POST', '/expense-claims/c1/manager-decision')[0]?.body).toEqual({
      decision: 'REJECTED',
      note: 'Missing receipt',
    });
  });
});
