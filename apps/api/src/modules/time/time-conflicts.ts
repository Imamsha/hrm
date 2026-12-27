import {
  coverageOn,
  describePeriod,
  type LeaveSession,
  periodsOverlap,
  type TimePeriod,
  zonedDate,
  zonedInstant,
} from '@hrm/business-rules';
import type { TimeConflictItem } from '@hrm/shared-types';
import { ErrorCode } from '@hrm/shared-types';
import { HttpStatus } from '@nestjs/common';
import { AppException } from '../../common/http/app.exception.js';
import type { TenantTransaction } from '../../infrastructure/database/prisma.service.js';
import { addDays, isoDate, toDate } from '../employees/employee-scope.js';
import { sqlState, triggerMessage } from '../structure/structure.util.js';
import { evaluateRange, type ShiftRow, type Subject } from './time-context.js';

/**
 * Conflict rules between leave, work from home and attendance (ADR-025). Services call these
 * under `lockEmployee`, so messages can name the clashing record; the same rules are enforced
 * again by the database (`time_claims` and the attendance triggers).
 */

export type ClaimKind = 'LEAVE' | 'WFH';
const OPEN = ['PENDING', 'APPROVED'] as const;

/** Serializes everything that changes one employee's leave, work from home or attendance. */
export async function lockEmployee(tx: TenantTransaction, employeeId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM employees WHERE id = ${employeeId}::uuid FOR UPDATE`;
}

const periodSelect = {
  id: true,
  startDate: true,
  endDate: true,
  startSession: true,
  endSession: true,
  status: true,
} as const;
type PeriodRow = {
  startDate: Date;
  endDate: Date;
  startSession: LeaveSession;
  endSession: LeaveSession;
};
export const periodOf = (r: PeriodRow): TimePeriod => ({
  startDate: isoDate(r.startDate),
  endDate: isoDate(r.endDate),
  startSession: r.startSession,
  endSession: r.endSession,
});

/** Pending and approved requests that share at least one half day with `period`. */
export async function requestConflicts(
  tx: TenantTransaction,
  employeeId: string,
  period: TimePeriod,
  excludeId?: string,
): Promise<TimeConflictItem[]> {
  const where = {
    employeeId,
    status: { in: [...OPEN] },
    startDate: { lte: toDate(period.endDate) },
    endDate: { gte: toDate(period.startDate) },
    ...(excludeId ? { id: { not: excludeId } } : {}),
  };
  const leave = await tx.leaveRequest.findMany({
    where,
    orderBy: { startDate: 'asc' },
    select: { ...periodSelect, leaveType: { select: { name: true } } },
  });
  const wfh = await tx.wfhRequest.findMany({
    where,
    orderBy: { startDate: 'asc' },
    select: periodSelect,
  });
  const item = (kind: ClaimKind, name: string, r: PeriodRow & { id: string; status: string }) => {
    const p = periodOf(r);
    return {
      kind,
      id: r.id,
      startDate: p.startDate,
      endDate: p.endDate,
      status: r.status as TimeConflictItem['status'],
      message: `Overlaps ${r.status === 'PENDING' ? 'a pending' : 'an approved'} ${name}: ${describePeriod(p)}`,
    };
  };
  return [
    ...leave
      .filter((r) => periodsOverlap(periodOf(r), period))
      .map((r) => item('LEAVE', `leave request (${r.leaveType.name})`, r)),
    ...wfh
      .filter((r) => periodsOverlap(periodOf(r), period))
      .map((r) => item('WFH', 'work-from-home request', r)),
  ];
}

/** Approved periods of one kind that touch a date range. */
export async function approvedPeriods(
  tx: TenantTransaction,
  kind: ClaimKind,
  employeeId: string,
  from: string,
  to: string,
): Promise<TimePeriod[]> {
  const where = {
    employeeId,
    status: 'APPROVED' as const,
    startDate: { lte: toDate(to) },
    endDate: { gte: toDate(from) },
  };
  const rows =
    kind === 'LEAVE'
      ? await tx.leaveRequest.findMany({ where, select: periodSelect })
      : await tx.wfhRequest.findMany({ where, select: periodSelect });
  return rows.map(periodOf);
}

/**
 * Attendance already recorded on days the request would cover completely. Full-day leave clashes
 * with any attendance; full-day work from home clashes with attendance recorded at an office.
 * Half days leave the other half free for work, so they never clash.
 */
export async function attendanceConflicts(
  tx: TenantTransaction,
  s: Subject,
  kind: ClaimKind,
  period: TimePeriod,
): Promise<TimeConflictItem[]> {
  const today = zonedDate(new Date(), s.timeZone);
  if (period.startDate > today) return [];
  const last = period.endDate < today ? period.endDate : today;
  const covering = [
    period,
    ...(await approvedPeriods(tx, kind, s.id, period.startDate, period.endDate)),
  ];
  let days: string[];
  if (kind === 'LEAVE') {
    const range = (await evaluateRange(tx, [s], period.startDate, last)).get(s.id) ?? [];
    days = range.filter((d) => d.firstIn !== null).map((d) => d.date);
  } else {
    const punches = await tx.attendancePunch.findMany({
      where: {
        employeeId: s.id,
        punchedAt: {
          gte: toDate(addDays(period.startDate, -1)),
          lt: toDate(addDays(last, 2)),
        },
        // Punches older than the work-mode column are recognised by their source.
        OR: [{ workMode: 'OFFICE' }, { source: { in: ['QR', 'BIOMETRIC_IMPORT'] } }],
      },
      select: { punchedAt: true, workDate: true },
    });
    days = [
      ...new Set(
        punches.map((p) => (p.workDate ? isoDate(p.workDate) : zonedDate(p.punchedAt, s.timeZone))),
      ),
    ].sort();
  }
  return days
    .filter((d) => d >= period.startDate && d <= last && coverageOn(d, covering) === 'FULL')
    .map((d) => ({
      kind: 'ATTENDANCE' as const,
      id: null,
      startDate: d,
      endDate: d,
      status: null,
      message:
        kind === 'LEAVE'
          ? `Attendance is already recorded on ${d}`
          : `Office attendance is already recorded on ${d}`,
    }));
}

/** 409 naming every clashing record (field errors point at the start date). */
export function throwConflicts(conflicts: readonly TimeConflictItem[]): void {
  const [first] = conflicts;
  if (!first) return;
  throw new AppException(
    ErrorCode.CONFLICT,
    conflicts.length === 1
      ? first.message
      : `${first.message} (and ${String(conflicts.length - 1)} more)`,
    HttpStatus.CONFLICT,
    conflicts.map((c) => ({
      path: 'startDate',
      message: c.message,
      code: `${c.kind}_CONFLICT`,
    })),
  );
}

/** 409 for a day that approved leave or work from home rules out for attendance. */
export function dayConflict(message: string, code: string, path = 'direction'): AppException {
  return new AppException(ErrorCode.CONFLICT, message, HttpStatus.CONFLICT, [
    { path, message, code },
  ]);
}

/**
 * Translates the database's own conflict checks (reached only by a code path that skipped the
 * checks above) and duplicate keys into a 409.
 */
export function mapTimeWriteError(err: unknown): never {
  const state = sqlState(err);
  const text = err instanceof Error ? err.message : '';
  if (state === '23P01' || text.includes('23P01') || text.includes('time_claims_no_overlap')) {
    const raised = triggerMessage(err);
    throw AppException.conflict(
      raised && !raised.includes('constraint')
        ? raised
        : 'These dates overlap another leave or work-from-home request',
    );
  }
  if (state === '23505') throw AppException.conflict('This record was already submitted');
  throw err;
}

/**
 * The work day a punch belongs to: the first day whose shift window contains it (night shifts end
 * the next morning), else its local calendar date. Matches how days are evaluated.
 */
export function workDateOf(
  at: Date,
  timeZone: string,
  shiftOn: (date: string) => ShiftRow | null,
): string {
  const local = zonedDate(at, timeZone);
  for (const d of [addDays(local, -1), local, addDays(local, 1)]) {
    const shift = shiftOn(d);
    if (!shift) {
      if (d === local) return d;
      continue;
    }
    const end = shift.endMinutes <= shift.startMinutes ? shift.endMinutes + 1440 : shift.endMinutes;
    const from = zonedInstant(d, shift.startMinutes - shift.windowBeforeMinutes, timeZone);
    const to = zonedInstant(d, end + shift.windowAfterMinutes, timeZone);
    if (at >= from && at <= to) return d;
  }
  return local;
}
