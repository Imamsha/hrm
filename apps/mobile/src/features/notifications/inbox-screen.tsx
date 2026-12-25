import type { NotificationItem } from '@hrm/shared-types';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Button, Card, Text } from '@/components/primitives';
import { Choice, QueryState, Screen } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { useOnline } from '@/lib/offline';
import { useTheme } from '@/theme/theme';
import { ago, appPathFor, useInbox, useMarkAllRead, useMarkRead } from './notifications-api';

function Row({ n, onPress }: { n: NotificationItem; onPress: () => void }) {
  const t = useTheme();
  const unread = !n.readAt;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${unread ? 'Unread: ' : ''}${n.title}`}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        { borderRadius: t.radius.md, backgroundColor: pressed ? t.colors.muted : 'transparent' },
      ]}
    >
      <View style={[styles.dot, { backgroundColor: unread ? t.colors.primary : 'transparent' }]} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="label" style={unread ? { fontWeight: t.fontWeight.semibold } : undefined}>
          {n.title}
        </Text>
        {n.body ? (
          <Text variant="caption" muted>
            {n.body}
          </Text>
        ) : null}
        <Text variant="caption" muted>
          {ago(n.createdAt)}
        </Text>
      </View>
    </Pressable>
  );
}

/** Everything the server recorded for me, newest first (ADR-024). */
export function InboxScreen() {
  const router = useRouter();
  const online = useOnline();
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const inbox = useInbox(filter === 'unread');
  const markRead = useMarkRead();
  const markAll = useMarkAllRead();
  const items = inbox.data?.pages.flatMap((p) => p.items) ?? [];
  const unread = inbox.data?.pages[0]?.unread ?? 0;

  return (
    <Screen
      title="Inbox"
      refreshing={inbox.isRefetching && !inbox.isFetchingNextPage}
      onRefresh={() => void inbox.refetch()}
    >
      <Text muted>{unread ? `${String(unread)} unread` : 'You are up to date.'}</Text>
      <Choice
        label="Show"
        value={filter}
        options={[
          { value: 'all', label: 'All' },
          { value: 'unread', label: 'Unread' },
        ]}
        onChange={setFilter}
      />
      <QueryState
        pending={inbox.isPending && online}
        error={inbox.error && !inbox.data ? errorMessage(inbox.error) : null}
        errorTitle="Could not load your notifications"
        onRetry={() => void inbox.refetch()}
      />
      {!online && !inbox.data ? <Text muted>Your inbox needs a connection.</Text> : null}
      {inbox.data && !items.length ? (
        <Text muted>{filter === 'unread' ? 'No unread notifications.' : 'Nothing here yet.'}</Text>
      ) : null}
      {items.length ? (
        <Card>
          {items.map((n) => (
            <Row
              key={n.id}
              n={n}
              onPress={() => {
                if (!n.readAt) markRead.mutate(n.id);
                const path = appPathFor(n);
                if (path !== '/inbox') router.push(path);
              }}
            />
          ))}
        </Card>
      ) : null}
      {inbox.hasNextPage ? (
        <Button
          label="Load older"
          variant="outline"
          loading={inbox.isFetchingNextPage}
          onPress={() => void inbox.fetchNextPage()}
        />
      ) : null}
      {unread ? (
        <Button
          label="Mark all read"
          variant="outline"
          loading={markAll.isPending}
          disabled={!online}
          onPress={() => {
            markAll.mutate();
          }}
        />
      ) : null}
      <Button
        label="Notification settings"
        variant="outline"
        onPress={() => {
          router.push('/notification-settings');
        }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 10, paddingVertical: 10, alignItems: 'flex-start' },
  dot: { width: 8, height: 8, borderRadius: 4, marginTop: 7 },
});
