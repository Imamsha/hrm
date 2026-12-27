import type {
  ApprovalInbox,
  ApprovalTaskItem,
  ExpenseClaimItem,
  TimesheetItem,
  TravelRequestItem,
} from '@hrm/shared-types';
import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/features/auth/auth-store';
import { NOTES } from '@/features/notifications/notifications-api';
import { leaveTypeOf, requestRange } from '@/features/leave/leave-api';
import { api } from '@/lib/api';
import { inr } from '@/lib/format';

/** Not in the offline cache: a decision needs a connection, and the list carries team details. */
export const APPROVALS = ['approvals'] as const;

export type ApprovalKind =
  'task' | 'leave' | 'wfh' | 'regularization' | 'claim' | 'trip' | 'timesheet';

/** One item waiting for my decision, from any of the approval sources. */
export interface PendingApproval {
  key: string;
  kind: ApprovalKind;
  /** Where the decision goes (`POST`, body `{ decision, note }`). */
  decidePath: string;
  heading: string;
  who: string;
  lines: string[];
  at: string;
}

const KIND_LABEL: Record<ApprovalKind, string> = {
  task: 'Approval step',
  leave: 'Leave',
  wfh: 'Work from home',
  regularization: 'Attendance correction',
  claim: 'Expense claim',
  trip: 'Trip',
  timesheet: 'Timesheet',
};
export const kindLabel = (k: ApprovalKind) => KIND_LABEL[k];

const PROCESS_LABEL: Record<string, string> = {
  LEAVE_REQUEST: 'Leave request',
  WFH_REQUEST: 'Work-from-home request',
  EXPENSE_CLAIM: 'Expense claim',
  TRAVEL_REQUEST: 'Trip request',
  TIMESHEET: 'Timesheet',
  RESIGNATION: 'Resignation',
};

const hhmm = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false });

export function fromTasks(tasks: ApprovalTaskItem[]): PendingApproval[] {
  return tasks.map((t) => ({
    key: `task:${t.id}`,
    kind: 'task',
    decidePath: `/approvals/${t.id}/decision`,
    heading: PROCESS_LABEL[t.process] ?? t.process,
    who: t.requester.displayName,
    lines: [
      t.summary,
      `Step ${String(t.stepNumber)} of ${String(t.stepCount)}: ${t.stepName}`,
      ...(t.onBehalfOf ? [`On behalf of ${t.onBehalfOf.displayName}`] : []),
      ...(t.escalatedFrom ? [`Escalated from ${t.escalatedFrom.displayName}`] : []),
      ...(t.overdue ? ['Overdue'] : []),
    ],
    at: t.createdAt,
  }));
}

export function fromInbox(inbox: ApprovalInbox): PendingApproval[] {
  return [
    ...[...inbox.leave, ...inbox.wfh]
      .filter((l) => l.canDecide && l.status === 'PENDING')
      .map<PendingApproval>((l) => ({
        key: `${'leaveType' in l ? 'leave' : 'wfh'}:${l.id}`,
        kind: 'leaveType' in l ? 'leave' : 'wfh',
        decidePath: `/${'leaveType' in l ? 'leave' : 'wfh'}/requests/${l.id}/decision`,
        heading: leaveTypeOf(l)?.name ?? 'Work from home',
        who: l.employee.displayName,
        lines: [
          requestRange(l),
          `${l.days.replace(/\.0+$/, '')} day${Number(l.days) === 1 ? '' : 's'}`,
          ...(l.reason ? [l.reason] : []),
        ],
        at: l.createdAt,
      })),
    ...inbox.regularizations
      .filter((r) => r.status === 'PENDING')
      .map<PendingApproval>((r) => ({
        key: `regularization:${r.id}`,
        kind: 'regularization',
        decidePath: `/attendance/regularizations/${r.id}/decision`,
        heading: `Attendance on ${r.date}`,
        who: r.employee.displayName,
        lines: [`${hhmm(r.requestedIn)} to ${hhmm(r.requestedOut)}`, r.reason],
        at: r.createdAt,
      })),
  ];
}

export const fromClaims = (claims: ExpenseClaimItem[]): PendingApproval[] =>
  claims
    .filter((c) => c.can.managerDecide)
    .map((c) => ({
      key: `claim:${c.id}`,
      kind: 'claim',
      decidePath: `/expense-claims/${c.id}/manager-decision`,
      heading: c.title,
      who: c.employee.displayName,
      lines: [
        `${inr(c.totalClaimed)} · ${String(c.itemCount)} item${c.itemCount === 1 ? '' : 's'}`,
        ...(c.trip ? [`Trip: ${c.trip.purpose}`] : []),
      ],
      at: c.submittedAt ?? c.createdAt,
    }));

export const fromTrips = (trips: TravelRequestItem[]): PendingApproval[] =>
  trips
    .filter((t) => t.can.decide)
    .map((t) => ({
      key: `trip:${t.id}`,
      kind: 'trip',
      decidePath: `/trips/${t.id}/decision`,
      heading: t.purpose,
      who: t.employee.displayName,
      lines: [
        `${t.startDate} to ${t.endDate}`,
        ...(t.estimatedCost ? [`Estimated ${inr(t.estimatedCost)}`] : []),
        ...(t.advanceRequested ? [`Advance ${inr(t.advanceRequested)}`] : []),
      ],
      at: t.createdAt,
    }));

export const fromTimesheets = (sheets: TimesheetItem[]): PendingApproval[] =>
  sheets
    .filter((s) => s.can.decide && s.id)
    .map((s) => ({
      key: `timesheet:${s.id ?? ''}`,
      kind: 'timesheet',
      decidePath: `/timesheets/${s.id ?? ''}/decision`,
      heading: `Week of ${s.weekStart}`,
      who: s.employee.displayName,
      lines: [`${s.totalHours} h (${s.billableHours} billable)`],
      at: s.submittedAt ?? s.weekStart,
    }));

/** Every source the person may see, merged oldest first (the longest wait on top). */
export function useApprovals() {
  const permissions = useAuth((s) => s.session?.permissions ?? []);
  const self = permissions.includes('employees.self.access');
  const leave = permissions.includes('leave.self.use');
  const results = useQueries({
    queries: [
      {
        queryKey: [...APPROVALS, 'tasks'],
        queryFn: async () => fromTasks(await api.get<ApprovalTaskItem[]>('/me/approval-tasks')),
        enabled: self,
      },
      {
        queryKey: [...APPROVALS, 'inbox'],
        queryFn: async () => fromInbox(await api.get<ApprovalInbox>('/me/approvals')),
        enabled: leave,
      },
      {
        queryKey: [...APPROVALS, 'claims'],
        queryFn: async () =>
          fromClaims(
            (
              await api.getPage<ExpenseClaimItem>('/expense-claims', {
                query: { scope: 'approvals', pageSize: 100 },
              })
            ).items,
          ),
        enabled: self,
      },
      {
        queryKey: [...APPROVALS, 'trips'],
        queryFn: async () =>
          fromTrips(
            (
              await api.getPage<TravelRequestItem>('/trips', {
                query: { scope: 'approvals', pageSize: 100 },
              })
            ).items,
          ),
        enabled: self,
      },
      {
        queryKey: [...APPROVALS, 'timesheets'],
        queryFn: async () =>
          fromTimesheets(
            await api.get<TimesheetItem[]>('/timesheets', { query: { scope: 'approvals' } }),
          ),
        enabled: self,
      },
    ],
  });
  const items = results.flatMap((r) => r.data ?? []).sort((a, b) => a.at.localeCompare(b.at));
  return {
    items,
    pending: results.some((r) => r.isPending && r.fetchStatus !== 'idle'),
    refreshing: results.some((r) => r.isRefetching),
    errors: results.filter((r) => r.error).map((r) => r.error),
    refetch: () => Promise.all(results.map((r) => r.refetch())),
  };
}

export function useDecide() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: { path: string; decision: 'APPROVED' | 'REJECTED'; note: string | null }) =>
      api.post(a.path, { decision: a.decision, note: a.note }),
    onSettled: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: APPROVALS }),
        qc.invalidateQueries({ queryKey: NOTES }),
      ]),
  });
}
