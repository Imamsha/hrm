import type { NotificationItem } from '@hrm/shared-types';
import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Tooltip,
} from '@hrm/ui-web';
import { Bell } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import {
  useMarkAllRead,
  useMarkRead,
  useNotifications,
  useUnreadCount,
  when,
} from './notifications-api';

/** One row of the inbox (shared by the bell and the page). */
export function NotificationText({ n }: { n: NotificationItem }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className={cn('truncate', !n.readAt && 'font-semibold')}>{n.title}</span>
      {n.body ? <span className="truncate text-sm text-muted-foreground">{n.body}</span> : null}
      <span className="text-xs text-muted-foreground">{when(n.createdAt)}</span>
    </span>
  );
}

/** Header bell: unread count and the latest notifications (ADR-024). */
export function NotificationBell() {
  const navigate = useNavigate();
  const unread = useUnreadCount().data?.unread ?? 0;
  const [isOpen, setOpen] = useState(false);
  const list = useNotifications(false, 8, isOpen);
  const markRead = useMarkRead();
  const markAll = useMarkAllRead();
  const items = list.data?.pages[0]?.items ?? [];
  const label = unread ? `Notifications, ${String(unread)} unread` : 'Notifications';

  const open = (n: NotificationItem) => {
    if (!n.readAt) markRead.mutate(n.id);
    void navigate(n.link ?? '/notifications');
  };

  return (
    <DropdownMenu
      open={isOpen}
      onOpenChange={(o) => {
        setOpen(o);
        if (o && list.data) void list.refetch();
      }}
    >
      <Tooltip content="Notifications">
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label={label} className="relative">
            <Bell />
            {unread ? (
              <span
                aria-hidden="true"
                className="absolute -top-0.5 -right-0.5 flex min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] leading-4 font-semibold text-destructive-foreground"
              >
                {unread > 99 ? '99+' : String(unread)}
              </span>
            ) : null}
          </Button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-80">
        <div className="flex items-center justify-between">
          <DropdownMenuLabel>Notifications</DropdownMenuLabel>
          {unread ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={(e) => {
                e.preventDefault();
                markAll.mutate();
              }}
            >
              Mark all read
            </Button>
          ) : null}
        </div>
        <DropdownMenuSeparator />
        {items.length ? (
          items.map((n) => (
            <DropdownMenuItem
              key={n.id}
              onSelect={() => {
                open(n);
              }}
              className="items-start"
            >
              {!n.readAt ? (
                <span
                  className="mt-1.5 size-2 shrink-0 rounded-full bg-primary"
                  aria-label="Unread"
                />
              ) : (
                <span className="size-2 shrink-0" />
              )}
              <NotificationText n={n} />
            </DropdownMenuItem>
          ))
        ) : (
          <p className="px-2 py-6 text-center text-sm text-muted-foreground">
            {list.isFetching && !list.data ? 'Loading…' : 'Nothing new.'}
          </p>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() => {
            void navigate('/notifications');
          }}
        >
          See all and notification settings
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
