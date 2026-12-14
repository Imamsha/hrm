import { Injectable } from '@nestjs/common';
import { redactPii, wrapUntrusted } from '@hrm/business-rules';
import { PERMISSIONS as P, type AiCitation, type Permission } from '@hrm/shared-types';
import { z } from 'zod';
import { AppException } from '../../common/http/app.exception.js';
import { PrismaService } from '../../infrastructure/database/prisma.service.js';
import { type AuthPrincipal, permissionList } from '../access/principal.js';
import type { AiToolSpec } from '../ai/ai-provider.js';
import { EmployeesService } from '../employees/employees.service.js';
import { HelpdeskService } from '../helpdesk/helpdesk.service.js';
import { AttendanceService } from '../time/attendance.service.js';
import { LeaveService } from '../time/leave.service.js';
import { WorkflowEngine } from '../workflows/workflow-engine.service.js';
import { KnowledgeService } from './knowledge.service.js';

/** Per-turn state shared by the tools: citations found by knowledge search. */
export interface ToolTurnContext {
  principal: AuthPrincipal;
  redact: boolean;
  /** Reference ("S1") → source, for this turn only. */
  citations: Map<string, Omit<AiCitation, 'ref'>>;
}

interface ToolDef<S extends z.ZodType> {
  name: string;
  description: string;
  /** Checked when the conversation starts AND again on every call. */
  permission: Permission | null;
  input: S;
  run: (input: z.output<S>, ctx: ToolTurnContext) => Promise<unknown>;
}

const MAX_TOOL_CHARS = 12_000;
const DROP_KEY = /^(id|.*Id|.*Ids|access|can|personal|member|storageKey|sha256|.*Url)$/;

/** Compact, size-bounded projection of a service result for the model. */
export function compact(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return undefined;
  if (Array.isArray(value)) {
    const items = value.slice(0, 25).map((v) => compact(v, depth + 1));
    return value.length > 25 ? [...items, `… ${String(value.length - 25)} more`] : items;
  }
  if (typeof value === 'object') {
    if (depth > 4) return '…';
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (DROP_KEY.test(k)) continue;
      const c = compact(v, depth + 1);
      if (c !== undefined && !(Array.isArray(c) && c.length === 0)) out[k] = c;
    }
    return out;
  }
  return value;
}

const empty = z.object({});

/**
 * The assistant's tools (read-only in Phase 12a). Each calls the same service method as the UI,
 * as the caller, so tenant RLS and the service's own scope rules apply unchanged.
 */
@Injectable()
export class AssistantTools {
  private readonly defs: ToolDef<z.ZodType>[];

  constructor(
    private readonly prisma: PrismaService,
    private readonly knowledge: KnowledgeService,
    private readonly employees: EmployeesService,
    private readonly leave: LeaveService,
    private readonly attendance: AttendanceService,
    private readonly workflows: WorkflowEngine,
    private readonly helpdesk: HelpdeskService,
  ) {
    const def = <S extends z.ZodType>(d: ToolDef<S>) => d as unknown as ToolDef<z.ZodType>;
    this.defs = [
      def({
        name: 'search_company_knowledge',
        description:
          "Search the company's published policies, documents and help articles that this user may read. Returns excerpts with references like S1 to cite.",
        permission: null,
        input: z.object({
          query: z.string().trim().min(2).max(300).describe('What to look for, in plain words'),
        }),
        run: async ({ query }, ctx) => {
          const chunks = await this.knowledge.retrieve(ctx.principal, query);
          if (!chunks.length) return 'No company documents match this question.';
          return chunks
            .map((c) => {
              let ref = [...ctx.citations.entries()].find(
                ([, v]) => v.sourceId === c.sourceId,
              )?.[0];
              if (!ref) {
                ref = `S${String(ctx.citations.size + 1)}`;
                ctx.citations.set(ref, {
                  sourceType: c.sourceType,
                  sourceId: c.sourceId,
                  title: c.title,
                });
              }
              return wrapUntrusted(
                `${ref}: ${c.title}`,
                ctx.redact ? redactPii(c.content).text : c.content,
              );
            })
            .join('\n\n');
        },
      }),
      def({
        name: 'get_my_profile',
        description:
          "The user's own employee record: job, department, manager, joining date, probation and notice period.",
        permission: P.EMPLOYEES_SELF_ACCESS,
        input: empty,
        run: async (_i, ctx) => {
          const e = await this.employees.get(
            ctx.principal,
            await this.employees.selfId(ctx.principal),
          );
          return {
            name: e.displayName,
            employeeNumber: e.employeeNumber,
            status: e.status,
            dateOfJoining: e.dateOfJoining,
            job: e.job,
            probationStatus: e.probationStatus,
            probationEndDate: e.probationEndDate,
            confirmationDate: e.confirmationDate,
            noticePeriodDays: e.noticePeriodDays,
            lastWorkingDate: e.lastWorkingDate,
          };
        },
      }),
      def({
        name: 'get_my_leave_balances',
        description: "The user's leave balances for a leave year (current year if omitted).",
        permission: P.LEAVE_SELF_USE,
        input: z.object({ year: z.number().int().min(2000).max(2100).optional() }),
        run: ({ year }, ctx) => this.leave.balances(ctx.principal, 'self', year),
      }),
      def({
        name: 'get_my_leave_requests',
        description: "The user's leave requests, newest first, optionally filtered by status.",
        permission: P.LEAVE_SELF_USE,
        input: z.object({
          status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED']).optional(),
        }),
        run: async ({ status }, ctx) =>
          (
            await this.leave.list(
              ctx.principal,
              { page: 1, pageSize: 20, sortDir: 'desc', status },
              true,
            )
          ).items,
      }),
      def({
        name: 'get_my_attendance_today',
        description: "The user's attendance today: shift, punches and status.",
        permission: P.ATTENDANCE_SELF_USE,
        input: empty,
        run: (_i, ctx) => this.attendance.today(ctx.principal),
      }),
      def({
        name: 'get_my_pending_approvals',
        description:
          'Approval tasks waiting for the user (leave, claims, timesheets, resignations…).',
        permission: P.EMPLOYEES_SELF_ACCESS,
        input: empty,
        run: (_i, ctx) => this.prisma.withTenant((tx) => this.workflows.inbox(tx, ctx.principal)),
      }),
      def({
        name: 'get_my_team',
        description: "The user's direct reports.",
        permission: P.EMPLOYEES_SELF_ACCESS,
        input: empty,
        run: (_i, ctx) => this.employees.myTeam(ctx.principal),
      }),
      def({
        name: 'get_my_helpdesk_tickets',
        description: 'Helpdesk tickets the user raised, with status and due times.',
        permission: P.EMPLOYEES_SELF_ACCESS,
        input: empty,
        run: (_i, ctx) => this.helpdesk.list(ctx.principal, { scope: 'mine' }),
      }),
    ];
  }

  /** Tools this user may use now (frozen into a new conversation). */
  available(principal: AuthPrincipal): string[] {
    const perms = permissionList(principal);
    return this.defs
      .filter((d) => !d.permission || perms.includes(d.permission))
      .map((d) => d.name);
  }

  specs(names: readonly string[]): AiToolSpec[] {
    return this.defs
      .filter((d) => names.includes(d.name))
      .map((d) => ({
        name: d.name,
        description: d.description,
        inputSchema: z.toJSONSchema(d.input, { io: 'input' }),
      }));
  }

  /**
   * Runs one tool call. Unknown tools, tools outside the conversation's set, missing permissions
   * and invalid input are refused; service errors come back as an error result for the model.
   */
  async execute(
    name: string,
    input: unknown,
    allowed: readonly string[],
    ctx: ToolTurnContext,
  ): Promise<{ outcome: 'OK' | 'DENIED' | 'INVALID' | 'ERROR'; content: string }> {
    const d = this.defs.find((x) => x.name === name);
    if (!d || !allowed.includes(name))
      return { outcome: 'DENIED', content: 'This tool is not available.' };
    if (d.permission && !permissionList(ctx.principal).includes(d.permission))
      return { outcome: 'DENIED', content: 'The user does not have access to this information.' };
    const parsed = d.input.safeParse(input ?? {});
    if (!parsed.success) return { outcome: 'INVALID', content: 'Invalid tool input.' };
    try {
      const result = await d.run(parsed.data, ctx);
      let text = typeof result === 'string' ? result : JSON.stringify(compact(result));
      if (d.name !== 'search_company_knowledge') {
        if (ctx.redact) text = redactPii(text).text;
        text = wrapUntrusted(d.name, text);
      }
      return {
        outcome: 'OK',
        content:
          text.length > MAX_TOOL_CHARS ? `${text.slice(0, MAX_TOOL_CHARS)}\n…(truncated)` : text,
      };
    } catch (err) {
      // Service errors are user-facing messages (e.g. "not linked to an employee"); others are not.
      const message =
        err instanceof AppException ? err.message : 'The information could not be loaded.';
      return { outcome: 'ERROR', content: message };
    }
  }
}
