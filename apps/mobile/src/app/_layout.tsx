import { onlineManager, QueryClientProvider } from '@tanstack/react-query';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { type ReactNode, useEffect, useMemo } from 'react';
import { ActivityIndicator, AppState, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useAuth } from '@/features/auth/auth-store';
import { bootstrapSession, resumeOnlineSession } from '@/features/auth/session';
import { loadAppLock, watchAppState } from '@/features/security/app-lock';
import { LockGate } from '@/features/security/lock-gate';
import { flushPunchQueue, loadPunchQueue } from '@/features/time/punch-queue';
import { queryClient } from '@/lib/api';
import { wireOnlineManager } from '@/lib/offline';
import { CACHE_MAX_AGE_MS, persisterFor, shouldPersist } from '@/lib/query-cache';
import { useTheme } from '@/theme/theme';

wireOnlineManager();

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
              <Stack.Screen name="payslips/[id]" options={{ title: 'Payslip' }} />
              <Stack.Screen name="expenses/index" options={{ title: 'Expenses' }} />
              <Stack.Screen name="expenses/new" options={{ title: 'New claim' }} />
              <Stack.Screen name="expenses/[id]" options={{ title: 'Claim' }} />
              <Stack.Screen name="documents" options={{ title: 'Documents' }} />
              <Stack.Screen name="profile" options={{ title: 'My profile' }} />
              <Stack.Screen name="security" options={{ title: 'Security' }} />
              <Stack.Screen name="status" options={{ title: 'System status' }} />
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
