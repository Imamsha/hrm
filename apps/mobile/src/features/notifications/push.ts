import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { create } from 'zustand';
import { api } from '@/lib/api';
import { secureJson, userKey } from '@/lib/secure-storage';

/**
 * Push on this phone through the Expo push service (ADR-024). The server keeps the token per
 * membership; the message carries a short text only, details stay in the app.
 */
export type PushStatus =
  | 'unknown'
  | 'on'
  | 'off' // the person has not allowed notifications
  | 'unconfigured' // the build has no EAS project id, so no Expo push token can be issued
  | 'unavailable'; // emulator, no Google services, or the push service could not be reached

export const usePushStatus = create<{ status: PushStatus; detail: string | null }>()(() => ({
  status: 'unknown',
  detail: null,
}));

const setStatus = (status: PushStatus, detail: string | null = null) => {
  usePushStatus.setState({ status, detail });
};

const tokenKey = (userId: string) => userKey('push', userId);

export function projectId(): string | null {
  const extra = Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined;
  return (
    extra?.eas?.projectId ??
    (Constants as { easConfig?: { projectId?: string } | null }).easConfig?.projectId ??
    process.env.EXPO_PUBLIC_EAS_PROJECT_ID ??
    null
  );
}

/** Foreground notifications show as a banner, without sound or a badge. */
export function configureForegroundDisplay(): void {
  Notifications.setNotificationHandler({
    handleNotification: () =>
      Promise.resolve({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: false,
        shouldSetBadge: false,
      }),
  });
}

async function register(userId: string): Promise<void> {
  const id = projectId();
  if (!id) {
    setStatus('unconfigured', 'This build of the app is not set up for push notifications.');
    return;
  }
  if (Platform.OS === 'android')
    await Notifications.setNotificationChannelAsync('default', {
      name: 'Notifications',
      importance: Notifications.AndroidImportance.DEFAULT,
    });
  let token: string;
  try {
    token = (await Notifications.getExpoPushTokenAsync({ projectId: id })).data;
  } catch {
    setStatus('unavailable', 'This phone could not get a push address. Try again later.');
    return;
  }
  await api.post('/me/push-devices', {
    token,
    platform: Platform.OS === 'ios' ? 'ios' : 'android',
    deviceName: Constants.deviceName ?? null,
  });
  await secureJson.set(tokenKey(userId), token);
  setStatus('on');
}

/** At sign-in and app start: register again if notifications are already allowed. */
export async function syncPush(userId: string): Promise<void> {
  try {
    const p = await Notifications.getPermissionsAsync();
    if (!p.granted) {
      setStatus('off');
      return;
    }
    await register(userId);
  } catch {
    setStatus('unavailable', 'Push could not be set up. Try again later.');
  }
}

/** The person asked for push on this phone. */
export async function enablePush(userId: string): Promise<PushStatus> {
  const p = await Notifications.requestPermissionsAsync();
  if (!p.granted) {
    setStatus('off');
    return 'off';
  }
  await register(userId);
  return usePushStatus.getState().status;
}

/** Stops push for this account on this phone (before sign-out, while the session still works). */
export async function disablePush(userId: string): Promise<void> {
  const token = await secureJson.get<string>(tokenKey(userId));
  if (token) {
    try {
      await api.post('/me/push-devices/unregister', { token }, { skipAuthRefresh: true });
    } catch {
      /* offline: the server drops the token when Expo reports it unregistered */
    }
    await secureJson.remove(tokenKey(userId));
  }
  setStatus('off');
}
