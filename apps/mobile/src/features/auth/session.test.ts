import AsyncStorage from '@react-native-async-storage/async-storage';
import { enqueuePunch, usePunchQueue } from '@/features/time/punch-queue';
import { secureJson, secureTokens, userKey } from '@/lib/secure-storage';
import { fail, ok, routeFetch } from '@/test/http';
import { useAuth } from './auth-store';
import { bootstrapSession, resumeOnlineSession, signOut } from './session';

const USER = '11111111-1111-4111-8111-111111111111';
const session = {
  user: {
    id: USER,
    email: 'asha@acme.test',
    fullName: 'Asha Rao',
    mfaEnabled: false,
    emailVerified: true,
  },
  sessionId: 's',
  activeOrganization: null,
  memberships: [],
  permissions: ['attendance.self.use'],
};
const tokens = { accessToken: 'a2', refreshToken: 'r2', expiresIn: 900 };

beforeEach(async () => {
  useAuth.getState().clear();
  await AsyncStorage.clear();
  await secureTokens.setRefreshToken('r1');
});
afterEach(() => {
  jest.restoreAllMocks();
});

test('opens with the last session when the server cannot be reached, then resumes online', async () => {
  await AsyncStorage.setItem('hrm.session', JSON.stringify(session));
  jest.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Network request failed'));

  await bootstrapSession();
  expect(useAuth.getState().session?.user.id).toBe(USER);
  expect(useAuth.getState().offline).toBe(true);
  // The keystore token is kept for when the connection returns.
  expect(await secureTokens.getRefreshToken()).toBe('r1');

  jest.restoreAllMocks();
  routeFetch({ 'POST /auth/refresh': ok(tokens), 'GET /auth/me': ok(session) });
  await resumeOnlineSession();
  expect(useAuth.getState().offline).toBe(false);
  expect(useAuth.getState().accessToken).toBe('a2');
  expect(await secureTokens.getRefreshToken()).toBe('r2');
});

test('a rejected refresh token signs out even with a cached session', async () => {
  await AsyncStorage.setItem('hrm.session', JSON.stringify(session));
  routeFetch({ 'POST /auth/refresh': fail(401, 'Session expired') });
  await bootstrapSession();
  expect(useAuth.getState().session).toBeNull();
  expect(await secureTokens.getRefreshToken()).toBeNull();
});

test('signing out offline still removes everything this user left on the phone', async () => {
  useAuth.getState().setSession(session as never);
  await AsyncStorage.setItem('hrm.session', JSON.stringify(session));
  await AsyncStorage.setItem(`hrm.cache.${USER}`, '{}');
  await enqueuePunch(USER, {
    clientPunchId: '00000000-0000-4000-8000-000000000001',
    direction: 'IN',
    capturedAt: '2026-12-25T03:00:00.000Z',
  });
  jest.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Network request failed'));

  await signOut();

  expect(useAuth.getState().session).toBeNull();
  expect(await secureTokens.getRefreshToken()).toBeNull();
  expect(await AsyncStorage.getItem('hrm.session')).toBeNull();
  expect(await AsyncStorage.getItem(`hrm.cache.${USER}`)).toBeNull();
  expect(usePunchQueue.getState().items).toEqual([]);
  expect(await secureJson.get(userKey('punchQueue', USER))).toBeNull();
});
