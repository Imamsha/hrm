import { onlineManager, QueryClientProvider } from '@tanstack/react-query';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { type ReactNode, useEffect, useMemo } from 'react';
import { ActivityIndicator, AppState, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import * as Notifications from 'expo-notifications';
import { useRouter } from 'expo-router';
import { useAuth } from '@/features/auth/auth-store';
import { beforeSignOut, bootstrapSession, resumeOnlineSession } from '@/features/auth/session';
import { appPathFor, NOTES } from '@/features/notifications/notifications-api';
import { configureForegroundDisplay, disablePush, syncPush } from '@/features/notifications/push';
import { loadAppLock, watchAppState } from '@/features/security/app-lock';
import { LockGate } from '@/features/security/lock-gate';
import { flushPunchQueue, loadPunchQueue } from '@/features/time/punch-queue';
import { api, queryClient } from '@/lib/api';
import { wireOnlineManager } from '@/lib/offline';
import { CACHE_MAX_AGE_MS, persisterFor, shouldPersist } from '@/lib/query-cache';
import { useTheme } from '@/theme/theme';

wireOnlineManager();
configureForegroundDisplay();
beforeSignOut(disablePush);

interface PushData {
  notificationId?: string;
  entityType?: string | null;
  entityId?: string | null;
  category?: string;
}

/** Registers this phone for push and opens the right screen when a notification is tapped. */
function usePush(userId: string | undefined, ready: boolean) {
  const router = useRouter();
  useEffect(() => {
    if (!userId || !ready) return;
    void syncPush(userId);
    const open = (r: Notifications.NotificationResponse | null) => {
      if (!r) return;
      const data = r.notification.request.content.data as PushData;
      if (data.notificationId)
        void api
          .post(`/me/notifications/${data.notificationId}/read`)
          .catch(() => undefined)
          .finally(() => queryClient.invalidateQueries({ queryKey: NOTES }));
      router.push(
        appPathFor({
          category: data.category ?? '',
          entityType: data.entityType ?? null,
          entityId: data.entityId ?? null,
        }),
      );
      Notifications.clearLastNotificationResponse();
    };
    // Cold start from a tap, then taps while the app runs.
    open(Notifications.getLastNotificationResponse());
    const tapped = Notifications.addNotificationResponseReceivedListener(open);
    const received = Notifications.addNotificationReceivedListener(() => {
      void queryClient.invalidateQueries({ queryKey: NOTES });
    });
    return () => {
      tapped.remove();
      received.remove();
    };
  }, [userId, ready, router]);
}

/** Per-user offline cache (allowlisted queries only, ADR-023); none before sign-in. */
function QueryProvider({ userId, children }: { userId: string | undefined; children: ReactNode }) {
  const persister = useMemo(() => (userId ? persisterFor(userId) : null), [userId]);
  if (!persister || !userId)
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  return (
    <PersistQueryClientProvider
      client={queryClient}
      persistOptions={{
        persister,
        maxAge: CACHE_MAX_AGE_MS,
        buster: userId,
        dehydrateOptions: { shouldDehydrateQuery: shouldPersist },
      }}
    >
      {children}
    </PersistQueryClientProvider>
  );
}

/** Loads the user's punch queue and app lock; sends queued punches when back online. */
function useSessionServices(userId: string | undefined) {
  useEffect(() => watchAppState(), []);
  useEffect(() => {
    if (!userId) return;
    void loadAppLock(userId);
    void loadPunchQueue(userId).then(() => flushPunchQueue(userId));
    const sync = () => {
      if (!onlineManager.isOnline()) return;
      void resumeOnlineSession().finally(() => flushPunchQueue(userId));
    };
    const offOnline = onlineManager.subscribe(sync);
    const appState = AppState.addEventListener('change', (s) => {
      if (s === 'active') sync();
    });
    return () => {
      offOnline();
      appState.remove();
    };
  }, [userId]);
}

export default function RootLayout() {
  const t = useTheme();
  const status = useAuth((s) => s.status);
  const userId = useAuth((s) => s.session?.user.id);
  useSessionServices(userId);
  usePush(userId, status === 'authenticated');

  useEffect(() => {
    void bootstrapSession();
  }, []);

  return (
    <SafeAreaProvider>
      <QueryProvider userId={userId}>
        <StatusBar style={t.dark ? 'light' : 'dark'} />
        {status === 'loading' ? (
          <View
            style={{
              flex: 1,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: t.colors.background,
            }}
          >
            <ActivityIndicator color={t.colors.primary} accessibilityLabel="Loading your session" />
          </View>
        ) : (
          <Stack
            screenOptions={{
              headerStyle: { backgroundColor: t.colors.background },
              headerTintColor: t.colors.foreground,
              headerShadowVisible: false,
              contentStyle: { backgroundColor: t.colors.background },
            }}
          >
            <Stack.Protected guard={status === 'authenticated'}>
              <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
              <Stack.Screen name="scan" options={{ title: 'Scan kiosk QR' }} />
              <Stack.Screen name="leave/new" options={{ title: 'Apply for leave' }} />
              <Stack.Screen name="wfh/new" options={{ title: 'Work from home' }} />
              <Stack.Screen name="payslips/[id]" options={{ title: 'Payslip' }} />
              <Stack.Screen name="expenses/index" options={{ title: 'Expenses' }} />
              <Stack.Screen name="expenses/new" options={{ title: 'New claim' }} />
              <Stack.Screen name="expenses/[id]" options={{ title: 'Claim' }} />
              <Stack.Screen name="documents" options={{ title: 'Documents' }} />
              <Stack.Screen name="profile" options={{ title: 'My profile' }} />
              <Stack.Screen name="security" options={{ title: 'Security' }} />
              <Stack.Screen name="status" options={{ title: 'System status' }} />
              <Stack.Screen name="payslips/index" options={{ title: 'Payslips' }} />
              <Stack.Screen name="approvals" options={{ title: 'Approvals' }} />
              <Stack.Screen name="notification-settings" options={{ title: 'Notifications' }} />
              <Stack.Screen name="timesheet" options={{ title: 'Timesheet' }} />
              <Stack.Screen name="goals" options={{ title: 'Goals' }} />
              <Stack.Screen name="surveys/index" options={{ title: 'Surveys' }} />
              <Stack.Screen name="surveys/[id]" options={{ title: 'Survey' }} />
              <Stack.Screen name="helpdesk/index" options={{ title: 'Helpdesk' }} />
              <Stack.Screen name="helpdesk/new" options={{ title: 'Ask the helpdesk' }} />
              <Stack.Screen name="helpdesk/[id]" options={{ title: 'Ticket' }} />
              <Stack.Screen name="assistant" options={{ title: 'HR assistant' }} />
            </Stack.Protected>
            <Stack.Protected guard={status === 'anonymous'}>
              <Stack.Screen name="login" options={{ headerShown: false }} />
            </Stack.Protected>
          </Stack>
        )}
        <LockGate />
      </QueryProvider>
    </SafeAreaProvider>
  );
}
