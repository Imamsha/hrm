import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import * as Location from 'expo-location';
import { useAuth } from '@/features/auth/auth-store';
import { secureJson, userKey } from '@/lib/secure-storage';
import { fail, ok, routeFetch } from '@/test/http';
import { Providers } from '@/test/wrapper';
import { AttendanceScreen } from './attendance-screen';
import { loadPunchQueue, usePunchQueue } from './punch-queue';

jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }) }));

const USER = '11111111-1111-4111-8111-111111111111';
const today = (over: object = {}) => ({
  day: {
    date: '2026-12-25',
    status: 'PENDING',
    shift: { code: 'GEN', name: 'General' },
    scheduledStart: null,
    scheduledEnd: null,
    firstIn: null,
    lastOut: null,
    workedMinutes: 0,
  },
  punches: [],
  nextDirection: 'IN',
  timeZone: 'Asia/Kolkata',
  allowed: { web: true, mobile: true, qr: true, geolocationRequired: false, offlineMaxHours: 12 },
  ...over,
});
const month = { days: [], totals: { present: 0, absent: 0, onLeave: 0 } };

beforeEach(async () => {
  useAuth.getState().setSession({ user: { id: USER }, permissions: [] } as never);
  await secureJson.remove(userKey('punchQueue', USER));
  await loadPunchQueue(USER);
  onlineManager.setOnline(true);
});
afterEach(() => {
  jest.restoreAllMocks();
  onlineManager.setOnline(true);
});

test('clocks in from the phone with a punch id', async () => {
  const http = routeFetch({
    'GET /me/attendance/today': ok(today()),
    'GET /me/attendance': ok(month),
    'POST /me/attendance/punches': ok(today({ nextDirection: 'OUT' })),
  });
  await render(<AttendanceScreen />, { wrapper: Providers });
  await fireEvent.press(await screen.findByRole('button', { name: 'Clock in' }));
  expect(await screen.findByRole('button', { name: 'Clock out' })).toBeOnTheScreen();
  expect(http.find('POST', '/me/attendance/punches')[0]?.body).toEqual({
    source: 'MOBILE',
    direction: 'IN',
    clientPunchId: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
  });
  expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
});

test('sends the location only when the organization requires it', async () => {
  const http = routeFetch({
    'GET /me/attendance/today': ok(
      today({ allowed: { ...today().allowed, geolocationRequired: true } }),
    ),
    'GET /me/attendance': ok(month),
    'POST /me/attendance/punches': ok(today({ nextDirection: 'OUT' })),
  });
  await render(<AttendanceScreen />, { wrapper: Providers });
  expect(await screen.findByText(/location is recorded/)).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Clock in' }));
  await waitFor(() => {
    expect(http.find('POST', '/me/attendance/punches')).toHaveLength(1);
  });
  expect(http.find('POST', '/me/attendance/punches')[0]?.body).toMatchObject({
    latitude: '12.971599',
    longitude: '77.594563',
    accuracy: 14,
    locatedAt: new Date(1766635200000).toISOString(),
  });
});

test('refuses to clock in without location permission when it is required', async () => {
  jest
    .mocked(Location.requestForegroundPermissionsAsync)
    .mockResolvedValueOnce({ granted: false } as never);
  const http = routeFetch({
    'GET /me/attendance/today': ok(
      today({ allowed: { ...today().allowed, geolocationRequired: true } }),
    ),
    'GET /me/attendance': ok(month),
  });
  await render(<AttendanceScreen />, { wrapper: Providers });
  await fireEvent.press(await screen.findByRole('button', { name: 'Clock in' }));
  expect(await screen.findByText(/Allow location access/)).toBeOnTheScreen();
  expect(http.find('POST', '/me/attendance/punches')).toHaveLength(0);
});

test('saves the punch on the phone when the connection drops, with the same id', async () => {
  routeFetch({
    'GET /me/attendance/today': ok(today()),
    'GET /me/attendance': ok(month),
    'POST /me/attendance/punches': () => {
      throw new TypeError('Network request failed');
    },
  });
  await render(<AttendanceScreen />, { wrapper: Providers });
  await fireEvent.press(await screen.findByRole('button', { name: 'Clock in' }));
  expect(await screen.findByText(/saved on this phone/)).toBeOnTheScreen();
  expect(screen.getByText('Waiting to be sent')).toBeOnTheScreen();
  // The next tap is a clock-out even though the server has not seen the clock-in yet.
  expect(screen.getByRole('button', { name: 'Clock out' })).toBeOnTheScreen();
  const [queued] = usePunchQueue.getState().items;
  expect(queued).toMatchObject({ direction: 'IN' });
});

test('offline clock-in is refused when the organization turned it off', async () => {
  routeFetch({
    'GET /me/attendance/today': ok(today({ allowed: { ...today().allowed, offlineMaxHours: 0 } })),
    'GET /me/attendance': ok(month),
  });
  await render(<AttendanceScreen />, { wrapper: Providers });
  await screen.findByRole('button', { name: 'Clock in' });
  await act(() => {
    onlineManager.setOnline(false);
  });
  expect(await screen.findByText(/You are offline/)).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Clock in' }));
  expect(await screen.findByText(/offline clock-in is turned off/)).toBeOnTheScreen();
  expect(usePunchQueue.getState().items).toEqual([]);
});

test('shows server refusals', async () => {
  routeFetch({
    'GET /me/attendance/today': ok(today()),
    'GET /me/attendance': ok(month),
    'POST /me/attendance/punches': fail(409, 'You clocked in a moment ago.'),
  });
  await render(<AttendanceScreen />, { wrapper: Providers });
  await fireEvent.press(await screen.findByRole('button', { name: 'Clock in' }));
  expect(await screen.findByText('You clocked in a moment ago.')).toBeOnTheScreen();
});

test('explains the office rule before clocking in', async () => {
  routeFetch({
    'GET /me/attendance/today': ok(
      today({
        allowed: {
          ...today().allowed,
          geolocationRequired: true,
          geofence: true,
          office: { name: 'Hyderabad HQ', radiusMeters: 150 },
        },
      }),
    ),
    'GET /me/attendance': ok(month),
  });
  await render(<AttendanceScreen />, { wrapper: Providers });
  expect(await screen.findByText(/within 150 m of Hyderabad HQ/)).toBeOnTheScreen();
});

test('offers no clock-in on approved leave and says why', async () => {
  routeFetch({
    'GET /me/attendance/today': ok(today({ blockedReason: 'You are on approved leave today.' })),
    'GET /me/attendance': ok(month),
  });
  await render(<AttendanceScreen />, { wrapper: Providers });
  expect(await screen.findByText('You are on approved leave today.')).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: 'Clock in' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Scan kiosk QR code' })).toBeNull();
});
