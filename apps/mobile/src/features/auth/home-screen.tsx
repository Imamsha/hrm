import type { TodayAttendance } from '@hrm/shared-types';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { Button, Card, Text } from '@/components/primitives';
import { Banner, Screen } from '@/components/ui';
import { days, useLeaveBalances } from '@/features/leave/leave-api';
import { TODAY_KEY, usePunchQueue } from '@/features/time/punch-queue';
import { api } from '@/lib/api';
import { time } from '@/lib/format';
import { useOnline } from '@/lib/offline';
import { useUnreadCount } from '@/features/notifications/notifications-api';
import { useAuth } from './auth-store';

function TodayCard() {
  const router = useRouter();
  const queued = usePunchQueue((s) => s.items.length);
  const today = useQuery({
    queryKey: TODAY_KEY,
    queryFn: () => api.get<TodayAttendance>('/me/attendance/today'),
  });
  const d = today.data;
  return (
    <Card>
      <Text variant="caption" muted>
        Today
      </Text>
      {d ? (
        <Text variant="heading">
          {d.day.firstIn
            ? `In at ${time(d.day.firstIn, d.timeZone)}${d.day.lastOut ? ` · out ${time(d.day.lastOut, d.timeZone)}` : ''}`
            : 'Not clocked in yet'}
        </Text>
      ) : (
        <Text muted>{today.isPending ? 'Loading…' : 'Not available offline yet'}</Text>
      )}
      {queued ? (
        <Text muted>
          {String(queued)} offline punch{queued === 1 ? '' : 'es'} waiting to be sent
        </Text>
      ) : null}
      <Button
        label="Open attendance"
        variant="outline"
        onPress={() => {
          router.push('/attendance');
        }}
      />
    </Card>
  );
}

function LeaveCard() {
  const balances = useLeaveBalances();
  const tracked = (balances.data ?? []).filter((b) => b.leaveType.tracksBalance).slice(0, 3);
  if (!tracked.length) return null;
  return (
    <Card>
      <Text variant="caption" muted>
        Leave available
      </Text>
      {tracked.map((b) => (
        <Text key={b.leaveType.id}>
          {b.leaveType.name}: {days(b.available)}
        </Text>
      ))}
    </Card>
  );
}

function InboxCard({ self }: { self: boolean }) {
  const router = useRouter();
  const unread = useUnreadCount().data?.unread ?? 0;
  return (
    <Card>
      <Text variant="caption" muted>
        Inbox
      </Text>
      <Text variant="heading">
        {unread ? `${String(unread)} unread notification${unread === 1 ? '' : 's'}` : 'Nothing new'}
      </Text>
      <Button
        label="Open inbox"
        variant="outline"
        onPress={() => {
          router.push('/inbox');
        }}
      />
      {self ? (
        <Button
          label="Payslips"
          variant="outline"
          onPress={() => {
            router.push('/payslips');
          }}
        />
      ) : null}
    </Card>
  );
}

export function HomeScreen() {
  const online = useOnline();
  const session = useAuth((s) => s.session);
  const offlineSession = useAuth((s) => s.offline);
  if (!session) return null;
  const org = session.activeOrganization;
  const can = (p: string) => session.permissions.includes(p as never);

  return (
    <Screen>
      <Text variant="title" accessibilityRole="header">
        Hello, {session.user.fullName.split(' ')[0]}
      </Text>
      <Text muted>{org?.organizationName ?? 'No organization'}</Text>
      {!online || offlineSession ? (
        <Banner tone="warning">
          {online
            ? 'Reconnecting to the server…'
            : 'You are offline. You can read recent attendance, leave and claims, and clock in; it is sent when you reconnect.'}
        </Banner>
      ) : null}
      {can('attendance.self.use') ? <TodayCard /> : null}
      {can('leave.self.use') ? <LeaveCard /> : null}
      {online ? <InboxCard self={can('employees.self.access')} /> : null}
    </Screen>
  );
}
