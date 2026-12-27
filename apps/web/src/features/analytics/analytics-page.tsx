import type { AnalyticsChart, AnalyticsDashboardId, AnalyticsSummary } from '@hrm/shared-types';
import {
  Alert,
  Card,
  CardContent,
  EmptyState,
  ErrorState,
  Input,
  Select,
  Skeleton,
  Tabs,
  TabsList,
  TabsTrigger,
} from '@hrm/ui-web';
import { analyticsQuerySchema, rangeDays } from '@hrm/validation';
import { ChartLine } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { Page, PageHeader } from '@/app/layout/page';
import { aiPost, useAiAvailable, useAiSuggestion } from '@/features/ai/ai-api';
import { AiButton, AiPanel, BulletList } from '@/features/ai/ai-suggest';
import { useRefOptions } from '@/features/structure/api';
import { errorMessage } from '@/lib/api';
import {
  type DashboardFilters,
  formatValue,
  isoDay,
  monthRange,
  useDashboard,
  useDashboards,
} from './analytics-api';
import { ChartView } from './chart-view';

const today = new Date();
const DEFAULT_RANGE = {
  from: isoDay(new Date(Date.UTC(today.getUTCFullYear(), 0, 1))),
  to: isoDay(today),
};
const LAST_90 = {
  from: isoDay(new Date(today.getTime() - 89 * 86_400_000)),
  to: isoDay(today),
};

/** Builder link for a clicked chart category: the dashboard filters plus the clicked group. */
function drillLink(chart: AnalyticsChart, value: string, f: DashboardFilters): string {
  const d = chart.drill;
  if (!d) return '/reports/new';
  const range = d.bucket === 'month' ? monthRange(value) : null;
  const q = new URLSearchParams({
    dataset: d.dataset,
    from: range ? (range.from < f.from ? f.from : range.from) : f.from,
    to: range ? (range.to > f.to ? f.to : range.to) : f.to,
    field: d.field,
    value,
    ...(range ? { bucket: 'month' } : {}),
  });
  return `/reports/new?${q.toString()}`;
}

/**
 * Analytics dashboards (Phase 13, ADR-022). Figures are computed on demand as the viewer: module
 * permissions and scopes apply, and small gender and pay groups are hidden.
 */
export function AnalyticsPage() {
  const list = useDashboards();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const first = list.data?.[0]?.id ?? null;
  const id = (params.get('d') as AnalyticsDashboardId | null) ?? first;
  const info = list.data?.find((d) => d.id === id);
  const [filters, setFilters] = useState<DashboardFilters>(DEFAULT_RANGE);
  const effective =
    info?.maxRangeDays && rangeDays(filters.from, filters.to) > info.maxRangeDays
      ? { ...filters, ...LAST_90 }
      : filters;
  const valid = analyticsQuerySchema.safeParse(effective);
  const dashboard = useDashboard(id, effective, valid.success && !!info);
  const companies = useRefOptions({ path: '/companies' });
  const departments = useRefOptions({ path: '/departments' });
  const branches = useRefOptions({ path: '/branches' });
  const aiOn = useAiAvailable();
  const summary = useAiSuggestion<AnalyticsSummary>();
  const set = (patch: Partial<DashboardFilters>) => {
    setFilters({ ...effective, ...patch });
    summary.clear();
  };
  const d = dashboard.data;

  if (list.isPending)
    return (
      <Page>
        <Skeleton className="h-64" />
      </Page>
    );
  if (list.isError)
    return (
      <Page>
        <ErrorState title="Could not load dashboards" description={errorMessage(list.error)} />
      </Page>
    );
  if (!list.data.length)
    return (
      <Page>
        <EmptyState
          icon={<ChartLine />}
          title="No dashboards available"
          description="Each dashboard also needs access to its module's data."
        />
      </Page>
    );

  return (
    <Page className="flex flex-col gap-4">
      <PageHeader
        title="Analytics"
        description="Dashboards computed from live data, as you. Groups smaller than 5 are hidden for gender and pay breakdowns."
      />
      <Tabs
        value={id ?? undefined}
        onValueChange={(v) => {
          setParams({ d: v });
          summary.clear();
        }}
      >
        <TabsList className="flex-wrap">
          {list.data.map((x) => (
            <TabsTrigger key={x.id} value={x.id}>
              {x.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <div className="flex flex-wrap items-end gap-2" aria-label="Filters">
        <Input
          type="date"
          aria-label="From"
          className="w-40"
          value={effective.from}
          onChange={(e) => {
            set({ from: e.target.value });
          }}
        />
        <span className="pb-2 text-muted-foreground">to</span>
        <Input
          type="date"
          aria-label="To"
          className="w-40"
          value={effective.to}
          onChange={(e) => {
            set({ to: e.target.value });
          }}
        />
        {(
          [
            ['companyId', 'All companies', companies.data],
            ['departmentId', 'All departments', departments.data],
            ['branchId', 'All branches', branches.data],
          ] as const
        ).map(([key, all, opts]) => (
          <Select
            key={key}
            aria-label={all}
            className="w-48"
            placeholder={all}
            options={[{ value: '*', label: all }, ...(opts ?? [])]}
            value={effective[key] ?? ''}
            onChange={(e) => {
              set({ [key]: e.target.value === '*' ? undefined : e.target.value });
            }}
          />
        ))}
        {aiOn && d ? (
          <AiButton
            pending={summary.pending}
            onClick={() => {
              void summary.run(() =>
                aiPost<AnalyticsSummary>(`/analytics/dashboards/${d.id}/summary`, effective),
              );
            }}
          >
            Summarise
          </AiButton>
        ) : null}
      </div>
      {info?.maxRangeDays ? (
        <p className="text-xs text-muted-foreground">
          This dashboard covers at most {info.maxRangeDays} days.
        </p>
      ) : null}
      <AiPanel
        title="Dashboard summary"
        model={summary.result?.model}
        error={summary.error}
        onDismiss={summary.clear}
      >
        {summary.result ? (
          <>
            <BulletList label="Highlights" items={summary.result.suggestion.highlights} />
            <BulletList label="Worth asking" items={summary.result.suggestion.questions} />
            <BulletList label="Next steps" items={summary.result.suggestion.followUps} />
          </>
        ) : null}
      </AiPanel>
      {!valid.success ? (
        <Alert tone="destructive">{valid.error.issues[0]?.message ?? 'Check the dates'}</Alert>
      ) : dashboard.isPending ? (
        <Skeleton className="h-64" />
      ) : dashboard.isError || !d ? (
        <ErrorState
          title="Could not load the dashboard"
          description={errorMessage(dashboard.error)}
        />
      ) : (
        <div className="flex flex-col gap-4">
          {d.scoped ? (
            <Alert tone="info">Figures cover only the people within your access.</Alert>
          ) : null}
          <div
            className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5"
            aria-label="Key figures"
          >
            {d.tiles.map((t) => (
              <Card key={t.key}>
                <CardContent className="flex flex-col gap-1 p-4">
                  <span className="text-xs text-muted-foreground">{t.label}</span>
                  <span className="text-2xl font-semibold tabular-nums">
                    {formatValue(t.value, t.unit)}
                  </span>
                  {t.hint ? <span className="text-xs text-muted-foreground">{t.hint}</span> : null}
                </CardContent>
              </Card>
            ))}
          </div>
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            {d.charts.map((c) => (
              <ChartView
                key={c.key}
                chart={c}
                onDrill={(chart, value) => {
                  void navigate(drillLink(chart, value, effective));
                }}
              />
            ))}
          </div>
        </div>
      )}
    </Page>
  );
}
