import type {
  AnalyticsDashboardId,
  AnalyticsDashboardInfo,
  AnalyticsDashboardResult,
  AnalyticsUnit,
  ReportDatasetInfo,
  ReportRunItem,
  ReportScheduleItem,
  SavedReportItem,
} from '@hrm/shared-types';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';

/** Analytics dashboards and reports (Phase 13, ADR-022). */
export const ANALYTICS = ['analytics'] as const;
export const REPORTS = ['reports'] as const;

export interface DashboardFilters {
  from: string;
  to: string;
  companyId?: string;
  departmentId?: string;
  branchId?: string;
}

const clean = (f: DashboardFilters) =>
  Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined && v !== '')) as Record<
    string,
    string
  >;

export const useDashboards = () =>
  useQuery({
    queryKey: [...ANALYTICS, 'list'],
    queryFn: () => api.get<AnalyticsDashboardInfo[]>('/analytics/dashboards'),
  });

export const useDashboard = (
  id: AnalyticsDashboardId | null,
  f: DashboardFilters,
  enabled: boolean,
) =>
  useQuery({
    queryKey: [...ANALYTICS, id, clean(f)],
    queryFn: () =>
      api.get<AnalyticsDashboardResult>(`/analytics/dashboards/${id ?? ''}`, { query: clean(f) }),
    enabled: enabled && !!id,
  });

export const useDatasets = () =>
  useQuery({
    queryKey: [...REPORTS, 'datasets'],
    queryFn: () => api.get<ReportDatasetInfo[]>('/reports/datasets'),
  });

export const useSavedReports = (kind?: 'REPORT' | 'REGISTER') =>
  useQuery({
    queryKey: [...REPORTS, 'saved', kind ?? 'all'],
    queryFn: () => api.get<SavedReportItem[]>('/reports/saved', { query: kind ? { kind } : {} }),
  });

export const useSavedReport = (id: string | undefined) =>
  useQuery({
    queryKey: [...REPORTS, 'saved', 'one', id],
    queryFn: () => api.get<SavedReportItem>(`/reports/saved/${id ?? ''}`),
    enabled: !!id,
  });

export const useSchedules = (reportId: string | undefined, enabled: boolean) =>
  useQuery({
    queryKey: [...REPORTS, 'schedules', reportId],
    queryFn: () => api.get<ReportScheduleItem[]>(`/reports/saved/${reportId ?? ''}/schedules`),
    enabled: enabled && !!reportId,
  });

export const useRuns = (reportId?: string) =>
  useQuery({
    queryKey: [...REPORTS, 'runs', reportId ?? 'all'],
    queryFn: () =>
      api.get<ReportRunItem[]>('/reports/runs', { query: reportId ? { reportId } : {} }),
  });

const NUMBER = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });

/** Display of a figure with its unit; decimals arrive as exact strings. */
export function formatValue(v: string | number | null | undefined, unit: AnalyticsUnit): string {
  if (v === null || v === undefined || v === '') return '—';
  const n = Number(v);
  if (Number.isNaN(n)) return String(v);
  switch (unit) {
    case 'percent':
      return `${NUMBER.format(n)}%`;
    case 'hours':
      return `${NUMBER.format(n)} h`;
    case 'days':
      return `${NUMBER.format(n)} d`;
    default:
      return NUMBER.format(n);
  }
}

export const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** First and last day of a `YYYY-MM` month. */
export function monthRange(ym: string): { from: string; to: string } {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  return { from: `${ym}-01`, to: isoDay(new Date(Date.UTC(y, m, 0))) };
}
