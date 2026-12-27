import type {
  LeaveBalanceItem,
  LeaveRequestItem,
  LeaveSessionValue,
  WfhRequestItem,
} from '@hrm/shared-types';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';

/** Leave and work from home share the period rules, the form and this query key. */
export const LEAVE = ['leave'] as const;
export type TimeOffKind = 'leave' | 'wfh';
export type TimeOffRequest = LeaveRequestItem | WfhRequestItem;

export function useLeaveBalances(enabled = true) {
  return useQuery({
    queryKey: [...LEAVE, 'balances'],
    queryFn: () => api.get<LeaveBalanceItem[]>('/me/leave/balances'),
    enabled,
  });
}

export function useTimeOffRequests(kind: TimeOffKind, enabled = true) {
  return useQuery({
    enabled,
    queryKey: [...LEAVE, kind === 'leave' ? 'requests' : 'wfh'],
    queryFn: () => api.get<TimeOffRequest[]>(`/me/${kind}/requests`),
  });
}

export const leaveTypeOf = (r: TimeOffRequest) => ('leaveType' in r ? r.leaveType : null);

export const SESSION_LABEL = {
  FULL: 'Full day',
  FIRST_HALF: 'First half',
  SECOND_HALF: 'Second half',
} as const;

export const STATUS_LABEL = {
  PENDING: 'Waiting for approval',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  CANCELLED: 'Cancelled',
} as const;

const half = (s: LeaveSessionValue) => (s === 'FULL' ? '' : ` (${SESSION_LABEL[s].toLowerCase()})`);

/** "2026-12-03 (second half) to 2026-12-05". */
export const requestRange = (r: TimeOffRequest) =>
  r.startDate === r.endDate
    ? `${r.startDate}${half(r.startSession)}`
    : `${r.startDate}${half(r.startSession)} to ${r.endDate}${half(r.endSession)}`;

/** "2" / "1.5" days (decimal strings from the API). */
export const days = (d: string) => {
  const n = Number(d);
  return `${d.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1')} day${n === 1 ? '' : 's'}`;
};
