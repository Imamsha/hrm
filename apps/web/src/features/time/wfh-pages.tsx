import type { WfhRequestItem } from '@hrm/shared-types';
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
  ErrorState,
  type PaginationState,
  Skeleton,
} from '@hrm/ui-web';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { House } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Page, PageHeader } from '@/app/layout/page';
import { api, errorMessage } from '@/lib/api';
import { REQUEST_VARIANT, requestRange, TIME, useWfhRequests } from './time-api';
import { RequestList, TimeOffForm, type TimeOffRequest } from './time-off';
import { StatusFilter } from './status-filter';

export function MyWfhPage() {
  const queryClient = useQueryClient();
  const requests = useWfhRequests('/me/wfh/requests', { pageSize: 50, sortDir: 'desc' });
  const [editing, setEditing] = useState<TimeOffRequest | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cancel = useMutation({
    mutationFn: (r: TimeOffRequest) => api.post(`/wfh/requests/${r.id}/cancel`),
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
        title="Work from home"
        description="Ask to work from home. On approved days you clock in from anywhere, and no location is stored."
        actions={
          <Button
            onClick={() => {
              setEditing('new');
            }}
          >
            <House /> Request work from home
          </Button>
        }
      />
      <div className="flex flex-col gap-4">
        {error ? <Alert tone="destructive">{error}</Alert> : null}
        <Card>
          <CardHeader>
            <CardTitle>My requests</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {requests.data ? (
              <RequestList
                label="Work-from-home requests"
                empty="No work-from-home requests yet."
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
            title={editing === 'new' ? 'Request work from home' : 'Change your request'}
            description="The dates are checked against your leave, other requests, holidays and attendance."
          />
          {editing ? (
            <TimeOffForm
              kind="wfh"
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

/** Work from home across the employees the viewer can see. */
export function WfhRequestsPage() {
  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize: 25 });
  const [status, setStatus] = useState('PENDING');
  const page = useWfhRequests('/wfh/requests', {
    page: pagination.pageIndex + 1,
    pageSize: pagination.pageSize,
    status: status || undefined,
    sortDir: 'desc',
  });
  const columns = useMemo<DataTableColumnDef<WfhRequestItem>[]>(
    () => [
      {
        id: 'employee',
        header: 'Employee',
        size: 200,
        cell: ({ row }) => row.original.employee.displayName,
      },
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
        title="Work-from-home requests"
        description="Requests across the employees you can see. Decide pending requests in Approvals."
      />
      <DataTable
        aria-label="Work-from-home requests"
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
        emptyTitle="No work-from-home requests"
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
