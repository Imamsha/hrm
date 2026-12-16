import type { AnalyticsChart, ReportRowDto } from '@hrm/shared-types';
import { Button, Card, CardContent, CardHeader, CardTitle } from '@hrm/ui-web';
import { useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatValue } from './analytics-api';

/** Categorical slots in fixed order (see `.viz-root` in index.css). Never cycled. */
const SERIES = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)'];
const AXIS = { fontSize: 12, fill: 'var(--color-muted-foreground)' };
/** Tooltip and legend text use text inks; the coloured swatch carries the series identity. */
const TOOLTIP = {
  contentStyle: {
    background: 'var(--color-popover)',
    border: '1px solid var(--color-border)',
    borderRadius: 8,
    fontSize: 12,
  },
  labelStyle: { color: 'var(--color-foreground)', fontWeight: 600 },
  itemStyle: { color: 'var(--color-foreground)' },
};
const legendText = (value: string) => (
  <span style={{ color: 'var(--color-foreground)' }}>{value}</span>
);

/**
 * One analytics chart (dataviz rules): thin marks, one y axis, recessive grid, hover tooltip,
 * a legend only with two or more series, and a table view of the same rows. Clicking a category
 * opens the matching rows in the report builder when the chart supports drill-down.
 */
export function ChartView({
  chart,
  onDrill,
}: {
  chart: AnalyticsChart;
  onDrill?: (chart: AnalyticsChart, value: string) => void;
}) {
  const [table, setTable] = useState(false);
  const series = chart.series.slice(0, SERIES.length);
  const fmt = (v: unknown) => formatValue(v as string | number | null, chart.unit);
  const drill =
    chart.drill && onDrill
      ? (row: ReportRowDto | undefined) => {
          const v = row?.[chart.x.key];
          if (v !== undefined && v !== null && v !== '(none)') onDrill(chart, String(v));
        }
      : undefined;
  const empty = chart.rows.length === 0;
  return (
    <Card className="viz-root">
      <CardHeader className="flex flex-row items-start justify-between gap-2">
        <div>
          <CardTitle className="text-base">{chart.title}</CardTitle>
          {chart.suppressed > 0 ? (
            <p className="text-xs text-muted-foreground">
              {chart.suppressed} group(s) hidden: fewer than 5 people.
            </p>
          ) : null}
        </div>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          aria-pressed={table}
          onClick={() => {
            setTable(!table);
          }}
        >
          {table ? 'Chart' : 'Table'}
        </Button>
      </CardHeader>
      <CardContent>
        {empty ? (
          <p className="py-8 text-center text-sm text-muted-foreground">No data for this period.</p>
        ) : table ? (
          <div className="max-h-72 overflow-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-muted-foreground">
                <tr>
                  <th className="py-1 pr-3 font-medium">{chart.x.label}</th>
                  {series.map((s) => (
                    <th key={s.key} className="py-1 pr-3 text-right font-medium">
                      {s.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {chart.rows.map((r) => (
                  <tr key={String(r[chart.x.key])} className="border-t border-border">
                    <td className="py-1 pr-3">
                      {drill ? (
                        <button
                          type="button"
                          className="text-left underline-offset-2 hover:underline"
                          onClick={() => {
                            drill(r);
                          }}
                        >
                          {String(r[chart.x.key])}
                        </button>
                      ) : (
                        String(r[chart.x.key])
                      )}
                    </td>
                    {series.map((s) => (
                      <td key={s.key} className="py-1 pr-3 text-right tabular-nums">
                        {r[s.key] === null ? 'Hidden' : fmt(r[s.key])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div
            className="h-64"
            role="img"
            aria-label={`${chart.title} chart; use Table for the figures`}
          >
            <ResponsiveContainer width="100%" height="100%">
              {chart.kind === 'line' ? (
                <LineChart data={chart.rows} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
                  <CartesianGrid stroke="var(--viz-grid)" vertical={false} />
                  <XAxis dataKey={chart.x.key} tick={AXIS} tickLine={false} axisLine={false} />
                  <YAxis
                    tick={AXIS}
                    tickLine={false}
                    axisLine={false}
                    width={56}
                    allowDecimals={chart.unit !== 'count'}
                    tickFormatter={fmt}
                  />
                  <Tooltip formatter={fmt} {...TOOLTIP} />
                  {series.length > 1 ? (
                    <Legend wrapperStyle={{ fontSize: 12 }} formatter={legendText} />
                  ) : null}
                  {series.map((s, i) => (
                    <Line
                      key={s.key}
                      type="linear"
                      dataKey={s.key}
                      name={s.label}
                      stroke={SERIES[i]}
                      strokeWidth={2}
                      dot={{ r: 4, strokeWidth: 2, fill: 'var(--color-card)' }}
                      activeDot={{ r: 5 }}
                      connectNulls={false}
                      isAnimationActive={false}
                    />
                  ))}
                </LineChart>
              ) : (
                <BarChart
                  data={chart.rows}
                  margin={{ top: 8, right: 16, bottom: 0, left: 0 }}
                  barGap={2}
                  onClick={
                    drill
                      ? (state: { activeIndex?: number | string | null }) => {
                          const i = Number(state.activeIndex);
                          if (!Number.isNaN(i)) drill(chart.rows[i]);
                        }
                      : undefined
                  }
                  style={drill ? { cursor: 'pointer' } : undefined}
                >
                  <CartesianGrid stroke="var(--viz-grid)" vertical={false} />
                  <XAxis
                    dataKey={chart.x.key}
                    tick={AXIS}
                    tickLine={false}
                    axisLine={false}
                    interval={chart.rows.length > 8 ? 'preserveStartEnd' : 0}
                    minTickGap={8}
                  />
                  <YAxis
                    tick={AXIS}
                    tickLine={false}
                    axisLine={false}
                    width={56}
                    allowDecimals={chart.unit !== 'count'}
                    tickFormatter={fmt}
                  />
                  <Tooltip
                    formatter={fmt}
                    cursor={{ fill: 'var(--viz-grid)', opacity: 0.4 }}
                    {...TOOLTIP}
                  />
                  {series.length > 1 ? (
                    <Legend wrapperStyle={{ fontSize: 12 }} formatter={legendText} />
                  ) : null}
                  {series.map((s, i) => (
                    <Bar
                      key={s.key}
                      dataKey={s.key}
                      name={s.label}
                      fill={SERIES[i]}
                      maxBarSize={28}
                      radius={chart.kind === 'stacked' ? 0 : [4, 4, 0, 0]}
                      stroke="var(--color-card)"
                      strokeWidth={chart.kind === 'stacked' ? 2 : 0}
                      {...(chart.kind === 'stacked' ? { stackId: 'a' } : {})}
                      isAnimationActive={false}
                    />
                  ))}
                </BarChart>
              )}
            </ResponsiveContainer>
          </div>
        )}
        {chart.drill && onDrill && !empty ? (
          <p className="mt-2 text-xs text-muted-foreground">
            Select a bar or a table row to open those records in the report builder.
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
