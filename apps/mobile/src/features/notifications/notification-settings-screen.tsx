import { useState } from 'react';
import { StyleSheet, Switch, View } from 'react-native';
import { Button, Card, Text } from '@/components/primitives';
import { Banner, QueryState, Screen } from '@/components/ui';
import { useAuth } from '@/features/auth/auth-store';
import { errorMessage } from '@/lib/api';
import { useTheme } from '@/theme/theme';
import { usePushPreferences, useSetPushPreference } from './notifications-api';
import { disablePush, enablePush, usePushStatus } from './push';

const STATUS_TEXT = {
  unknown: 'Checking…',
  on: 'Push is on for this phone.',
  off: 'Push is off for this phone.',
  unconfigured: 'This build of the app is not set up for push notifications.',
  unavailable: 'Push is not available on this phone right now.',
} as const;

/** Push on this phone and per-category switches; the inbox always keeps everything. */
export function NotificationSettingsScreen() {
  const t = useTheme();
  const userId = useAuth((s) => s.session?.user.id);
  const { status, detail } = usePushStatus();
  const prefs = usePushPreferences();
  const set = useSetPushPreference();
  const [busy, setBusy] = useState(false);
  const [denied, setDenied] = useState(false);

  return (
    <Screen title="Notifications">
      <Card>
        <Text variant="heading">This phone</Text>
        <Text>{STATUS_TEXT[status]}</Text>
        {detail && status !== 'on' ? <Text muted>{detail}</Text> : null}
        <Text variant="caption" muted>
          Push messages show a short text only, never names, amounts or dates. Open the app to see
          the details.
        </Text>
        {denied ? (
          <Banner tone="warning">
            Notifications are blocked for HRM Platform. Allow them in the phone settings.
          </Banner>
        ) : null}
        {userId && status !== 'on' && status !== 'unconfigured' ? (
          <Button
            label="Turn on push"
            loading={busy}
            onPress={() => {
              setBusy(true);
              void enablePush(userId)
                .then((s) => {
                  setDenied(s === 'off');
                })
                .finally(() => {
                  setBusy(false);
                });
            }}
          />
        ) : null}
        {userId && status === 'on' ? (
          <Button
            label="Turn off push on this phone"
            variant="outline"
            loading={busy}
            onPress={() => {
              setBusy(true);
              void disablePush(userId).finally(() => {
                setBusy(false);
              });
            }}
          />
        ) : null}
      </Card>
      <Card>
        <Text variant="heading">Send push for</Text>
        <QueryState
          pending={prefs.isPending}
          error={prefs.error ? errorMessage(prefs.error) : null}
          errorTitle="Could not load your settings"
          onRetry={() => void prefs.refetch()}
        />
        {prefs.data?.map((p) => (
          <View key={p.category} style={styles.row}>
            <Text style={{ flex: 1 }}>{p.label}</Text>
            <Switch
              accessibilityLabel={p.label}
              value={p.pushEnabled}
              trackColor={{ true: t.colors.primary, false: t.colors.input }}
              onValueChange={(v) => {
                set.mutate({ category: p.category, pushEnabled: v });
              }}
            />
          </View>
        ))}
        {set.error ? <Banner tone="destructive">{errorMessage(set.error)}</Banner> : null}
        <Text variant="caption" muted>
          Everything is still kept in your inbox when push is off.
        </Text>
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 },
});
