import { Inject, Injectable } from '@nestjs/common';
import { aiCost, aiEmbeddingCost, aiLimitHit } from '@hrm/business-rules';
import {
  PERMISSIONS as P,
  type AiSettings,
  type AiStatus,
  type AiUsageRow,
  type AiUsageSummary,
} from '@hrm/shared-types';
import type { aiSettingsSchema } from '@hrm/validation';
import type { z } from 'zod';
import { Prisma } from '../../../generated/prisma/client.js';
import { AppException } from '../../common/http/app.exception.js';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig } from '../../config/env.schema.js';
import {
  PrismaService,
  type TenantTransaction,
} from '../../infrastructure/database/prisma.service.js';
import { type AuthPrincipal, permissionList } from '../access/principal.js';
import {
  AI_EMBEDDINGS,
  AI_PROVIDER,
  type AiProvider,
  type EmbeddingProvider,
  type TurnUsage,
} from '../ai/ai-provider.js';
import { AuditService } from '../audit/audit.service.js';

export const DEFAULT_DAILY_MESSAGES = 50;

/** Background features that a person did not ask for: they do not count toward daily limits. */
export const BACKGROUND_FEATURES = ['knowledge-index', 'knowledge-search'] as const;

/** Phase 12b AI tasks (ADR-021), metered under their own feature name. */
export const AI_TASK_LABELS = {
  'recruitment.resume-parse': 'Résumé parsing',
  'recruitment.match': 'Candidate match notes',
  'recruitment.job-draft': 'Job description drafts',
  'expenses.receipt-read': 'Receipt reading',
  'helpdesk.triage': 'Ticket triage',
  'helpdesk.reply-draft': 'Reply drafts',
  'performance.writing-check': 'Writing check',
  'performance.goal-ideas': 'Goal ideas',
  'engagement.survey-themes': 'Survey themes',
  'insights.narrative': 'Workforce insights',
  'analytics.summary': 'Analytics summaries',
} as const;
export type AiTaskId = keyof typeof AI_TASK_LABELS;

export type AiFeature = 'assistant' | (typeof BACKGROUND_FEATURES)[number] | AiTaskId;
export type AiOutcomeValue = 'OK' | 'REFUSED' | 'ERROR' | 'LIMITED';

export interface UsageEntry {
  organizationId: string;
  userId: string | null;
  feature: AiFeature;
  provider: string;
  model: string;
  promptVersion?: string | null;
  conversationId?: string | null;
  usage?: Partial<TurnUsage>;
  /** Embedding calls are priced with the embedding price. */
  embeddingTokens?: number;
  latencyMs?: number;
  outcome: AiOutcomeValue;
}

/** Start of the current UTC day and month. */
function periodStarts(now = new Date()) {
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  return { day, month };
}

/**
 * Organization opt-in, limits, usage metering and cost (ADR-020). Usage rows carry no content.
 */
@Injectable()
export class AiPlatformService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(AI_PROVIDER) readonly provider: AiProvider,
    @Inject(AI_EMBEDDINGS) readonly embeddings: EmbeddingProvider,
  ) {}

  // ---------------------------------------------------------------------------- settings

  async settingsIn(tx: TenantTransaction): Promise<AiSettings> {
    const s = await tx.aiSettings.findFirst();
    return {
      enabled: s?.enabled ?? false,
      dailyMessageLimit: s ? s.dailyMessageLimit : DEFAULT_DAILY_MESSAGES,
      monthlyTokenLimit: s?.monthlyTokenLimit === null || !s ? null : Number(s.monthlyTokenLimit),
      redactPii: s?.redactPii ?? true,
      updatedAt: s?.updatedAt.toISOString() ?? null,
    };
  }

  settings(): Promise<AiSettings> {
    return this.prisma.withTenant((tx) => this.settingsIn(tx));
  }

  updateSettings(
    principal: AuthPrincipal,
    input: z.output<typeof aiSettingsSchema>,
  ): Promise<AiSettings> {
    const org = principal.organizationId ?? '';
    return this.prisma.withTenant(async (tx) => {
      const before = await this.settingsIn(tx);
      const data = {
        enabled: input.enabled,
        dailyMessageLimit: input.dailyMessageLimit,
        monthlyTokenLimit:
          input.monthlyTokenLimit === null ? null : BigInt(input.monthlyTokenLimit),
        redactPii: input.redactPii,
        updatedByUserId: principal.userId,
      };
      await tx.aiSettings.upsert({
        where: { organizationId: org },
        create: { organizationId: org, ...data },
        update: data,
      });
      await this.audit.record(tx, {
        action: 'ai.settings.updated',
        entityType: 'ai_settings',
        entityId: org,
        changes: Object.fromEntries(
          (['enabled', 'dailyMessageLimit', 'monthlyTokenLimit', 'redactPii'] as const)
            .filter((k) => before[k] !== input[k])
            .map((k) => [k, { from: before[k], to: input[k] }]),
        ),
      });
      return this.settingsIn(tx);
    });
  }

  // ---------------------------------------------------------------------------- status & limits

  private messagesToday(tx: TenantTransaction, userId: string): Promise<number> {
    return tx.aiUsage.count({
      where: {
        userId,
        // Every request a person makes counts: assistant messages and AI tasks (ADR-021).
        feature: { notIn: [...BACKGROUND_FEATURES] },
        outcome: { not: 'LIMITED' },
        createdAt: { gte: periodStarts().day },
      },
    });
  }

  async status(principal: AuthPrincipal): Promise<AiStatus> {
    const perms = permissionList(principal);
    return this.prisma.withTenant(async (tx) => {
      const s = await this.settingsIn(tx);
      return {
        provider: this.provider.id as AiStatus['provider'],
        model: this.provider.model,
        embeddings: this.embeddings.enabled,
        organizationEnabled: s.enabled,
        canUse: perms.includes(P.AI_ASSISTANT_USE),
        canManage: perms.includes(P.AI_SETTINGS_MANAGE),
        dailyMessageLimit: s.dailyMessageLimit,
        messagesToday: await this.messagesToday(tx, principal.userId),
      };
    });
  }

  /**
   * Throws unless the deployment has a provider, the organization turned AI on and no limit is
   * reached. Runs in its own transactions so a limit hit is recorded (outcome LIMITED) and kept
   * even though the request then fails; call it before opening the caller's transaction.
   */
  async assertCanCall(
    principal: AuthPrincipal,
    feature: Exclude<AiFeature, (typeof BACKGROUND_FEATURES)[number]> = 'assistant',
  ): Promise<AiSettings> {
    if (!this.provider.enabled)
      throw AppException.serviceUnavailable('AI features are not configured for this deployment');
    const { settings: s, hit } = await this.prisma.withTenant(async (tx) => {
      const settings = await this.settingsIn(tx);
      if (!settings.enabled) return { settings, hit: null };
      const { month } = periodStarts();
      const tokens = await tx.aiUsage.aggregate({
        where: { createdAt: { gte: month } },
        _sum: {
          inputTokens: true,
          outputTokens: true,
          cacheReadTokens: true,
          cacheWriteTokens: true,
        },
      });
      return {
        settings,
        hit: aiLimitHit({
          messagesToday: await this.messagesToday(tx, principal.userId),
          dailyMessageLimit: settings.dailyMessageLimit,
          tokensThisMonth:
            (tokens._sum.inputTokens ?? 0) +
            (tokens._sum.outputTokens ?? 0) +
            (tokens._sum.cacheReadTokens ?? 0) +
            (tokens._sum.cacheWriteTokens ?? 0),
          monthlyTokenLimit: settings.monthlyTokenLimit,
        }),
      };
    });
    if (!s.enabled)
      throw AppException.forbidden('AI is turned off for your organization. Ask an administrator.');
    if (hit) {
      await this.prisma.withTenant((tx) =>
        this.record(tx, {
          organizationId: principal.organizationId ?? '',
          userId: principal.userId,
          feature,
          provider: this.provider.id,
          model: this.provider.model ?? '',
          outcome: 'LIMITED',
        }),
      );
      throw AppException.tooManyRequests(
        hit === 'DAILY_MESSAGES'
          ? `You have used your ${String(s.dailyMessageLimit)} AI requests for today. Try again tomorrow.`
          : 'Your organization has reached its monthly AI limit. Ask an administrator.',
      );
    }
    return s;
  }

  // ---------------------------------------------------------------------------- metering

  async record(tx: TenantTransaction, e: UsageEntry): Promise<void> {
    const u = {
      inputTokens: e.usage?.inputTokens ?? 0,
      outputTokens: e.usage?.outputTokens ?? 0,
      cacheWriteTokens: e.usage?.cacheWriteTokens ?? 0,
      cacheReadTokens: e.usage?.cacheReadTokens ?? 0,
    };
    const cost =
      e.embeddingTokens !== undefined
        ? aiEmbeddingCost(e.embeddingTokens, this.config.AI_PRICE_EMBEDDING_PER_MTOK)
        : aiCost(u, {
            inputPerMTok: this.config.AI_PRICE_INPUT_PER_MTOK,
            outputPerMTok: this.config.AI_PRICE_OUTPUT_PER_MTOK,
            cacheWritePerMTok: this.config.AI_PRICE_CACHE_WRITE_PER_MTOK,
            cacheReadPerMTok: this.config.AI_PRICE_CACHE_READ_PER_MTOK,
          });
    await tx.aiUsage.create({
      data: {
        organizationId: e.organizationId,
        userId: e.userId,
        feature: e.feature,
        provider: e.provider,
        model: e.model.slice(0, 100),
        promptVersion: e.promptVersion ?? null,
        conversationId: e.conversationId ?? null,
        ...u,
        ...(e.embeddingTokens !== undefined ? { inputTokens: e.embeddingTokens } : {}),
        cost: cost ? new Prisma.Decimal(cost.toString()) : null,
        currency: this.config.AI_PRICE_CURRENCY,
        latencyMs: Math.max(0, Math.round(e.latencyMs ?? 0)),
        outcome: e.outcome,
      },
    });
  }

  // ---------------------------------------------------------------------------- usage report

  usage(month?: string): Promise<AiUsageSummary> {
    const now = new Date();
    const m =
      month ?? `${String(now.getUTCFullYear())}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    const [y, mm] = m.split('-').map(Number) as [number, number];
    const from = new Date(Date.UTC(y, mm - 1, 1));
    const to = new Date(Date.UTC(y, mm, 1));
    return this.prisma.withTenant(async (tx) => {
      const rows = await tx.aiUsage.findMany({
        where: { createdAt: { gte: from, lt: to } },
        select: {
          userId: true,
          feature: true,
          inputTokens: true,
          outputTokens: true,
          cacheReadTokens: true,
          cacheWriteTokens: true,
          cost: true,
          currency: true,
          outcome: true,
          createdAt: true,
        },
      });
      const settings = await this.settingsIn(tx);
      const users = await tx.user.findMany({
        where: {
          id: { in: [...new Set(rows.map((r) => r.userId).filter((v): v is string => !!v))] },
        },
        select: { id: true, fullName: true },
      });
      const userName = new Map(users.map((u) => [u.id, u.fullName]));
      const tokensOf = (r: (typeof rows)[number]) =>
        r.inputTokens + r.outputTokens + r.cacheReadTokens + r.cacheWriteTokens;
      const anyCost = rows.some((r) => r.cost !== null);
      const group = (key: (r: (typeof rows)[number]) => string, label: (k: string) => string) => {
        const map = new Map<string, AiUsageRow & { c: Prisma.Decimal | null }>();
        for (const r of rows) {
          if (r.outcome === 'LIMITED') continue;
          const k = key(r);
          const g = map.get(k) ?? {
            key: k,
            label: label(k),
            calls: 0,
            tokens: 0,
            cost: null,
            c: null,
          };
          g.calls++;
          g.tokens += tokensOf(r);
          if (r.cost) g.c = (g.c ?? new Prisma.Decimal(0)).add(r.cost);
          map.set(k, g);
        }
        return [...map.values()]
          .sort((a, b) => b.tokens - a.tokens)
          .map(({ c, ...g }) => ({ ...g, cost: c ? c.toFixed(4) : null }));
      };
      const days = new Map<string, { calls: number; tokens: number }>();
      for (const r of rows) {
        if (r.outcome === 'LIMITED') continue;
        const d = r.createdAt.toISOString().slice(0, 10);
        const v = days.get(d) ?? { calls: 0, tokens: 0 };
        v.calls++;
        v.tokens += tokensOf(r);
        days.set(d, v);
      }
      const counted = rows.filter((r) => r.outcome !== 'LIMITED');
      const total = counted.reduce(
        (acc, r) => (r.cost ? acc.add(r.cost) : acc),
        new Prisma.Decimal(0),
      );
      const sum = (f: 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens') =>
        counted.reduce((a, r) => a + r[f], 0);
      return {
        month: m,
        currency: rows[0]?.currency ?? this.config.AI_PRICE_CURRENCY,
        calls: counted.length,
        inputTokens: sum('inputTokens'),
        outputTokens: sum('outputTokens'),
        cacheReadTokens: sum('cacheReadTokens'),
        cacheWriteTokens: sum('cacheWriteTokens'),
        cost: anyCost ? total.toFixed(4) : null,
        limited: rows.filter((r) => r.outcome === 'LIMITED').length,
        refused: rows.filter((r) => r.outcome === 'REFUSED').length,
        errors: rows.filter((r) => r.outcome === 'ERROR').length,
        monthlyTokenLimit: settings.monthlyTokenLimit,
        byFeature: group(
          (r) => r.feature,
          (k) =>
            (
              ({
                assistant: 'HR assistant',
                'knowledge-index': 'Knowledge indexing',
                'knowledge-search': 'Knowledge search',
                ...AI_TASK_LABELS,
              }) as Record<string, string>
            )[k] ?? k,
        ),
        byUser: group(
          (r) => r.userId ?? 'system',
          (k) => (k === 'system' ? 'System (indexing)' : (userName.get(k) ?? 'Former user')),
        ),
        byDay: [...days.entries()].sort().map(([date, v]) => ({ date, ...v })),
      };
    });
  }
}
