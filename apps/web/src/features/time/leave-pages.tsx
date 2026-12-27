import type {
  LeaveRequestItem,
  LeaveTypeItem,
  RegularizationItem,
  TimeSettingsItem,
} from '@hrm/shared-types';
import { PERMISSIONS } from '@hrm/shared-types';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DataTable,
  type DataTableColumnDef,
  Dialog,
  DialogContent,
  DialogHeader,
  EmptyState,
  ErrorState,
  type PaginationState,
  Skeleton,
} from '@hrm/ui-web';
import { createLeaveTypeSchema, timeSettingsSchema, updateLeaveTypeSchema } from '@hrm/validation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, Check, Inbox, Pencil, Plus, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Page, PageHeader } from '@/app/layout/page';
import { usePermission } from '@/features/auth/auth-store';
import type { FieldDef } from '@/features/structure/entity-payload';
import { ResourceForm } from '@/features/structure/resource-form';
import { api, errorMessage } from '@/lib/api';
import {
  clock,
  REQUEST_VARIANT,
  requestRange,
  TIME,
  useBalances,
  useInbox,
  useLeaveRequests,
  useLeaveTypes,
  useTimeSettings,
} from './time-api';
import { StatusFilter } from './status-filter';
import {
  RequestList,
  RequestSummary,
  TimeOffForm,
  type TimeOffKind,
  type TimeOffRequest,
} from './time-off';

export function MyLeavePage() {
  const queryClient = useQueryClient();
  const balances = useBalances('/me/leave/balances');
  const requests = useLeaveRequests('/me/leave/requests', { pageSize: 50, sortDir: 'desc' });
  const [editing, setEditing] = useState<TimeOffRequest | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cancel = useMutation({
    mutationFn: (r: TimeOffRequest) => api.post(`/leave/requests/${r.id}/cancel`),
    onSuccess: () => {
      setError(null);
      return queryClient.invalidateQueries({ queryKey: TIME });
    },
    onError: (e) => {
      setError(errorMessage(e));
    },
  });
  return (
    <Page>
      <PageHeader
        title="My leave"
        description="Balances for the current leave year, applications and their status."
        actions={
          <Button
            onClick={() => {
              setEditing('new');
            }}
          >
            <CalendarPlus /> Apply for leave
          </Button>
        }
      />
      <div className="flex flex-col gap-4">
        {balances.isPending ? (
          <Skeleton className="h-24" />
        ) : balances.isError ? (
          <ErrorState description={errorMessage(balances.error)} />
        ) : balances.data.length === 0 ? (
          <EmptyState title="No leave types yet" description="HR has not configured leave types." />
        ) : (
          <ul
            className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
            aria-label="Leave balances"
          >
            {balances.data.map((b) => (
              <li key={b.leaveType.id}>
                <Card>
                  <CardContent className="flex flex-col gap-1 pt-4">
                    <p className="text-sm text-muted-foreground">{b.leaveType.name}</p>
                    {b.leaveType.tracksBalance ? (
                      <>
                        <p className="text-2xl font-semibold tabular-nums">{b.available}</p>
                        <p className="text-xs text-muted-foreground">
                          available · {b.used} used · {b.pending} pending
                        </p>
                      </>
                    ) : (
                      <p className="text-md">Not tracked</p>
                    )}
                  </CardContent>
                </Card>
              </li>
            ))}
          </ul>
        )}
        {error ? <Alert tone="destructive">{error}</Alert> : null}
        <Card>
          <CardHeader>
            <CardTitle>My requests</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {requests.data ? (
              <RequestList
                label="Leave requests"
                empty="No leave requests yet."
                items={requests.data.items}
                busy={cancel.isPending}
                onEdit={setEditing}
                onCancel={(r) => {
                  cancel.mutate(r);
                }}
              />
            ) : requests.isError ? (
              <ErrorState
                description={errorMessage(requests.error)}
                onRetry={() => void requests.refetch()}
              />
            ) : (
              <Skeleton className="m-4 h-12" />
            )}
          </CardContent>
        </Card>
      </div>
      <Dialog
        open={editing !== null}
        onOpenChange={(o) => {
          if (!o) setEditing(null);
        }}
      >
        <DialogContent>
          <DialogHeader
            title={editing === 'new' ? 'Apply for leave' : 'Change your request'}
            description="Days are counted with your work week and holidays."
          />
          {editing ? (
            <TimeOffForm
              kind="leave"
              request={editing === 'new' ? null : editing}
              onDone={() => {
                setEditing(null);
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </Page>
  );
}

// ------------------------------------------------------------------------------ approvals

function DecisionButtons({
  subject,
  onDecide,
  pending,
}: {
  /** Whose request, for screen readers. */
  subject: string;
  onDecide: (d: 'APPROVED' | 'REJECTED') => void;
  pending: boolean;
}) {
  return (
    <div className="flex gap-1">
      <Button
        size="sm"
        disabled={pending}
        aria-label={`Approve ${subject}`}
        onClick={() => {
          onDecide('APPROVED');
        }}
      >
        <Check /> Approve
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={pending}
        aria-label={`Reject ${subject}`}
        onClick={() => {
          onDecide('REJECTED');
        }}
      >
        <X /> Reject
      </Button>
    </div>
  );
}

const DECIDE_PATH = {
  leave: '/leave/requests',
  wfh: '/wfh/requests',
  regularization: '/attendance/regularizations',
} as const;

function TimeOffApprovals({
  kind,
  title,
  items,
  pending,
  onDecide,
}: {
  kind: TimeOffKind;
  title: string;
  items: TimeOffRequest[];
  pending: boolean;
  onDecide: (id: string, d: 'APPROVED' | 'REJECTED') => void;
}) {
  if (!items.length) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <Badge>{items.length}</Badge>
      </CardHeader>
      <CardContent className="p-0">
        <ul
          className="divide-y divide-border"
          aria-label={kind === 'leave' ? 'Leave approvals' : 'Work-from-home approvals'}
        >
          {items.map((r) => (
            <li
              key={r.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 text-sm"
            >
              <RequestSummary r={r} showEmployee />
              <DecisionButtons
                subject={`${r.employee.displayName}, ${requestRange(r)}`}
                pending={pending}
                onDecide={(d) => {
                  onDecide(r.id, d);
                }}
              />
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

export function ApprovalsPage() {
  const queryClient = useQueryClient();
  const inbox = useInbox();
  const [error, setError] = useState<string | null>(null);
  const decide = useMutation({
    mutationFn: (a: {
      kind: keyof typeof DECIDE_PATH;
      id: string;
      decision: 'APPROVED' | 'REJECTED';
    }) => api.post(`${DECIDE_PATH[a.kind]}/${a.id}/decision`, { decision: a.decision }),
    onSuccess: async () => {
      setError(null);
      await queryClient.invalidateQueries({ queryKey: TIME });
    },
    onError: (e) => {
      setError(errorMessage(e));
    },
  });
  const empty =
    inbox.data &&
    !inbox.data.leave.length &&
    !inbox.data.wfh.length &&
    !inbox.data.regularizations.length;
  return (
    <Page>
      <PageHeader
        title="Approvals"
        description="Leave, work from home and attendance corrections waiting for your decision."
      />
      {error ? (
        <Alert tone="destructive" className="mb-4">
          {error}
        </Alert>
      ) : null}
      {inbox.isPending ? (
        <Skeleton className="h-32" />
      ) : inbox.isError ? (
        <ErrorState description={errorMessage(inbox.error)} />
      ) : empty ? (
        <EmptyState
          icon={<Inbox />}
          title="Nothing to approve"
          description="Requests from your team appear here."
        />
      ) : (
        <div className="flex flex-col gap-4">
          <TimeOffApprovals
            kind="leave"
            title="Leave"
            items={inbox.data.leave}
            pending={decide.isPending}
            onDecide={(id, decision) => {
              decide.mutate({ kind: 'leave', id, decision });
            }}
          />
          <TimeOffApprovals
            kind="wfh"
            title="Work from home"
            items={inbox.data.wfh}
            pending={decide.isPending}
            onDecide={(id, decision) => {
              decide.mutate({ kind: 'wfh', id, decision });
            }}
          />
          {inbox.data.regularizations.length ? (
            <Card>
              <CardHeader>
                <CardTitle>Attendance corrections</CardTitle>
                <Badge>{inbox.data.regularizations.length}</Badge>
              </CardHeader>
              <CardContent className="p-0">
                <ul className="divide-y divide-border" aria-label="Regularization approvals">
                  {inbox.data.regularizations.map((r: RegularizationItem) => (
                    <li
                      key={r.id}
                      className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-sm"
                    >
                      <div className="min-w-0 flex-1 basis-48 break-words">
                        <p className="font-medium">
                          {r.employee.displayName} · {r.date}
                        </p>
                        <p className="text-muted-foreground">
                          {clock(r.requestedIn)}–{clock(r.requestedOut)} · {r.reason}
                        </p>
                      </div>
                      <DecisionButtons
                        subject={`${r.employee.displayName}, ${r.date}`}
                        pending={decide.isPending}
                        onDecide={(d) => {
                          decide.mutate({ kind: 'regularization', id: r.id, decision: d });
                        }}
                      />
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          ) : null}
        </div>
      )}
    </Page>
  );
}

// ------------------------------------------------------------------------------ HR: requests

export function LeaveRequestsPage() {
  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize: 25 });
  const [status, setStatus] = useState('PENDING');
  const page = useLeaveRequests('/leave/requests', {
    page: pagination.pageIndex + 1,
    pageSize: pagination.pageSize,
    status: status || undefined,
    sortDir: 'desc',
  });
  const columns = useMemo<DataTableColumnDef<LeaveRequestItem>[]>(
    () => [
      {
        id: 'employee',
        header: 'Employee',
        size: 200,
        cell: ({ row }) => row.original.employee.displayName,
      },
      { id: 'type', header: 'Type', size: 150, cell: ({ row }) => row.original.leaveType.name },
      { id: 'dates', header: 'Dates', size: 260, cell: ({ row }) => requestRange(row.original) },
      {
        id: 'days',
        header: 'Days',
        size: 80,
        meta: { numeric: true },
        cell: ({ row }) => row.original.days,
      },
      {
        id: 'status',
        header: 'Status',
        size: 110,
        cell: ({ row }) => (
          <Badge variant={REQUEST_VARIANT[row.original.status]}>
            {row.original.status.toLowerCase()}
          </Badge>
        ),
      },
      {
        id: 'approver',
        header: 'Approver',
        size: 160,
        cell: ({ row }) => row.original.approver?.displayName ?? 'HR',
      },
    ],
    [],
  );
  return (
    <Page>
      <PageHeader
        title="Leave requests"
        description="Leave across the employees you can see. Decide pending requests in Approvals."
      />
      <DataTable
        aria-label="Leave requests"
        mode="server"
        columns={columns}
        data={page.data?.items ?? []}
        getRowId={(r) => r.id}
        rowCount={page.data?.pagination.total ?? 0}
        pagination={pagination}
        onPaginationChange={setPagination}
        isLoading={page.isPending}
        isFetching={page.isFetching}
        error={page.isError ? errorMessage(page.error) : null}
        emptyTitle="No leave requests"
        toolbar={
          <StatusFilter
            value={status}
            onChange={(v) => {
              setStatus(v);
              setPagination((p) => ({ ...p, pageIndex: 0 }));
            }}
          />
        }
      />
    </Page>
  );
}

// ------------------------------------------------------------------------------ policies

const ACCRUAL = [
  { value: 'YEARLY', label: 'Granted yearly' },
  { value: 'MONTHLY', label: 'Accrued monthly' },
  { value: 'NONE', label: 'No accrual (manual only)' },
];

const leaveTypeFields: FieldDef[] = [
  { name: 'code', label: 'Code', required: true, placeholder: 'CL', section: 'Leave type' },
  { name: 'name', label: 'Name', required: true, section: 'Leave type' },
  { name: 'description', label: 'Description', kind: 'textarea', section: 'Leave type' },
  { name: 'isPaid', label: 'Paid leave', kind: 'checkbox', section: 'Leave type' },
  { name: 'tracksBalance', label: 'Track a balance', kind: 'checkbox', section: 'Leave type' },
  {
    name: 'accrualMethod',
    label: 'Entitlement',
    kind: 'select',
    required: true,
    options: ACCRUAL,
    section: 'Entitlement',
  },
  { name: 'annualQuota', label: 'Days per leave year', required: true, section: 'Entitlement' },
  {
    name: 'carryForwardMax',
    label: 'Max carry forward (days)',
    description: 'Empty = nothing carries forward.',
    section: 'Entitlement',
  },
  {
    name: 'prorateOnJoining',
    label: 'Prorate yearly grant for joiners',
    kind: 'checkbox',
    section: 'Entitlement',
  },
  {
    name: 'allowNegativeBalance',
    label: 'Allow negative balance',
    kind: 'checkbox',
    section: 'Entitlement',
  },
  { name: 'allowHalfDay', label: 'Allow half days', kind: 'checkbox', section: 'Rules' },
  {
    name: 'countWeeklyOffs',
    label: 'Count weekly offs inside a leave',
    kind: 'checkbox',
    section: 'Rules',
  },
  {
    name: 'countHolidays',
    label: 'Count holidays inside a leave',
    kind: 'checkbox',
    section: 'Rules',
  },
  {
    name: 'allowDuringProbation',
    label: 'Available during probation',
    kind: 'checkbox',
    section: 'Rules',
  },
  {
    name: 'minNoticeDays',
    label: 'Minimum notice (days)',
    kind: 'number',
    required: true,
    section: 'Rules',
  },
  { name: 'maxConsecutiveDays', label: 'Max days per request', section: 'Rules' },
];

const emptyType = {
  code: '',
  name: '',
  description: '',
  isPaid: 'true',
  tracksBalance: 'true',
  accrualMethod: 'YEARLY',
  annualQuota: '0',
  carryForwardMax: '',
  prorateOnJoining: 'false',
  allowNegativeBalance: 'false',
  allowHalfDay: 'true',
  countWeeklyOffs: 'false',
  countHolidays: 'false',
  allowDuringProbation: 'true',
  minNoticeDays: '0',
  maxConsecutiveDays: '',
};

const typeValues = (t: LeaveTypeItem) => ({
  code: t.code,
  name: t.name,
  description: t.description ?? '',
  isPaid: String(t.isPaid),
  tracksBalance: String(t.tracksBalance),
  accrualMethod: t.accrualMethod,
  annualQuota: t.annualQuota,
  carryForwardMax: t.carryForwardMax ?? '',
  prorateOnJoining: String(t.prorateOnJoining),
  allowNegativeBalance: String(t.allowNegativeBalance),
  allowHalfDay: String(t.allowHalfDay),
  countWeeklyOffs: String(t.countWeeklyOffs),
  countHolidays: String(t.countHolidays),
  allowDuringProbation: String(t.allowDuringProbation),
  minNoticeDays: String(t.minNoticeDays),
  maxConsecutiveDays: t.maxConsecutiveDays ?? '',
  status: t.status,
});

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const settingsFields: FieldDef[] = [
  {
    name: 'leaveYearStartMonth',
    label: 'Leave year starts in',
    kind: 'select',
    required: true,
    options: MONTHS.map((m, i) => ({ value: String(i + 1), label: m })),
    section: 'Leave and work from home',
  },
  {
    name: 'wfhEnabled',
    label: 'Allow work-from-home requests',
    kind: 'checkbox',
    section: 'Leave and work from home',
  },
  {
    name: 'qrRotationSeconds',
    label: 'Kiosk QR rotation (seconds)',
    kind: 'number',
    required: true,
    section: 'Clocking in',
  },
  {
    name: 'offlinePunchMaxHours',
    label: 'Accept offline mobile punches up to (hours)',
    kind: 'number',
    required: true,
    section: 'Clocking in',
    description: '0 turns offline clock-in off.',
  },
  {
    name: 'webPunchEnabled',
    label: 'Allow clock-in from the web',
    kind: 'checkbox',
    section: 'Clocking in',
  },
  {
    name: 'mobilePunchEnabled',
    label: 'Allow clock-in from the mobile app',
    kind: 'checkbox',
    section: 'Clocking in',
  },
  {
    name: 'qrPunchEnabled',
    label: 'Allow kiosk QR clock-in',
    kind: 'checkbox',
    section: 'Clocking in',
  },
  {
    name: 'geolocationRequired',
    label: 'Require location for web/mobile punches',
    kind: 'checkbox',
    section: 'Office location',
  },
  {
    name: 'geofenceEnabled',
    label: 'Only accept punches at the office',
    kind: 'checkbox',
    section: 'Office location',
  },
  {
    name: 'geofenceRadiusMeters',
    label: 'Office radius (metres)',
    kind: 'number',
    required: true,
    section: 'Office location',
    description: 'Used by locations without their own radius.',
  },
  {
    name: 'locationMaxAccuracyMeters',
    label: 'Worst accuracy accepted (metres)',
    kind: 'number',
    required: true,
    section: 'Office location',
  },
  {
    name: 'locationMaxAgeSeconds',
    label: 'Oldest location accepted (seconds)',
    kind: 'number',
    required: true,
    section: 'Office location',
  },
  { name: 'remindersEnabled', label: 'Send reminders', kind: 'checkbox', section: 'Reminders' },
  {
    name: 'reminderEmailEnabled',
    label: 'Also send reminders by e-mail',
    kind: 'checkbox',
    section: 'Reminders',
  },
  {
    name: 'attendanceRemindersEnabled',
    label: 'Remind about missed punches',
    kind: 'checkbox',
    section: 'Reminders',
  },
  {
    name: 'reminderHour',
    label: 'Send daily reminders from (hour, 0–20)',
    kind: 'number',
    required: true,
    section: 'Reminders',
    description: 'In the time zone of each person.',
  },
  {
    name: 'approvalReminderHours',
    label: 'Remind approvers after (hours)',
    kind: 'number',
    required: true,
    section: 'Reminders',
  },
  {
    name: 'approvalReminderMax',
    label: 'Most reminders per request',
    kind: 'number',
    required: true,
    section: 'Reminders',
  },
  {
    name: 'upcomingReminderDays',
    label: 'Remind before time off (days, 0 = off)',
    kind: 'number',
    required: true,
    section: 'Reminders',
  },
  {
    name: 'missedPunchAfterMinutes',
    label: 'Missed clock-in after (minutes)',
    kind: 'number',
    required: true,
    section: 'Reminders',
    description: 'Counted from the start of the shift.',
  },
];

/** Current settings as form values; every field above is a property of the settings. */
const settingsValues = (s: TimeSettingsItem) =>
  Object.fromEntries(
    settingsFields.map((f) => [f.name, String(s[f.name as keyof TimeSettingsItem])]),
  );

export function LeavePoliciesPage() {
  const canSettings = usePermission(PERMISSIONS.ATTENDANCE_SETTINGS_MANAGE);
  const types = useLeaveTypes(true);
  const settings = useTimeSettings();
  const [editing, setEditing] = useState<LeaveTypeItem | 'new' | 'settings' | null>(null);
  return (
    <Page>
      <PageHeader
        title="Leave & attendance policies"
        description="Leave types are entirely your organization's policy — no statutory entitlement is assumed."
        actions={
          <>
            {canSettings ? (
              <Button
                variant="outline"
                onClick={() => {
                  setEditing('settings');
                }}
              >
                Settings
              </Button>
            ) : null}
            <Button
              onClick={() => {
                setEditing('new');
              }}
            >
              <Plus /> New leave type
            </Button>
          </>
        }
      />
      {settings.data ? (
        <p className="mb-3 text-sm text-muted-foreground">
          Leave year starts in {MONTHS[settings.data.leaveYearStartMonth - 1]} · web{' '}
          {settings.data.webPunchEnabled ? 'on' : 'off'} · mobile{' '}
          {settings.data.mobilePunchEnabled ? 'on' : 'off'} · QR{' '}
          {settings.data.qrPunchEnabled ? 'on' : 'off'}
          {settings.data.geofenceEnabled
            ? ` · only at the office (${String(settings.data.geofenceRadiusMeters)} m)`
            : settings.data.geolocationRequired
              ? ' · location required'
              : ''}{' '}
          · work from home {settings.data.wfhEnabled ? 'on' : 'off'} · reminders{' '}
          {settings.data.remindersEnabled ? 'on' : 'off'}
        </p>
      ) : null}
      {types.isPending ? (
        <Skeleton className="h-32" />
      ) : types.isError ? (
        <ErrorState description={errorMessage(types.error)} />
      ) : types.data.length === 0 ? (
        <EmptyState
          title="No leave types yet"
          description="Create the leave types your policy defines (e.g. casual, sick, earned)."
        />
      ) : (
        <ul className="grid grid-cols-1 gap-3 md:grid-cols-2" aria-label="Leave types">
          {types.data.map((t) => (
            <li key={t.id}>
              <Card>
                <CardHeader>
                  <CardTitle>
                    {t.name}{' '}
                    <span className="font-mono text-sm text-muted-foreground">{t.code}</span>
                  </CardTitle>
                  {t.status === 'INACTIVE' ? (
                    <Badge>Inactive</Badge>
                  ) : !t.isPaid ? (
                    <Badge variant="outline">Unpaid</Badge>
                  ) : null}
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Edit ${t.name}`}
                    onClick={() => {
                      setEditing(t);
                    }}
                  >
                    <Pencil />
                  </Button>
                </CardHeader>
                <CardContent className="text-sm text-muted-foreground">
                  {t.tracksBalance
                    ? `${t.annualQuota} days/year, ${ACCRUAL.find((a) => a.value === t.accrualMethod)?.label.toLowerCase() ?? ''}; carry forward ${t.carryForwardMax ?? 'none'}`
                    : 'Balance not tracked'}
                  {t.minNoticeDays ? ` · ${String(t.minNoticeDays)} days notice` : ''}
                  {t.allowHalfDay ? ' · half days' : ''}
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}
      <Dialog
        open={editing !== null}
        onOpenChange={(o) => {
          if (!o) setEditing(null);
        }}
      >
        <DialogContent size="lg">
          {editing === 'settings' ? (
            <>
              <DialogHeader title="Attendance & leave settings" />
              {settings.data ? (
                <ResourceForm
                  fields={settingsFields}
                  defaultValues={settingsValues(settings.data)}
                  schema={timeSettingsSchema}
                  submit={(body) => api.put('/attendance/settings', body)}
                  invalidate={[TIME]}
                  submitLabel="Save settings"
                  onDone={() => {
                    setEditing(null);
                  }}
                />
              ) : null}
            </>
          ) : editing ? (
            <>
              <DialogHeader title={editing === 'new' ? 'New leave type' : `Edit ${editing.name}`} />
              <ResourceForm
                fields={leaveTypeFields}
                defaultValues={editing === 'new' ? emptyType : typeValues(editing)}
                schema={editing === 'new' ? createLeaveTypeSchema : updateLeaveTypeSchema}
                submit={(body) =>
                  editing === 'new'
                    ? api.post('/leave/types', body)
                    : api.patch(`/leave/types/${editing.id}`, body)
                }
                invalidate={[TIME]}
                submitLabel={editing === 'new' ? 'Create' : 'Save'}
                onDone={() => {
                  setEditing(null);
                }}
                editing={editing !== 'new'}
                {...(editing !== 'new'
                  ? {
                      statusOptions: [
                        { value: 'ACTIVE', label: 'Active' },
                        { value: 'INACTIVE', label: 'Inactive' },
                      ],
                    }
                  : {})}
              />
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </Page>
  );
}
