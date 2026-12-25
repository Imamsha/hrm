import { ApiClientError } from '@hrm/api-client';
import type { LeavePreview, LeaveRequestItem, LeaveSessionValue } from '@hrm/shared-types';
import { leaveRequestSchema } from '@hrm/validation';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Button, Card, Text } from '@/components/primitives';
import { Banner, Choice, DateField, Screen, TextField } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useOnline } from '@/lib/offline';
import { days, LEAVE, SESSION_LABEL, useLeaveBalances } from './leave-api';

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

/** Apply for leave: check the days and balance with the server, then send for approval. */
export function LeaveRequestScreen() {
  const router = useRouter();
  const online = useOnline();
  const queryClient = useQueryClient();
  const balances = useLeaveBalances();
  const [leaveTypeId, setLeaveTypeId] = useState<string | null>(null);
  const [startDate, setStartDate] = useState(isoToday());
  const [endDate, setEndDate] = useState(isoToday());
  const [startSession, setStartSession] = useState<LeaveSessionValue>('FULL');
  const [endSession, setEndSession] = useState<LeaveSessionValue>('FULL');
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState<LeavePreview | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);

  const body = () => {
    const parsed = leaveRequestSchema.safeParse({
      leaveTypeId: leaveTypeId ?? '',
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
        await api.post<LeaveRequestItem>('/me/leave/requests', b);
        await queryClient.invalidateQueries({ queryKey: LEAVE });
        router.back();
      } else {
        setPreview(await api.post<LeavePreview>('/me/leave/requests/preview', b));
      }
    } catch (e) {
      const field = e instanceof ApiClientError ? e.details[0]?.path : undefined;
      const key: keyof Errors = (FIELDS as readonly string[]).includes(field ?? '')
        ? (field as keyof Errors)
        : 'form';
      setErrors({ [key]: errorMessage(e) });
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

  return (
    <Screen title="Apply for leave">
      {!online ? (
        <Banner tone="warning">You are offline. Connect to apply for leave.</Banner>
      ) : null}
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
      <DateField
        label="From"
        value={startDate}
        onChange={change(setStartDate)}
        error={errors.startDate}
      />
      <Choice
        label="From session"
        value={startSession}
        options={SESSIONS}
        onChange={change(setStartSession)}
        error={errors.startSession}
      />
      <DateField label="To" value={endDate} onChange={change(setEndDate)} error={errors.endDate} />
      {startDate !== endDate ? (
        <Choice
          label="To session"
          value={endSession}
          options={SESSIONS}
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
          {preview.balance ? (
            <Text muted>
              {preview.balance.leaveType.tracksBalance
                ? `Available now: ${days(preview.balance.available)}`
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
          label="Send for approval"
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
