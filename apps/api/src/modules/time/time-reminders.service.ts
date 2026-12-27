import { Inject, Injectable, Logger } from '@nestjs/common';
import { describePeriod, zonedDate, zonedMinutes } from '@hrm/business-rules';
import type { NotificationCategory } from '@hrm/shared-types';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig } from '../../config/env.schema.js';
import {
  PrismaService,
  type TenantTransaction,
} from '../../infrastructure/database/prisma.service.js';
import { addDays, isoDate, toDate } from '../employees/employee-scope.js';
import { MailService } from '../notifications/mail.service.js';
import { reminderEmail } from '../notifications/mail.templates.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { WorkflowEngine } from '../workflows/workflow-engine.service.js';
import { periodOf } from './time-conflicts.js';
import { evaluateRange, type Subject, subjectOf } from './time-context.js';
import { timeSettings } from './time-settings.service.js';

/** No reminder leaves after this local hour: it is sent the next morning if still relevant. */
const QUIET_FROM_HOUR = 21;
const CHUNK = 50;
const DAY_MS = 86_400_000;

type Settings = Awaited<ReturnType<typeof timeSettings>>;

interface Reminder {
  kind: string;
  /** Unique per member: the same key is never sent twice. */
  key: string;
  category: NotificationCategory;
  /** Also the push and e-mail text: no names, dates or reasons. */
  title: string;
  body: string | null;
  link: string;
  entity?: { type: string; id: string };
}

/**
 * Reminders about time (ADR-025): approvals that wait, approved time off that starts soon, and
 * missed or incomplete attendance. Every run looks at the current state, so a decided, cancelled
 * or corrected item is simply no longer found; `reminder_deliveries` makes each send happen once.
 */
@Injectable()
export class TimeRemindersService {
  private readonly logger = new Logger(TimeRemindersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly mail: MailService,
    private readonly engine: WorkflowEngine,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async tenants(): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT app.tenants_with_time_reminders() AS id`;
    return rows.map((r) => r.id);
  }

  /** Sends everything due in one organization. Returns how many reminders were sent. */
  async run(organizationId: string, now = new Date()): Promise<number> {
    const opts = { organizationId, timeoutMs: 60_000 };
    let sent = 0;
    const plan = await this.prisma.withTenant(async (tx) => {
      const settings = await timeSettings(tx, organizationId);
      if (!settings.remindersEnabled) return null;
      sent += await this.approvals(tx, settings, now);
      sent += await this.upcoming(tx, settings, now);
      return { settings, employees: await this.attendanceCandidates(tx, settings, now) };
    }, opts);
    if (!plan) return 0;
    for (let i = 0; i < plan.employees.length; i += CHUNK) {
      const ids = plan.employees.slice(i, i + CHUNK);
      sent += await this.prisma.withTenant(
        (tx) => this.attendance(tx, plan.settings, ids, now),
        opts,
      );
    }
    await this.sendEmails(organizationId, now);
    return sent;
  }

  // ------------------------------------------------------------------ delivery

  /** Whether daily reminders may be sent at this moment in a time zone. */
  private open(settings: Settings, timeZone: string, now: Date): boolean {
    const hour = Math.floor(zonedMinutes(now, timeZone) / 60);
    return hour >= settings.reminderHour && hour < QUIET_FROM_HOUR;
  }

  private async deliver(
    tx: TenantTransaction,
    settings: Settings,
    membershipIds: readonly string[],
    r: Reminder,
  ): Promise<number> {
    if (!membershipIds.length) return 0;
    const fresh = await tx.reminderDelivery.createManyAndReturn({
      data: [...new Set(membershipIds)].map((membershipId) => ({
        organizationId: settings.organizationId,
        membershipId,
        kind: r.kind,
        dedupeKey: r.key,
        title: r.title,
        link: r.link,
        emailPending: settings.reminderEmailEnabled,
      })),
      skipDuplicates: true,
      select: { membershipId: true },
    });
    if (!fresh.length) return 0;
    return this.notifications.notify(tx, {
      membershipIds: fresh.map((f) => f.membershipId),
      category: r.category,
      type: r.kind,
      title: r.title,
      body: r.body,
      link: r.link,
      entity: r.entity ?? null,
    });
  }

  /** Hands committed reminders to the mail queue; the job id keeps a retry from sending twice. */
  private async sendEmails(organizationId: string, now: Date): Promise<void> {
    const opts = { organizationId };
    const due = await this.prisma.withTenant(
      async (tx) => ({
        organization: await tx.organization.findFirst({ select: { name: true } }),
        rows: await tx.reminderDelivery.findMany({
          where: { emailPending: true, createdAt: { gte: new Date(Date.now() - DAY_MS) } },
          select: {
            id: true,
            title: true,
            link: true,
            membership: { select: { status: true, user: { select: { email: true } } } },
          },
          take: 500,
        }),
      }),
      opts,
    );
    const done: string[] = [];
    for (const d of due.rows) {
      try {
        if (d.membership.status === 'ACTIVE')
          await this.mail.send(
            {
              to: d.membership.user.email,
              ...reminderEmail({
                organizationName: due.organization?.name ?? '',
                title: d.title,
                link: `${this.config.APP_WEB_URL.replace(/\/$/, '')}${d.link}`,
              }),
            },
            `reminder-${d.id}`,
          );
        done.push(d.id);
      } catch (err) {
        // Stays pending: the next run tries again.
        this.logger.warn(`Could not queue reminder e-mail: ${String(err)}`);
        break;
      }
    }
    if (done.length)
      await this.prisma.withTenant(
        (tx) =>
          tx.reminderDelivery.updateMany({
            where: { id: { in: done } },
            data: { emailPending: false, emailQueuedAt: now },
          }),
        opts,
      );
  }

  // ------------------------------------------------------------------ approvals

  /** Employees with an account that may receive notifications: employee id → membership id. */
  private async accounts(tx: TenantTransaction, ids: readonly (string | null)[]) {
    const rows = await tx.employee.findMany({
      where: {
        id: { in: ids.filter((x): x is string => !!x) },
        status: { not: 'SEPARATED' },
        membership: { status: 'ACTIVE' },
      },
      select: { id: true, membershipId: true },
    });
    return new Map(rows.flatMap((r) => (r.membershipId ? [[r.id, r.membershipId] as const] : [])));
  }

  private async approvals(tx: TenantTransaction, settings: Settings, now: Date): Promise<number> {
    const waiting = {
      status: 'PENDING' as const,
      createdAt: { lte: new Date(now.getTime() - settings.approvalReminderHours * 3_600_000) },
    };
    const args = { where: waiting, orderBy: { createdAt: 'asc' as const }, take: 500 };
    const [leave, wfh, regs] = await Promise.all([
      tx.leaveRequest.findMany({ ...args, include: { leaveType: { select: { name: true } } } }),
      tx.wfhRequest.findMany(args),
      tx.attendanceRegularization.findMany(args),
    ]);
    const items = [
      ...leave.map((r) => ({
        type: 'LEAVE_REQUEST' as const,
        noun: 'A leave request',
        id: r.id,
        employeeId: r.employeeId,
        approverId: r.approverEmployeeId,
        detail: `${r.leaveType.name}, ${describePeriod(periodOf(r))}`,
      })),
      ...wfh.map((r) => ({
        type: 'WFH_REQUEST' as const,
        noun: 'A work-from-home request',
        id: r.id,
        employeeId: r.employeeId,
        approverId: r.approverEmployeeId,
        detail: describePeriod(periodOf(r)),
      })),
      ...regs.map((r) => ({
        type: 'ATTENDANCE_REGULARIZATION' as const,
        noun: 'An attendance correction',
        id: r.id,
        employeeId: r.employeeId,
        approverId: null,
        detail: isoDate(r.date),
      })),
    ];
    if (!items.length) return 0;
    const steps = new Map([
      ...(await this.engine.currentAssignees(
        tx,
        'LEAVE_REQUEST',
        leave.map((r) => r.id),
      )),
      ...(await this.engine.currentAssignees(
        tx,
        'WFH_REQUEST',
        wfh.map((r) => r.id),
      )),
    ]);
    const org = await tx.organization.findFirst({ select: { defaultTimezone: true } });
    const orgZone = org?.defaultTimezone ?? 'Asia/Kolkata';
    const hr = await tx.membership.findMany({
      where: { status: 'ACTIVE', roles: { some: { role: { key: 'hr_admin' } } } },
      select: { id: true },
    });
    const subjects = new Map<string, Subject | null>();
    const subject = async (id: string) => {
      if (!subjects.has(id)) subjects.set(id, await subjectOf(tx, id));
      return subjects.get(id) ?? null;
    };
    let sent = 0;
    for (const item of items) {
      const requester = await subject(item.employeeId);
      if (!requester || requester.status === 'SEPARATED') continue;
      const step = steps.get(item.id);
      // The running step's assignees, else the reporting manager; HR when neither has an account.
      const wanted = (step ?? [item.approverId ?? requester.managerId]).filter(
        (x): x is string => !!x && x !== item.employeeId,
      );
      const accounts = await this.accounts(tx, wanted);
      const recipients: { membershipId: string; zone: string }[] = [];
      for (const [employeeId, membershipId] of accounts)
        recipients.push({ membershipId, zone: (await subject(employeeId))?.timeZone ?? orgZone });
      if (!recipients.length && !step)
        recipients.push(
          ...hr
            .filter((m) => m.id !== requester.membershipId)
            .map((m) => ({ membershipId: m.id, zone: orgZone })),
        );
      for (const r of recipients) {
        if (!this.open(settings, r.zone, now)) continue;
        const prefix = `approval:${item.type}:${item.id}:`;
        const before = await tx.reminderDelivery.count({
          where: { membershipId: r.membershipId, dedupeKey: { startsWith: prefix } },
        });
        if (before >= settings.approvalReminderMax) continue;
        sent += await this.deliver(tx, settings, [r.membershipId], {
          kind: 'approval.reminder',
          key: `${prefix}${zonedDate(now, r.zone)}`,
          category: 'APPROVALS',
          title: `${item.noun} is still waiting for your approval`,
          body: `${requester.ref.displayName} — ${item.detail}`,
          link: step ? '/me/approval-tasks' : '/me/approvals',
          entity: { type: item.type, id: item.id },
        });
      }
    }
    return sent;
  }

  // ------------------------------------------------------------------ upcoming time off

  private async upcoming(tx: TenantTransaction, settings: Settings, now: Date): Promise<number> {
    const days = settings.upcomingReminderDays;
    if (days === 0) return 0;
    const utc = isoDate(now);
    // One day wider on both sides; the employee's own calendar decides below.
    const where = {
      status: 'APPROVED' as const,
      startDate: { gte: toDate(utc), lte: toDate(addDays(utc, days + 1)) },
    };
    const [leave, wfh] = await Promise.all([
      tx.leaveRequest.findMany({ where, include: { leaveType: { select: { name: true } } } }),
      tx.wfhRequest.findMany({ where }),
    ]);
    let sent = 0;
    for (const item of [
      ...leave.map((r) => ({ kind: 'LEAVE' as const, name: r.leaveType.name, r })),
      ...wfh.map((r) => ({ kind: 'WFH' as const, name: 'Work from home', r })),
    ]) {
      const s = await subjectOf(tx, item.r.employeeId);
      if (!s || s.status === 'SEPARATED') continue;
      const today = zonedDate(now, s.timeZone);
      const start = isoDate(item.r.startDate);
      if (start <= today || start > addDays(today, days)) continue;
      if (!this.open(settings, s.timeZone, now)) continue;
      const accounts = await this.accounts(tx, [s.id, s.managerId]);
      const detail = `${item.name}, ${describePeriod(periodOf(item.r))}`;
      const entity = { type: `${item.kind}_REQUEST`, id: item.r.id };
      const mine = accounts.get(s.id);
      const manager = s.managerId ? accounts.get(s.managerId) : undefined;
      const leaveKind = item.kind === 'LEAVE';
      if (mine)
        sent += await this.deliver(tx, settings, [mine], {
          kind: 'timeoff.upcoming',
          key: `upcoming:${item.r.id}:${start}`,
          category: 'ATTENDANCE',
          title: leaveKind
            ? 'Your approved leave starts soon'
            : 'Your approved work from home starts soon',
          body: detail,
          link: leaveKind ? '/me/leave' : '/me/wfh',
          entity,
        });
      if (manager)
        sent += await this.deliver(tx, settings, [manager], {
          kind: 'timeoff.team_upcoming',
          key: `team-upcoming:${item.r.id}:${start}`,
          category: 'ATTENDANCE',
          title: leaveKind
            ? 'Someone in your team is on leave soon'
            : 'Someone in your team works from home soon',
          body: `${s.ref.displayName} — ${leaveKind ? describePeriod(periodOf(item.r)) : detail}`,
          link: '/notifications',
          entity,
        });
    }
    return sent;
  }

  // ------------------------------------------------------------------ attendance

  /**
   * Employees with an account, in organizations that record attendance at all: without a single
   * punch in two weeks, telling everyone they missed one would only be noise.
   */
  private async attendanceCandidates(
    tx: TenantTransaction,
    settings: Settings,
    now: Date,
  ): Promise<string[]> {
    if (!settings.attendanceRemindersEnabled) return [];
    const used = await tx.attendancePunch.findFirst({
      where: { punchedAt: { gte: new Date(now.getTime() - 14 * DAY_MS) } },
      select: { id: true },
    });
    if (!used) return [];
    const rows = await tx.employee.findMany({
      where: { status: { not: 'SEPARATED' }, membership: { status: 'ACTIVE' } },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    return rows.map((r) => r.id);
  }

  private async attendance(
    tx: TenantTransaction,
    settings: Settings,
    employeeIds: string[],
    now: Date,
  ): Promise<number> {
    let sent = 0;
    const subjects = (await Promise.all(employeeIds.map((id) => subjectOf(tx, id)))).filter(
      (s): s is Subject => !!s?.membershipId,
    );
    const byZone = new Map<string, Subject[]>();
    for (const s of subjects) byZone.set(s.timeZone, [...(byZone.get(s.timeZone) ?? []), s]);
    for (const [zone, group] of byZone) {
      const today = zonedDate(now, zone);
      const yesterday = addDays(today, -1);
      const days = await evaluateRange(tx, group, yesterday, today, now);
      for (const s of group) {
        const mine = days.get(s.id) ?? [];
        const membership = s.membershipId ? [s.membershipId] : [];
        const t = mine.find((d) => d.date === today);
        const start = t?.scheduledStart ? Date.parse(t.scheduledStart) : null;
        const end = t?.scheduledEnd ? Date.parse(t.scheduledEnd) : null;
        // PENDING means a working day whose punch window is still open.
        if (
          t?.status === 'PENDING' &&
          !t.firstIn &&
          !t.leave &&
          !t.pendingRegularization &&
          start !== null &&
          end !== null &&
          now.getTime() >= start + settings.missedPunchAfterMinutes * 60_000 &&
          now.getTime() < end
        )
          sent += await this.deliver(tx, settings, membership, {
            kind: 'attendance.missed_in',
            key: `missed-in:${today}`,
            category: 'ATTENDANCE',
            title: 'You have not clocked in today',
            body: t.wfh
              ? `You are working from home on ${today}. Clock in when you start.`
              : `No clock-in is recorded for ${today}.`,
            link: '/me/attendance',
          });
        const y = mine.find((d) => d.date === yesterday);
        if (
          y &&
          this.open(settings, zone, now) &&
          !y.pendingRegularization &&
          !y.regularized &&
          (y.missingPunch || (y.status === 'ABSENT' && !y.firstIn && !y.leave))
        )
          sent += await this.deliver(tx, settings, membership, {
            kind: 'attendance.incomplete',
            key: `incomplete:${yesterday}`,
            category: 'ATTENDANCE',
            title: 'Your attendance for yesterday is incomplete',
            body: `${y.missingPunch ? 'A clock-out is missing' : 'No attendance is recorded'} for ${yesterday}. Request a correction if you worked.`,
            link: '/me/attendance',
          });
      }
    }
    return sent;
  }
}
