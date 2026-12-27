import type { InsightsNarrative, WorkforceInsightsItem } from '@hrm/shared-types';
import {
  Alert,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ErrorState,
  Input,
  Skeleton,
  Table,
} from '@hrm/ui-web';
import { insightsQuerySchema } from '@hrm/validation';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Page, PageHeader } from '@/app/layout/page';
import { api, errorMessage } from '@/lib/api';
import { AI, aiPost, useAiAvailable, useAiSuggestion } from './ai-api';
import { AiButton, AiPanel, BulletList } from './ai-suggest';

const iso = (d: Date) => d.toISOString().slice(0, 10);
const pct = (v: string | null) => (v === null ? '—' : `${v}%`);
const num = (v: number | string | null) => (v === null ? '—' : String(v));

/**
 * Workforce insights (Phase 12b, ADR-021): aggregate figures only. Groups smaller than the
 * minimum size are merged into "Other" or hidden. The AI summary sees the same aggregates.
 */
export function InsightsPage() {
  const today = new Date();
  const [range, setRange] = useState({
    from: iso(new Date(Date.UTC(today.getUTCFullYear(), 0, 1))),
    to: iso(today),
  });
  const valid = insightsQuerySchema.safeParse(range);
  const figures = useQuery({
    queryKey: [...AI, 'insights', range.from, range.to],
    queryFn: () => api.get<WorkforceInsightsItem>('/ai/insights', { query: range }),
    enabled: valid.success,
  });
  const aiOn = useAiAvailable();
  const narrative = useAiSuggestion<InsightsNarrative>();
  const f = figures.data;
  return (
    <Page>
      <PageHeader
        title="Workforce insights"
        description="Totals for a period. No figure is shown for a group smaller than the minimum size, so no one can be singled out."
        actions={
          <div className="flex items-center gap-2">
            <Input
              type="date"
              aria-label="From"
              className="w-40"
              value={range.from}
              onChange={(e) => {
                setRange({ ...range, from: e.target.value });
                narrative.clear();
              }}
            />
            <span className="text-muted-foreground">to</span>
            <Input
              type="date"
              aria-label="To"
              className="w-40"
              value={range.to}
              onChange={(e) => {
                setRange({ ...range, to: e.target.value });
                narrative.clear();
              }}
            />
          </div>
        }
      />
      {!valid.success ? (
        <Alert tone="destructive">{valid.error.issues[0]?.message ?? 'Check the dates'}</Alert>
      ) : figures.isPending ? (
        <Skeleton className="h-64" />
      ) : figures.isError || !f ? (
        <ErrorState title="Could not load insights" description={errorMessage(figures.error)} />
      ) : (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4" aria-label="Totals">
            {[
              ['Headcount', `${String(f.headcountStart)} → ${String(f.headcountEnd)}`],
              ['Joiners / leavers', `${String(f.joiners)} / ${String(f.leavers)}`],
              ['Attrition', pct(f.attritionPercent)],
              ['Leave days per person', num(f.leaveDaysPerPerson)],
            ].map(([k, v]) => (
              <Card key={k}>
                <CardContent className="flex flex-col gap-1 p-4">
                  <span className="text-xs text-muted-foreground">{k}</span>
                  <span className="text-lg font-semibold tabular-nums">{v}</span>
                </CardContent>
              </Card>
            ))}
          </div>
          <Card>
            <CardHeader>
              <CardTitle>By department</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              <Table className="text-sm">
                <thead className="text-left text-muted-foreground">
                  <tr>
                    <th className="px-4 py-2 font-medium">Department</th>
                    <th className="px-4 py-2 text-right font-medium">Headcount</th>
                    <th className="px-4 py-2 text-right font-medium">Joiners</th>
                    <th className="px-4 py-2 text-right font-medium">Leavers</th>
                    <th className="px-4 py-2 text-right font-medium">Attrition</th>
                    <th className="px-4 py-2 text-right font-medium">Leave days / person</th>
                  </tr>
                </thead>
                <tbody>
                  {f.byDepartment.map((d) => (
                    <tr key={d.department} className="border-t border-border">
                      <td className="px-4 py-2">{d.department}</td>
                      {d.hidden ? (
                        <td colSpan={5} className="px-4 py-2 text-right text-muted-foreground">
                          Hidden — fewer than {f.minGroup} people
                        </td>
                      ) : (
                        <>
                          <td className="px-4 py-2 text-right tabular-nums">{num(d.headcount)}</td>
                          <td className="px-4 py-2 text-right tabular-nums">{num(d.joiners)}</td>
                          <td className="px-4 py-2 text-right tabular-nums">{num(d.leavers)}</td>
                          <td className="px-4 py-2 text-right tabular-nums">
                            {pct(d.attritionPercent)}
                          </td>
                          <td className="px-4 py-2 text-right tabular-nums">
                            {num(d.leaveDaysPerPerson)}
                          </td>
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
              </Table>
              <p className="px-4 py-2 text-xs text-muted-foreground">
                Departments with fewer than {f.minGroup} people are combined under “Other”.
              </p>
            </CardContent>
          </Card>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Hiring</CardTitle>
              </CardHeader>
              <CardContent className="text-sm">
                {f.hiring.applications} applications · {f.hiring.hired} hired · {f.hiring.rejected}{' '}
                rejected · {f.hiring.inProgress} in progress · hire rate{' '}
                {pct(f.hiring.hireRatePercent)}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Helpdesk</CardTitle>
              </CardHeader>
              <CardContent className="text-sm">
                {f.helpdesk.opened} tickets opened · {f.helpdesk.resolved} resolved · median
                resolution{' '}
                {f.helpdesk.medianResolutionHours === null
                  ? '—'
                  : `${String(f.helpdesk.medianResolutionHours)} h`}
              </CardContent>
            </Card>
          </div>
          {aiOn ? (
            <Card>
              <CardHeader>
                <CardTitle>AI summary</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-3 text-sm">
                <div>
                  <AiButton
                    pending={narrative.pending}
                    onClick={() => {
                      void narrative.run(() =>
                        aiPost<InsightsNarrative>('/ai/insights/narrative', range),
                      );
                    }}
                  >
                    Explain these figures
                  </AiButton>
                </div>
                <AiPanel title="Summary" model={narrative.result?.model} error={narrative.error}>
                  {narrative.result ? (
                    <>
                      <BulletList
                        label="Highlights"
                        items={narrative.result.suggestion.highlights}
                      />
                      <BulletList
                        label="Worth looking into"
                        items={narrative.result.suggestion.questions}
                      />
                      <BulletList
                        label="Possible next steps"
                        items={narrative.result.suggestion.followUps}
                      />
                    </>
                  ) : null}
                </AiPanel>
              </CardContent>
            </Card>
          ) : null}
        </div>
      )}
    </Page>
  );
}
