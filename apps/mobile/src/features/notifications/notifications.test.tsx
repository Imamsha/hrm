import * as Notifications from 'expo-notifications';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useAuth } from '@/features/auth/auth-store';
import { secureJson, userKey } from '@/lib/secure-storage';
import { ok, routeFetch } from '@/test/http';
import { Providers } from '@/test/wrapper';
import { InboxScreen } from './inbox-screen';
import { NotificationSettingsScreen } from './notification-settings-screen';
import { appPathFor } from './notifications-api';
import { disablePush, syncPush, usePushStatus } from './push';

const mockConstants: { expoConfig: { extra: object }; deviceName: string } = {
  expoConfig: { extra: {} },
  deviceName: 'Test phone',
};
// Read through getters: jest.mock is hoisted above this file's declarations, and the API client
// already reads the config while modules load.
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: {
    get expoConfig() {
      return (mockConstants as typeof mockConstants | undefined)?.expoConfig ?? null;
    },
    get deviceName() {
      return mockConstants.deviceName;
    },
  },
}));
const mockPush = jest.fn();
jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }));

const USER = '11111111-1111-4111-8111-111111111111';
const TOKEN = 'ExponentPushToken[test-device-token-0001]';
const CLAIM = '0195f1d2-0000-7000-8000-0000000000e1';

const note = (over: object) => ({
  id: 'n1',
  category: 'APPROVALS',
  type: 'approval.requested',
  title: 'Leave request waiting for your approval',
  body: 'Ravi Kumar',
  link: '/me/approvals',
  entityType: 'LEAVE_REQUEST',
  entityId: 'lr1',
  readAt: null,
  createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  ...over,
});

beforeEach(async () => {
  useAuth.getState().setSession({ user: { id: USER }, permissions: [] } as never);
  usePushStatus.setState({ status: 'unknown', detail: null });
  await secureJson.remove(userKey('push', USER));
});
afterEach(() => {
  jest.restoreAllMocks();
  mockPush.mockReset();
});

test('maps notifications to the app screen that handles them', () => {
  expect(appPathFor(note({}))).toBe('/approvals');
  expect(
    appPathFor(note({ category: 'REQUESTS', entityType: 'EXPENSE_CLAIM', entityId: CLAIM })),
  ).toBe(`/expenses/${CLAIM}`);
  expect(appPathFor(note({ category: 'REQUESTS', entityType: 'LEAVE_REQUEST' }))).toBe('/leave');
  expect(appPathFor(note({ category: 'HELPDESK', entityType: 'TICKET', entityId: 't1' }))).toBe(
    '/helpdesk/t1',
  );
  expect(appPathFor(note({ category: 'DOCUMENTS', entityType: 'DOCUMENT' }))).toBe('/documents');
  // No mobile screen for it: stays in the inbox.
  expect(appPathFor(note({ category: 'REQUESTS', entityType: 'RESIGNATION' }))).toBe('/inbox');
});

test('lists the inbox, opens an item (marking it read) and loads older ones', async () => {
  const http = routeFetch({
    'GET /me/notifications': (c) =>
      c.query.before === 'n1'
        ? ok({
            items: [
              note({
                id: 'n2',
                category: 'REQUESTS',
                type: 'request.decided',
                title: 'Your expense claim was paid',
                body: null,
                entityType: 'EXPENSE_CLAIM',
                entityId: CLAIM,
                readAt: '2026-12-20T10:00:00.000Z',
                createdAt: '2026-12-01T10:00:00.000Z',
              }),
            ],
            nextCursor: null,
            unread: 1,
          })
        : ok({ items: [note({})], nextCursor: 'n1', unread: 1 }),
    'POST /me/notifications/n1/read': ok(note({ readAt: '2026-12-25T10:00:00.000Z' })),
  });
  await render(<InboxScreen />, { wrapper: Providers });
  expect(await screen.findByText('1 unread')).toBeOnTheScreen();
  expect(screen.getByText('Ravi Kumar')).toBeOnTheScreen();

  await fireEvent.press(
    screen.getByRole('button', { name: 'Unread: Leave request waiting for your approval' }),
  );
  expect(mockPush).toHaveBeenCalledWith('/approvals');
  await waitFor(() => {
    expect(http.find('POST', '/me/notifications/n1/read')).toHaveLength(1);
  });

  await fireEvent.press(screen.getByRole('button', { name: 'Load older' }));
  expect(await screen.findByText('Your expense claim was paid')).toBeOnTheScreen();
});

test('turns push on for this phone and switches a category off', async () => {
  mockConstants.expoConfig.extra = { eas: { projectId: 'test-project' } };
  const http = routeFetch({
    'GET /me/notification-preferences': ok([
      { category: 'APPROVALS', label: 'Waiting for my approval', pushEnabled: true },
      { category: 'HELPDESK', label: 'Helpdesk replies', pushEnabled: true },
    ]),
    'PUT /me/notification-preferences': ok([
      { category: 'APPROVALS', label: 'Waiting for my approval', pushEnabled: true },
      { category: 'HELPDESK', label: 'Helpdesk replies', pushEnabled: false },
    ]),
    'POST /me/push-devices': ok({ id: 'd1' }, 201),
  });
  await render(<NotificationSettingsScreen />, { wrapper: Providers });

  await fireEvent.press(await screen.findByRole('button', { name: 'Turn on push' }));
  expect(await screen.findByText('Push is on for this phone.')).toBeOnTheScreen();
  expect(Notifications.getExpoPushTokenAsync).toHaveBeenCalledWith({ projectId: 'test-project' });
  expect(http.find('POST', '/me/push-devices')[0]?.body).toEqual({
    token: TOKEN,
    platform: 'ios',
    deviceName: 'Test phone',
  });
  expect(await secureJson.get(userKey('push', USER))).toBe(TOKEN);

  await fireEvent(screen.getByLabelText('Helpdesk replies'), 'valueChange', false);
  await waitFor(() => {
    expect(http.find('PUT', '/me/notification-preferences')[0]?.body).toEqual({
      preferences: [{ category: 'HELPDESK', pushEnabled: false }],
    });
  });
});

test('says so when the build has no push project, and releases the token on sign-out', async () => {
  mockConstants.expoConfig.extra = {};
  jest.mocked(Notifications.getPermissionsAsync).mockResolvedValueOnce({
    granted: true,
  } as never);
  routeFetch({});
  await syncPush(USER);
  expect(usePushStatus.getState().status).toBe('unconfigured');

  await secureJson.set(userKey('push', USER), TOKEN);
  const http = routeFetch({ 'POST /me/push-devices/unregister': ok({ removed: 1 }) });
  await disablePush(USER);
  expect(http.find('POST', '/me/push-devices/unregister')[0]?.body).toEqual({ token: TOKEN });
  expect(await secureJson.get(userKey('push', USER))).toBeNull();
});
