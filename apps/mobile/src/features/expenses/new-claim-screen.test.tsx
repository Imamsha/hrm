import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ok, routeFetch } from '@/test/http';
import { Providers } from '@/test/wrapper';
import { NewClaimScreen } from './new-claim-screen';

const mockReplace = jest.fn();
jest.mock('expo-router', () => ({ useRouter: () => ({ replace: mockReplace }) }));

const TAXI = '0195f1d2-0000-7000-8000-0000000000aa';
const category = (id: string, name: string, status = 'ACTIVE') => ({
  id,
  code: name.toUpperCase(),
  name,
  description: null,
  maxPerItem: null,
  maxPerMonth: null,
  receiptRequiredAbove: null,
  dailyLimit: null,
  taxable: false,
  status,
});

afterEach(() => {
  jest.restoreAllMocks();
});

test('validates, saves a draft claim and opens it to add receipts', async () => {
  const http = routeFetch({
    'GET /expenses/categories': ok([
      category(TAXI, 'Taxi'),
      category('0195f1d2-0000-7000-8000-0000000000bb', 'Old', 'INACTIVE'),
    ]),
    'POST /me/expense-claims': ok({ id: 'c1' }, 201),
  });
  await render(<NewClaimScreen />, { wrapper: Providers });
  expect(await screen.findByRole('radio', { name: 'Taxi' })).toBeOnTheScreen();
  expect(screen.queryByRole('radio', { name: 'Old' })).toBeNull();

  await fireEvent.press(screen.getByRole('button', { name: 'Save draft' }));
  expect(http.find('POST', '/me/expense-claims')).toHaveLength(0);

  await fireEvent.changeText(screen.getByLabelText('Title'), 'Client visit');
  await fireEvent.press(screen.getByRole('radio', { name: 'Taxi' }));
  await fireEvent.changeText(screen.getByLabelText('Amount (₹)'), '450.50');
  await fireEvent.changeText(screen.getByLabelText('Description'), 'Airport to office');
  await fireEvent.press(screen.getByRole('button', { name: 'Save draft' }));

  await waitFor(() => {
    expect(mockReplace).toHaveBeenCalledWith({ pathname: '/expenses/[id]', params: { id: 'c1' } });
  });
  expect(http.find('POST', '/me/expense-claims')[0]?.body).toMatchObject({
    title: 'Client visit',
    items: [{ categoryId: TAXI, description: 'Airport to office', originalAmount: '450.50' }],
  });
});
