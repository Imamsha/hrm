import type { LeaveBalanceItem, LeaveRequestItem } from '@hrm/shared-types';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';

export const LEAVE = ['leave'] as const;

export function useLeaveBalances() {
  return useQuery({
    queryKey: [...LEAVE, 'balances'],
    queryFn: () => api.get<LeaveBalanceItem[]>('/me/leave/balances'),
  });
}

export function useLeaveRequests() {
  return useQuery({
    queryKey: [...LEAVE, 'requests'],
    queryFn: () => api.get<LeaveRequestItem[]>('/me/leave/requests'),
  });
}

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

/** "2" / "1.5" days (decimal strings from the API). */
export const days = (d: string) => {
  const n = Number(d);
  return `${d.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1')} day${n === 1 ? '' : 's'}`;
};
