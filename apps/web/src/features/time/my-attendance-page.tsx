import { ApiClientError } from '@hrm/api-client';
import type {
  AttendanceDayItem,
  PunchDirectionValue,
  PunchItem,
  RegularizationItem,
  TodayAttendance,
} from '@hrm/shared-types';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  ErrorState,
  FormField,
  FormGrid,
  Input,
  Skeleton,
  Textarea,
} from '@hrm/ui-web';
import { regularizationSchema } from '@hrm/validation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, LogIn, LogOut } from 'lucide-react';
import { useRef, useState } from 'react';
import { Page, PageHeader } from '@/app/layout/page';
import { api, errorMessage } from '@/lib/api';
import { newId } from '@/lib/id';
import { AttendanceCalendar, DayDetails, WfhBadge } from './attendance-calendar';
import {
  clock,
  currentMonth,
  hm,
  localToIso,
  monthRange,
  REQUEST_VARIANT,
  STATUS_STYLE,
  TIME,
  useAttendanceRange,
  useMyRegularizations,
  useToday,
} from './time-api';

interface Position {
  latitude: string;
  longitude: string;
  accuracy: number;
  locatedAt: string;
}

const LOCATION_ERROR: Record<number, string> = {
  1: 'Allow this site to use your location in the browser, then try again. Your organization checks it when you clock in.',
  2: 'Your device could not find its location. Turn on location services and try again.',
  3: 'Finding your location took too long. Move near a window and try again.',
};

/** A fresh browser position for policies that require it. */
function currentPosition(): Promise<Position> {
  if (typeof navigator === 'undefined' || !('geolocation' in navigator))
    return Promise.reject(
      new Error('This browser cannot share a location. Use the mobile app or the kiosk QR code.'),
    );
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      (p) => {
        resolve({
          latitude: p.coords.latitude.toFixed(6),
          longitude: p.coords.longitude.toFixed(6),
          accuracy: Math.round(p.coords.accuracy),
          locatedAt: new Date(p.timestamp).toISOString(),
        });
      },
      (e) => {
        reject(new Error(LOCATION_ERROR[e.code] ?? 'Your location could not be read.'));
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 },
    );
  });
}

const PUNCH_SOURCE: Record<PunchItem['source'], string> = {
  WEB: 'web',
  MOBILE: 'mobile',
  QR: 'kiosk QR',
  BIOMETRIC_IMPORT: 'biometric',
  MANUAL: 'manual',
};
const WORK_MODE: Record<PunchItem['workMode'], string | null> = {
  OFFICE: 'at the office',
  WFH: 'from home',
  UNVERIFIED: null,
};

const punchLabel = (p: PunchItem, timeZone: string) =>
  [
    `${p.direction === 'IN' ? 'In' : 'Out'} ${clock(p.punchedAt, timeZone)}`,
    PUNCH_SOURCE[p.source],
    WORK_MODE[p.workMode],
  ]
    .filter(Boolean)
    .join(' · ');

/** What the location rules mean for the person today. */
function locationRule(t: TodayAttendance): string | null {
  if (t.day.wfh === 'FULL')
    return 'You are working from home today. Your location is not checked or stored.';
  if (t.allowed.geofence)
    return t.allowed.office
      ? `Clock in within ${String(t.allowed.office.radiusMeters)} m of ${t.allowed.office.name}. Your location is checked and recorded with each punch.`
      : 'You must be at your office to clock in, but no branch is assigned to you. Ask HR to assign one.';
  return t.allowed.geolocationRequired ? 'Your location is recorded with each punch.' : null;
}

export function ClockCard() {
  const queryClient = useQueryClient();
  const today = useToday();
  const [error, setError] = useState<string | null>(null);
  /** Kept until the server answers, so pressing again after a lost connection is not a new punch. */
  const attempt = useRef<{ direction: PunchDirectionValue; clientPunchId: string } | null>(null);
  const punch = useMutation({
    mutationFn: async (direction: PunchDirectionValue) => {
      const position = today.data?.allowed.geolocationRequired ? await currentPosition() : null;
      if (attempt.current?.direction !== direction)
        attempt.current = { direction, clientPunchId: newId() };
      return api.post<TodayAttendance>('/me/attendance/punches', {
        source: 'WEB',
        ...attempt.current,
        ...(position ?? {}),
      });
    },
    onSuccess: async () => {
      attempt.current = null;
      setError(null);
      await queryClient.invalidateQueries({ queryKey: TIME });
    },
    onError: async (e) => {
      setError(errorMessage(e));
      if (e instanceof ApiClientError && !e.isNetworkError) {
        attempt.current = null;
        // Refused as a duplicate: another device or tab may have clocked in; show the real state.
        if (e.status === 409) await queryClient.invalidateQueries({ queryKey: TIME });
      }
    },
  });
  if (today.isPending) return <Skeleton className="h-36" />;
  if (today.isError)
    return <ErrorState title="Could not load today" description={errorMessage(today.error)} />;
  const t = today.data;
  const s = STATUS_STYLE[t.day.status];
  const clockIn = t.nextDirection === 'IN';
  const blocked =
    t.blockedReason ??
    (t.allowed.web
      ? null
      : t.allowed.qr
        ? 'Web clock-in is not available to you; scan the QR code at your office kiosk.'
        : 'Web clock-in is not available to you.');
  const rule = blocked ? null : locationRule(t);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Today</CardTitle>
        <div className="flex flex-wrap gap-1">
          {t.day.wfh ? <WfhBadge session={t.day.wfh} /> : null}
          <Badge variant="outline">{s.label}</Badge>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {error ? <Alert tone="destructive">{error}</Alert> : null}
        <div className="flex flex-wrap items-center gap-4">
          <Button
            size="lg"
            onClick={() => {
              punch.mutate(t.nextDirection);
            }}
            disabled={punch.isPending || blocked !== null}
            aria-busy={punch.isPending}
            aria-describedby={blocked || rule ? 'clock-rule' : undefined}
          >
            {clockIn ? <LogIn /> : <LogOut />} {clockIn ? 'Clock in' : 'Clock out'}
          </Button>
          <div className="min-w-0 text-sm">
            <p>
              {t.day.shift
                ? `${t.day.shift.name}: ${clock(t.day.scheduledStart, t.timeZone)}–${clock(t.day.scheduledEnd, t.timeZone)}`
                : 'No shift scheduled'}
            </p>
            <p className="text-muted-foreground">
              In {clock(t.day.firstIn, t.timeZone)} · out {clock(t.day.lastOut, t.timeZone)} ·
              worked {hm(t.day.workedMinutes)}
              {t.day.lateMinutes ? ` · ${hm(t.day.lateMinutes)} late` : ''}
            </p>
          </div>
        </div>
        {blocked ? (
          <div id="clock-rule">
            <Alert tone="info">{blocked}</Alert>
          </div>
        ) : rule ? (
          <p id="clock-rule" className="text-sm text-muted-foreground">
            {rule}
          </p>
        ) : null}
        {t.punches.length ? (
          <ul className="flex flex-wrap gap-2 text-sm" aria-label="Today's punches">
            {t.punches.map((p) => (
              <li key={p.id}>
                <Badge variant={p.direction === 'IN' ? 'success' : 'neutral'}>
                  {punchLabel(p, t.timeZone)}
                </Badge>
              </li>
            ))}
          </ul>
        ) : null}
      </CardContent>
    </Card>
  );
}

function RegularizeForm({ day, onDone }: { day: AttendanceDayItem; onDone: () => void }) {
  const queryClient = useQueryClient();
  const [inAt, setIn] = useState(`${day.date}T09:30`);
  const [outAt, setOut] = useState(`${day.date}T18:30`);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (body: object) => api.post('/me/attendance/regularizations', body),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: TIME });
      onDone();
    },
    onError: (e) => {
      setError(errorMessage(e));
    },
  });
  return (
    <>
      <DialogBody className="flex flex-col gap-3">
        {error ? <Alert tone="destructive">{error}</Alert> : null}
        <FormGrid>
          <FormField label="In" required>
            <Input
              type="datetime-local"
              value={inAt}
              onChange={(e) => {
                setIn(e.target.value);
              }}
            />
          </FormField>
          <FormField label="Out" required>
            <Input
              type="datetime-local"
              value={outAt}
              onChange={(e) => {
                setOut(e.target.value);
              }}
            />
          </FormField>
          <FormField label="Reason" required className="col-span-full">
            <Textarea
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
              }}
            />
          </FormField>
        </FormGrid>
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button
          disabled={save.isPending}
          onClick={() => {
            const body = {
              date: day.date,
              requestedIn: localToIso(inAt),
              requestedOut: localToIso(outAt),
              reason,
            };
            const parsed = regularizationSchema.safeParse(body);
            if (!parsed.success) {
              setError(parsed.error.issues.map((i) => i.message).join('. '));
              return;
            }
            save.mutate(body);
          }}
        >
          Send request
        </Button>
      </DialogFooter>
    </>
  );
}

function MyRegularizations() {
  const queryClient = useQueryClient();
  const list = useMyRegularizations();
  const cancel = useMutation({
    mutationFn: (id: string) => api.post(`/me/attendance/regularizations/${id}/cancel`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: TIME }),
  });
  if (!list.data?.length) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>My regularization requests</CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        <ul className="divide-y divide-border" aria-label="My regularization requests">
          {list.data.map((r: RegularizationItem) => (
            <li key={r.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-sm">
              <span className="w-28 font-medium tabular-nums">{r.date}</span>
              <span className="text-muted-foreground">
                {clock(r.requestedIn)}–{clock(r.requestedOut)}
              </span>
              <span className="min-w-0 flex-1 basis-40 break-words">{r.reason}</span>
              <Badge variant={REQUEST_VARIANT[r.status]}>{r.status.toLowerCase()}</Badge>
              {r.status === 'PENDING' ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={cancel.isPending}
                  aria-label={`Cancel correction for ${r.date}`}
                  onClick={() => {
                    cancel.mutate(r.id);
                  }}
                >
                  Cancel
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${String(d.getUTCFullYear())}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Month view with day details; used for self-service and (read-only) for HR. */
export function AttendanceMonth({ base, self }: { base: string; self: boolean }) {
  const [month, setMonth] = useState(currentMonth);
  const { from, to } = monthRange(month);
  const range = useAttendanceRange(base, from, to);
  const [selected, setSelected] = useState<AttendanceDayItem | null>(null);
  const [regularizing, setRegularizing] = useState<AttendanceDayItem | null>(null);
  const day = selected
    ? (range.data?.days.find((d) => d.date === selected.date) ?? selected)
    : null;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="Previous month"
          onClick={() => {
            setMonth((m) => shiftMonth(m, -1));
          }}
        >
          <ChevronLeft />
        </Button>
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="Next month"
          onClick={() => {
            setMonth((m) => shiftMonth(m, 1));
          }}
        >
          <ChevronRight />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setMonth(currentMonth());
          }}
        >
          This month
        </Button>
      </div>
      {range.isPending ? (
        <Skeleton className="h-80" />
      ) : range.isError ? (
        <ErrorState title="Could not load attendance" description={errorMessage(range.error)} />
      ) : (
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-[1fr_22rem]">
          <AttendanceCalendar
            range={range.data}
            selected={day?.date ?? null}
            onSelect={setSelected}
          />
          <Card>
            <CardHeader>
              <CardTitle>{day ? day.date : 'Select a day'}</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {day ? (
                <>
                  <DayDetails day={day} timeZone={range.data.timeZone} />
                  {self &&
                  !day.pendingRegularization &&
                  day.date <= new Date().toISOString().slice(0, 10) &&
                  (day.status === 'ABSENT' ||
                    day.status === 'HALF_DAY' ||
                    day.missingPunch ||
                    day.lateMinutes > 0) ? (
                    <Button
                      variant="outline"
                      onClick={() => {
                        setRegularizing(day);
                      }}
                    >
                      Request regularization
                    </Button>
                  ) : null}
                </>
              ) : (
                <p className="text-muted-foreground">
                  Days show their status, worked time and flags.
                </p>
              )}
            </CardContent>
          </Card>
        </div>
      )}
      <Dialog
        open={regularizing !== null}
        onOpenChange={(o) => {
          if (!o) setRegularizing(null);
        }}
      >
        <DialogContent>
          <DialogHeader title="Request regularization" description={regularizing?.date} />
          {regularizing ? (
            <RegularizeForm
              day={regularizing}
              onDone={() => {
                setRegularizing(null);
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function MyAttendancePage() {
  return (
    <Page>
      <PageHeader
        title="My attendance"
        description="Clock in and out, review your days and correct missed punches."
      />
      <div className="flex flex-col gap-4">
        <ClockCard />
        <AttendanceMonth base="/me/attendance" self />
        <MyRegularizations />
      </div>
    </Page>
  );
}
