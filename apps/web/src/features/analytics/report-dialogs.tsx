import {
  PERMISSIONS,
  type ReportFormat,
  type ReportPeriodId,
  type ReportRunItem,
  type ReportScheduleFrequency,
  type ReportScheduleItem,
  type SavedReportItem,
} from '@hrm/shared-types';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  EmptyState,
  ErrorState,
  FormField,
  Input,
  Select,
  Skeleton,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@hrm/ui-web';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FileSpreadsheet } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link, useParams } from 'react-router';
import { Page, PageHeader } from '@/app/layout/page';
import { usePermission } from '@/features/auth/auth-store';
import { useRoles } from '@/features/members/api';
import { saveDownload } from '@/features/recruitment/recruit-api';
import { api, errorMessage } from '@/lib/api';
import { REPORTS, useRuns, useSavedReports, useSchedules } from './analytics-api';

export function DialogShell({
  title,
  onClose,
  footer,
  children,
}: {
  title: string;
  onClose: () => void;
  footer: ReactNode;
  children: ReactNode;
}) {
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader title={title} />
        <DialogBody className="flex flex-col gap-3">{children}</DialogBody>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          {footer}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '—';

// ------------------------------------------------------------------------------ share

export function ShareDialog({ report, onClose }: { report: SavedReportItem; onClose: () => void }) {
  const roles = useRoles();
  const queryClient = useQueryClient();
  const [picked, setPicked] = useState(new Set(report.sharedWithRoles.map((r) => r.id)));
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    try {
      await api.put(`/reports/saved/${report.id}/shares`, { roleIds: [...picked] });
      await queryClient.invalidateQueries({ queryKey: REPORTS });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <DialogShell
      title="Share with roles"
      onClose={onClose}
      footer={
        <Button
          type="button"
          onClick={() => {
            void save();
          }}
        >
          Save
        </Button>
      }
    >
      <p className="text-sm text-muted-foreground">
        People with these roles and report access can run it. It always runs with their own access,
        so sharing never shows them more data.
      </p>
      {error ? <Alert tone="destructive">{error}</Alert> : null}
      {roles.isPending ? (
        <Skeleton className="h-24" />
      ) : roles.isError ? (
        <Alert tone="destructive">{errorMessage(roles.error)}</Alert>
      ) : (
        roles.data
          .filter((r) => r.key !== 'client')
          .map((r) => (
            <label key={r.id} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={picked.has(r.id)}
                onChange={(e) => {
                  const next = new Set(picked);
                  if (e.target.checked) next.add(r.id);
                  else next.delete(r.id);
                  setPicked(next);
                }}
              />
              {r.name}
            </label>
          ))
      )}
    </DialogShell>
  );
}

// ------------------------------------------------------------------------------ schedules

const PERIODS: { value: ReportPeriodId; label: string }[] = [
  { value: 'YESTERDAY', label: 'Yesterday' },
  { value: 'LAST_7_DAYS', label: 'Last 7 days' },
  { value: 'LAST_30_DAYS', label: 'Last 30 days' },
  { value: 'MONTH_TO_DATE', label: 'Month to date' },
  { value: 'LAST_MONTH', label: 'Last month' },
  { value: 'LAST_QUARTER', label: 'Last quarter' },
  { value: 'YEAR_TO_DATE', label: 'Year to date' },
];
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const FORMATS: { value: ReportFormat; label: string }[] = [
  { value: 'XLSX', label: 'Excel' },
  { value: 'CSV', label: 'CSV' },
  { value: 'PDF', label: 'PDF' },
];

function describe(s: ReportScheduleItem): string {
  const hour = `${String(s.hour).padStart(2, '0')}:00`;
  const on =
    s.frequency === 'DAILY'
      ? 'Daily'
      : s.frequency === 'WEEKLY'
        ? `Every ${WEEKDAYS[(s.weekday ?? 1) - 1] ?? ''}`
        : `Monthly on day ${String(s.dayOfMonth ?? 1)}`;
  return `${on} at ${hour} (${s.timezone}) · ${PERIODS.find((p) => p.value === s.period)?.label ?? s.period} · ${s.format}`;
}

export function SchedulesCard({ report }: { report: SavedReportItem }) {
  const schedules = useSchedules(report.id, true);
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<ReportScheduleItem | 'new' | null>(null);
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle className="text-base">Schedules</CardTitle>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            setEditing('new');
          }}
        >
          Add schedule
        </Button>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 text-sm">
        <p className="text-xs text-muted-foreground">
          Scheduled runs use your access at the time they run. Recipients get a sign-in link, never
          the file; downloading needs organization-wide access to this data.
        </p>
        {schedules.isPending ? (
          <Skeleton className="h-10" />
        ) : schedules.isError ? (
          <Alert tone="destructive">{errorMessage(schedules.error)}</Alert>
        ) : schedules.data.length === 0 ? (
          <p className="text-muted-foreground">No schedules.</p>
        ) : (
          schedules.data.map((s) => (
            <div
              key={s.id}
              className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2"
            >
              <div>
                <p>
                  {describe(s)} {s.active ? null : <Badge variant="neutral">Paused</Badge>}
                </p>
                <p className="text-xs text-muted-foreground">
                  To {s.recipients.map((r) => r.name).join(', ')} · next {when(s.nextRunAt)}
                </p>
              </div>
              <div className="flex gap-1">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    setEditing(s);
                  }}
                >
                  Edit
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    void api
                      .delete(`/reports/schedules/${s.id}`)
                      .then(() => queryClient.invalidateQueries({ queryKey: REPORTS }));
                  }}
                >
                  Remove
                </Button>
              </div>
            </div>
          ))
        )}
      </CardContent>
      {editing ? (
        <ScheduleDialog
          reportId={report.id}
          schedule={editing === 'new' ? null : editing}
          onClose={() => {
            setEditing(null);
          }}
        />
      ) : null}
    </Card>
  );
}

function ScheduleDialog({
  reportId,
  schedule,
  onClose,
}: {
  reportId: string;
  schedule: ReportScheduleItem | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [frequency, setFrequency] = useState<ReportScheduleFrequency>(
    schedule?.frequency ?? 'MONTHLY',
  );
  const [weekday, setWeekday] = useState(schedule?.weekday ?? 1);
  const [dayOfMonth, setDayOfMonth] = useState(schedule?.dayOfMonth ?? 1);
  const [hour, setHour] = useState(schedule?.hour ?? 8);
  const [period, setPeriod] = useState<ReportPeriodId>(schedule?.period ?? 'LAST_MONTH');
  const [format, setFormat] = useState<ReportFormat>(schedule?.format ?? 'XLSX');
  const [active, setActive] = useState(schedule?.active ?? true);
  const [recipients, setRecipients] = useState(
    schedule?.recipients.map((r) => ({ membershipId: r.membershipId, name: r.name })) ?? [],
  );
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const found = useQuery({
    queryKey: [...REPORTS, 'recipients', search],
    queryFn: () =>
      api.get<{ membershipId: string; name: string; email: string }[]>('/reports/recipients', {
        query: search ? { search } : {},
      }),
  });
  const save = async () => {
    const body = {
      frequency,
      weekday,
      dayOfMonth,
      hour,
      period,
      format,
      active,
      recipientMembershipIds: recipients.map((r) => r.membershipId),
    };
    try {
      if (schedule) await api.put(`/reports/schedules/${schedule.id}`, body);
      else await api.post(`/reports/saved/${reportId}/schedules`, body);
      await queryClient.invalidateQueries({ queryKey: REPORTS });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <DialogShell
      title={schedule ? 'Edit schedule' : 'Add schedule'}
      onClose={onClose}
      footer={
        <Button
          type="button"
          disabled={!recipients.length}
          onClick={() => {
            void save();
          }}
        >
          Save
        </Button>
      }
    >
      {error ? <Alert tone="destructive">{error}</Alert> : null}
      <div className="grid grid-cols-2 gap-2">
        <FormField label="Repeat">
          <Select
            value={frequency}
            options={[
              { value: 'DAILY', label: 'Daily' },
              { value: 'WEEKLY', label: 'Weekly' },
              { value: 'MONTHLY', label: 'Monthly' },
            ]}
            onChange={(e) => {
              setFrequency(e.target.value as ReportScheduleFrequency);
            }}
          />
        </FormField>
        {frequency === 'WEEKLY' ? (
          <FormField label="On">
            <Select
              value={String(weekday)}
              options={WEEKDAYS.map((w, i) => ({ value: String(i + 1), label: w }))}
              onChange={(e) => {
                setWeekday(Number(e.target.value));
              }}
            />
          </FormField>
        ) : frequency === 'MONTHLY' ? (
          <FormField label="Day of month">
            <Select
              value={String(dayOfMonth)}
              options={Array.from({ length: 28 }, (_, i) => ({
                value: String(i + 1),
                label: String(i + 1),
              }))}
              onChange={(e) => {
                setDayOfMonth(Number(e.target.value));
              }}
            />
          </FormField>
        ) : (
          <span />
        )}
        <FormField label="Hour (organization time)">
          <Select
            value={String(hour)}
            options={Array.from({ length: 24 }, (_, i) => ({
              value: String(i),
              label: `${String(i).padStart(2, '0')}:00`,
            }))}
            onChange={(e) => {
              setHour(Number(e.target.value));
            }}
          />
        </FormField>
        <FormField label="Period">
          <Select
            value={period}
            options={PERIODS}
            onChange={(e) => {
              setPeriod(e.target.value as ReportPeriodId);
            }}
          />
        </FormField>
        <FormField label="Format">
          <Select
            value={format}
            options={FORMATS}
            onChange={(e) => {
              setFormat(e.target.value as ReportFormat);
            }}
          />
        </FormField>
        <label className="flex items-center gap-2 self-end pb-2 text-sm">
          <input
            type="checkbox"
            checked={active}
            onChange={(e) => {
              setActive(e.target.checked);
            }}
          />
          Active
        </label>
      </div>
      <FormField label="Recipients">
        <Input
          placeholder="Search members"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
          }}
        />
      </FormField>
      <div className="flex flex-wrap gap-1">
        {recipients.map((r) => (
          <Badge key={r.membershipId} variant="neutral">
            {r.name}
            <button
              type="button"
              aria-label={`Remove ${r.name}`}
              className="ml-1"
              onClick={() => {
                setRecipients(recipients.filter((x) => x.membershipId !== r.membershipId));
              }}
            >
              ×
            </button>
          </Badge>
        ))}
      </div>
      <div className="max-h-40 overflow-auto text-sm">
        {(found.data ?? [])
          .filter((m) => !recipients.some((r) => r.membershipId === m.membershipId))
          .map((m) => (
            <button
              key={m.membershipId}
              type="button"
              className="block w-full rounded px-2 py-1 text-left hover:bg-accent"
              onClick={() => {
                setRecipients([...recipients, { membershipId: m.membershipId, name: m.name }]);
              }}
            >
              {m.name} <span className="text-muted-foreground">{m.email}</span>
            </button>
          ))}
      </div>
    </DialogShell>
  );
}

// ------------------------------------------------------------------------------ runs

export function RunsTable({ runs }: { runs: ReportRunItem[] }) {
  const [error, setError] = useState<string | null>(null);
  if (!runs.length) return <p className="p-4 text-sm text-muted-foreground">No files yet.</p>;
  return (
    <>
      {error ? <Alert tone="destructive">{error}</Alert> : null}
      <table className="w-full text-sm">
        <thead className="text-left text-muted-foreground">
          <tr>
            <th className="px-3 py-2 font-medium">Report</th>
            <th className="px-3 py-2 font-medium">Period</th>
            <th className="px-3 py-2 font-medium">Made</th>
            <th className="px-3 py-2 font-medium">Result</th>
            <th className="px-3 py-2" />
          </tr>
        </thead>
        <tbody>
          {runs.map((r) => (
            <tr key={r.id} className="border-t border-border">
              <td className="px-3 py-1.5">
                {r.reportName} {r.scheduleId ? <Badge variant="neutral">Scheduled</Badge> : null}
              </td>
              <td className="px-3 py-1.5">
                {r.periodFrom} – {r.periodTo}
              </td>
              <td className="px-3 py-1.5">{when(r.createdAt)}</td>
              <td className="px-3 py-1.5">
                {r.status === 'FAILED' ? (
                  <span className="text-destructive">{r.error}</span>
                ) : (
                  `${r.format} · ${String(r.rows ?? 0)} rows`
                )}
              </td>
              <td className="px-3 py-1.5 text-right">
                {r.downloadable && r.fileName ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      saveDownload(`/reports/runs/${r.id}/download`, r.fileName ?? 'report').catch(
                        (e: unknown) => {
                          setError(errorMessage(e));
                        },
                      );
                    }}
                  >
                    Download
                  </Button>
                ) : r.status === 'SUCCEEDED' ? (
                  <span className="text-xs text-muted-foreground">Expired</span>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

export function RunsCard({ reportId }: { reportId: string }) {
  const runs = useRuns(reportId);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Files</CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        {runs.isPending ? (
          <Skeleton className="m-4 h-10" />
        ) : runs.isError ? (
          <Alert tone="destructive">{errorMessage(runs.error)}</Alert>
        ) : (
          <RunsTable runs={runs.data} />
        )}
        <p className="px-3 py-2 text-xs text-muted-foreground">Files are kept for 30 days.</p>
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------------------------ pages

const DATASET_LABEL: Record<string, string> = {
  employees: 'Employees',
  attendance: 'Attendance',
  leave: 'Leave',
  payroll: 'Payroll',
  recruitment: 'Recruitment',
  expenses: 'Expenses',
  helpdesk: 'Helpdesk',
  learning: 'Learning',
};

function SavedList({ kind }: { kind: 'REPORT' | 'REGISTER' }) {
  const list = useSavedReports(kind);
  if (list.isPending) return <Skeleton className="h-32" />;
  if (list.isError)
    return <ErrorState title="Could not load" description={errorMessage(list.error)} />;
  if (!list.data.length)
    return (
      <EmptyState
        icon={<FileSpreadsheet />}
        title={kind === 'REGISTER' ? 'No registers yet' : 'No saved reports yet'}
        description={
          kind === 'REGISTER'
            ? 'Define each register from its officially published format, with its source reference.'
            : 'Build a report and save it to run, share or schedule it.'
        }
      />
    );
  return (
    <Card>
      <CardContent className="p-0">
        <table className="w-full text-sm">
          <thead className="text-left text-muted-foreground">
            <tr>
              <th className="px-3 py-2 font-medium">Name</th>
              <th className="px-3 py-2 font-medium">Data</th>
              <th className="px-3 py-2 font-medium">Owner</th>
              <th className="px-3 py-2 font-medium">Shared with</th>
              <th className="px-3 py-2 font-medium">Schedules</th>
            </tr>
          </thead>
          <tbody>
            {list.data.map((r) => (
              <tr key={r.id} className="border-t border-border">
                <td className="px-3 py-2">
                  <Link className="font-medium hover:underline" to={`/reports/${r.id}`}>
                    {r.name}
                  </Link>
                  {r.kind === 'REGISTER' && r.sourceReference ? (
                    <p className="text-xs text-muted-foreground">{r.sourceReference}</p>
                  ) : null}
                </td>
                <td className="px-3 py-2">{DATASET_LABEL[r.dataset] ?? r.dataset}</td>
                <td className="px-3 py-2">{r.owner?.name ?? '—'}</td>
                <td className="px-3 py-2">
                  {r.sharedWithRoles.map((x) => x.name).join(', ') || '—'}
                </td>
                <td className="px-3 py-2 tabular-nums">{r.schedules}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

/** Saved reports, registers and files (Phase 13, ADR-022). */
export function ReportsPage() {
  const canBuild = usePermission(PERMISSIONS.REPORTS_REPORT_MANAGE);
  const canRegister = usePermission(PERMISSIONS.REPORTS_REGISTER_MANAGE);
  const runs = useRuns();
  return (
    <Page className="flex flex-col gap-4">
      <PageHeader
        title="Reports"
        description="Saved reports and registers. Every report runs with the viewer's own access."
        actions={
          <div className="flex gap-2">
            {canRegister ? (
              <Button asChild variant="outline">
                <Link to="/reports/new?kind=REGISTER">New register</Link>
              </Button>
            ) : null}
            {canBuild ? (
              <Button asChild>
                <Link to="/reports/new">New report</Link>
              </Button>
            ) : null}
          </div>
        }
      />
      <Tabs defaultValue="reports">
        <TabsList>
          <TabsTrigger value="reports">Reports</TabsTrigger>
          <TabsTrigger value="registers">Registers</TabsTrigger>
          <TabsTrigger value="files">Files</TabsTrigger>
        </TabsList>
        <TabsContent value="reports">
          <SavedList kind="REPORT" />
        </TabsContent>
        <TabsContent value="registers">
          <SavedList kind="REGISTER" />
        </TabsContent>
        <TabsContent value="files">
          <Card>
            <CardContent className="p-0">
              {runs.isPending ? (
                <Skeleton className="m-4 h-10" />
              ) : runs.isError ? (
                <Alert tone="destructive">{errorMessage(runs.error)}</Alert>
              ) : (
                <RunsTable runs={runs.data} />
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </Page>
  );
}

/** Landing page of the link in a scheduled-report e-mail. */
export function ReportRunPage() {
  const { id } = useParams();
  const run = useQuery({
    queryKey: [...REPORTS, 'run', id],
    queryFn: () => api.get<ReportRunItem>(`/reports/runs/${id ?? ''}`),
    enabled: !!id,
  });
  return (
    <Page className="flex flex-col gap-4">
      <PageHeader title="Report file" />
      {run.isPending ? (
        <Skeleton className="h-24" />
      ) : run.isError ? (
        <ErrorState title="File not found" description={errorMessage(run.error)} />
      ) : (
        <Card>
          <CardContent className="p-0">
            <RunsTable runs={[run.data]} />
          </CardContent>
        </Card>
      )}
    </Page>
  );
}
