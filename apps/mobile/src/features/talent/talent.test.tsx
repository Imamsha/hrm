import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ok, routeFetch } from '@/test/http';
import { Providers } from '@/test/wrapper';
import { GoalsScreen } from './goals-screen';
import { SurveyScreen } from './surveys-screen';

const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ back: mockBack, push: jest.fn() }),
  useLocalSearchParams: () => ({ id: 's1' }),
}));

const survey = {
  id: 's1',
  title: 'December pulse',
  description: null,
  kind: 'PULSE',
  anonymous: true,
  minimumGroupSize: 5,
  opensAt: '2026-12-01T00:00:00.000Z',
  closesAt: '2026-12-31T00:00:00.000Z',
  status: 'PUBLISHED',
  questions: [
    { id: 'q1', type: 'RATING', text: 'How was your week?', required: true },
    { id: 'q2', type: 'TEXT', text: 'Anything else?', required: false },
  ],
  invited: 20,
  responded: 4,
  canRespond: true,
  hasResponded: false,
};

const goal = {
  id: 'g1',
  ownerType: 'EMPLOYEE',
  employee: { id: 'e1', employeeCode: 'E1', displayName: 'Asha Rao' },
  department: null,
  parent: null,
  cycleId: null,
  kind: 'OKR',
  title: 'Ship the mobile app',
  description: null,
  weight: '50',
  measure: null,
  progress: '40.00',
  status: 'ACTIVE',
  dueOn: '2026-12-31',
  children: 0,
  canEdit: true,
};
const page = (items: unknown[]) =>
  new Response(
    JSON.stringify({
      success: true,
      data: items,
      meta: {
        requestId: 'r',
        timestamp: 't',
        pagination: { page: 1, pageSize: 100, totalItems: items.length, totalPages: 1 },
      },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );

afterEach(() => {
  jest.restoreAllMocks();
  mockBack.mockReset();
});

test('answers a survey; required questions first', async () => {
  const http = routeFetch({
    'GET /engagement/surveys': ok([survey]),
    'POST /engagement/surveys/s1/responses': ok({ ok: true }, 201),
  });
  await render(<SurveyScreen />, { wrapper: Providers });
  expect(await screen.findByText(/Your answers are anonymous/)).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Send answers' }));
  expect(await screen.findByText('Answer “How was your week?”')).toBeOnTheScreen();

  await fireEvent.press(screen.getByRole('radio', { name: '4' }));
  await fireEvent.changeText(screen.getByLabelText('Anything else? (optional)'), 'All good');
  await fireEvent.press(screen.getByRole('button', { name: 'Send answers' }));
  await waitFor(() => {
    expect(mockBack).toHaveBeenCalled();
  });
  expect(http.find('POST', '/engagement/surveys/s1/responses')[0]?.body).toEqual({
    answers: { q1: 4, q2: 'All good' },
  });
});

test('checks in on a goal', async () => {
  const http = routeFetch({
    'GET /goals': page([goal]),
    'GET /goals/g1/check-ins': ok([]),
    'POST /goals/g1/check-ins': ok({ id: 'g1' }, 201),
  });
  await render(<GoalsScreen />, { wrapper: Providers });
  expect(http.calls[0]?.query).toMatchObject({ ownerType: 'EMPLOYEE' });
  await fireEvent.press(await screen.findByRole('button', { name: 'Ship the mobile app, 40%' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Check in' }));
  await fireEvent.changeText(screen.getByLabelText('Progress (%)'), '55');
  await fireEvent.changeText(screen.getByLabelText('What changed'), 'Inbox and approvals done');
  await fireEvent.press(screen.getByRole('button', { name: 'Save check-in' }));
  await waitFor(() => {
    expect(http.find('POST', '/goals/g1/check-ins')[0]?.body).toEqual({
      progress: '55',
      note: 'Inbox and approvals done',
    });
  });
});
