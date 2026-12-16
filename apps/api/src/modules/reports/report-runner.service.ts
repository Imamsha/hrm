import { Injectable } from '@nestjs/common';
import {
  INSIGHTS_MIN_GROUP,
  ReportDefinitionError,
  type ReportDefinition,
  type ReportField,
  type ReportResult,
  type ReportRow,
  runReport,
  suppressSmallGroups,
  validateReportDefinition,
} from '@hrm/business-rules';
import type { Permission, ReportDatasetId } from '@hrm/shared-types';
import { rangeDays } from '@hrm/validation';
import { AppException } from '../../common/http/app.exception.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  PrismaService,
  type TenantTransaction,
} from '../../infrastructure/database/prisma.service.js';
import type { AuthPrincipal } from '../access/principal.js';
import { canUseDataset, DATASETS, type Dataset } from './datasets.js';

/** Groups smaller than this hide their totals for gender and pay breakdowns (ADR-022). */
export const MIN_GROUP = INSIGHTS_MIN_GROUP;

/** Fields whose breakdowns could identify people: gender groups and pay figures. */
const SENSITIVE_GROUP_FIELDS = new Set(['gender']);
const PAY_FIELDS = new Set(['gross', 'deductions', 'netPay', 'employerCost']);

export interface ExecuteOptions {
  employeeWhere?: Prisma.EmployeeWhereInput;
  placement?: { companyId?: string; departmentId?: string; branchId?: string };
  /** Hide small groups even when no gender or pay field is involved. */
  alwaysSuppress?: boolean;
}

export interface Executed {
  dataset: Dataset;
  fields: ReportField[];
  result: ReportResult & { suppressed: number };
  timeZone: string;
  requiredPermissions: Permission[];
}

export async function orgTimeZone(tx: TenantTransaction): Promise<string> {
  return (
    (await tx.organization.findFirst({ select: { defaultTimezone: true } }))?.defaultTimezone ??
    'Asia/Kolkata'
  );
}

/** Whether a grouped definition is a gender or pay breakdown that needs suppression. */
export function needsSuppression(def: ReportDefinition): boolean {
  if (!def.groupBy.length) return false;
  return (
    def.groupBy.some((g) => SENSITIVE_GROUP_FIELDS.has(g.field)) ||
    def.aggregates.some((a) => a.fn !== 'count' && !!a.field && PAY_FIELDS.has(a.field))
  );
}

/**
 * Runs one dataset + definition as `principal` (ADR-022): checks the dataset permission, the range
 * limit and every field, loads rows as the caller and applies the engine. Small groups of gender
 * and pay breakdowns are hidden; a count is added to such definitions so suppression can work.
 */
@Injectable()
export class ReportRunner {
  constructor(private readonly prisma: PrismaService) {}

  async execute(
    principal: AuthPrincipal,
    datasetId: ReportDatasetId,
    from: string,
    to: string,
    definition: ReportDefinition,
    options: ExecuteOptions = {},
    organizationId?: string,
  ): Promise<Executed> {
    const dataset = DATASETS[datasetId];
    if (!canUseDataset(principal, dataset))
      throw AppException.forbidden(`You do not have access to the ${dataset.label} data`);
    if (dataset.maxRangeDays && rangeDays(from, to) > dataset.maxRangeDays)
      throw AppException.badRequest(
        `${dataset.label} reports cover at most ${String(dataset.maxRangeDays)} days`,
        'to',
      );
    const fields = dataset.fields(principal);
    const suppress = options.alwaysSuppress || needsSuppression(definition);
    const def: ReportDefinition =
      suppress && definition.groupBy.length && !definition.aggregates.some((a) => a.fn === 'count')
        ? { ...definition, aggregates: [{ fn: 'count' }, ...definition.aggregates] }
        : definition;
    try {
      validateReportDefinition(fields, def);
    } catch (err) {
      if (err instanceof ReportDefinitionError)
        throw AppException.badRequest(err.message, `definition.${err.path}`);
      throw err;
    }
    const { rows, timeZone } = await this.load(
      principal,
      dataset,
      from,
      to,
      options,
      organizationId,
    );
    let result: ReportResult;
    try {
      result = runReport(fields, rows, def);
    } catch (err) {
      if (err instanceof ReportDefinitionError) throw AppException.badRequest(err.message);
      throw err;
    }
    return {
      dataset,
      fields,
      result: suppress ? suppressSmallGroups(result, MIN_GROUP) : { ...result, suppressed: 0 },
      timeZone,
      requiredPermissions: dataset.requiredPermissions(def),
    };
  }

  /** Loads a dataset's rows as `principal` (access and range already checked by the caller). */
  async load(
    principal: AuthPrincipal,
    dataset: Dataset,
    from: string,
    to: string,
    options: ExecuteOptions = {},
    organizationId?: string,
  ): Promise<{ rows: ReportRow[]; timeZone: string }> {
    return this.prisma.withTenant(
      async (tx) => {
        const timeZone = await orgTimeZone(tx);
        const rows = await dataset.load({
          tx,
          principal,
          from,
          to,
          timeZone,
          ...(options.employeeWhere ? { employeeWhere: options.employeeWhere } : {}),
          ...(options.placement ? { placement: options.placement } : {}),
        });
        return { rows, timeZone };
      },
      {
        timeoutMs: 120_000,
        ...(organizationId ? { organizationId, userId: principal.userId } : {}),
      },
    );
  }
}
