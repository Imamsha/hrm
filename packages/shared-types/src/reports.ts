/**
 * Analytics and reporting (Phase 13, ADR-022). The report definition mirrors the engine in
 * `@hrm/business-rules` (`report-engine.ts`); both shapes are structurally identical.
 */

export const REPORT_DATASETS = [
  'employees',
  'attendance',
  'leave',
  'payroll',
  'recruitment',
  'expenses',
  'helpdesk',
  'learning',
] as const;
export type ReportDatasetId = (typeof REPORT_DATASETS)[number];

export type ReportFieldTypeDto = 'text' | 'number' | 'decimal' | 'date' | 'enum';

export interface ReportFieldInfo {
  key: string;
  label: string;
  type: ReportFieldTypeDto;
  options?: readonly string[];
}

export interface ReportDatasetInfo {
  id: ReportDatasetId;
  label: string;
  description: string;
  /** What the date range applies to, e.g. "Date of joining". */
  periodLabel: string;
  /** Longest range one request may cover, or null for no limit beyond the row cap. */
  maxRangeDays: number | null;
  fields: ReportFieldInfo[];
}

export type ReportCellDto = string | number | null;
export type ReportRowDto = Record<string, ReportCellDto>;

export interface ReportDefinitionDto {
  columns: string[];
  filters: {
    field: string;
    op:
      | 'eq'
      | 'neq'
      | 'in'
      | 'contains'
      | 'gt'
      | 'gte'
      | 'lt'
      | 'lte'
      | 'between'
      | 'empty'
      | 'notEmpty';
    value?: string | number | (string | number)[];
  }[];
  groupBy: { field: string; bucket?: 'day' | 'month' | 'quarter' | 'year' }[];
  aggregates: {
    fn: 'count' | 'countDistinct' | 'sum' | 'avg' | 'min' | 'max';
    field?: string;
  }[];
  sort: { key: string; dir: 'asc' | 'desc' }[];
  limit?: number;
}

export type ReportChartKind = 'bar' | 'line' | 'stacked';

/** Optional chart for a grouped report: first group on the x axis, aggregates as series. */
export interface ReportChartDto {
  kind: ReportChartKind;
}

export interface ReportResultDto {
  columns: { key: string; label: string; type: ReportFieldTypeDto }[];
  rows: ReportRowDto[];
  totalRows: number;
  truncated: boolean;
  grouped: boolean;
  /** Groups whose totals were hidden (smaller than the minimum group size). */
  suppressed?: number;
}

export type SavedReportKind = 'REPORT' | 'REGISTER';
export type ReportFormat = 'CSV' | 'XLSX' | 'PDF';

/** Register heading printed above the table (ADR-022). Every line is optional. */
export interface RegisterTitleBlock {
  formName?: string;
  establishment?: string;
  address?: string;
  registrationNumbers?: string;
  notes?: string;
}

export interface SavedReportItem {
  id: string;
  kind: SavedReportKind;
  name: string;
  description: string | null;
  dataset: ReportDatasetId;
  definition: ReportDefinitionDto;
  chart: ReportChartDto | null;
  sourceReference: string | null;
  titleBlock: RegisterTitleBlock | null;
  owner: { membershipId: string; name: string } | null;
  sharedWithRoles: { id: string; name: string }[];
  /** The caller may edit, share, schedule or delete it. */
  canManage: boolean;
  schedules: number;
  createdAt: string;
  updatedAt: string;
}

export type ReportPeriodId =
  | 'YESTERDAY'
  | 'LAST_7_DAYS'
  | 'LAST_30_DAYS'
  | 'MONTH_TO_DATE'
  | 'LAST_MONTH'
  | 'LAST_QUARTER'
  | 'YEAR_TO_DATE';

export type ReportScheduleFrequency = 'DAILY' | 'WEEKLY' | 'MONTHLY';

export interface ReportScheduleItem {
  id: string;
  reportId: string;
  reportName: string;
  frequency: ReportScheduleFrequency;
  /** 1 = Monday … 7 = Sunday (weekly only). */
  weekday: number | null;
  /** 1–28 (monthly only). */
  dayOfMonth: number | null;
  /** Hour of day in the organization's time zone. */
  hour: number;
  timezone: string;
  period: ReportPeriodId;
  format: ReportFormat;
  active: boolean;
  recipients: { membershipId: string; name: string; email: string }[];
  owner: { membershipId: string; name: string } | null;
  nextRunAt: string | null;
  lastRunAt: string | null;
  createdAt: string;
}

export type ReportRunStatus = 'SUCCEEDED' | 'FAILED';

export interface ReportRunItem {
  id: string;
  reportId: string;
  reportName: string;
  scheduleId: string | null;
  triggeredBy: { userId: string; name: string } | null;
  format: ReportFormat;
  periodFrom: string;
  periodTo: string;
  status: ReportRunStatus;
  rows: number | null;
  fileName: string | null;
  sizeBytes: number | null;
  error: string | null;
  /** The file can still be downloaded (it is kept 30 days). */
  downloadable: boolean;
  expiresAt: string | null;
  createdAt: string;
}

// ------------------------------------------------------------------------------- Dashboards

export const ANALYTICS_DASHBOARDS = [
  'workforce',
  'attendance',
  'leave',
  'payroll',
  'recruitment',
  'expenses',
  'helpdesk',
  'learning',
] as const;
export type AnalyticsDashboardId = (typeof ANALYTICS_DASHBOARDS)[number];

export interface AnalyticsDashboardInfo {
  id: AnalyticsDashboardId;
  label: string;
  description: string;
  maxRangeDays: number | null;
}

export type AnalyticsUnit = 'count' | 'percent' | 'money' | 'hours' | 'days';

export interface AnalyticsTile {
  key: string;
  label: string;
  /** Formatted number as a string (decimals stay exact), or null when not computable. */
  value: string | null;
  unit: AnalyticsUnit;
  hint?: string;
}

export interface AnalyticsChart {
  key: string;
  title: string;
  kind: ReportChartKind;
  unit: AnalyticsUnit;
  /** The category axis: `x` is the key of the category in every row. */
  x: { key: string; label: string };
  series: { key: string; label: string }[];
  rows: ReportRowDto[];
  /** Opens the builder on these rows: the x value becomes a filter on `field`. */
  drill: { dataset: ReportDatasetId; field: string; bucket?: 'month' } | null;
  /** Groups hidden because they were smaller than the minimum group size. */
  suppressed: number;
}

export interface AnalyticsDashboardResult {
  id: AnalyticsDashboardId;
  label: string;
  from: string;
  to: string;
  minGroup: number;
  tiles: AnalyticsTile[];
  charts: AnalyticsChart[];
  /** Data was limited to the caller's scope (not organization-wide). */
  scoped: boolean;
}

export interface AnalyticsSummary {
  highlights: string[];
  questions: string[];
  followUps: string[];
}
