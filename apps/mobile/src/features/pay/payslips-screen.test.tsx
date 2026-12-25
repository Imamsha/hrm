import { fireEvent, render, screen } from '@testing-library/react-native';
import { usePreventScreenCapture } from 'expo-screen-capture';
import { useAppLock } from '@/features/security/app-lock';
import { ok, routeFetch } from '@/test/http';
import { Providers } from '@/test/wrapper';
import { PayslipsScreen } from './payslips-screen';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }));

afterEach(() => {
  jest.restoreAllMocks();
});

test('lists finalized payslips, blocks screenshots and opens one', async () => {
  routeFetch({
    'GET /me/payslips': ok([
      {
        resultId: 'r12',
        year: 2026,
        month: 11,
        company: 'Acme India Pvt Ltd',
        gross: '85000.00',
        netPay: '72345.50',
        finalizedAt: '2026-11-30T10:00:00.000Z',
      },
    ]),
  });
  const view = await render(<PayslipsScreen />, { wrapper: Providers });
  const row = await screen.findByRole('button', { name: 'November 2026, net pay ₹72,345.50' });
  expect(usePreventScreenCapture).toHaveBeenCalled();
  expect(useAppLock.getState().sensitive).toBe(1);

  await fireEvent.press(row);
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/payslips/[id]', params: { id: 'r12' } });
  await view.unmount();
  expect(useAppLock.getState().sensitive).toBe(0);
});
