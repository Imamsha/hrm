import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig } from '../../config/env.schema.js';
import { PrismaService } from '../../infrastructure/database/prisma.service.js';

/** Attempts per notification before it is marked FAILED (the inbox entry stays either way). */
export const MAX_PUSH_ATTEMPTS = 3;
const BATCH = 100;
const CLAIM_LIMIT = 500;

/** What leaves our servers: the minimal title and ids to open the item — nothing personal. */
export interface ExpoMessage {
  to: string;
  title: string;
  body: string;
  sound: 'default';
  priority: 'high';
  channelId: 'default';
  data: {
    notificationId: string;
    category: string;
    link: string | null;
    entityType: string | null;
    entityId: string | null;
  };
}

type Ticket =
  | { status: 'ok'; id: string }
  | { status: 'error'; message?: string; details?: { error?: string } };

export const APP_NAME = 'HRM Platform';

/**
 * Pushes pending notifications through Expo's push service (ADR-024). The database work is done
 * in short tenant transactions; the HTTP call is made between them, never inside one.
 */
@Injectable()
export class PushDeliveryService {
  private readonly logger = new Logger(PushDeliveryService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async tenantsWithPendingPush(): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT app.tenants_with_pending_push() AS id`;
    return rows.map((r) => r.id);
  }

  /** Delivers one tenant's pending notifications. Returns how many were sent. */
  async deliverPending(organizationId: string): Promise<number> {
    const opts = { organizationId };
    // 1. Claim: count the attempt first, so a crash mid-send never loops forever.
    const claimed = await this.prisma.withTenant(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        UPDATE notifications SET push_attempts = push_attempts + 1
        WHERE id IN (
          SELECT id FROM notifications WHERE push_state = 'PENDING'
          ORDER BY created_at LIMIT ${CLAIM_LIMIT} FOR UPDATE SKIP LOCKED)
        RETURNING id`;
      if (!rows.length) return null;
      const items = await tx.notification.findMany({
        where: { id: { in: rows.map((r) => r.id) } },
        select: {
          id: true,
          membershipId: true,
          category: true,
          title: true,
          link: true,
          entityType: true,
          entityId: true,
          pushAttempts: true,
        },
        orderBy: { createdAt: 'asc' },
      });
      const memberships = [...new Set(items.map((i) => i.membershipId))];
      const [devices, off] = await Promise.all([
        tx.pushDevice.findMany({
          where: { membershipId: { in: memberships } },
          select: { membershipId: true, token: true },
        }),
        tx.notificationPreference.findMany({
          where: { membershipId: { in: memberships }, pushEnabled: false },
          select: { membershipId: true, category: true },
        }),
      ]);
      return { items, devices, off };
    }, opts);
    if (!claimed) return 0;

    const muted = new Set(claimed.off.map((o) => `${o.membershipId}:${o.category}`));
    const tokensOf = new Map<string, string[]>();
    for (const d of claimed.devices)
      tokensOf.set(d.membershipId, [...(tokensOf.get(d.membershipId) ?? []), d.token]);

    const skipped: string[] = [];
    const messages: { notificationId: string; message: ExpoMessage }[] = [];
    for (const n of claimed.items) {
      const tokens = tokensOf.get(n.membershipId) ?? [];
      if (
        this.config.PUSH_PROVIDER === 'disabled' ||
        !tokens.length ||
        muted.has(`${n.membershipId}:${n.category}`)
      ) {
        skipped.push(n.id);
        continue;
      }
      for (const to of tokens)
        messages.push({
          notificationId: n.id,
          message: {
            to,
            title: APP_NAME,
            body: n.title,
            sound: 'default',
            priority: 'high',
            channelId: 'default',
            data: {
              notificationId: n.id,
              category: n.category,
              link: n.link,
              entityType: n.entityType,
              entityId: n.entityId,
            },
          },
        });
    }

    // 2. Send (outside any transaction).
    const sent = new Set<string>();
    const deadTokens = new Set<string>();
    let transportFailed = false;
    for (let i = 0; i < messages.length; i += BATCH) {
      const chunk = messages.slice(i, i + BATCH);
      try {
        const tickets = await this.send(chunk.map((c) => c.message));
        tickets.forEach((t, k) => {
          const c = chunk[k];
          if (!c) return;
          if (t.status === 'ok') sent.add(c.notificationId);
          else if (t.details?.error === 'DeviceNotRegistered') deadTokens.add(c.message.to);
        });
      } catch (err) {
        transportFailed = true;
        this.logger.warn(`Push batch failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // 3. Record the outcome.
    const now = new Date();
    await this.prisma.withTenant(async (tx) => {
      if (skipped.length)
        await tx.notification.updateMany({
          where: { id: { in: skipped } },
          data: { pushState: 'SKIPPED' },
        });
      if (sent.size)
        await tx.notification.updateMany({
          where: { id: { in: [...sent] } },
          data: { pushState: 'SENT', pushedAt: now },
        });
      const unsent = claimed.items.filter((n) => !sent.has(n.id) && !skipped.includes(n.id));
      // Every device refused it, or attempts ran out: give up. Otherwise try again later.
      const giveUp = unsent.filter((n) => !transportFailed || n.pushAttempts >= MAX_PUSH_ATTEMPTS);
      if (giveUp.length)
        await tx.notification.updateMany({
          where: { id: { in: giveUp.map((n) => n.id) } },
          data: { pushState: 'FAILED' },
        });
      if (deadTokens.size)
        await tx.pushDevice.deleteMany({ where: { token: { in: [...deadTokens] } } });
    }, opts);
    if (deadTokens.size)
      this.logger.log(`Removed ${String(deadTokens.size)} unregistered push device(s)`);
    return sent.size;
  }

  private async send(messages: ExpoMessage[]): Promise<Ticket[]> {
    const res = await fetch(this.config.EXPO_PUSH_URL, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        ...(this.config.EXPO_ACCESS_TOKEN
          ? { authorization: `Bearer ${this.config.EXPO_ACCESS_TOKEN}` }
          : {}),
      },
      body: JSON.stringify(messages),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Expo push returned ${String(res.status)}`);
    const body = (await res.json()) as { data?: Ticket[] };
    return body.data ?? [];
  }
}
