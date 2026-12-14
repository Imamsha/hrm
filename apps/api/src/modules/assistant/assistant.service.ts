import { Injectable, Logger } from '@nestjs/common';
import { redactPii } from '@hrm/business-rules';
import type {
  AiCitation,
  AiConversationDetails,
  AiConversationItem,
  AiMessageItem,
  AiToolUse,
} from '@hrm/shared-types';
import type { Prisma } from '../../../generated/prisma/client.js';
import { AppException } from '../../common/http/app.exception.js';
import { PrismaService } from '../../infrastructure/database/prisma.service.js';
import type { AuthPrincipal } from '../access/principal.js';
import type { AiTurnResult } from '../ai/ai-provider.js';
import { AiPlatformService, type AiOutcomeValue } from './ai-platform.service.js';
import { AssistantTools, type ToolTurnContext } from './assistant-tools.js';
import { ASSISTANT_PROMPT_VERSION, assistantSystemPrompt } from './prompts.js';

/** A conversation holds at most this many messages (user + assistant); then start a new one. */
export const MAX_CONVERSATION_MESSAGES = 40;

const FALLBACK_TEXT: Record<Exclude<AiOutcomeValue, 'OK' | 'LIMITED'>, string> = {
  REFUSED: "I can't help with that request. For HR questions, try rephrasing or contact HR.",
  ERROR: 'The assistant could not answer right now. Please try again in a moment.',
};
const UNFINISHED_TEXT =
  "I couldn't finish that answer. Please try a shorter or more specific question.";

const todayIso = () => new Date().toISOString().slice(0, 10);

/**
 * Masks PII inside a parsed tool input value by value, so the result is always valid JSON
 * (masking the serialised text could turn a long number into a bare [NUMBER] token).
 */
export function redactJson(value: unknown): unknown {
  if (typeof value === 'string') return redactPii(value).text;
  if (typeof value === 'number' || typeof value === 'bigint') {
    const masked = redactPii(String(value)).text;
    return masked === String(value) ? value : masked;
  }
  if (Array.isArray(value)) return value.map(redactJson);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactJson(v)]));
  return value ?? null;
}

/** Citations referenced in the answer that were actually retrieved in this turn. */
export function citationsIn(
  text: string,
  retrieved: ReadonlyMap<string, Omit<AiCitation, 'ref'>>,
): AiCitation[] {
  const seen = new Set<string>();
  const out: AiCitation[] = [];
  // [S1] and the grouped form [S1, S2].
  for (const m of text.matchAll(/\[(S\d{1,3}(?:\s*,\s*S\d{1,3})*)\]/g)) {
    for (const ref of (m[1] ?? '').split(/\s*,\s*/)) {
      const c = retrieved.get(ref);
      if (c && !seen.has(ref)) {
        seen.add(ref);
        out.push({ ref, ...c });
      }
    }
  }
  return out;
}

type ConversationRow = {
  id: string;
  title: string;
  model: string;
  provider: string;
  messageCount: number;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

/**
 * HR assistant conversations (ADR-020). Conversations are private to the user who started them.
 * Each turn: limits → provider turn with permission-checked tools → append-only persistence,
 * usage metering and the AI audit log.
 */
@Injectable()
export class AssistantService {
  private readonly logger = new Logger(AssistantService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly platform: AiPlatformService,
    private readonly tools: AssistantTools,
  ) {}

  private item(c: ConversationRow): AiConversationItem {
    return {
      id: c.id,
      title: c.title,
      model: c.model,
      messageCount: c.messageCount,
      createdAt: c.createdAt.toISOString(),
      updatedAt: c.updatedAt.toISOString(),
    };
  }

  list(principal: AuthPrincipal): Promise<AiConversationItem[]> {
    return this.prisma.withTenant(async (tx) =>
      (
        await tx.aiConversation.findMany({
          where: { userId: principal.userId, archivedAt: null },
          orderBy: { updatedAt: 'desc' },
          take: 50,
        })
      ).map((c) => this.item(c)),
    );
  }

  get(principal: AuthPrincipal, id: string): Promise<AiConversationDetails> {
    return this.prisma.withTenant(async (tx) => {
      const c = await tx.aiConversation.findFirst({
        where: { id, userId: principal.userId, archivedAt: null },
        include: { messages: { orderBy: { seq: 'asc' } } },
      });
      if (!c) throw AppException.notFound('Conversation');
      return {
        ...this.item(c),
        canContinue:
          c.messageCount < MAX_CONVERSATION_MESSAGES && c.provider === this.platform.provider.id,
        messages: c.messages.map((m): AiMessageItem => ({
          id: m.id,
          role: m.role,
          content: m.content,
          citations: m.citations as unknown as AiCitation[],
          tools: m.tools as unknown as AiToolUse[],
          status: m.status,
          createdAt: m.createdAt.toISOString(),
        })),
      };
    });
  }

  /** Starts a conversation with a frozen system prompt and tool set, then answers. */
  async start(principal: AuthPrincipal, message: string): Promise<AiConversationDetails> {
    await this.platform.assertCanCall(principal);
    const id = await this.prisma.withTenant(async (tx) => {
      const org = await tx.organization.findUniqueOrThrow({
        where: { id: principal.organizationId ?? '' },
        select: { name: true },
      });
      const title = message.replace(/\s+/g, ' ').trim();
      const c = await tx.aiConversation.create({
        data: {
          organizationId: principal.organizationId ?? '',
          userId: principal.userId,
          title: title.length > 80 ? `${title.slice(0, 77)}…` : title,
          provider: this.platform.provider.id,
          model: this.platform.provider.model ?? '',
          promptVersion: ASSISTANT_PROMPT_VERSION,
          systemPrompt: assistantSystemPrompt(org.name),
          toolNames: this.tools.available(principal),
        },
        select: { id: true },
      });
      return c.id;
    });
    return this.send(principal, id, message);
  }

  async send(
    principal: AuthPrincipal,
    id: string,
    message: string,
  ): Promise<AiConversationDetails> {
    const org = principal.organizationId ?? '';
    // 1. Preflight: ownership, limits, frozen prompt/tools and the replayable transcript.
    const settings = await this.platform.assertCanCall(principal);
    const pre = await this.prisma.withTenant(async (tx) => {
      const c = await tx.aiConversation.findFirst({
        where: { id, userId: principal.userId, archivedAt: null },
      });
      if (!c) throw AppException.notFound('Conversation');
      if (c.provider !== this.platform.provider.id)
        throw AppException.conflict('This conversation used another AI provider. Start a new one.');
      if (c.messageCount >= MAX_CONVERSATION_MESSAGES)
        throw AppException.conflict('This conversation is full. Start a new one.');
      const turns = await tx.aiMessage.findMany({
        where: { conversationId: id, role: 'ASSISTANT', status: 'OK' },
        orderBy: { seq: 'asc' },
        select: { native: true },
      });
      const last = await tx.aiMessage.aggregate({
        where: { conversationId: id },
        _max: { seq: true },
      });
      return {
        c,
        settings,
        transcript: turns.flatMap((t) => JSON.parse(t.native) as unknown[]),
        nextSeq: (last._max.seq ?? 0) + 1,
      };
    });

    // 2. The provider turn, outside any database transaction.
    const ctx: ToolTurnContext = {
      principal,
      redact: pre.settings.redactPii,
      citations: new Map(),
    };
    const toolLog: { tool: string; input: unknown; outcome: AiToolUse['outcome'] }[] = [];
    const prompt = pre.settings.redactPii ? redactPii(message).text : message;
    let result: AiTurnResult | null = null;
    const started = performance.now();
    try {
      result = await this.platform.provider.runTurn({
        system: pre.c.systemPrompt,
        tools: this.tools.specs(pre.c.toolNames),
        transcript: pre.transcript,
        userText: `[${todayIso()}] ${prompt}`,
        executeTool: async (call) => {
          const r = await this.tools.execute(call.name, call.input, pre.c.toolNames, ctx);
          toolLog.push({ tool: call.name, input: call.input, outcome: r.outcome });
          return { content: r.content, isError: r.outcome !== 'OK' };
        },
      });
    } catch (err) {
      if (err instanceof AppException) throw err;
      this.logger.warn(`Assistant turn failed: ${(err as Error).message}`);
    }

    // 3. Append-only persistence, metering and the AI audit log.
    const outcome: AiOutcomeValue = !result
      ? 'ERROR'
      : result.stop === 'END'
        ? 'OK'
        : result.stop === 'REFUSED'
          ? 'REFUSED'
          : 'ERROR';
    const text =
      outcome === 'OK' && result
        ? result.text || UNFINISHED_TEXT
        : result && (result.stop === 'MAX_TOKENS' || result.stop === 'TOOL_LIMIT')
          ? UNFINISHED_TEXT
          : FALLBACK_TEXT[outcome === 'REFUSED' ? 'REFUSED' : 'ERROR'];
    const citations = outcome === 'OK' ? citationsIn(text, ctx.citations) : [];
    const tools: AiToolUse[] = toolLog.map((t) => ({ tool: t.tool, outcome: t.outcome }));

    await this.prisma.withTenant(async (tx) => {
      await tx.aiMessage.create({
        data: {
          organizationId: org,
          conversationId: id,
          seq: pre.nextSeq,
          role: 'USER',
          content: message,
        },
      });
      await tx.aiMessage.create({
        data: {
          organizationId: org,
          conversationId: id,
          seq: pre.nextSeq + 1,
          role: 'ASSISTANT',
          content: text,
          citations: citations as unknown as Prisma.InputJsonValue,
          tools: tools as unknown as Prisma.InputJsonValue,
          // Exact JSON text of what the provider must see again next turn (empty unless finished).
          native: JSON.stringify(outcome === 'OK' && result ? result.appended : []),
          status: outcome,
        },
      });
      await tx.aiConversation.update({
        where: { id },
        data: { messageCount: { increment: 2 } },
      });
      await this.platform.record(tx, {
        organizationId: org,
        userId: principal.userId,
        feature: 'assistant',
        provider: this.platform.provider.id,
        model: result?.model ?? pre.c.model,
        promptVersion: pre.c.promptVersion,
        conversationId: id,
        usage: result?.usage,
        latencyMs: result?.latencyMs ?? performance.now() - started,
        outcome,
      });
      if (toolLog.length)
        await tx.aiToolCall.createMany({
          data: toolLog.map((t) => ({
            organizationId: org,
            conversationId: id,
            userId: principal.userId,
            tool: t.tool,
            input: redactJson(t.input ?? {}) ?? {},
            outcome: t.outcome,
          })),
        });
    });
    return this.get(principal, id);
  }

  async archive(principal: AuthPrincipal, id: string): Promise<AiConversationItem[]> {
    await this.prisma.withTenant(async (tx) => {
      const n = await tx.aiConversation.updateMany({
        where: { id, userId: principal.userId, archivedAt: null },
        data: { archivedAt: new Date() },
      });
      if (!n.count) throw AppException.notFound('Conversation');
    });
    return this.list(principal);
  }
}
