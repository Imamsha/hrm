import { Injectable } from '@nestjs/common';
import { workforceInsights, wrapUntrusted } from '@hrm/business-rules';
import type { AiSuggestion, InsightsNarrative, WorkforceInsightsItem } from '@hrm/shared-types';
import type { insightsQuerySchema } from '@hrm/validation';
import type { z } from 'zod';
import { PrismaService } from '../../infrastructure/database/prisma.service.js';
import type { AuthPrincipal } from '../access/principal.js';
import { AiTaskService } from './ai-task.service.js';
import { TASKS } from './tasks.js';

type Range = z.output<typeof insightsQuerySchema>;

const day = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Workforce insights (ADR-021): aggregate figures only, computed by `workforceInsights` with the
 * minimum group size. The narrative task sees nothing but these aggregates.
 */
@Injectable()
export class InsightsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tasks: AiTaskService,
  ) {}

  async figures(range: Range): Promise<WorkforceInsightsItem> {
    const from = new Date(`${range.from}T00:00:00Z`);
    const to = new Date(`${range.to}T00:00:00Z`);
    const toEnd = new Date(to.getTime() + 86_400_000);
    const data = await this.prisma.withTenant(async (tx) => {
      const [departments, employees, leave, applications, tickets] = await Promise.all([
        tx.department.findMany({ select: { id: true, name: true } }),
        tx.employee.findMany({
          where: {
            dateOfJoining: { lte: to },
            OR: [{ lastWorkingDate: null }, { lastWorkingDate: { gte: from } }],
          },
          select: {
            dateOfJoining: true,
            lastWorkingDate: true,
            status: true,
            employmentRecords: {
              where: { effectiveFrom: { lte: to } },
              orderBy: { effectiveFrom: 'desc' },
              take: 1,
              select: { departmentId: true },
            },
          },
        }),
        tx.leaveRequest.findMany({
          where: { status: 'APPROVED', startDate: { gte: from, lte: to } },
          select: {
            days: true,
            employee: {
              select: {
                employmentRecords: {
                  where: { effectiveFrom: { lte: to } },
                  orderBy: { effectiveFrom: 'desc' },
                  take: 1,
                  select: { departmentId: true },
                },
              },
            },
          },
        }),
        tx.jobApplication.findMany({
          where: { appliedAt: { gte: from, lt: toEnd } },
          select: { stage: true },
        }),
        tx.ticket.findMany({
          where: { createdAt: { gte: from, lt: toEnd } },
          select: { createdAt: true, resolvedAt: true },
        }),
      ]);
      return { departments, employees, leave, applications, tickets };
    });
    return workforceInsights({
      from: range.from,
      to: range.to,
      departments: data.departments,
      employees: data.employees.map((e) => ({
        departmentId: e.employmentRecords[0]?.departmentId ?? null,
        joinedOn: day(e.dateOfJoining),
        leftOn:
          e.status === 'SEPARATED' || (e.lastWorkingDate && e.lastWorkingDate <= to)
            ? e.lastWorkingDate
              ? day(e.lastWorkingDate)
              : null
            : null,
      })),
      leave: data.leave.map((l) => ({
        departmentId: l.employee.employmentRecords[0]?.departmentId ?? null,
        days: l.days.toString(),
      })),
      applications: data.applications,
      tickets: data.tickets.map((t) => ({
        resolutionHours: t.resolvedAt
          ? Math.round(((t.resolvedAt.getTime() - t.createdAt.getTime()) / 3_600_000) * 10) / 10
          : null,
      })),
    });
  }

  /** Narrative over the aggregates above; never sees rows about individuals. */
  async narrative(
    principal: AuthPrincipal,
    range: Range,
  ): Promise<AiSuggestion<InsightsNarrative>> {
    await this.tasks.ensureAvailable(principal, TASKS.narrative);
    const figures = await this.figures(range);
    return this.tasks.run(principal, TASKS.narrative, [
      { type: 'text', text: wrapUntrusted('workforce figures', JSON.stringify(figures, null, 2)) },
    ]);
  }
}
