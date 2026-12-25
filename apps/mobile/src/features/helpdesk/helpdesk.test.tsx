import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ok, routeFetch } from '@/test/http';
import { Providers } from '@/test/wrapper';
import { NewTicketScreen, TicketScreen } from './helpdesk-screens';

const mockReplace = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: mockReplace, push: jest.fn() }),
  useLocalSearchParams: () => ({ id: 't1' }),
}));

const CATEGORY = '0195f1d2-0000-7000-8000-0000000000d1';
const ticket = {
  id: 't1',
  number: 'HD-0001',
  category: { id: CATEGORY, code: 'IT', name: 'IT support' },
  subject: 'Laptop will not start',
  priority: 'HIGH',
  status: 'WAITING_ON_REQUESTER',
  requester: { id: 'e1', employeeCode: 'E1', displayName: 'Asha Rao' },
  assignee: { id: 'e5', employeeCode: 'E5', displayName: 'Imran Ali' },
  description: 'Black screen since this morning.',
  resolution: null,
  comments: [
    {
      id: 'c1',
      body: 'Is the charger light on?',
      internal: false,
      author: 'Imran Ali',
      byRequester: false,
      createdAt: '2026-12-24T10:00:00.000Z',
    },
    {
      id: 'c2',
      body: 'Probably the motherboard',
      internal: true,
      author: 'Imran Ali',
      byRequester: false,
      createdAt: '2026-12-24T10:05:00.000Z',
    },
  ],
  attachments: [],
  history: [],
};

afterEach(() => {
  jest.restoreAllMocks();
  mockReplace.mockReset();
});

test('raises a ticket in an active category', async () => {
  const http = routeFetch({
    'GET /helpdesk/categories': ok([
      { id: CATEGORY, code: 'IT', name: 'IT support', status: 'ACTIVE', confidential: false },
      { id: 'old', code: 'OLD', name: 'Retired', status: 'INACTIVE', confidential: false },
    ]),
    'POST /helpdesk/tickets': ok({ id: 't1' }, 201),
  });
  await render(<NewTicketScreen />, { wrapper: Providers });
  await fireEvent.press(screen.getByRole('button', { name: 'Send' }));
  expect(await screen.findByText('Choose a category')).toBeOnTheScreen();
  expect(screen.queryByRole('radio', { name: 'Retired' })).toBeNull();

  await fireEvent.press(await screen.findByRole('radio', { name: 'IT support' }));
  await fireEvent.press(screen.getByRole('radio', { name: 'High' }));
  await fireEvent.changeText(screen.getByLabelText('Subject'), 'Laptop will not start');
  await fireEvent.changeText(
    screen.getByLabelText('Describe the problem'),
    'Black screen since this morning.',
  );
  await fireEvent.press(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => {
    expect(mockReplace).toHaveBeenCalledWith({ pathname: '/helpdesk/[id]', params: { id: 't1' } });
  });
  expect(http.find('POST', '/helpdesk/tickets')[0]?.body).toEqual({
    categoryId: CATEGORY,
    subject: 'Laptop will not start',
    description: 'Black screen since this morning.',
    priority: 'HIGH',
  });
});

test('shows the public conversation only and sends a reply', async () => {
  const http = routeFetch({
    'GET /helpdesk/tickets/t1': ok(ticket),
    'POST /helpdesk/tickets/t1/comments': ok({ id: 'c3' }, 201),
  });
  await render(<TicketScreen />, { wrapper: Providers });
  expect(await screen.findByText('Is the charger light on?')).toBeOnTheScreen();
  expect(screen.queryByText('Probably the motherboard')).toBeNull();
  expect(screen.getByText('Waiting for you')).toBeOnTheScreen();

  await fireEvent.changeText(screen.getByLabelText('Reply'), 'Yes, it is on');
  await fireEvent.press(screen.getByRole('button', { name: 'Send reply' }));
  await waitFor(() => {
    expect(http.find('POST', '/helpdesk/tickets/t1/comments')[0]?.body).toEqual({
      body: 'Yes, it is on',
      internal: false,
    });
  });
});
