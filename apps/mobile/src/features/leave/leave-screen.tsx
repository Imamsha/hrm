import type { LeaveRequestItem } from '@hrm/shared-types';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';
import { Button, Card, StatusPill, Text } from '@/components/primitives';
import { Banner, QueryState, Screen } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useOnline } from '@/lib/offline';
import { days, LEAVE, STATUS_LABEL, useLeaveBalances, useLeaveRequests } from './leave-api';

const today = () => new Date().toISOString().slice(0, 10);

function RequestCard({ r, onChanged }: { r: LeaveRequestItem; onChanged: () => void }) {
  const online = useOnline();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancellable = r.status === 'PENDING' || (r.status === 'APPROVED' && r.startDate > today());
  return (
    <Card>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
        <Text variant="label">{r.leaveType.name}</Text>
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
        {r.startDate === r.endDate ? r.startDate : `${r.startDate} → ${r.endDate}`} · {days(r.days)}
      </Text>
      {r.decisionNote ? <Text muted>Note: {r.decisionNote}</Text> : null}
      {error ? <Banner tone="destructive">{error}</Banner> : null}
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
              .post(`/leave/requests/${r.id}/cancel`)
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

/** Leave balances and requests; apply from the phone. */
export function LeaveScreen() {
  const router = useRouter();
  const online = useOnline();
  const queryClient = useQueryClient();
  const balances = useLeaveBalances();
  const requests = useLeaveRequests();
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
      <Text variant="heading">Requests</Text>
      {requests.data?.length === 0 ? <Text muted>No leave requests yet.</Text> : null}
      {requests.data?.map((r) => (
        <RequestCard key={r.id} r={r} onChanged={refresh} />
      ))}
    </Screen>
  );
}
