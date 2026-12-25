import { ApiClientError } from '@hrm/api-client';
import type { AttendanceRangeItem, TodayAttendance } from '@hrm/shared-types';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as Location from 'expo-location';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';
import { Button, Card, StatusPill, Text } from '@/components/primitives';
import { Banner, ListRow, QueryState, Screen } from '@/components/ui';
import { useAuth } from '@/features/auth/auth-store';
import { api, errorMessage } from '@/lib/api';
import { time } from '@/lib/format';
import { useOnline } from '@/lib/offline';
import {
  dismissRejected,
  enqueuePunch,
  newPunchId,
  nextDirection,
  TODAY_KEY,
  usePunchQueue,
} from './punch-queue';

const hm = (m: number) => `${String(Math.floor(m / 60))}h ${String(m % 60)}m`;

const STATUS_LABEL: Record<string, string> = {
  PRESENT: 'Present',
  HALF_DAY: 'Half day',
  ABSENT: 'Absent',
  ON_LEAVE: 'On leave',
  WEEKLY_OFF: 'Weekly off',
  HOLIDAY: 'Holiday',
  PENDING: 'Pending',
};

const monthRange = (d = new Date()) => {
  const p = (n: number) => String(n).padStart(2, '0');
  const y = d.getFullYear();
  const m = d.getMonth() + 1;
  return { from: `${String(y)}-${p(m)}-01`, to: `${String(y)}-${p(m)}-${p(d.getDate())}` };
};

/** Location at the moment of the punch, only when the organization requires it (ADR-023). */
async function currentLocation(): Promise<{ latitude: string; longitude: string }> {
  const permission = await Location.requestForegroundPermissionsAsync();
  if (!permission.granted)
    throw new Error(
      'Allow location access for this app to clock in. Your organization requires it.',
    );
  const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
  return {
    latitude: pos.coords.latitude.toFixed(6),
    longitude: pos.coords.longitude.toFixed(6),
  };
}

/** Clock in/out (online, offline-queued or with the kiosk QR code) and this month's days. */
export function AttendanceScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const online = useOnline();
  const userId = useAuth((s) => s.session?.user.id);
  const queue = usePunchQueue();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'destructive'; text: string } | null>(
    null,
  );
  const today = useQuery({
    queryKey: TODAY_KEY,
    queryFn: () => api.get<TodayAttendance>('/me/attendance/today'),
  });
  const range = monthRange();
  const month = useQuery({
    queryKey: ['time', 'month', range.from],
    queryFn: () => api.get<AttendanceRangeItem>('/me/attendance', { query: range }),
  });

  const d = today.data;
  const direction = nextDirection(d, queue.items);
  const label = direction === 'IN' ? 'Clock in' : 'Clock out';
  const offlineAllowed = (d?.allowed.offlineMaxHours ?? 0) > 0;

  const queueOffline = async (
    clientPunchId: string,
    loc: { latitude: string; longitude: string } | null,
  ) => {
    if (!userId) return;
    if (!offlineAllowed) throw new Error('You are offline, and offline clock-in is turned off.');
    await enqueuePunch(userId, {
      clientPunchId,
      direction,
      capturedAt: new Date().toISOString(),
      ...(loc ?? {}),
    });
    setMessage({
      tone: 'success',
      text: `${label} saved on this phone at ${time(new Date().toISOString())}. It will be sent when you are online.`,
    });
  };

  const punch = async () => {
    if (!d) return;
    setBusy(true);
    setMessage(null);
    try {
      const loc = d.allowed.geolocationRequired ? await currentLocation() : null;
      // One id per tap: if the request reached the server before the connection dropped, the
      // queued retry is recognised as the same punch instead of recorded twice.
      const clientPunchId = newPunchId();
      if (!online) {
        await queueOffline(clientPunchId, loc);
        return;
      }
      try {
        const next = await api.post<TodayAttendance>('/me/attendance/punches', {
          source: 'MOBILE',
          direction,
          clientPunchId,
          ...(loc ?? {}),
        });
        queryClient.setQueryData(TODAY_KEY, next);
        setMessage({ tone: 'success', text: `${label} recorded.` });
      } catch (err) {
        if (err instanceof ApiClientError && err.isNetworkError)
          await queueOffline(clientPunchId, loc);
        else throw err;
      }
    } catch (err) {
      setMessage({ tone: 'destructive', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  const blockedReason = !d
    ? null
    : !d.allowed.mobile
      ? d.allowed.qr
        ? 'Clocking in from the app is turned off. Scan the kiosk QR code instead.'
        : 'Clocking in from the app is turned off by your organization.'
      : null;

  return (
    <Screen
      title="Attendance"
      refreshing={today.isRefetching}
      onRefresh={() => {
        void today.refetch();
        void month.refetch();
      }}
    >
      {!online ? (
        <Banner tone="warning">
          {d
            ? `You are offline. Showing what was last loaded${offlineAllowed ? '; clock-ins are saved and sent later' : ''}.`
            : 'You are offline. Connect once to load your attendance.'}
        </Banner>
      ) : null}
      <QueryState
        pending={today.isPending && online}
        error={today.error && !d ? errorMessage(today.error) : null}
        errorTitle="Could not load today"
        onRetry={() => void today.refetch()}
      />
      {d ? (
        <>
          <Card>
            <Text variant="caption" muted>
              Today
            </Text>
            <Text variant="heading">
              {d.day.shift
                ? `${d.day.shift.name} ${time(d.day.scheduledStart, d.timeZone)}–${time(d.day.scheduledEnd, d.timeZone)}`
                : 'No shift'}
            </Text>
            <Text muted>
              In {time(d.day.firstIn, d.timeZone)} · Out {time(d.day.lastOut, d.timeZone)} ·{' '}
              {hm(d.day.workedMinutes)}
            </Text>
            {d.allowed.geolocationRequired ? (
              <Text variant="caption" muted>
                Your location is recorded with each punch.
              </Text>
            ) : null}
          </Card>
          {blockedReason ? (
            <Banner>{blockedReason}</Banner>
          ) : (
            <Button label={label} loading={busy} onPress={() => void punch()} />
          )}
          {d.allowed.qr ? (
            <Button
              label="Scan kiosk QR code"
              variant="outline"
              disabled={!online}
              onPress={() => {
                router.push('/scan');
              }}
            />
          ) : null}
          {message ? <Banner tone={message.tone}>{message.text}</Banner> : null}
        </>
      ) : null}

      {queue.items.length ? (
        <Card>
          <Text variant="heading">Waiting to be sent</Text>
          {queue.items.map((p) => (
            <ListRow
              key={p.clientPunchId}
              title={p.direction === 'IN' ? 'Clock in' : 'Clock out'}
              subtitle={`Saved offline at ${time(p.capturedAt)}`}
            />
          ))}
          {queue.sending ? <Text muted>Sending…</Text> : null}
        </Card>
      ) : null}
      {queue.rejected.length ? (
        <Banner tone="destructive">
          <Text variant="label">Some offline punches were not accepted</Text>
          {queue.rejected.map((r) => (
            <Text key={r.punch.clientPunchId} muted>
              {r.punch.direction === 'IN' ? 'Clock in' : 'Clock out'} at {time(r.punch.capturedAt)}:{' '}
              {r.message}
            </Text>
          ))}
          <View style={{ alignSelf: 'flex-start' }}>
            <Button label="Dismiss" variant="outline" onPress={dismissRejected} />
          </View>
        </Banner>
      ) : null}

      {d?.punches.length ? (
        <Card>
          <Text variant="heading">Punches</Text>
          {d.punches.map((p) => (
            <ListRow
              key={p.id}
              title={`${p.direction === 'IN' ? 'In' : 'Out'} ${time(p.punchedAt, d.timeZone)}`}
              subtitle={[
                p.source === 'QR' ? 'Kiosk QR' : p.source.toLowerCase(),
                p.capturedOffline ? 'sent later (offline)' : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            />
          ))}
        </Card>
      ) : null}

      {month.data ? (
        <Card>
          <Text variant="heading">This month</Text>
          <Text muted>
            Present {String(month.data.totals.present)} · Absent {String(month.data.totals.absent)}{' '}
            · Leave {String(month.data.totals.onLeave)}
          </Text>
          {[...month.data.days].reverse().map((day) => (
            <View
              key={day.date}
              style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 4 }}
            >
              <Text>{day.date}</Text>
              <StatusPill
                tone={
                  day.status === 'PRESENT'
                    ? 'success'
                    : day.status === 'ABSENT'
                      ? 'destructive'
                      : 'neutral'
                }
                label={day.holidayName ?? STATUS_LABEL[day.status] ?? day.status}
              />
            </View>
          ))}
        </Card>
      ) : null}
    </Screen>
  );
}
