import { ApiClientError } from '@hrm/api-client';
import type { LeavePreview, LeaveSessionValue, WfhPreview } from '@hrm/shared-types';
import { leaveRequestSchema, wfhRequestSchema } from '@hrm/validation';
import { useQueryClient } from '@tanstack/react-query';
import { randomUUID } from 'expo-crypto';
import { useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { Button, Card, Text } from '@/components/primitives';
import { Banner, Choice, DateField, QueryState, Screen, TextField } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useOnline } from '@/lib/offline';
import {
  days,
  LEAVE,
  leaveTypeOf,
  SESSION_LABEL,
  type TimeOffKind,
  type TimeOffRequest,
  useLeaveBalances,
  useTimeOffRequests,
} from './leave-api';

const SESSIONS = (Object.keys(SESSION_LABEL) as LeaveSessionValue[]).map((value) => ({
  value,
  label: SESSION_LABEL[value],
}));

const isoToday = () => {
  const d = new Date();
  return `${String(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const FIELDS = ['leaveTypeId', 'startDate', 'endDate', 'startSession', 'reason'] as const;
type Errors = Partial<Record<(typeof FIELDS)[number] | 'form', string>>;

/** Loads the pending request being changed, then shows the form. */
export function LeaveRequestScreen({
  kind = 'leave',
  editId,
}: {
  kind?: TimeOffKind;
  editId?: string | undefined;
}) {
  const list = useTimeOffRequests(kind, Boolean(editId));
  if (!editId) return <RequestForm kind={kind} request={null} />;
  const request = list.data?.find((r) => r.id === editId && r.status === 'PENDING');
  if (request) return <RequestForm kind={kind} request={request} />;
  return (
    <Screen title="Change request">
      <QueryState
        pending={list.isPending}
        error={
          list.error
            ? errorMessage(list.error)
            : list.isPending
              ? null
              : 'It was already decided or cancelled.'
        }
        errorTitle="This request cannot be changed"
        onRetry={() => void list.refetch()}
      />
    </Screen>
  );
}

/** Check the days and conflicts with the server, then send for approval. */
function RequestForm({ kind, request }: { kind: TimeOffKind; request: TimeOffRequest | null }) {
  const leave = kind === 'leave';
  const base = `/me/${kind}/requests`;
  const router = useRouter();
  const online = useOnline();
  const queryClient = useQueryClient();
  const balances = useLeaveBalances(leave);
  const [leaveTypeId, setLeaveTypeId] = useState<string | null>(
    (request && leaveTypeOf(request)?.id) ?? null,
  );
  const [startDate, setStartDate] = useState(request?.startDate ?? isoToday());
  const [endDate, setEndDate] = useState(request?.endDate ?? isoToday());
  const [startSession, setStartSession] = useState<LeaveSessionValue>(
    request?.startSession ?? 'FULL',
  );
  const [endSession, setEndSession] = useState<LeaveSessionValue>(request?.endSession ?? 'FULL');
  const [reason, setReason] = useState(request?.reason ?? '');
  const [preview, setPreview] = useState<LeavePreview | WfhPreview | null>(null);
  // One key per set of values: sending again after a lost connection cannot apply twice.
  const attempt = useRef({ values: '', id: '' });
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);

  const body = () => {
    const parsed = (leave ? leaveRequestSchema : wfhRequestSchema).safeParse({
      ...(leave ? { leaveTypeId: leaveTypeId ?? '' } : {}),
      startDate,
      endDate,
      startSession,
      endSession: startDate === endDate ? startSession : endSession,
      reason,
    });
    if (parsed.success) return parsed.data;
    const next: Errors = {};
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0] ?? 'form') as keyof Errors;
      next[key] ??= issue.message;
    }
    setErrors(next);
    return null;
  };

  const run = async (submit: boolean) => {
    const b = body();
    if (!b) return;
    setBusy(true);
    setErrors({});
    try {
      if (submit) {
        const values = JSON.stringify(b);
        if (attempt.current.values !== values) attempt.current = { values, id: randomUUID() };
        if (request) await api.patch(`${base}/${request.id}`, b);
        else await api.post(base, { ...b, clientRequestId: attempt.current.id });
        await queryClient.invalidateQueries({ queryKey: LEAVE });
        router.back();
      } else {
        setPreview(
          await api.post<LeavePreview | WfhPreview>(
            `${base}/preview`,
            b,
            request ? { query: { editing: request.id } } : undefined,
          ),
        );
      }
    } catch (e) {
      const field = e instanceof ApiClientError ? e.details[0]?.path : undefined;
      const key: keyof Errors = (FIELDS as readonly string[]).includes(field ?? '')
        ? (field as keyof Errors)
        : 'form';
      setErrors({ [key]: errorMessage(e) });
      // Refused on sending: the dates must be checked again.
      if (submit && e instanceof ApiClientError && !e.isNetworkError) setPreview(null);
    } finally {
      setBusy(false);
    }
  };

  const change =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      set(v);
      setPreview(null);
    };

  const balance = preview && 'balance' in preview ? preview.balance : null;

  return (
    <Screen
      title={request ? 'Change request' : leave ? 'Apply for leave' : 'Request work from home'}
    >
      {!online ? <Banner tone="warning">You are offline. Connect to send a request.</Banner> : null}
      {request ? <Text muted>Saving a change starts the approval again.</Text> : null}
      {leave ? (
        <Choice
          label="Leave type"
          value={leaveTypeId}
          options={(balances.data ?? []).map((b) => ({
            value: b.leaveType.id,
            label: b.leaveType.tracksBalance
              ? `${b.leaveType.name} (${days(b.available)})`
              : b.leaveType.name,
          }))}
          onChange={change(setLeaveTypeId)}
          error={errors.leaveTypeId}
        />
      ) : (
        <Text muted>You still clock in on these days. Your location is not checked or stored.</Text>
      )}
      <DateField
        label="From"
        value={startDate}
        onChange={(v) => {
          change(setStartDate)(v);
          if (endDate < v) setEndDate(v);
        }}
        error={errors.startDate}
      />
      <Choice
        label={startDate === endDate ? 'Day' : 'First day'}
        value={startSession}
        options={
          startDate === endDate ? SESSIONS : SESSIONS.filter((s) => s.value !== 'FIRST_HALF')
        }
        onChange={change(setStartSession)}
        error={errors.startSession}
      />
      <DateField label="To" value={endDate} onChange={change(setEndDate)} error={errors.endDate} />
      {startDate !== endDate ? (
        <Choice
          label="Last day"
          value={endSession}
          options={SESSIONS.filter((s) => s.value !== 'SECOND_HALF')}
          onChange={change(setEndSession)}
        />
      ) : null}
      <TextField
        label="Reason"
        value={reason}
        onChangeText={change(setReason)}
        multiline
        maxLength={1000}
        error={errors.reason}
      />
      {errors.form ? <Banner tone="destructive">{errors.form}</Banner> : null}
      {preview ? (
        <Card>
          <Text variant="heading">{days(preview.days)}</Text>
          {balance ? (
            <Text muted>
              {balance.leaveType.tracksBalance
                ? `Available now: ${days(balance.available)}`
                : 'This leave type has no balance.'}
            </Text>
          ) : null}
          {preview.problems.map((p) => (
            <Banner key={p} tone="destructive">
              {p}
            </Banner>
          ))}
        </Card>
      ) : null}
      {preview && preview.problems.length === 0 ? (
        <Button
          label={request ? 'Save changes' : 'Send for approval'}
          loading={busy}
          disabled={!online}
          onPress={() => void run(true)}
        />
      ) : (
        <Button
          label="Check days"
          loading={busy}
          disabled={!online}
          onPress={() => void run(false)}
        />
      )}
    </Screen>
  );
}
