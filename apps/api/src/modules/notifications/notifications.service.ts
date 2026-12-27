import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import {
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CATEGORY_LABELS,
  type NotificationCategory,
  type NotificationItem,
  type NotificationPage,
  type NotificationPreferenceItem,
  type PushDeviceItem,
} from '@hrm/shared-types';
import type {
  notificationListQuerySchema,
  notificationPreferencesSchema,
  registerPushDeviceSchema,
} from '@hrm/validation';
import type { Queue } from 'bullmq';
import type { z } from 'zod';
import { AppException } from '../../common/http/app.exception.js';
import {
  PrismaService,
  type TenantTransaction,
} from '../../infrastructure/database/prisma.service.js';
import type { AuthPrincipal } from '../access/principal.js';

export const NOTIFICATIONS_QUEUE = 'notifications';
export const DELIVER_PUSH_JOB = 'notifications.deliver';
export const PUSH_SWEEP_JOB = 'notifications.sweep';
/** Notifications written in the same moment are pushed together a moment after commit. */
const PUSH_DELAY_MS = 2_000;

export interface NotifyInput {
  /** Recipients by membership or by employee (employees without an account are skipped). */
  membershipIds?: readonly string[];
  employeeIds?: readonly (string | null | undefined)[];
  category: NotificationCategory;
  type: string;
  /** Minimal text: no names, amounts, dates or reasons (it is also the push text). */
  title: string;
  /** Detail shown only inside the apps. */
  body?: string | null;
  link?: string | null;
  entity?: { type: string; id: string } | null;
  /** The person who caused the event is never notified about it. */
  actorMembershipId?: string | null;
}

const itemSelect = {
  id: true,
  category: true,
  type: true,
  title: true,
  body: true,
  link: true,
  entityType: true,
  entityId: true,
  readAt: true,
  createdAt: true,
} as const;

type Row = {
  id: string;
  category: NotificationCategory;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  entityType: string | null;
  entityId: string | null;
  readAt: Date | null;
  createdAt: Date;
};

const toItem = (r: Row): NotificationItem => ({
  ...r,
  readAt: r.readAt?.toISOString() ?? null,
  createdAt: r.createdAt.toISOString(),
});

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * The notification inbox (ADR-024). Modules call `notify` inside their own tenant transaction,
 * so an inbox entry exists exactly when the change that caused it was committed; push follows
 * from a queued job (and a sweep for anything the job missed).
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(NOTIFICATIONS_QUEUE) private readonly queue: Queue,
  ) {}

  // ---------------------------------------------------------------------------- producing

  async notify(tx: TenantTransaction, input: NotifyInput): Promise<number> {
    const employeeIds = (input.employeeIds ?? []).filter((x): x is string => !!x);
    const fromEmployees = employeeIds.length
      ? await tx.employee.findMany({
          where: { id: { in: employeeIds }, membershipId: { not: null } },
          select: { membershipId: true },
        })
      : [];
    const wanted = new Set([
      ...(input.membershipIds ?? []),
      ...fromEmployees.flatMap((e) => (e.membershipId ? [e.membershipId] : [])),
    ]);
    if (input.actorMembershipId) wanted.delete(input.actorMembershipId);
    if (!wanted.size) return 0;
    const members = await tx.membership.findMany({
      where: { id: { in: [...wanted] }, status: 'ACTIVE' },
      select: { id: true, organizationId: true },
    });
    if (!members.length) return 0;
    const organizationId = members[0]?.organizationId ?? '';
    await tx.notification.createMany({
      data: members.map((m) => ({
        organizationId: m.organizationId,
        membershipId: m.id,
        category: input.category,
        type: input.type,
        title: clip(input.title, 120),
        body: input.body ? clip(input.body, 500) : null,
        link: input.link ?? null,
        entityType: input.entity?.type ?? null,
        entityId: input.entity?.id ?? null,
      })),
    });
    await this.schedulePush(organizationId);
    return members.length;
  }

  /**
   * The request no longer needs a decision: its open approval notifications are closed and any
   * that were not pushed yet stay on the server.
   */
  async closeApprovals(tx: TenantTransaction, entity: { type: string; id: string }): Promise<void> {
    const open = {
      category: 'APPROVALS' as const,
      entityType: entity.type,
      entityId: entity.id,
      readAt: null,
    };
    await tx.notification.updateMany({
      where: { ...open, pushState: 'PENDING' },
      data: { pushState: 'SKIPPED' },
    });
    await tx.notification.updateMany({ where: open, data: { readAt: new Date() } });
  }

  /** One delayed job per tenant collects everything written meanwhile; the sweep is the backstop. */
  private async schedulePush(organizationId: string): Promise<void> {
    try {
      await this.queue.add(
        DELIVER_PUSH_JOB,
        { organizationId },
        {
          jobId: `push-${organizationId}`,
          delay: PUSH_DELAY_MS,
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
    } catch (err) {
      // The inbox entry is already written; the sweep will push it.
      this.logger.warn(`Could not queue push: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // ---------------------------------------------------------------------------- inbox

  private me(principal: AuthPrincipal): string {
    if (!principal.membershipId) throw AppException.tenantContextMissing();
    return principal.membershipId;
  }

  list(
    principal: AuthPrincipal,
    q: z.output<typeof notificationListQuerySchema>,
  ): Promise<NotificationPage> {
    const membershipId = this.me(principal);
    return this.prisma.withTenant(async (tx) => {
      const where = { membershipId, ...(q.unread ? { readAt: null } : {}) };
      const rows = await tx.notification.findMany({
        where,
        select: itemSelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: q.limit + 1,
        ...(q.before ? { cursor: { id: q.before }, skip: 1 } : {}),
      });
      const unread = await tx.notification.count({ where: { membershipId, readAt: null } });
      const page = rows.slice(0, q.limit);
      return {
        items: page.map(toItem),
        nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
        unread,
      };
    });
  }

  unreadCount(principal: AuthPrincipal): Promise<{ unread: number }> {
    const membershipId = this.me(principal);
    return this.prisma.withTenant(async (tx) => ({
      unread: await tx.notification.count({ where: { membershipId, readAt: null } }),
    }));
  }

  markRead(principal: AuthPrincipal, id: string): Promise<NotificationItem> {
    const membershipId = this.me(principal);
    return this.prisma.withTenant(async (tx) => {
      const row = await tx.notification.findFirst({
        where: { id, membershipId },
        select: itemSelect,
      });
      if (!row) throw AppException.notFound('Notification');
      if (row.readAt) return toItem(row);
      return toItem(
        await tx.notification.update({
          where: { id },
          data: { readAt: new Date() },
          select: itemSelect,
        }),
      );
    });
  }

  markAllRead(principal: AuthPrincipal): Promise<{ updated: number }> {
    const membershipId = this.me(principal);
    return this.prisma.withTenant(async (tx) => ({
      updated: (
        await tx.notification.updateMany({
          where: { membershipId, readAt: null },
          data: { readAt: new Date() },
        })
      ).count,
    }));
  }

  // ---------------------------------------------------------------------------- preferences

  preferences(principal: AuthPrincipal): Promise<NotificationPreferenceItem[]> {
    const membershipId = this.me(principal);
    return this.prisma.withTenant((tx) => this.preferencesOf(tx, membershipId));
  }

  private async preferencesOf(
    tx: TenantTransaction,
    membershipId: string,
  ): Promise<NotificationPreferenceItem[]> {
    const rows = await tx.notificationPreference.findMany({ where: { membershipId } });
    const off = new Map(rows.map((r) => [r.category, r.pushEnabled]));
    return NOTIFICATION_CATEGORIES.map((category) => ({
      category,
      label: NOTIFICATION_CATEGORY_LABELS[category],
      pushEnabled: off.get(category) ?? true,
    }));
  }

  setPreferences(
    principal: AuthPrincipal,
    input: z.output<typeof notificationPreferencesSchema>,
  ): Promise<NotificationPreferenceItem[]> {
    const membershipId = this.me(principal);
    const organizationId = principal.organizationId ?? '';
    return this.prisma.withTenant(async (tx) => {
      for (const p of input.preferences)
        await tx.notificationPreference.upsert({
          where: { membershipId_category: { membershipId, category: p.category } },
          create: {
            organizationId,
            membershipId,
            category: p.category,
            pushEnabled: p.pushEnabled,
          },
          update: { pushEnabled: p.pushEnabled },
        });
      return this.preferencesOf(tx, membershipId);
    });
  }

  // ---------------------------------------------------------------------------- devices

  devices(principal: AuthPrincipal): Promise<PushDeviceItem[]> {
    const membershipId = this.me(principal);
    return this.prisma.withTenant(async (tx) =>
      (
        await tx.pushDevice.findMany({
          where: { membershipId },
          orderBy: { lastSeenAt: 'desc' },
          select: { id: true, platform: true, deviceName: true, lastSeenAt: true },
        })
      ).map((d) => ({
        id: d.id,
        platform: d.platform as 'ios' | 'android',
        deviceName: d.deviceName,
        lastSeenAt: d.lastSeenAt.toISOString(),
      })),
    );
  }

  /**
   * Registers this phone's push token for the caller. The same token registered by anyone else
   * (in any organization) is released first: one phone, one recipient.
   */
  registerDevice(
    principal: AuthPrincipal,
    input: z.output<typeof registerPushDeviceSchema>,
  ): Promise<PushDeviceItem> {
    const membershipId = this.me(principal);
    const organizationId = principal.organizationId ?? '';
    return this.prisma.withTenant(async (tx) => {
      await tx.$queryRaw`SELECT app.release_push_token(${input.token}, ${membershipId}::uuid)`;
      const d = await tx.pushDevice.upsert({
        where: { organizationId_token: { organizationId, token: input.token } },
        create: {
          organizationId,
          membershipId,
          token: input.token,
          platform: input.platform,
          deviceName: input.deviceName,
        },
        update: { platform: input.platform, deviceName: input.deviceName, lastSeenAt: new Date() },
        select: { id: true, platform: true, deviceName: true, lastSeenAt: true },
      });
      return {
        id: d.id,
        platform: d.platform as 'ios' | 'android',
        deviceName: d.deviceName,
        lastSeenAt: d.lastSeenAt.toISOString(),
      };
    });
  }

  unregisterDevice(principal: AuthPrincipal, token: string): Promise<{ removed: number }> {
    const membershipId = this.me(principal);
    return this.prisma.withTenant(async (tx) => ({
      removed: (await tx.pushDevice.deleteMany({ where: { membershipId, token } })).count,
    }));
  }
}
