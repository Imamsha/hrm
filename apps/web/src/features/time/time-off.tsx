import type {
  LeavePreview,
  LeaveRequestItem,
  LeaveSessionValue,
  TimeConflictItem,
  WfhPreview,
  WfhRequestItem,
} from '@hrm/shared-types';
import {
  Alert,
  Badge,
  Button,
  DialogBody,
  DialogFooter,
  FormField,
  FormGrid,
  Input,
  Select,
  Textarea,
} from '@hrm/ui-web';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '@/lib/api';
import { newId } from '@/lib/id';
import { REQUEST_VARIANT, requestRange, SESSION_LABEL, TIME, useLeaveTypes } from './time-api';

/** Shared by leave and work from home: the same period rules, form and request list. */
export type TimeOffKind = 'leave' | 'wfh';
export type TimeOffRequest = LeaveRequestItem | WfhRequestItem;

const SESSION_OPTIONS = (Object.keys(SESSION_LABEL) as LeaveSessionValue[]).map((value) => ({
  value,
  label: SESSION_LABEL[value],
}));

const leaveTypeOf = (r: TimeOffRequest) => ('leaveType' in r ? r.leaveType : null);

const CONFLICT_TITLE: Record<TimeConflictItem['kind'], string> = {
  LEAVE: 'Leave',
  WFH: 'Work from home',
  ATTENDANCE: 'Attendance',
};

/** The existing records that stop a request, with their dates. */
export function ConflictList({ conflicts }: { conflicts: TimeConflictItem[] }) {
  if (!conflicts.length) return null;
  return (
    <Alert tone="destructive">
      <p className="font-medium">These dates conflict with existing records</p>
      <ul className="mt-1 list-disc pl-4" aria-label="Conflicts">
        {conflicts.map((c) => (
          <li key={`${c.kind}-${c.id ?? c.startDate}`} className="break-words">
            <span className="font-medium">{CONFLICT_TITLE[c.kind]}:</span> {c.message}
          </li>
        ))}
      </ul>
    </Alert>
  );
}

/** Apply for (or change a pending) leave or work-from-home period, with a live check. */
export function TimeOffForm({
  kind,
  request,
  onDone,
}: {
  kind: TimeOffKind;
  /** The caller's own pending request being changed. */
  request?: TimeOffRequest | null;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const leave = kind === 'leave';
  const base = `/me/${kind}/requests`;
  const types = useLeaveTypes(false, leave);
  const [form, setForm] = useState<{
    leaveTypeId: string;
    startDate: string;
    endDate: string;
    startSession: LeaveSessionValue;
    endSession: LeaveSessionValue;
    reason: string;
  }>({
    leaveTypeId: (request && leaveTypeOf(request)?.id) ?? '',
    startDate: request?.startDate ?? '',
    endDate: request?.endDate ?? '',
    startSession: request?.startSession ?? 'FULL',
    endSession: request?.endSession ?? 'FULL',
    reason: request?.reason ?? '',
  });
  const [preview, setPreview] = useState<LeavePreview | WfhPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { leaveTypeId, ...period } = form;
  const single = form.startDate !== '' && form.startDate === form.endDate;
  const body = {
    ...(leave ? { leaveTypeId } : {}),
    ...period,
    endDate: form.endDate || form.startDate,
    endSession: single ? form.startSession : form.endSession,
    reason: form.reason.trim() || null,
  };
  const ready = Boolean((!leave || leaveTypeId) && form.startDate);

  // One key per set of values: pressing Send again after a lost connection cannot apply twice.
  const attempt = useRef({ values: '', id: '' });
  const attemptId = () => {
    const values = JSON.stringify(body);
    if (attempt.current.values !== values) attempt.current = { values, id: newId() };
    return attempt.current.id;
  };

  useEffect(() => {
    if (!ready) return;
    let current = true;
    const t = setTimeout(() => {
      api
        .post<LeavePreview | WfhPreview>(
          `${base}/preview`,
          body,
          request ? { query: { editing: request.id } } : undefined,
        )
        .then((p) => {
          if (!current) return;
          setPreview(p);
          setError(null);
        })
        .catch((e: unknown) => {
          if (!current) return;
          setPreview(null);
          setError(errorMessage(e));
        });
    }, 300);
    return () => {
      current = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- body is derived from form
  }, [form, ready]);

  const save = useMutation({
    mutationFn: () =>
      request
        ? api.patch(`${base}/${request.id}`, body)
        : api.post(base, { ...body, clientRequestId: attemptId() }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: TIME });
      onDone();
    },
    onError: (e) => {
      setError(errorMessage(e));
    },
  });
  const set = (patch: Partial<typeof form>) => {
    setPreview(null);
    setForm((f) => ({ ...f, ...patch }));
  };
  const type = types.data?.find((t) => t.id === leaveTypeId);
  const halfDays = !leave || Boolean(type?.allowHalfDay);
  const conflicts = preview?.conflicts ?? [];
  const conflictText = new Set(conflicts.map((c) => c.message));
  const problems = (preview?.problems ?? []).filter((p) => !conflictText.has(p));
  const balance = preview && 'balance' in preview ? preview.balance : null;
  return (
    <>
      <DialogBody className="flex flex-col gap-4">
        {error ? <Alert tone="destructive">{error}</Alert> : null}
        <FormGrid>
          {leave ? (
            <FormField label="Leave type" required className="col-span-full">
              <Select
                value={leaveTypeId}
                onChange={(e) => {
                  set({ leaveTypeId: e.target.value });
                }}
                options={(types.data ?? []).map((t) => ({
                  value: t.id,
                  label: `${t.name}${t.isPaid ? '' : ' (unpaid)'}`,
                }))}
              />
            </FormField>
          ) : null}
          <FormField label="From" required>
            <Input
              type="date"
              value={form.startDate}
              onChange={(e) => {
                set({ startDate: e.target.value, endDate: form.endDate || e.target.value });
              }}
            />
          </FormField>
          <FormField label="To" required>
            <Input
              type="date"
              value={form.endDate}
              min={form.startDate}
              onChange={(e) => {
                set({ endDate: e.target.value });
              }}
            />
          </FormField>
          {halfDays ? (
            <>
              <FormField label={single ? 'Day' : 'First day'}>
                <Select
                  value={form.startSession}
                  onChange={(e) => {
                    set({ startSession: e.target.value as LeaveSessionValue });
                  }}
                  options={
                    single
                      ? SESSION_OPTIONS
                      : SESSION_OPTIONS.filter((o) => o.value !== 'FIRST_HALF')
                  }
                />
              </FormField>
              {!single ? (
                <FormField label="Last day">
                  <Select
                    value={form.endSession}
                    onChange={(e) => {
                      set({ endSession: e.target.value as LeaveSessionValue });
                    }}
                    options={SESSION_OPTIONS.filter((o) => o.value !== 'SECOND_HALF')}
                  />
                </FormField>
              ) : null}
            </>
          ) : null}
          <FormField label="Reason" className="col-span-full">
            <Textarea
              value={form.reason}
              onChange={(e) => {
                set({ reason: e.target.value });
              }}
            />
          </FormField>
        </FormGrid>
        <div aria-live="polite" className="flex flex-col gap-3">
          {preview ? (
            <>
              <ConflictList conflicts={conflicts} />
              <div className="rounded-md border border-border p-3 text-sm">
                <p className="font-medium">{preview.days} day(s)</p>
                {!leave ? (
                  <p className="text-muted-foreground">
                    Holidays and weekly offs are not counted. You still clock in on these days.
                  </p>
                ) : balance ? (
                  <p className="text-muted-foreground">
                    Available {balance.available} · after this{' '}
                    {(Number(balance.available) - Number(preview.days)).toFixed(2)}
                  </p>
                ) : (
                  <p className="text-muted-foreground">
                    No balance is tracked for this leave type.
                  </p>
                )}
                {problems.map((p) => (
                  <p key={p} className="text-destructive">
                    {p}
                  </p>
                ))}
              </div>
            </>
          ) : null}
        </div>
        {request ? (
          <p className="text-sm text-muted-foreground">
            Saving a change starts the approval again.
          </p>
        ) : null}
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button
          disabled={!ready || save.isPending || conflicts.length > 0}
          aria-busy={save.isPending}
          onClick={() => {
            save.mutate();
          }}
        >
          {request ? 'Save changes' : leave ? 'Apply' : 'Send request'}
        </Button>
      </DialogFooter>
    </>
  );
}

/** One request: what, when, why, who decides and what they said. */
export function RequestSummary({
  r,
  showEmployee,
}: {
  r: TimeOffRequest;
  showEmployee?: boolean | undefined;
}) {
  const heading = [
    showEmployee ? r.employee.displayName : null,
    leaveTypeOf(r)?.name ?? 'Work from home',
    `${r.days} day(s)`,
  ];
  const people: string[] = [];
  if (r.status === 'PENDING') people.push(`With ${r.approver?.displayName ?? 'HR'}`);
  if (r.decidedBy) people.push(`${r.status.toLowerCase()} by ${r.decidedBy}`);
  if (r.decisionNote) people.push(`“${r.decisionNote}”`);
  return (
    <div className="min-w-0 flex-1 basis-56 break-words">
      <p className="font-medium">{heading.filter(Boolean).join(' · ')}</p>
      <p className="text-muted-foreground">
        {requestRange(r)}
        {r.reason ? ` · ${r.reason}` : ''}
      </p>
      {people.length ? (
        <p className="text-muted-foreground first-letter:uppercase">{people.join(' · ')}</p>
      ) : null}
    </div>
  );
}

export function RequestList({
  label,
  empty,
  items,
  onCancel,
  onEdit,
  busy,
}: {
  label: string;
  empty: string;
  items: TimeOffRequest[];
  onCancel: (r: TimeOffRequest) => void;
  onEdit: (r: TimeOffRequest) => void;
  busy: boolean;
}) {
  if (!items.length) return <p className="px-4 py-3 text-muted-foreground">{empty}</p>;
  return (
    <ul className="divide-y divide-border" aria-label={label}>
      {items.map((r) => (
        <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 text-sm">
          <RequestSummary r={r} />
          <Badge variant={REQUEST_VARIANT[r.status]}>{r.status.toLowerCase()}</Badge>
          {r.status === 'PENDING' ? (
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Change request ${requestRange(r)}`}
              onClick={() => {
                onEdit(r);
              }}
            >
              Change
            </Button>
          ) : null}
          {r.status === 'PENDING' || r.status === 'APPROVED' ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              aria-label={`Cancel request ${requestRange(r)}`}
              onClick={() => {
                onCancel(r);
              }}
            >
              Cancel
            </Button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
