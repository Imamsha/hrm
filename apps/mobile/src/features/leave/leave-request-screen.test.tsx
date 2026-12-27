import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { fail, ok, routeFetch } from '@/test/http';
import { Providers } from '@/test/wrapper';
import { LeaveRequestScreen } from './leave-request-screen';

const mockBack = jest.fn();
jest.mock('expo-router', () => ({ useRouter: () => ({ back: mockBack }) }));

const CASUAL = '0195f1d2-0000-7000-8000-0000000000c1';
const balance = {
  leaveType: { id: CASUAL, code: 'CL', name: 'Casual leave', isPaid: true, tracksBalance: true },
  year: 2026,
  opening: '0',
  accrued: '6',
  adjusted: '0',
  used: '1',
  pending: '0',
  balance: '5',
  available: '5',
};

afterEach(() => {
  jest.restoreAllMocks();
  mockBack.mockReset();
});

test('checks the days with the server, then sends the request for approval', async () => {
  const http = routeFetch({
    'GET /me/leave/balances': ok([balance]),
    'POST /me/leave/requests/preview': ok({ days: '1', breakdown: [], balance, problems: [] }),
    'POST /me/leave/requests': ok({ id: 'lr1' }, 201),
  });
  await render(<LeaveRequestScreen />, { wrapper: Providers });

  // A leave type is required before anything is sent.
  await fireEvent.press(screen.getByRole('button', { name: 'Check days' }));
  expect(http.find('POST', '/me/leave/requests/preview')).toHaveLength(0);

  await fireEvent.press(await screen.findByRole('radio', { name: 'Casual leave (5 days)' }));
  await fireEvent.changeText(screen.getByLabelText('Reason'), 'Family function');
  await fireEvent.press(screen.getByRole('button', { name: 'Check days' }));
  expect(await screen.findByText('Available now: 5 days')).toBeOnTheScreen();

  await fireEvent.press(screen.getByRole('button', { name: 'Send for approval' }));
  await waitFor(() => {
    expect(mockBack).toHaveBeenCalled();
  });
  expect(http.find('POST', '/me/leave/requests')[0]?.body).toMatchObject({
    leaveTypeId: CASUAL,
    startSession: 'FULL',
    endSession: 'FULL',
    reason: 'Family function',
  });
});

test('shows problems from the preview and does not offer to send', async () => {
  routeFetch({
    'GET /me/leave/balances': ok([balance]),
    'POST /me/leave/requests/preview': ok({
      days: '1',
      breakdown: [],
      balance,
      problems: ['Overlaps an existing request.'],
    }),
  });
  await render(<LeaveRequestScreen />, { wrapper: Providers });
  await fireEvent.press(await screen.findByRole('radio', { name: 'Casual leave (5 days)' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Check days' }));
  expect(await screen.findByText('Overlaps an existing request.')).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: 'Send for approval' })).toBeNull();
});

test('puts server validation errors on the field', async () => {
  routeFetch({
    'GET /me/leave/balances': ok([balance]),
    'POST /me/leave/requests/preview': fail(400, 'Ends before it starts', [
      { path: 'endDate', message: 'Ends before it starts' },
    ]),
  });
  await render(<LeaveRequestScreen />, { wrapper: Providers });
  await fireEvent.press(await screen.findByRole('radio', { name: 'Casual leave (5 days)' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Check days' }));
  expect(await screen.findByText('Ends before it starts')).toBeOnTheScreen();
});

const wfhRequest = {
  id: '0195f1d2-0000-7000-8000-0000000000d1',
  startDate: '2026-12-29',
  endDate: '2026-12-29',
  startSession: 'FULL',
  endSession: 'FULL',
  days: '1.00',
  reason: 'Plumber visit',
  status: 'PENDING',
  employee: { id: 'e1', employeeNumber: 'E1', displayName: 'Asha Rao' },
  approver: null,
};

test('names the clashing leave for a work-from-home request', async () => {
  routeFetch({
    'POST /me/wfh/requests/preview': ok({
      days: '1',
      breakdown: [],
      problems: ['Casual leave from 2026-12-29 to 2026-12-30 (approved) covers these dates'],
      conflicts: [{ kind: 'LEAVE' }],
    }),
  });
  await render(<LeaveRequestScreen kind="wfh" />, { wrapper: Providers });
  expect(screen.queryByText('Leave type')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Check days' }));
  expect(
    await screen.findByText(
      'Casual leave from 2026-12-29 to 2026-12-30 (approved) covers these dates',
    ),
  ).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: 'Send for approval' })).toBeNull();
});

test('changes a pending work-from-home request', async () => {
  const http = routeFetch({
    'GET /me/wfh/requests': ok([wfhRequest]),
    'POST /me/wfh/requests/preview': ok({
      days: '1',
      breakdown: [],
      problems: [],
      conflicts: [],
    }),
    [`PATCH /me/wfh/requests/${wfhRequest.id}`]: ok(wfhRequest),
  });
  await render(<LeaveRequestScreen kind="wfh" editId={wfhRequest.id} />, { wrapper: Providers });
  expect((await screen.findByLabelText('Reason')).props.value).toBe('Plumber visit');
  await fireEvent.press(screen.getByRole('button', { name: 'Check days' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Save changes' }));
  await waitFor(() => {
    expect(mockBack).toHaveBeenCalled();
  });
  expect(http.find('PATCH', `/me/wfh/requests/${wfhRequest.id}`)[0]?.body).toMatchObject({
    startDate: '2026-12-29',
    reason: 'Plumber visit',
  });
});

test('says why a decided request cannot be changed', async () => {
  routeFetch({ 'GET /me/wfh/requests': ok([{ ...wfhRequest, status: 'APPROVED' }]) });
  await render(<LeaveRequestScreen kind="wfh" editId={wfhRequest.id} />, { wrapper: Providers });
  expect(await screen.findByText('It was already decided or cancelled.')).toBeOnTheScreen();
});
