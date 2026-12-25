import * as LocalAuthentication from 'expo-local-authentication';
import { AppState, type AppStateStatus } from 'react-native';
import { useAuth } from '@/features/auth/auth-store';
import { secureJson, userKey } from '@/lib/secure-storage';
import {
  appLockAvailability,
  LOCK_GRACE_MS,
  loadAppLock,
  MAX_UNLOCK_FAILURES,
  setAppLockEnabled,
  unlock,
  useAppLock,
  watchAppState,
} from './app-lock';

const USER = '11111111-1111-4111-8111-111111111111';
const auth = jest.mocked(LocalAuthentication.authenticateAsync);

beforeEach(async () => {
  await secureJson.remove(userKey('appLock', USER));
  useAppLock.setState({
    enabled: false,
    locked: false,
    failures: 0,
    inactive: false,
    sensitive: 0,
  });
  auth.mockResolvedValue({ success: true });
});
afterEach(() => {
  jest.restoreAllMocks();
});

test('turning the lock on confirms the biometric/PIN once and locks on the next start', async () => {
  expect(await setAppLockEnabled(USER, true)).toBe(true);
  expect(auth).toHaveBeenCalledTimes(1);
  expect(useAppLock.getState()).toMatchObject({ enabled: true, locked: false });

  useAppLock.setState({ enabled: false, locked: false });
  await loadAppLock(USER);
  expect(useAppLock.getState()).toMatchObject({ enabled: true, locked: true });
});

test('is unavailable without a device screen lock', async () => {
  jest
    .mocked(LocalAuthentication.getEnrolledLevelAsync)
    .mockResolvedValueOnce(LocalAuthentication.SecurityLevel.NONE);
  expect((await appLockAvailability()).ok).toBe(false);
});

test('locks only after the grace period in the background', () => {
  let listener: ((s: AppStateStatus) => void) | undefined;
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, fn) => {
    listener = fn;
    return { remove: jest.fn() };
  });
  let now = 1_000_000;
  const stop = watchAppState(() => now);
  useAppLock.setState({ enabled: true });

  listener?.('background');
  expect(useAppLock.getState().inactive).toBe(true);
  now += LOCK_GRACE_MS - 1;
  listener?.('active');
  expect(useAppLock.getState()).toMatchObject({ locked: false, inactive: false });

  listener?.('background');
  now += LOCK_GRACE_MS + 1;
  listener?.('active');
  expect(useAppLock.getState().locked).toBe(true);
  stop();
});

test('cancelling does not count; repeated failures sign out', async () => {
  useAuth.getState().setSession({ user: { id: USER } } as never);
  useAppLock.setState({ enabled: true, locked: true });
  jest.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Network request failed'));

  auth.mockResolvedValue({ success: false, error: 'user_cancel' });
  expect(await unlock()).toBe(false);
  expect(useAppLock.getState().failures).toBe(0);

  auth.mockResolvedValue({ success: false, error: 'authentication_failed' });
  for (let i = 1; i < MAX_UNLOCK_FAILURES; i++) await unlock();
  expect(useAuth.getState().session).not.toBeNull();
  await unlock();
  expect(useAuth.getState().session).toBeNull();
  expect(useAppLock.getState()).toMatchObject({ enabled: false, locked: false });
});
