import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Switch, View } from 'react-native';
import { Card, Text } from '@/components/primitives';
import { Banner, Screen } from '@/components/ui';
import { useAuth } from '@/features/auth/auth-store';
import { useTheme } from '@/theme/theme';
import { appLockAvailability, LOCK_GRACE_MS, setAppLockEnabled, useAppLock } from './app-lock';

/** App lock and what the app keeps on this phone (ADR-023). */
export function SecurityScreen() {
  const t = useTheme();
  const userId = useAuth((s) => s.session?.user.id);
  const enabled = useAppLock((s) => s.enabled);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const availability = useQuery({
    queryKey: ['device', 'app-lock'],
    queryFn: appLockAvailability,
  });
  const available = availability.data?.ok ?? false;

  return (
    <Screen title="Security">
      <Card>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <View style={{ flex: 1, gap: 4 }}>
            <Text variant="heading">App lock</Text>
            <Text muted>
              Ask for your fingerprint, face or device PIN when the app opens and after{' '}
              {String(LOCK_GRACE_MS / 1000)} seconds in the background.
            </Text>
          </View>
          <Switch
            accessibilityLabel="App lock"
            value={enabled}
            disabled={busy || !userId || (!available && !enabled)}
            trackColor={{ true: t.colors.primary, false: t.colors.input }}
            onValueChange={(on) => {
              if (!userId) return;
              setBusy(true);
              setMessage(null);
              void setAppLockEnabled(userId, on)
                .then((ok) => {
                  if (!ok) setMessage('The app lock was not turned on.');
                })
                .finally(() => {
                  setBusy(false);
                });
            }}
          />
        </View>
        {availability.data && !availability.data.ok ? (
          <Text muted>{availability.data.reason}</Text>
        ) : null}
      </Card>
      {message ? <Banner tone="warning">{message}</Banner> : null}
      <Card>
        <Text variant="heading">What stays on this phone</Text>
        <Text muted>
          Your sign-in token is kept in the device keystore. Attendance, leave and your expense
          claim list are cached for up to 7 days so you can read them offline. Payslips, documents
          and personal details are never stored on the phone, and screenshots are blocked on those
          screens. Signing out removes everything.
        </Text>
      </Card>
    </Screen>
  );
}
