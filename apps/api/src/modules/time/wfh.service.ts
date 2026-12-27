import { Injectable, type OnModuleInit } from '@nestjs/common';
import { countLeaveDays, Decimal, describePeriod, zonedDate } from '@hrm/business-rules';
import {
  type PaginatedResult,
  PERMISSIONS,
  type TimeConflictItem,
  type WfhPreview,
  type WfhRequestItem,
} from '@hrm/shared-types';
import type { decisionSchema, wfhRequestQuerySchema, wfhRequestSchema } from '@hrm/validation';
import type { z } from 'zod';
import type { Prisma } from '../../../generated/prisma/client.js';
import { AppException } from '../../common/http/app.exception.js';
import { paginate, skipTake } from '../../common/pagination.js';
import {
  PrismaService,
  type TenantTransaction,
} from '../../infrastructure/database/prisma.service.js';
import { type AuthPrincipal, can } from '../access/principal.js';
import { AuditService, diffChanges } from '../audit/audit.service.js';
import { employeeRefSelect, toEmployeeRef } from '../employees/employee-mapper.js';
import {
  employeeScopeWhere,
  inForceWhere,
  isoDate,
  toDate,
  todayIso,
} from '../employees/employee-scope.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { WorkflowEngine } from '../workflows/workflow-engine.service.js';
import { WorkflowRegistry } from '../workflows/workflow-registry.js';
import {
  attendanceConflicts,
  lockEmployee,
  mapTimeWriteError,
  periodOf,
  requestConflicts,
  throwConflicts,
} from './time-conflicts.js';
import {
  employeeCalendar,
  isSelfSubject,
  loadSubject,
  selfEmployeeId,
  type Subject,
  subjectOf,
} from './time-context.js';
import { timeSettings } from './time-settings.service.js';

const P = PERMISSIONS;
const ENTITY = 'WFH_REQUEST';
type RequestInput = z.output<typeof wfhRequestSchema>;

const requestSelect = {
  id: true,
  startDate: true,
  endDate: true,
  startSession: true,
  endSession: true,
  days: true,
  reason: true,
  status: true,
  decidedByUserId: true,
  decidedAt: true,
  decisionNote: true,
  createdAt: true,
  employeeId: true,
  approverEmployeeId: true,
  employee: { select: employeeRefSelect },
  approver: { select: employeeRefSelect },
} as const;
type RequestRow = Prisma.WfhRequestGetPayload<{ select: typeof requestSelect }>;

/** Weekly offs and holidays inside a request are skipped, like leave that does not count them. */
const WORKING_DAYS_ONLY = { countWeeklyOffs: false, countHolidays: false, allowHalfDay: true };

/**
 * Work-from-home requests (ADR-025). They follow leave: the same approval routing, permissions
 * and half-day periods, without a type or a balance.
 */
@Injectable()
export class WfhService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly engine: WorkflowEngine,
    private readonly registry: WorkflowRegistry,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      process: ENTITY,
      link: () => '/me/wfh',
      summaries: async (tx, ids) => {
        const rows = await tx.wfhRequest.findMany({ where: { id: { in: ids } } });
        return new Map(
          rows.map((r) => [
            r.id,
            `Work from home, ${describePeriod(periodOf(r))} (${r.days.toFixed(2)} day(s))`,
          ]),
        );
      },
      decide: (principal, id, decision, note) => this.decide(principal, id, { decision, note }),
    });
  }

  // ------------------------------------------------------------------ requests

  preview(
    principal: AuthPrincipal,
    employeeId: string,
    input: RequestInput,
    /** The caller's own pending request being edited: ignored as a conflict. */
    editingId?: string,
  ): Promise<WfhPreview> {
    return this.prisma.withTenant(async (tx) => {
      const s = await this.subject(tx, principal, employeeId);
      const editing = editingId
        ? await tx.wfhRequest.findFirst({
            where: { id: editingId, employeeId: s.id, status: 'PENDING' },
            select: { id: true },
          })
        : null;
      const r = await this.evaluate(tx, principal, s, input, employeeId === 'self', editing?.id);
      return {
        days: r.days.toFixed(2),
        breakdown: r.breakdown,
        problems: [...r.conflicts, ...r.problems].map((p) => p.message),
        conflicts: r.conflicts,
      };
    });
  }

  apply(
    principal: AuthPrincipal,
    employeeId: string,
    input: RequestInput,
  ): Promise<WfhRequestItem> {
    return this.prisma.withTenant(async (tx) => {
      const self = employeeId === 'self';
      const id = self ? await selfEmployeeId(tx, principal) : employeeId;
      await lockEmployee(tx, id);
      const s = await this.subject(tx, principal, employeeId);
      if (!self && !can(principal, P.LEAVE_REQUEST_APPROVE, s.attributes))
        throw AppException.forbidden();
      if (input.clientRequestId) {
        const seen = await tx.wfhRequest.findFirst({
          where: { clientRequestId: input.clientRequestId },
          select: requestSelect,
        });
        if (seen) {
          if (seen.employeeId !== s.id) throw AppException.conflict('Duplicate request id');
          return this.toItem(tx, principal, seen);
        }
      }
      const r = await this.evaluate(tx, principal, s, input, self);
      this.assertAllowed(r);
      const row = await tx.wfhRequest
        .create({
          data: {
            organizationId: principal.organizationId ?? '',
            employeeId: s.id,
            ...this.columns(input, r.days, s),
            requestedByUserId: principal.userId,
            clientRequestId: input.clientRequestId ?? null,
          },
          select: requestSelect,
        })
        .catch(mapTimeWriteError);
      await this.route(tx, principal, s, row);
      await this.audit.record(tx, {
        action: 'wfh.requested',
        entityType: 'wfh_request',
        entityId: row.id,
        metadata: {
          employeeId: s.id,
          ...periodOf(row),
          days: r.days.toFixed(2),
          by: self ? 'self' : 'hr',
        },
      });
      return this.toItem(tx, principal, row);
    });
  }

  /** Changes the caller's own pending request; its approval starts again. */
  update(principal: AuthPrincipal, id: string, input: RequestInput): Promise<WfhRequestItem> {
    return this.prisma.withTenant(async (tx) => {
      const me = await selfEmployeeId(tx, principal);
      await lockEmployee(tx, me);
      const before = await tx.wfhRequest.findFirst({
        where: { id, employeeId: me },
        select: requestSelect,
      });
      if (!before) throw AppException.notFound('Work-from-home request');
      if (before.status !== 'PENDING')
        throw AppException.conflict('Only pending requests can be changed; cancel it instead');
      const s = await this.subject(tx, principal, 'self');
      const r = await this.evaluate(tx, principal, s, input, true, id);
      this.assertAllowed(r);
      const row = await tx.wfhRequest
        .update({ where: { id }, data: this.columns(input, r.days, s), select: requestSelect })
        .catch(mapTimeWriteError);
      await this.engine.cancel(tx, ENTITY, id);
      await this.notifications.closeApprovals(tx, { type: ENTITY, id });
      await this.route(tx, principal, s, row);
      const shape = (x: RequestRow) => ({
        ...periodOf(x),
        days: x.days.toFixed(2),
        reason: x.reason,
      });
      await this.audit.record(tx, {
        action: 'wfh.updated',
        entityType: 'wfh_request',
        entityId: id,
        changes: diffChanges(shape(before), shape(row)),
        metadata: { employeeId: s.id },
      });
      return this.toItem(tx, principal, row);
    });
  }

  list(
    principal: AuthPrincipal,
    q: z.output<typeof wfhRequestQuerySchema>,
    self: boolean,
  ): Promise<PaginatedResult<WfhRequestItem>> {
    return this.prisma.withTenant(async (tx) => {
      const scope = self
        ? { id: await selfEmployeeId(tx, principal) }
        : employeeScopeWhere(principal, P.LEAVE_REQUEST_READ, todayIso());
      if (!scope) return paginate([], 0, q);
      const where: Prisma.WfhRequestWhereInput = {
        employee: scope,
        ...(q.status ? { status: q.status } : {}),
        ...(q.employeeId && !self ? { employeeId: q.employeeId } : {}),
        ...(q.from ? { endDate: { gte: toDate(q.from) } } : {}),
        ...(q.to ? { startDate: { lte: toDate(q.to) } } : {}),
      };
      const [rows, total] = await Promise.all([
        tx.wfhRequest.findMany({
          where,
          orderBy: [{ startDate: q.sortDir === 'asc' ? 'asc' : 'desc' }, { id: 'asc' }],
          select: requestSelect,
          ...skipTake(q),
        }),
        tx.wfhRequest.count({ where }),
      ]);
      return paginate(await Promise.all(rows.map((r) => this.toItem(tx, principal, r))), total, q);
    });
  }

  /** Pending requests the caller may decide (workflow step, reporting line or approve scope). */
  async pendingForApprover(
    tx: TenantTransaction,
    principal: AuthPrincipal,
    myEmployeeId: string | null,
  ): Promise<WfhRequestItem[]> {
    const scope = employeeScopeWhere(principal, P.LEAVE_REQUEST_APPROVE, todayIso());
    const ors: Prisma.WfhRequestWhereInput[] = scope ? [{ employee: scope }] : [];
    if (myEmployeeId) {
      const waiting = await this.engine.subjectsWaitingFor(tx, ENTITY, myEmployeeId);
      if (waiting.length) ors.push({ id: { in: waiting } });
      ors.push({ approverEmployeeId: myEmployeeId });
      ors.push({
        employee: {
          employmentRecords: {
            some: { AND: [inForceWhere(todayIso()), { managerId: myEmployeeId }] },
          },
        },
      });
    }
    if (!ors.length) return [];
    const rows = await tx.wfhRequest.findMany({
      where: {
        status: 'PENDING',
        OR: ors,
        ...(myEmployeeId ? { employeeId: { not: myEmployeeId } } : {}),
      },
      orderBy: { startDate: 'asc' },
      select: requestSelect,
      take: 200,
    });
    const items = await Promise.all(rows.map((r) => this.toItem(tx, principal, r)));
    return items.filter((i) => i.canDecide);
  }

  decide(
    principal: AuthPrincipal,
    id: string,
    input: z.output<typeof decisionSchema>,
  ): Promise<WfhRequestItem> {
    return this.prisma.withTenant(async (tx) => {
      const { r, s } = await this.lockedRequest(tx, id);
      if (!(await this.canDecide(tx, principal, s, r))) this.refuse(principal, s);
      if (r.status !== 'PENDING')
        throw AppException.conflict('This request has already been decided');
      if (input.decision === 'APPROVED')
        throwConflicts(await attendanceConflicts(tx, s, 'WFH', periodOf(r)));
      await this.notifications.closeApprovals(tx, { type: ENTITY, id });
      const outcome = await this.engine.decide(
        tx,
        principal,
        ENTITY,
        id,
        input.decision,
        input.note ?? null,
      );
      if (outcome === 'PENDING') {
        await this.audit.record(tx, {
          action: 'wfh.step_approved',
          entityType: 'wfh_request',
          entityId: id,
          metadata: { employeeId: s.id, note: input.note ?? null },
        });
        return this.toItem(tx, principal, r);
      }
      const decision = outcome ?? input.decision;
      const row = await tx.wfhRequest
        .update({
          where: { id },
          data: {
            status: decision,
            decidedByUserId: principal.userId,
            decidedAt: new Date(),
            decisionNote: input.note ?? null,
          },
          select: requestSelect,
        })
        .catch(mapTimeWriteError);
      await this.audit.record(tx, {
        action: decision === 'APPROVED' ? 'wfh.approved' : 'wfh.rejected',
        entityType: 'wfh_request',
        entityId: id,
        metadata: { employeeId: s.id, days: r.days.toFixed(2), note: input.note ?? null },
      });
      await this.engine.notifyDecision(tx, {
        process: ENTITY,
        subjectId: id,
        requesterEmployeeId: s.id,
        decision,
        note: input.note ?? null,
        actorMembershipId: principal.membershipId,
      });
      return this.toItem(tx, principal, row);
    });
  }

  /** Employees cancel pending requests or approved ones that have not started; approvers any. */
  cancel(principal: AuthPrincipal, id: string): Promise<WfhRequestItem> {
    return this.prisma.withTenant(async (tx) => {
      const { r, s } = await this.lockedRequest(tx, id);
      const self = isSelfSubject(principal, s);
      const approver =
        (await this.canDecide(tx, principal, s, r)) ||
        can(principal, P.LEAVE_REQUEST_APPROVE, s.attributes);
      if (!self && !approver) this.refuse(principal, s);
      if (r.status !== 'PENDING' && r.status !== 'APPROVED')
        throw AppException.conflict('This request can no longer be cancelled');
      const today = zonedDate(new Date(), s.timeZone);
      // Same-day cancellation is allowed until the first punch: plans change, the record must not.
      if (self && !approver && r.status === 'APPROVED' && isoDate(r.startDate) <= today) {
        const used = await tx.attendancePunch.count({
          where: {
            employeeId: s.id,
            workMode: 'WFH',
            workDate: { gte: r.startDate, lte: r.endDate },
          },
        });
        if (used || isoDate(r.startDate) < today)
          throw AppException.conflict(
            'Work from home that has started can only be cancelled by an approver',
          );
      }
      if (r.status === 'PENDING') await this.engine.cancel(tx, ENTITY, id);
      const row = await tx.wfhRequest.update({
        where: { id },
        data: { status: 'CANCELLED' },
        select: requestSelect,
      });
      await this.audit.record(tx, {
        action: 'wfh.cancelled',
        entityType: 'wfh_request',
        entityId: id,
        metadata: {
          employeeId: s.id,
          wasApproved: r.status === 'APPROVED',
          by: self ? 'self' : 'approver',
        },
      });
      await this.notifications.closeApprovals(tx, { type: ENTITY, id });
      await this.notifications.notify(tx, {
        employeeIds: self ? [r.approverEmployeeId ?? s.managerId] : [s.id],
        category: 'REQUESTS',
        type: 'request.cancelled',
        title: self
          ? 'A work-from-home request was cancelled'
          : 'Your work-from-home request was cancelled',
        body: `${self ? `${s.ref.displayName} — ` : ''}${describePeriod(periodOf(r))}`,
        link: self ? '/me/approvals' : '/me/wfh',
        entity: { type: ENTITY, id },
        actorMembershipId: principal.membershipId,
      });
      return this.toItem(tx, principal, row);
    });
  }

  // ------------------------------------------------------------------ internals

  private columns(input: RequestInput, days: Decimal, s: Subject) {
    return {
      startDate: toDate(input.startDate),
      endDate: toDate(input.endDate),
      startSession: input.startSession,
      endSession: input.endSession,
      days: days.toFixed(2),
      reason: input.reason ?? null,
      approverEmployeeId: s.managerId && s.managerId !== s.id ? s.managerId : null,
    };
  }

  private async route(
    tx: TenantTransaction,
    principal: AuthPrincipal,
    s: Subject,
    row: RequestRow,
  ): Promise<void> {
    const wf = await this.engine.start(tx, principal, {
      process: ENTITY,
      subjectId: row.id,
      requesterEmployeeId: s.id,
      measure: row.days.toFixed(2),
    });
    if (!wf)
      await this.engine.notifyApprovers(tx, {
        process: ENTITY,
        subjectId: row.id,
        approverEmployeeIds: [row.approverEmployeeId ?? s.managerId],
        requesterEmployeeId: s.id,
        actorMembershipId: principal.membershipId,
      });
  }

  /** 404 for people outside the caller's scope, 403 for visible ones. */
  private refuse(principal: AuthPrincipal, s: Subject): never {
    if (!can(principal, P.LEAVE_REQUEST_READ, s.attributes) && !isSelfSubject(principal, s))
      throw AppException.notFound('Work-from-home request');
    throw AppException.forbidden('You cannot decide this request');
  }

  private async lockedRequest(
    tx: TenantTransaction,
    id: string,
  ): Promise<{ r: RequestRow; s: Subject }> {
    const owner = await tx.wfhRequest.findFirst({ where: { id }, select: { employeeId: true } });
    if (!owner) throw AppException.notFound('Work-from-home request');
    await lockEmployee(tx, owner.employeeId);
    const r = await tx.wfhRequest.findFirst({ where: { id }, select: requestSelect });
    const s = await subjectOf(tx, owner.employeeId);
    if (!r || !s) throw AppException.notFound('Work-from-home request');
    return { r, s };
  }

  private async subject(
    tx: TenantTransaction,
    principal: AuthPrincipal,
    employeeId: string,
  ): Promise<Subject> {
    const id = employeeId === 'self' ? await selfEmployeeId(tx, principal) : employeeId;
    return loadSubject(tx, principal, id, employeeId === 'self' ? null : P.LEAVE_REQUEST_READ);
  }

  private async canDecide(
    tx: TenantTransaction,
    principal: AuthPrincipal,
    s: Subject,
    r: { id: string; approverEmployeeId: string | null },
  ): Promise<boolean> {
    if (isSelfSubject(principal, s)) return false;
    const wf = await this.engine.canDecide(tx, principal, ENTITY, r.id);
    if (wf !== null) return wf;
    if (can(principal, P.LEAVE_REQUEST_APPROVE, s.attributes)) return true;
    if (!principal.membershipId) return false;
    const me = await tx.employee.findFirst({
      where: { membershipId: principal.membershipId },
      select: { id: true },
    });
    return !!me && (r.approverEmployeeId === me.id || s.managerId === me.id);
  }

  private assertAllowed(r: {
    conflicts: TimeConflictItem[];
    problems: { message: string; path: string }[];
  }): void {
    throwConflicts(r.conflicts);
    const [first] = r.problems;
    if (first) throw AppException.badRequest(first.message, first.path);
  }

  private async evaluate(
    tx: TenantTransaction,
    principal: AuthPrincipal,
    s: Subject,
    input: RequestInput,
    self: boolean,
    editingId?: string,
  ): Promise<{
    days: Decimal;
    breakdown: WfhPreview['breakdown'];
    problems: { message: string; path: string }[];
    conflicts: TimeConflictItem[];
  }> {
    const problems: { message: string; path: string }[] = [];
    const settings = await timeSettings(tx, principal.organizationId ?? '');
    if (!settings.wfhEnabled)
      throw AppException.forbidden('Work from home is turned off for your organization');
    if (s.status === 'SEPARATED')
      throw AppException.badRequest('The employee has left', 'startDate');
    if (input.startDate < s.dateOfJoining)
      problems.push({
        message: 'Work from home cannot start before the joining date',
        path: 'startDate',
      });
    if (s.lastWorkingDate && input.endDate > s.lastWorkingDate)
      problems.push({
        message: 'Work from home cannot end after the last working day',
        path: 'endDate',
      });
    // Past days are recorded by HR only.
    if (self && input.startDate < zonedDate(new Date(), s.timeZone))
      problems.push({
        message: 'Work from home cannot start in the past; ask HR to record it',
        path: 'startDate',
      });
    const { days: calendar, configured } = await employeeCalendar(
      tx,
      s.id,
      input.startDate,
      input.endDate,
    );
    if (!configured)
      problems.push({
        message: 'No work week is configured for this employee; days cannot be counted',
        path: 'startDate',
      });
    const counted = countLeaveDays(
      [...calendar.values()],
      input.startSession,
      input.endSession,
      WORKING_DAYS_ONLY,
    );
    const days = new Decimal(counted.total);
    if (days.lte(0)) {
      const off = [...calendar.values()].map((d) =>
        d.kind === 'HOLIDAY'
          ? `${d.date} is a holiday${d.holidayName ? ` (${d.holidayName})` : ''}`
          : `${d.date} is a weekly off`,
      );
      problems.push({
        message: `There is no working day to work from home: ${off.slice(0, 3).join(', ')}`,
        path: 'startDate',
      });
    }
    return {
      days,
      breakdown: counted.days.map((d) => ({
        date: d.date,
        days: d.days,
        kind: calendar.get(d.date)?.kind ?? 'WORKING',
      })),
      problems,
      conflicts: [
        ...(await requestConflicts(tx, s.id, input, editingId)),
        ...(await attendanceConflicts(tx, s, 'WFH', input)),
      ],
    };
  }

  private async toItem(
    tx: TenantTransaction,
    principal: AuthPrincipal,
    r: RequestRow,
  ): Promise<WfhRequestItem> {
    const decider = r.decidedByUserId
      ? await tx.membership.findFirst({
          where: { userId: r.decidedByUserId },
          select: { user: { select: { fullName: true } } },
        })
      : null;
    const s = r.status === 'PENDING' ? await subjectOf(tx, r.employeeId) : null;
    return {
      id: r.id,
      employee: toEmployeeRef(r.employee) as WfhRequestItem['employee'],
      ...periodOf(r),
      days: r.days.toFixed(2),
      reason: r.reason,
      status: r.status,
      approver: toEmployeeRef(r.approver),
      decidedBy: decider?.user.fullName ?? null,
      decidedAt: r.decidedAt?.toISOString() ?? null,
      decisionNote: r.decisionNote,
      createdAt: r.createdAt.toISOString(),
      canDecide: s ? await this.canDecide(tx, principal, s, r) : false,
    };
  }
}
