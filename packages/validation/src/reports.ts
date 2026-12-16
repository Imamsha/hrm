import {
  AGGREGATE_FNS,
  DATE_BUCKETS,
  REPORT_FILTER_OPS,
  REPORT_MAX_OUTPUT_ROWS,
  REPORT_PERIODS,
} from '@hrm/business-rules';
import { ANALYTICS_DASHBOARDS, REPORT_DATASETS } from '@hrm/shared-types';
import { z } from 'zod';
import { requiredText } from './common.js';

/**
 * Analytics and reporting (Phase 13, ADR-022). These schemas check the shape; the engine checks
 * every field against the dataset's catalog (`validateReportDefinition`).
 */

const DAY = 86_400_000;
const fieldKey = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/, 'Unknown field')
  .max(64);
const scalar = z.union([z.string().max(200), z.number()]);

export const reportDefinitionSchema = z.object({
  columns: z.array(fieldKey).max(40, 'Choose at most 40 columns').default([]),
  filters: z
    .array(
      z.object({
        field: fieldKey,
        op: z.enum(REPORT_FILTER_OPS),
        value: z.union([scalar, z.array(scalar).max(100)]).optional(),
      }),
    )
    .max(20, 'Use at most 20 filters')
    .default([]),
  groupBy: z
    .array(z.object({ field: fieldKey, bucket: z.enum(DATE_BUCKETS).optional() }))
    .max(2, 'Group by at most two fields')
    .default([]),
  aggregates: z
    .array(z.object({ fn: z.enum(AGGREGATE_FNS), field: fieldKey.optional() }))
    .max(10, 'Use at most 10 totals')
    .default([]),
  sort: z
    .array(z.object({ key: z.string().max(140), dir: z.enum(['asc', 'desc']) }))
    .max(5)
    .default([]),
  limit: z.coerce.number().int().min(1).max(REPORT_MAX_OUTPUT_ROWS).optional(),
});

export const reportDatasetSchema = z.enum(REPORT_DATASETS);
export const reportFormatSchema = z.enum(['CSV', 'XLSX', 'PDF']);
export const reportChartSchema = z.object({ kind: z.enum(['bar', 'line', 'stacked']) });

const dates = { from: z.iso.date(), to: z.iso.date() };
const checkRange = (v: { from: string; to: string }, ctx: z.RefinementCtx) => {
  if (v.to < v.from)
    ctx.addIssue({ code: 'custom', path: ['to'], message: 'Must be on or after the start' });
  else if (Date.parse(v.to) - Date.parse(v.from) > 3 * 366 * DAY)
    ctx.addIssue({
      code: 'custom',
      path: ['to'],
      message: 'Choose a range of at most three years',
    });
};
const range = <T extends z.ZodRawShape>(shape: T) =>
  z.object({ ...dates, ...shape }).superRefine((v, ctx) => {
    checkRange(v as { from: string; to: string }, ctx);
  });

/** Ad-hoc run or export from the builder. Dataset-specific range limits are checked by the API. */
export const reportRunSchema = range({
  dataset: reportDatasetSchema,
  definition: reportDefinitionSchema,
});

export const reportExportSchema = range({
  dataset: reportDatasetSchema,
  definition: reportDefinitionSchema,
  format: reportFormatSchema,
  title: z.string().trim().max(120).optional(),
});

/** Running a saved report for a range, optionally exporting it. */
export const savedReportRunSchema = range({});
export const savedReportExportSchema = range({ format: reportFormatSchema });

const optionalLine = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v ? v : undefined));

export const registerTitleBlockSchema = z.object({
  formName: optionalLine(200),
  establishment: optionalLine(200),
  address: optionalLine(500),
  registrationNumbers: optionalLine(300),
  notes: optionalLine(1000),
});

export const savedReportSchema = z
  .object({
    kind: z.enum(['REPORT', 'REGISTER']).default('REPORT'),
    name: requiredText(120),
    description: z
      .string()
      .trim()
      .max(1000)
      .nullish()
      .transform((v) => v || null),
    dataset: reportDatasetSchema,
    definition: reportDefinitionSchema,
    chart: reportChartSchema.nullish().transform((v) => v ?? null),
    sourceReference: z
      .string()
      .trim()
      .max(500)
      .nullish()
      .transform((v) => v || null),
    titleBlock: registerTitleBlockSchema.nullish().transform((v) => v ?? null),
  })
  .refine((v) => v.kind !== 'REGISTER' || !!v.sourceReference, {
    path: ['sourceReference'],
    message: 'A register needs the rule or form it implements',
  });

export const reportShareSchema = z.object({
  roleIds: z.array(z.uuid()).max(50).default([]),
});

export const reportListQuerySchema = z.object({
  kind: z.enum(['REPORT', 'REGISTER']).optional(),
});

export const reportScheduleSchema = z
  .object({
    frequency: z.enum(['DAILY', 'WEEKLY', 'MONTHLY']),
    weekday: z.coerce.number().int().min(1).max(7).nullish(),
    dayOfMonth: z.coerce.number().int().min(1).max(28).nullish(),
    hour: z.coerce.number().int().min(0).max(23),
    period: z.enum(REPORT_PERIODS),
    format: reportFormatSchema,
    active: z.boolean().default(true),
    recipientMembershipIds: z
      .array(z.uuid())
      .min(1, 'Add at least one recipient')
      .max(50, 'At most 50 recipients'),
  })
  .refine((v) => v.frequency !== 'WEEKLY' || !!v.weekday, {
    path: ['weekday'],
    message: 'Choose the day of the week',
  })
  .refine((v) => v.frequency !== 'MONTHLY' || !!v.dayOfMonth, {
    path: ['dayOfMonth'],
    message: 'Choose the day of the month',
  })
  .transform((v) => ({
    ...v,
    weekday: v.frequency === 'WEEKLY' ? (v.weekday ?? null) : null,
    dayOfMonth: v.frequency === 'MONTHLY' ? (v.dayOfMonth ?? null) : null,
  }));

export const reportRunListQuerySchema = z.object({
  reportId: z.uuid().optional(),
  scheduleId: z.uuid().optional(),
});

// ------------------------------------------------------------------------------- dashboards

export const analyticsDashboardSchema = z.enum(ANALYTICS_DASHBOARDS);

export const analyticsQuerySchema = z
  .object({
    from: z.iso.date(),
    to: z.iso.date(),
    companyId: z.uuid().optional(),
    departmentId: z.uuid().optional(),
    branchId: z.uuid().optional(),
  })
  .refine((v) => v.to >= v.from, { path: ['to'], message: 'Must be on or after the start' })
  .refine((v) => Date.parse(v.to) - Date.parse(v.from) <= 3 * 366 * DAY, {
    path: ['to'],
    message: 'Choose a range of at most three years',
  });

/** Longest attendance range (ADR-022): attendance days are computed, not stored. */
export const ATTENDANCE_MAX_RANGE_DAYS = 92;

/** Inclusive number of days in a `from`–`to` range. */
export const rangeDays = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1;
