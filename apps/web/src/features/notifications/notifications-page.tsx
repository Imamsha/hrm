import type { NotificationItem } from '@hrm/shared-types';
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  EmptyState,
  Label,
  Skeleton,
} from '@hrm/ui-web';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Page, PageHeader } from '@/app/layout/page';
import { errorMessage } from '@/lib/api';
import { NotificationText } from './notification-bell';
import {
  useMarkAllRead,
  useMarkRead,
  useNotifications,
  usePreferences,
  useSetPreference,
} from './notifications-api';

function PushSettings() {
  const prefs = usePreferences();
  const set = useSetPreference();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Push notifications</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">
          Push messages go to the mobile app on phones where you are signed in. They show a short
          text only (no names, amounts or dates). Everything is always kept here.
        </p>
        {prefs.isPending ? <Skeleton className="h-24" /> : null}
        {prefs.data?.map((p) => (
          <div key={p.category} className="flex items-center gap-2">
            <Checkbox
              id={`push-${p.category}`}
              checked={p.pushEnabled}
              onCheckedChange={(v) => {
                set.mutate({ category: p.category, pushEnabled: v === true });
              }}
            />
            <Label htmlFor={`push-${p.category}`}>{p.label}</Label>
          </div>
        ))}
        {set.error ? <Alert tone="destructive">{errorMessage(set.error)}</Alert> : null}
      </CardContent>
    </Card>
  );
}

/** All notifications, newest first, with push settings (ADR-024). */
export function NotificationsPage() {
  const navigate = useNavigate();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const list = useNotifications(unreadOnly, 25);
  const markRead = useMarkRead();
  const markAll = useMarkAllRead();
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const unread = list.data?.pages[0]?.unread ?? 0;

  const open = (n: NotificationItem) => {
    if (!n.readAt) markRead.mutate(n.id);
    if (n.link) void navigate(n.link);
  };

  return (
    <Page>
      <PageHeader
        title="Notifications"
        description={unread ? `${String(unread)} unread` : 'You are up to date.'}
        actions={
          <>
            <Button
              variant="outline"
              onClick={() => {
                setUnreadOnly(!unreadOnly);
              }}
            >
              {unreadOnly ? 'Show all' : 'Unread only'}
            </Button>
            <Button
              variant="outline"
              disabled={!unread || markAll.isPending}
              onClick={() => {
                markAll.mutate();
              }}
            >
              Mark all read
            </Button>
          </>
        }
      />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_320px]">
        <Card>
          <CardContent className="flex flex-col divide-y divide-border p-0">
            {list.isPending ? <Skeleton className="m-4 h-40" /> : null}
            {list.error ? (
              <Alert tone="destructive" className="m-4">
                {errorMessage(list.error)}
              </Alert>
            ) : null}
            {list.data && !items.length ? (
              <EmptyState title={unreadOnly ? 'No unread notifications' : 'No notifications yet'} />
            ) : null}
            {items.map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => {
                  open(n);
                }}
                className="flex items-start gap-3 px-4 py-3 text-left hover:bg-accent"
              >
                <span
                  className={
                    n.readAt
                      ? 'mt-1.5 size-2 shrink-0'
                      : 'mt-1.5 size-2 shrink-0 rounded-full bg-primary'
                  }
                  aria-label={n.readAt ? undefined : 'Unread'}
                />
                <NotificationText n={n} />
              </button>
            ))}
            {list.hasNextPage ? (
              <div className="p-3 text-center">
                <Button
                  variant="ghost"
                  disabled={list.isFetchingNextPage}
                  onClick={() => void list.fetchNextPage()}
                >
                  Load older
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>
        <PushSettings />
      </div>
    </Page>
  );
}
