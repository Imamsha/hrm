import {
  type AnalyticsChart,
  type AnalyticsSummary,
  PERMISSIONS,
  type RegisterTitleBlock,
  type ReportChartKind,
  type ReportDatasetInfo,
  type ReportDefinitionDto,
  type ReportFieldInfo,
  type ReportFormat,
  type ReportResultDto,
  type ReportRunItem,
  type SavedReportItem,
} from '@hrm/shared-types';
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ErrorState,
  FormField,
  Input,
  Select,
  Skeleton,
  Textarea,
} from '@hrm/ui-web';
import { useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { Page, PageHeader } from '@/app/layout/page';
import { aiPost, useAiAvailable, useAiSuggestion } from '@/features/ai/ai-api';
import { AiButton, AiPanel, BulletList } from '@/features/ai/ai-suggest';
import { usePermission } from '@/features/auth/auth-store';
import { authorizedFetch, saveDownload } from '@/features/recruitment/recruit-api';
import { api, errorMessage } from '@/lib/api';
import { formatValue, isoDay, REPORTS, useDatasets, useSavedReport } from './analytics-api';
import { ChartView } from './chart-view';
import { DialogShell, RunsCard, SchedulesCard, ShareDialog } from './report-dialogs';

const OPS: { value: ReportDefinitionDto['filters'][number]['op']; label: string }[] = [
  { value: 'eq', label: 'is' },
  { value: 'neq', label: 'is not' },
  { value: 'in', label: 'is one of' },
  { value: 'contains', label: 'contains' },
  { value: 'gt', label: 'greater than' },
  { value: 'gte', label: 'at least' },
  { value: 'lt', label: 'less than' },
  { value: 'lte', label: 'at most' },
  { value: 'between', label: 'between' },
  { value: 'empty', label: 'is empty' },
  { value: 'notEmpty', label: 'is not empty' },
];
const FNS: { value: ReportDefinitionDto['aggregates'][number]['fn']; label: string }[] = [
  { value: 'count', label: 'Count' },
  { value: 'countDistinct', label: 'Count distinct' },
  { value: 'sum', label: 'Sum' },
  { value: 'avg', label: 'Average' },
  { value: 'min', label: 'Lowest' },
  { value: 'max', label: 'Highest' },
];
const BUCKETS = [
  { value: 'day', label: 'Day' },
  { value: 'month', label: 'Month' },
  { value: 'quarter', label: 'Quarter' },
  { value: 'year', label: 'Year' },
];

const empty = (columns: string[] = []): ReportDefinitionDto => ({
  columns,
  filters: [],
  groupBy: [],
  aggregates: [],
  sort: [],
});

/** Text box value of a filter → the API value (lists split on commas; numbers parsed). */
function parseValue(f: ReportFieldInfo | undefined, op: string, raw: string) {
  const one = (s: string) =>
    f &&
    (f.type === 'number' || f.type === 'decimal') &&
    s.trim() !== '' &&
    !Number.isNaN(Number(s))
      ? Number(s)
      : s.trim();
  if (op === 'in' || op === 'between') return raw.split(',').map(one);
  return one(raw);
}
const showValue = (v: ReportDefinitionDto['filters'][number]['value']) =>
  Array.isArray(v) ? v.join(', ') : v === undefined ? '' : String(v);

async function downloadPost(path: string, body: object, fallbackName: string) {
  const res = await authorizedFetch(path, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  });
  const cd = res.headers.get('content-disposition') ?? '';
  const name = /filename\*=UTF-8''([^;]+)/.exec(cd)?.[1];
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name ? decodeURIComponent(name) : fallbackName;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}

/**
 * Report builder (Phase 13, ADR-022). New reports, drill-downs from dashboards and saved
 * reports/registers. Everything runs as the viewer; viewers of a shared report can run and
 * export it but not change it.
 */
export function ReportBuilderPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const datasets = useDatasets();
  const saved = useSavedReport(id);

  if (datasets.isPending || (id && saved.isPending))
    return (
      <Page>
        <Skeleton className="h-64" />
      </Page>
    );
  if (datasets.isError)
    return (
      <Page>
        <ErrorState title="Could not load datasets" description={errorMessage(datasets.error)} />
      </Page>
    );
  if (id && (saved.isError || !saved.data))
    return (
      <Page>
        <ErrorState title="Report not found" description={errorMessage(saved.error)} />
      </Page>
    );
  // Keyed so that opening another report or drill-down starts from fresh state.
  return (
    <Builder
      key={id ?? `new?${params.toString()}`}
      id={id}
      report={saved.data}
      datasets={datasets.data}
    />
  );
}

/** Initial definition: the saved report's, or the first columns plus a drill-down filter. */
function initialDefinition(
  report: SavedReportItem | undefined,
  datasets: ReportDatasetInfo[],
  params: URLSearchParams,
): ReportDefinitionDto {
  if (report) return report.definition;
  const ds = datasets.find((d) => d.id === params.get('dataset'));
  if (!ds) return empty();
  const field = params.get('field');
  const value = params.get('value');
  return {
    ...empty(ds.fields.slice(0, 8).map((f) => f.key)),
    filters:
      field && value !== null && params.get('bucket') !== 'month'
        ? [{ field, op: 'eq', value }]
        : [],
  };
}

function Builder({
  id,
  report,
  datasets,
}: {
  id: string | undefined;
  report: SavedReportItem | undefined;
  datasets: ReportDatasetInfo[];
}) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const canBuild = usePermission(PERMISSIONS.REPORTS_REPORT_MANAGE);
  const aiOn = useAiAvailable();
  const summary = useAiSuggestion<AnalyticsSummary>();
  const kindParam = params.get('kind') === 'REGISTER' ? 'REGISTER' : 'REPORT';

  const today = new Date();
  const [range, setRange] = useState({
    from:
      params.get('from') ??
      isoDay(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1))),
    to: params.get('to') ?? isoDay(today),
  });
  const [datasetId, setDatasetId] = useState<string>(
    report?.dataset ?? params.get('dataset') ?? '',
  );
  const [def, setDef] = useState<ReportDefinitionDto>(() =>
    initialDefinition(report, datasets, params),
  );
  const [chart, setChart] = useState<ReportChartKind | ''>(report?.chart?.kind ?? '');
  const [result, setResult] = useState<ReportResultDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);

  const editable = canBuild && (!report || report.canManage);
  const dataset: ReportDatasetInfo | undefined = datasets.find((d) => d.id === datasetId);
  const fieldMap = useMemo(
    () => new Map((dataset?.fields ?? []).map((f) => [f.key, f])),
    [dataset],
  );

  const body = { dataset: datasetId, ...range, definition: def };
  const run = async () => {
    setBusy(true);
    setError(null);
    summary.clear();
    try {
      setResult(
        id && !editable
          ? await api.post<ReportResultDto>(`/reports/saved/${id}/run`, range)
          : await api.post<ReportResultDto>('/reports/run', body),
      );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const exportAs = async (format: ReportFormat) => {
    setBusy(true);
    setError(null);
    try {
      if (id) {
        const r = await api.post<ReportRunItem>(`/reports/saved/${id}/export`, {
          ...range,
          format,
        });
        if (r.fileName) await saveDownload(`/reports/runs/${r.id}/download`, r.fileName);
        await queryClient.invalidateQueries({ queryKey: [...REPORTS, 'runs'] });
      } else {
        await downloadPost(
          '/reports/export',
          { ...body, format, title: `${dataset?.label ?? 'Report'} report` },
          `report.${format.toLowerCase()}`,
        );
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const fields = dataset?.fields ?? [];
  const fieldOptions = fields.map((f) => ({ value: f.key, label: f.label }));
  const numeric = fields.filter((f) => f.type === 'number' || f.type === 'decimal');
  const grouped = def.groupBy.length > 0;
  const sortKeys = result
    ? result.columns.map((c) => ({ value: c.key, label: c.label }))
    : grouped
      ? []
      : def.columns.map((c) => ({ value: c, label: fieldMap.get(c)?.label ?? c }));
  const setD = (patch: Partial<ReportDefinitionDto>) => {
    setDef({ ...def, ...patch });
    setResult(null);
  };
  const chartData: AnalyticsChart | null =
    result && result.grouped && chart
      ? {
          key: 'preview',
          title: report?.name ?? 'Preview',
          kind: chart,
          unit: 'count',
          x: {
            key: result.columns[0]?.key ?? 'x',
            label: result.columns[0]?.label ?? '',
          },
          series: result.columns
            .slice(def.groupBy.length)
            .slice(0, 4)
            .map((c) => ({ key: c.key, label: c.label })),
          rows: result.rows.map((r) =>
            Object.fromEntries(
              Object.entries(r).map(([k, v]) => [
                k,
                k === result.columns[0]?.key || v === null ? v : Number(v),
              ]),
            ),
          ),
          drill: null,
          suppressed: result.suppressed ?? 0,
        }
      : null;

  return (
    <Page className="flex flex-col gap-4">
      <PageHeader
        title={report ? report.name : kindParam === 'REGISTER' ? 'New register' : 'New report'}
        description={
          report?.kind === 'REGISTER'
            ? `Register · source: ${report.sourceReference ?? ''}`
            : (report?.description ??
              'Choose data, columns and filters. Reports always run with your own access.')
        }
        actions={
          <div className="flex flex-wrap gap-2">
            {editable ? (
              <Button
                type="button"
                variant="outline"
                disabled={!datasetId}
                onClick={() => {
                  setSaveOpen(true);
                }}
              >
                {report ? 'Save changes' : 'Save'}
              </Button>
            ) : null}
            {report?.canManage ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setShareOpen(true);
                  }}
                >
                  Share
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    void api.delete(`/reports/saved/${report.id}`).then(async () => {
                      await queryClient.invalidateQueries({ queryKey: REPORTS });
                      void navigate('/reports');
                    });
                  }}
                >
                  Archive
                </Button>
              </>
            ) : null}
          </div>
        }
      />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[22rem_1fr]">
        <Card>
          <CardContent className="flex flex-col gap-3 p-4">
            <FormField label="Data">
              <Select
                value={datasetId}
                disabled={!editable || !!report}
                placeholder="Choose data"
                options={datasets.map((d) => ({ value: d.id, label: d.label }))}
                onChange={(e) => {
                  const ds = datasets.find((d) => d.id === e.target.value);
                  setDatasetId(e.target.value);
                  setDef(empty((ds?.fields ?? []).slice(0, 8).map((f) => f.key)));
                  setResult(null);
                }}
              />
            </FormField>
            {dataset ? (
              <p className="text-xs text-muted-foreground">
                {dataset.description}
                {dataset.maxRangeDays ? ` At most ${String(dataset.maxRangeDays)} days.` : ''}
              </p>
            ) : null}
            <div className="grid grid-cols-2 gap-2">
              <FormField label={dataset?.periodLabel ?? 'From'}>
                <Input
                  type="date"
                  value={range.from}
                  onChange={(e) => {
                    setRange({ ...range, from: e.target.value });
                  }}
                />
              </FormField>
              <FormField label="To">
                <Input
                  type="date"
                  value={range.to}
                  onChange={(e) => {
                    setRange({ ...range, to: e.target.value });
                  }}
                />
              </FormField>
            </div>
            {editable && dataset ? (
              <>
                {!grouped ? (
                  <fieldset className="flex flex-col gap-1">
                    <legend className="mb-1 text-sm font-medium">Columns</legend>
                    <div className="grid max-h-48 grid-cols-2 gap-x-2 gap-y-1 overflow-auto text-sm">
                      {fields.map((f) => (
                        <label key={f.key} className="flex items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={def.columns.includes(f.key)}
                            onChange={(e) => {
                              setD({
                                columns: e.target.checked
                                  ? [...def.columns, f.key]
                                  : def.columns.filter((c) => c !== f.key),
                              });
                            }}
                          />
                          {f.label}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                ) : null}
                <ListEditor
                  label="Filters"
                  onAdd={() => {
                    setD({
                      filters: [
                        ...def.filters,
                        { field: fields[0]?.key ?? '', op: 'eq', value: '' },
                      ],
                    });
                  }}
                  items={def.filters.map((flt, i) => (
                    <div key={i} className="grid grid-cols-[1fr_1fr_auto] gap-1">
                      <Select
                        aria-label="Filter field"
                        options={fieldOptions}
                        value={flt.field}
                        onChange={(e) => {
                          setD({
                            filters: def.filters.map((x, j) =>
                              j === i ? { ...x, field: e.target.value } : x,
                            ),
                          });
                        }}
                      />
                      <Select
                        aria-label="Condition"
                        options={OPS}
                        value={flt.op}
                        onChange={(e) => {
                          setD({
                            filters: def.filters.map((x, j) =>
                              j === i ? { ...x, op: e.target.value as typeof x.op } : x,
                            ),
                          });
                        }}
                      />
                      <RemoveButton
                        onClick={() => {
                          setD({ filters: def.filters.filter((_, j) => j !== i) });
                        }}
                      />
                      {flt.op !== 'empty' && flt.op !== 'notEmpty' ? (
                        fieldMap.get(flt.field)?.type === 'enum' && flt.op !== 'in' ? (
                          <Select
                            aria-label="Value"
                            className="col-span-2"
                            options={(fieldMap.get(flt.field)?.options ?? []).map((o) => ({
                              value: o,
                              label: o,
                            }))}
                            value={showValue(flt.value)}
                            onChange={(e) => {
                              setD({
                                filters: def.filters.map((x, j) =>
                                  j === i ? { ...x, value: e.target.value } : x,
                                ),
                              });
                            }}
                          />
                        ) : (
                          <Input
                            aria-label="Value"
                            className="col-span-2"
                            type={
                              fieldMap.get(flt.field)?.type === 'date' && flt.op !== 'between'
                                ? 'date'
                                : 'text'
                            }
                            placeholder={
                              flt.op === 'in' || flt.op === 'between'
                                ? 'Values, separated by commas'
                                : 'Value'
                            }
                            value={showValue(flt.value)}
                            onChange={(e) => {
                              setD({
                                filters: def.filters.map((x, j) =>
                                  j === i
                                    ? {
                                        ...x,
                                        value: parseValue(
                                          fieldMap.get(x.field),
                                          x.op,
                                          e.target.value,
                                        ),
                                      }
                                    : x,
                                ),
                              });
                            }}
                          />
                        )
                      ) : null}
                    </div>
                  ))}
                />
                <ListEditor
                  label="Group by"
                  max={2}
                  count={def.groupBy.length}
                  onAdd={() => {
                    setD({
                      groupBy: [...def.groupBy, { field: fields[0]?.key ?? '' }],
                      aggregates: def.aggregates.length ? def.aggregates : [{ fn: 'count' }],
                      sort: [],
                    });
                  }}
                  items={def.groupBy.map((g, i) => (
                    <div key={i} className="grid grid-cols-[1fr_7rem_auto] gap-1">
                      <Select
                        aria-label="Group field"
                        options={fieldOptions}
                        value={g.field}
                        onChange={(e) => {
                          setD({
                            groupBy: def.groupBy.map((x, j) =>
                              j === i ? { field: e.target.value } : x,
                            ),
                            sort: [],
                          });
                        }}
                      />
                      {fieldMap.get(g.field)?.type === 'date' ? (
                        <Select
                          aria-label="Period"
                          options={BUCKETS}
                          value={g.bucket ?? 'day'}
                          onChange={(e) => {
                            setD({
                              groupBy: def.groupBy.map((x, j) =>
                                j === i ? { ...x, bucket: e.target.value as 'month' } : x,
                              ),
                              sort: [],
                            });
                          }}
                        />
                      ) : (
                        <span />
                      )}
                      <RemoveButton
                        onClick={() => {
                          const groupBy = def.groupBy.filter((_, j) => j !== i);
                          setD({
                            groupBy,
                            sort: [],
                            ...(groupBy.length ? {} : { aggregates: [] }),
                          });
                        }}
                      />
                    </div>
                  ))}
                />
                {grouped ? (
                  <ListEditor
                    label="Totals"
                    onAdd={() => {
                      setD({ aggregates: [...def.aggregates, { fn: 'count' }], sort: [] });
                    }}
                    items={def.aggregates.map((a, i) => (
                      <div key={i} className="grid grid-cols-[8rem_1fr_auto] gap-1">
                        <Select
                          aria-label="Total"
                          options={FNS}
                          value={a.fn}
                          onChange={(e) => {
                            const fn = e.target.value as typeof a.fn;
                            setD({
                              aggregates: def.aggregates.map((x, j) =>
                                j === i
                                  ? fn === 'count'
                                    ? { fn }
                                    : {
                                        fn,
                                        field:
                                          x.field ??
                                          (fn === 'sum' || fn === 'avg'
                                            ? numeric[0]?.key
                                            : fields[0]?.key),
                                      }
                                  : x,
                              ),
                              sort: [],
                            });
                          }}
                        />
                        {a.fn !== 'count' ? (
                          <Select
                            aria-label="Of field"
                            options={(a.fn === 'sum' || a.fn === 'avg' ? numeric : fields).map(
                              (f) => ({ value: f.key, label: f.label }),
                            )}
                            value={a.field ?? ''}
                            onChange={(e) => {
                              setD({
                                aggregates: def.aggregates.map((x, j) =>
                                  j === i ? { ...x, field: e.target.value } : x,
                                ),
                                sort: [],
                              });
                            }}
                          />
                        ) : (
                          <span />
                        )}
                        <RemoveButton
                          onClick={() => {
                            setD({
                              aggregates: def.aggregates.filter((_, j) => j !== i),
                              sort: [],
                            });
                          }}
                        />
                      </div>
                    ))}
                  />
                ) : null}
                <div className="grid grid-cols-[1fr_6rem] gap-1">
                  <FormField label="Sort by">
                    <Select
                      options={[{ value: '*', label: 'None' }, ...sortKeys]}
                      placeholder="None"
                      value={def.sort[0]?.key ?? ''}
                      onChange={(e) => {
                        setD({
                          sort:
                            e.target.value === '*'
                              ? []
                              : [{ key: e.target.value, dir: def.sort[0]?.dir ?? 'asc' }],
                        });
                      }}
                    />
                  </FormField>
                  <FormField label="Order">
                    <Select
                      options={[
                        { value: 'asc', label: 'Up' },
                        { value: 'desc', label: 'Down' },
                      ]}
                      value={def.sort[0]?.dir ?? 'asc'}
                      disabled={!def.sort.length}
                      onChange={(e) => {
                        setD({
                          sort: def.sort.map((s) => ({ ...s, dir: e.target.value as 'asc' })),
                        });
                      }}
                    />
                  </FormField>
                </div>
                {grouped ? (
                  <FormField label="Chart">
                    <Select
                      options={[
                        { value: '*', label: 'No chart' },
                        { value: 'bar', label: 'Bars' },
                        { value: 'line', label: 'Line' },
                        { value: 'stacked', label: 'Stacked bars' },
                      ]}
                      value={chart}
                      placeholder="No chart"
                      onChange={(e) => {
                        setChart(e.target.value === '*' ? '' : (e.target.value as ReportChartKind));
                      }}
                    />
                  </FormField>
                ) : null}
              </>
            ) : null}
            <div className="flex flex-wrap gap-2 pt-2">
              <Button
                type="button"
                disabled={busy || !datasetId}
                onClick={() => {
                  void run();
                }}
              >
                {busy ? 'Working…' : 'Run'}
              </Button>
              {(['CSV', 'XLSX', 'PDF'] as const).map((f) => (
                <Button
                  key={f}
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy || !datasetId}
                  onClick={() => {
                    void exportAs(f);
                  }}
                >
                  {f === 'XLSX' ? 'Excel' : f}
                </Button>
              ))}
            </div>
          </CardContent>
        </Card>
        <div className="flex min-w-0 flex-col gap-4">
          {error ? <Alert tone="destructive">{error}</Alert> : null}
          {aiOn && result?.grouped ? (
            <div>
              <AiButton
                pending={summary.pending}
                onClick={() => {
                  void summary.run(() => aiPost<AnalyticsSummary>('/reports/summary', body));
                }}
              >
                Summarise
              </AiButton>
            </div>
          ) : null}
          <AiPanel
            title="Report summary"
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
          {chartData ? <ChartView chart={chartData} /> : null}
          <ResultTable result={result} />
          {report ? (
            <>
              {report.canManage ? <SchedulesCard report={report} /> : null}
              <RunsCard reportId={report.id} />
            </>
          ) : null}
        </div>
      </div>
      {saveOpen && dataset ? (
        <SaveDialog
          report={report}
          kind={report?.kind ?? kindParam}
          payload={{ dataset: dataset.id, definition: def, chart: chart ? { kind: chart } : null }}
          onClose={() => {
            setSaveOpen(false);
          }}
          onSaved={(r) => {
            setSaveOpen(false);
            void queryClient.invalidateQueries({ queryKey: REPORTS });
            if (!report) void navigate(`/reports/${r.id}`);
          }}
        />
      ) : null}
      {shareOpen && report ? (
        <ShareDialog
          report={report}
          onClose={() => {
            setShareOpen(false);
          }}
        />
      ) : null}
    </Page>
  );
}

function RemoveButton({ onClick }: { onClick: () => void }) {
  return (
    <Button type="button" size="icon-sm" variant="ghost" aria-label="Remove" onClick={onClick}>
      <Trash2 />
    </Button>
  );
}

function ListEditor({
  label,
  items,
  onAdd,
  max,
  count,
}: {
  label: string;
  items: React.ReactNode[];
  onAdd: () => void;
  max?: number;
  count?: number;
}) {
  return (
    <fieldset className="flex flex-col gap-1">
      <div className="flex items-center justify-between">
        <legend className="text-sm font-medium">{label}</legend>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={max !== undefined && (count ?? 0) >= max}
          onClick={onAdd}
        >
          <Plus /> Add
        </Button>
      </div>
      {items}
    </fieldset>
  );
}

function ResultTable({ result }: { result: ReportResultDto | null }) {
  if (!result)
    return (
      <Card>
        <CardContent className="py-10 text-center text-sm text-muted-foreground">
          Choose the data and select Run to preview.
        </CardContent>
      </Card>
    );
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">
          {result.totalRows.toLocaleString('en-IN')} row{result.totalRows === 1 ? '' : 's'}
          {result.truncated ? ` (showing ${result.rows.length.toLocaleString('en-IN')})` : ''}
        </CardTitle>
        {result.suppressed ? (
          <p className="text-xs text-muted-foreground">
            {result.suppressed} group(s) hidden: fewer than 5 people.
          </p>
        ) : null}
      </CardHeader>
      <CardContent className="p-0">
        <div className="max-h-[32rem] overflow-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-card text-left text-muted-foreground">
              <tr>
                {result.columns.map((c) => (
                  <th
                    key={c.key}
                    className={`px-3 py-2 font-medium ${c.type === 'number' || c.type === 'decimal' ? 'text-right' : ''}`}
                  >
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.rows.slice(0, 1000).map((r, i) => (
                <tr key={i} className="border-t border-border">
                  {result.columns.map((c) => {
                    const v = r[c.key];
                    const num = c.type === 'number' || c.type === 'decimal';
                    return (
                      <td
                        key={c.key}
                        className={`px-3 py-1.5 ${num ? 'text-right tabular-nums' : ''}`}
                      >
                        {v === null || v === undefined ? (
                          result.grouped && num ? (
                            <span className="text-muted-foreground">Hidden</span>
                          ) : (
                            ''
                          )
                        ) : num ? (
                          formatValue(v, 'count')
                        ) : (
                          String(v)
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {result.rows.length > 1000 ? (
          <p className="px-3 py-2 text-xs text-muted-foreground">
            The preview shows 1,000 rows; exports include all{' '}
            {result.rows.length.toLocaleString('en-IN')}.
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

function SaveDialog({
  report,
  kind,
  payload,
  onClose,
  onSaved,
}: {
  report: SavedReportItem | undefined;
  kind: 'REPORT' | 'REGISTER';
  payload: {
    dataset: string;
    definition: ReportDefinitionDto;
    chart: { kind: ReportChartKind } | null;
  };
  onClose: () => void;
  onSaved: (r: SavedReportItem) => void;
}) {
  const [name, setName] = useState(report?.name ?? '');
  const [description, setDescription] = useState(report?.description ?? '');
  const [source, setSource] = useState(report?.sourceReference ?? '');
  const [block, setBlock] = useState<RegisterTitleBlock>(report?.titleBlock ?? {});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setError(null);
    const body = {
      kind,
      name,
      description,
      ...payload,
      ...(kind === 'REGISTER' ? { sourceReference: source, titleBlock: block } : {}),
    };
    try {
      onSaved(
        report
          ? await api.put<SavedReportItem>(`/reports/saved/${report.id}`, body)
          : await api.post<SavedReportItem>('/reports/saved', body),
      );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <DialogShell
      title={kind === 'REGISTER' ? 'Save register' : 'Save report'}
      onClose={onClose}
      footer={
        <Button
          type="button"
          disabled={busy || !name.trim()}
          onClick={() => {
            void save();
          }}
        >
          {busy ? 'Saving…' : 'Save'}
        </Button>
      }
    >
      {error ? <Alert tone="destructive">{error}</Alert> : null}
      <FormField label="Name" required>
        <Input
          value={name}
          maxLength={120}
          onChange={(e) => {
            setName(e.target.value);
          }}
        />
      </FormField>
      <FormField label="Description">
        <Textarea
          value={description}
          maxLength={1000}
          onChange={(e) => {
            setDescription(e.target.value);
          }}
        />
      </FormField>
      {kind === 'REGISTER' ? (
        <>
          <FormField
            label="Source reference"
            required
            description="The rule, section and form this register implements, as published by the authority. Nothing statutory is pre-loaded."
          >
            <Textarea
              value={source}
              maxLength={500}
              onChange={(e) => {
                setSource(e.target.value);
              }}
            />
          </FormField>
          {(
            [
              ['formName', 'Form name'],
              ['establishment', 'Establishment'],
              ['address', 'Address'],
              ['registrationNumbers', 'Registration numbers'],
              ['notes', 'Notes printed on the register'],
            ] as const
          ).map(([k, l]) => (
            <FormField key={k} label={l}>
              <Input
                value={block[k] ?? ''}
                onChange={(e) => {
                  setBlock({ ...block, [k]: e.target.value });
                }}
              />
            </FormField>
          ))}
        </>
      ) : null}
    </DialogShell>
  );
}
