import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';
import { Button, Card, StatusPill, Text } from '@/components/primitives';
import { Banner, QueryState, Screen } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useOnline } from '@/lib/offline';
import {
  days,
  LEAVE,
  leaveTypeOf,
  requestRange,
  STATUS_LABEL,
  type TimeOffKind,
  type TimeOffRequest,
  useLeaveBalances,
  useTimeOffRequests,
} from './leave-api';

const today = () => new Date().toISOString().slice(0, 10);

function RequestCard({
  kind,
  r,
  onChanged,
}: {
  kind: TimeOffKind;
  r: TimeOffRequest;
  onChanged: () => void;
}) {
  const router = useRouter();
  const online = useOnline();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancellable = r.status === 'PENDING' || (r.status === 'APPROVED' && r.startDate > today());
  return (
    <Card>
      <View
        style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8 }}
      >
        <Text variant="label">{leaveTypeOf(r)?.name ?? 'Work from home'}</Text>
        <StatusPill
          tone={
            r.status === 'APPROVED'
              ? 'success'
              : r.status === 'REJECTED'
                ? 'destructive'
                : 'neutral'
          }
          label={STATUS_LABEL[r.status]}
        />
      </View>
      <Text muted>
        {requestRange(r)} · {days(r.days)}
      </Text>
      {r.status === 'PENDING' ? <Text muted>With {r.approver?.displayName ?? 'HR'}</Text> : null}
      {r.decidedBy ? (
        <Text muted>
          {STATUS_LABEL[r.status]} by {r.decidedBy}
        </Text>
      ) : null}
      {r.decisionNote ? <Text muted>Note: {r.decisionNote}</Text> : null}
      {error ? <Banner tone="destructive">{error}</Banner> : null}
      {r.status === 'PENDING' ? (
        <Button
          label="Change request"
          variant="outline"
          disabled={!online || busy}
          onPress={() => {
            router.push({
              pathname: kind === 'leave' ? '/leave/new' : '/wfh/new',
              params: { edit: r.id },
            });
          }}
        />
      ) : null}
      {cancellable ? (
        <Button
          label="Cancel request"
          variant="outline"
          loading={busy}
          disabled={!online}
          onPress={() => {
            setBusy(true);
            setError(null);
            void api
              .post(`/${kind}/requests/${r.id}/cancel`)
              .then(onChanged)
              .catch((e: unknown) => {
                setError(errorMessage(e));
              })
              .finally(() => {
                setBusy(false);
              });
          }}
        />
      ) : null}
    </Card>
  );
}

function RequestSection({
  kind,
  title,
  empty,
  query,
  onChanged,
}: {
  kind: TimeOffKind;
  title: string;
  empty: string;
  query: ReturnType<typeof useTimeOffRequests>;
  onChanged: () => void;
}) {
  return (
    <>
      <Text variant="heading" accessibilityRole="header">
        {title}
      </Text>
      <QueryState
        pending={query.isPending && query.fetchStatus !== 'paused'}
        error={query.error && !query.data ? errorMessage(query.error) : null}
        errorTitle="Could not load your requests"
        onRetry={() => void query.refetch()}
      />
      {query.data?.length === 0 ? <Text muted>{empty}</Text> : null}
      {query.data?.map((r) => (
        <RequestCard key={r.id} kind={kind} r={r} onChanged={onChanged} />
      ))}
    </>
  );
}

/** Leave balances, leave and work-from-home requests; apply from the phone. */
export function LeaveScreen() {
  const router = useRouter();
  const online = useOnline();
  const queryClient = useQueryClient();
  const balances = useLeaveBalances();
  const requests = useTimeOffRequests('leave');
  const wfh = useTimeOffRequests('wfh');
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: LEAVE });
  };

  return (
    <Screen title="Leave" refreshing={balances.isRefetching} onRefresh={refresh}>
      {!online ? (
        <Banner tone="warning">You are offline. Balances and requests may be out of date.</Banner>
      ) : null}
      <Button
        label="Apply for leave"
        disabled={!online}
        onPress={() => {
          router.push('/leave/new');
        }}
      />
      <Button
        label="Request work from home"
        variant="outline"
        disabled={!online}
        onPress={() => {
          router.push('/wfh/new');
        }}
      />
      <QueryState
        pending={balances.isPending && online}
        error={balances.error && !balances.data ? errorMessage(balances.error) : null}
        errorTitle="Could not load your balances"
        onRetry={refresh}
      />
      {balances.data ? (
        balances.data.length ? (
          <Card>
            <Text variant="heading">Balances</Text>
            {balances.data.map((b) => (
              <View
                key={b.leaveType.id}
                style={{
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  paddingVertical: 4,
                }}
                accessibilityLabel={`${b.leaveType.name}: ${days(b.available)} available`}
              >
                <View style={{ flex: 1 }}>
                  <Text>{b.leaveType.name}</Text>
                  {Number(b.pending) > 0 ? (
                    <Text variant="caption" muted>
                      {days(b.pending)} waiting for approval
                    </Text>
                  ) : null}
                </View>
                <Text variant="label">{b.leaveType.tracksBalance ? days(b.available) : '—'}</Text>
              </View>
            ))}
          </Card>
        ) : (
          <Text muted>No leave types are set up for you yet.</Text>
        )
      ) : null}
      <RequestSection
        kind="leave"
        title="Leave requests"
        empty="No leave requests yet."
        query={requests}
        onChanged={refresh}
      />
      <RequestSection
        kind="wfh"
        title="Work-from-home requests"
        empty="No work-from-home requests yet."
        query={wfh}
        onChanged={refresh}
      />
    </Screen>
  );
}
